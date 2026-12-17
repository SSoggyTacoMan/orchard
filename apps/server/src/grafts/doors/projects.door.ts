import { Inject, Injectable, NotFoundException, Scope } from '@nestjs/common';
import { INQUIRER, ModuleRef } from '@nestjs/core';
import * as k8s from '@kubernetes/client-node';
import { posix } from 'path';
import { PassThrough } from 'stream';
import { AuthorizationService } from '../../auth/authorization.service';
import { isSafeGitRef } from '../../docker/build-input';
import { onEnvironmentEnvChanged, type EnvironmentEnvChange } from '../../env/env-change-signal';
import { PrismaService } from '../../prisma/prisma.service';
import { UsersService } from '../../users/users.service';
import type { DeploymentsService } from '../../projects/deployments.service';
import type { EnvironmentsService } from '../../projects/environments.service';
import type { IngressService } from '../../projects/ingress.service';
import type { ClusterRegistryService } from '../../kubernetes/cluster-registry.service';
import type { K8sWorkloadService } from '../../kubernetes/k8s-workload.service';
import type { PtyHandle } from '../../kubernetes/pty';
import type { GraftRecord } from '../graft-registry';
import { bindGraft, type DoorMeta } from './door';

type CreateFromGitHub = DeploymentsService['createDeploymentFromGitHub'];
type Rebuild = DeploymentsService['rebuildDeployment'];
type CreateEnvironment = EnvironmentsService['createEnvironment'];
type DeleteEnvironment = EnvironmentsService['deleteEnvironment'];
type DeleteFromCluster = EnvironmentsService['deleteEnvironmentFromCluster'];
type AutoIngress = IngressService['createAutoIngressForDeployment'];
type CreateDeployment = DeploymentsService['createDeployment'];
type DeploymentVolumes = Parameters<DeploymentsService['updateDeploymentVolumes']>[1];
type EnvWrite = Parameters<DeploymentsService['updateDeploymentEnvVars']>[1];
type UserData = Parameters<Rebuild>[2];

export type PodExecResult = { exitCode: number; stdout: string; stderr: string };
export type PodFileEntry = { name: string; type: 'file' | 'dir' | 'other'; size: number };
export type PodLogOptions = {
  container?: string;
  tailLines?: number;
  previous?: boolean;
  sinceSeconds?: number;
};
export type PodExecOptions = { container?: string; timeoutMs?: number; stdin?: string | Buffer };
export type PodAttachOptions = { container?: string; tty?: boolean };

type Exec = (command: string, opts: PodExecOptions) => Promise<PodExecResult>;
type Access = { userId: string; level: 'view' | 'edit'; action: string };

const MAX_EXEC_OUTPUT = 4 * 1024 * 1024;

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function assertPodPath(path: string): void {
  if (typeof path !== 'string' || !path.startsWith('/') || path.includes('\0')) {
    throw new Error('pod file paths must be absolute');
  }
}

function exitCodeOf(status: k8s.V1Status | undefined): number {
  if (!status || status.status === 'Success') return 0;
  const cause = status.details?.causes?.find((c) => c.reason === 'ExitCode');
  const code = Number(cause?.message);
  return Number.isInteger(code) ? code : 1;
}

type DoorState = { graft: GraftRecord; moduleRef: ModuleRef; prisma: PrismaService };
const doorState = new WeakMap<object, DoorState>();

function state(door: object): DoorState {
  return doorState.get(door)!;
}

@Injectable({ scope: Scope.TRANSIENT })
export class ProjectsDoorV1 {
  static readonly meta: DoorMeta = {
    name: 'projects',
    version: 1,
    status: 'deprecated',
    removeIn: '3.0.0',
    capability: 'projects.read'
  };

  constructor(
    @Inject(INQUIRER) parent: unknown,
    @Inject(ModuleRef) moduleRef: ModuleRef,
    @Inject(PrismaService) prisma: PrismaService
  ) {
    doorState.set(this, { graft: bindGraft(parent, ProjectsDoorV1.meta), moduleRef, prisma });
  }

  onEnvironmentEnvChanged(listener: (change: EnvironmentEnvChange) => void): () => void {
    return onEnvironmentEnvChanged(listener);
  }

  async createDeploymentFromGitHub(
    ...args: Parameters<CreateFromGitHub>
  ): Promise<Awaited<ReturnType<CreateFromGitHub>>> {
    return createFromGitHub(this, args);
  }

  async createDeployment(
    ...args: Parameters<CreateDeployment>
  ): Promise<Awaited<ReturnType<CreateDeployment>>> {
    return createImageDeployment(this, args);
  }

  async listOwnDeployments(): Promise<{ id: string; projectId: string; name: string }[]> {
    return listOwn(this);
  }

  async getDeployment(deploymentId: string) {
    await own(this, deploymentId);
    return (await deployments(this, false)).getDeployment(deploymentId, false);
  }

  async getDeploymentPods(deploymentId: string) {
    await own(this, deploymentId);
    return (await deployments(this, false)).getDeploymentPods(deploymentId);
  }

  async startDeployment(deploymentId: string, clerkId: string) {
    await own(this, deploymentId);
    return (await deployments(this)).startDeployment(deploymentId, clerkId);
  }

  async stopDeployment(deploymentId: string, clerkId: string) {
    await own(this, deploymentId);
    return (await deployments(this)).stopDeployment(deploymentId, clerkId);
  }

  async restartDeployment(deploymentId: string, clerkId: string) {
    await own(this, deploymentId);
    return (await deployments(this)).restartDeployment(deploymentId, clerkId);
  }

  async scaleDeployment(deploymentId: string, replicas: number, clerkId: string) {
    await own(this, deploymentId);
    return (await deployments(this)).scaleDeployment(deploymentId, replicas, clerkId);
  }

  async deleteDeployment(deploymentId: string, clerkId: string) {
    await own(this, deploymentId);
    return (await deployments(this)).deleteDeployment(deploymentId, clerkId);
  }

  async updateDeploymentImage(deploymentId: string, image: string, clerkId: string) {
    return updateImage(this, deploymentId, image, clerkId);
  }

  async updateStartCommand(deploymentId: string, startCommand: string | null, clerkId: string) {
    await own(this, deploymentId);
    return (await deployments(this)).updateDeploymentBuildConfig(
      deploymentId,
      { startCommand },
      clerkId
    );
  }

  async updateDeploymentEnvVars(deploymentId: string, env: EnvWrite, clerkId: string) {
    await own(this, deploymentId);
    return (await deployments(this)).updateDeploymentEnvVars(deploymentId, env, clerkId);
  }

  async updateDeploymentVolumes(deploymentId: string, volumes: DeploymentVolumes, clerkId: string) {
    await own(this, deploymentId);
    return (await deployments(this)).updateDeploymentVolumes(deploymentId, volumes, clerkId);
  }

  async getPodLogs(deploymentId: string, podName: string, opts: PodLogOptions = {}) {
    const { namespace } = await ownPod(this, deploymentId, podName);
    return podLogs(this, namespace, podName, opts);
  }

  async execInPod(
    deploymentId: string,
    podName: string,
    command: string | string[],
    opts: PodExecOptions = {}
  ): Promise<PodExecResult> {
    requireWrite(this);
    const { namespace } = await ownPod(this, deploymentId, podName);
    return runCommand(this, namespace, podName, command, opts);
  }

  async listPodFiles(deploymentId: string, podName: string, dir: string, container?: string) {
    assertPodPath(dir);
    return listFiles(legacyExec(this, deploymentId, podName), dir, container);
  }

  async readPodFile(
    deploymentId: string,
    podName: string,
    path: string,
    container?: string
  ): Promise<Buffer> {
    assertPodPath(path);
    return readFile(legacyExec(this, deploymentId, podName), path, container);
  }

  async writePodFile(
    deploymentId: string,
    podName: string,
    path: string,
    content: string | Buffer,
    container?: string
  ): Promise<void> {
    assertPodPath(path);
    return writeFile(legacyExec(this, deploymentId, podName), path, content, container);
  }

  async deletePodFile(
    deploymentId: string,
    podName: string,
    path: string,
    container?: string
  ): Promise<void> {
    assertPodPath(path);
    return deleteFile(legacyExec(this, deploymentId, podName), path, container);
  }

  async attachConsole(
    deploymentId: string,
    podName: string,
    opts: PodAttachOptions = {}
  ): Promise<PtyHandle> {
    requireWrite(this);
    const { namespace } = await ownPod(this, deploymentId, podName);
    return attach(this, namespace, podName, opts);
  }

  async rebuildDeployment(...args: Parameters<Rebuild>): Promise<Awaited<ReturnType<Rebuild>>> {
    const svc = await deployments(this);
    await own(this, args[0]);
    return svc.rebuildDeployment(...args);
  }

  async setDeploymentBranch(deploymentId: string, branch: string): Promise<void> {
    requireWrite(this);
    await own(this, deploymentId);
    await storeBranch(this, deploymentId, branch);
  }

  async createEnvironment(
    ...args: Parameters<CreateEnvironment>
  ): Promise<Awaited<ReturnType<CreateEnvironment>>> {
    return (await environments(this)).createEnvironment(...args);
  }

  async deleteEnvironment(
    ...args: Parameters<DeleteEnvironment>
  ): Promise<Awaited<ReturnType<DeleteEnvironment>>> {
    return (await environments(this)).deleteEnvironment(...args);
  }

  async deleteEnvironmentFromCluster(
    ...args: Parameters<DeleteFromCluster>
  ): Promise<Awaited<ReturnType<DeleteFromCluster>>> {
    return (await environments(this)).deleteEnvironmentFromCluster(...args);
  }

  async createAutoIngressForDeployment(
    ...args: Parameters<AutoIngress>
  ): Promise<Awaited<ReturnType<AutoIngress>>> {
    return autoIngress(this, args);
  }
}

@Injectable({ scope: Scope.TRANSIENT })
export class ProjectsDoorV2 {
  static readonly meta: DoorMeta = {
    name: 'projects',
    version: 2,
    status: 'stable',
    capability: 'projects.read'
  };

  constructor(
    @Inject(INQUIRER) parent: unknown,
    @Inject(ModuleRef) moduleRef: ModuleRef,
    @Inject(PrismaService) prisma: PrismaService
  ) {
    doorState.set(this, { graft: bindGraft(parent, ProjectsDoorV2.meta), moduleRef, prisma });
  }

  onEnvironmentEnvChanged(listener: (change: EnvironmentEnvChange) => void): () => void {
    return onEnvironmentEnvChanged(listener);
  }

  async createDeploymentFromGitHub(
    ...args: Parameters<CreateFromGitHub>
  ): Promise<Awaited<ReturnType<CreateFromGitHub>>> {
    return createFromGitHub(this, args);
  }

  async createDeployment(
    ...args: Parameters<CreateDeployment>
  ): Promise<Awaited<ReturnType<CreateDeployment>>> {
    return createImageDeployment(this, args);
  }

  async listOwnDeployments(): Promise<{ id: string; projectId: string; name: string }[]> {
    return listOwn(this);
  }

  async getDeployment(deploymentId: string, userId: string) {
    const { userId: viewer } = await own(this, deploymentId, view(userId));
    return (await deployments(this, false)).getDeployment(deploymentId, false, viewer!);
  }

  async getDeploymentPods(deploymentId: string, userId: string) {
    const { userId: viewer } = await own(this, deploymentId, view(userId));
    return (await deployments(this, false)).getDeploymentPods(deploymentId, viewer!);
  }

  async startDeployment(deploymentId: string, userId: string) {
    await own(this, deploymentId, edit(userId, 'start deployments'));
    return (await deployments(this)).startDeployment(deploymentId, userId);
  }

  async stopDeployment(deploymentId: string, userId: string) {
    await own(this, deploymentId, edit(userId, 'stop deployments'));
    return (await deployments(this)).stopDeployment(deploymentId, userId);
  }

  async restartDeployment(deploymentId: string, userId: string) {
    await own(this, deploymentId, edit(userId, 'restart deployments'));
    return (await deployments(this)).restartDeployment(deploymentId, userId);
  }

  async scaleDeployment(deploymentId: string, replicas: number, userId: string) {
    await own(this, deploymentId, edit(userId, 'scale deployments'));
    return (await deployments(this)).scaleDeployment(deploymentId, replicas, userId);
  }

  async deleteDeployment(deploymentId: string, userId: string) {
    await own(this, deploymentId, edit(userId, 'delete deployments'));
    return (await deployments(this)).deleteDeployment(deploymentId, userId);
  }

  async updateDeploymentImage(deploymentId: string, image: string, userId: string) {
    return updateImage(this, deploymentId, image, userId);
  }

  async updateStartCommand(deploymentId: string, startCommand: string | null, userId: string) {
    await own(this, deploymentId, edit(userId, 'change deployment build settings'));
    return (await deployments(this)).updateDeploymentBuildConfig(
      deploymentId,
      { startCommand },
      userId
    );
  }

  async updateDeploymentEnvVars(deploymentId: string, env: EnvWrite, userId: string) {
    await own(this, deploymentId, edit(userId, 'change environment variables'));
    return (await deployments(this)).updateDeploymentEnvVars(deploymentId, env, userId);
  }

  async updateDeploymentVolumes(deploymentId: string, volumes: DeploymentVolumes, userId: string) {
    await own(this, deploymentId, edit(userId, 'change deployment volumes'));
    return (await deployments(this)).updateDeploymentVolumes(deploymentId, volumes, userId);
  }

  async getPodLogs(
    deploymentId: string,
    podName: string,
    userId: string,
    opts: PodLogOptions = {}
  ) {
    const { namespace } = await ownPod(this, deploymentId, podName, view(userId));
    return podLogs(this, namespace, podName, opts);
  }

  async execInPod(
    deploymentId: string,
    podName: string,
    command: string | string[],
    userId: string,
    opts: PodExecOptions = {}
  ): Promise<PodExecResult> {
    const exec = await checkedExec(this, deploymentId, podName, userId);
    return exec(command, opts);
  }

  async listPodFiles(
    deploymentId: string,
    podName: string,
    dir: string,
    userId: string,
    container?: string
  ) {
    const exec = await checkedExec(this, deploymentId, podName, userId);
    assertPodPath(dir);
    return listFiles(exec, dir, container);
  }

  async readPodFile(
    deploymentId: string,
    podName: string,
    path: string,
    userId: string,
    container?: string
  ): Promise<Buffer> {
    const exec = await checkedExec(this, deploymentId, podName, userId);
    assertPodPath(path);
    return readFile(exec, path, container);
  }

  async writePodFile(
    deploymentId: string,
    podName: string,
    path: string,
    content: string | Buffer,
    userId: string,
    container?: string
  ): Promise<void> {
    const exec = await checkedExec(this, deploymentId, podName, userId);
    assertPodPath(path);
    return writeFile(exec, path, content, container);
  }

  async deletePodFile(
    deploymentId: string,
    podName: string,
    path: string,
    userId: string,
    container?: string
  ): Promise<void> {
    const exec = await checkedExec(this, deploymentId, podName, userId);
    assertPodPath(path);
    return deleteFile(exec, path, container);
  }

  async attachConsole(
    deploymentId: string,
    podName: string,
    userId: string,
    opts: PodAttachOptions = {}
  ): Promise<PtyHandle> {
    requireWrite(this);
    const { namespace } = await ownPod(this, deploymentId, podName, edit(userId, 'attach to pods'));
    return attach(this, namespace, podName, opts);
  }

  async rebuildDeployment(
    deploymentId: string,
    userId: string,
    userData?: UserData
  ): Promise<Awaited<ReturnType<Rebuild>>> {
    const svc = await deployments(this);
    await own(this, deploymentId, edit(userId, 'rebuild deployments'));
    return svc.rebuildDeployment(deploymentId, userId, userData);
  }

  async setDeploymentBranch(deploymentId: string, branch: string, userId: string): Promise<void> {
    requireWrite(this);
    await own(this, deploymentId, edit(userId, 'change deployment branches'));
    await storeBranch(this, deploymentId, branch);
  }

  async createEnvironment(
    ...args: Parameters<CreateEnvironment>
  ): Promise<Awaited<ReturnType<CreateEnvironment>>> {
    return (await environments(this)).createEnvironment(...args);
  }

  async deleteEnvironment(
    ...args: Parameters<DeleteEnvironment>
  ): Promise<Awaited<ReturnType<DeleteEnvironment>>> {
    return (await environments(this)).deleteEnvironment(...args);
  }

  async deleteEnvironmentFromCluster(
    ...args: Parameters<DeleteFromCluster>
  ): Promise<Awaited<ReturnType<DeleteFromCluster>>> {
    return (await environments(this)).deleteEnvironmentFromCluster(...args);
  }

  async createAutoIngressForDeployment(
    ...args: Parameters<AutoIngress>
  ): Promise<Awaited<ReturnType<AutoIngress>>> {
    return autoIngress(this, args);
  }
}

function view(userId: string): Access {
  return { userId, level: 'view', action: 'view deployments' };
}

function edit(userId: string, action: string): Access {
  return { userId, level: 'edit', action };
}

function legacyExec(door: ProjectsDoorV1, deploymentId: string, podName: string): Exec {
  return (command, opts) => door.execInPod(deploymentId, podName, command, opts);
}

function requireWrite(door: object): void {
  if (!state(door).graft.manifest!.capabilities.includes('projects.write')) {
    throw new Error(
      `graft ${state(door).graft.id} needs the "projects.write" capability to change projects`
    );
  }
}

async function resolveUserId(door: object, identifier: string): Promise<string> {
  const users: UsersService = state(door).moduleRef.get(UsersService, { strict: false });
  const user =
    typeof identifier === 'string' && identifier
      ? await users.findByIdOrExternalAuthId(identifier)
      : null;
  if (!user) throw new NotFoundException('User not found');
  return user.id;
}

async function own(
  door: object,
  deploymentId: string,
  access?: Access
): Promise<{ id: string; namespace: string; userId: string | null }> {
  const userId = access ? await resolveUserId(door, access.userId) : null;
  const deployment = await state(door).prisma.deployment.findUnique({
    where: { id: deploymentId },
    select: { id: true, namespace: true, projectId: true, createdByGraft: true }
  });
  if (access) {
    if (!deployment) throw new NotFoundException('Deployment not found');
    const authz: AuthorizationService = state(door).moduleRef.get(AuthorizationService, {
      strict: false
    });
    if (access.level === 'edit') {
      await authz.requireProjectEdit(deployment.projectId, userId!, access.action);
    } else {
      await authz.requireProjectView(deployment.projectId, userId!);
    }
  }
  if (!deployment || deployment.createdByGraft !== state(door).graft.id) {
    throw new Error(`graft ${state(door).graft.id} did not create deployment ${deploymentId}`);
  }
  return { id: deployment.id, namespace: deployment.namespace, userId };
}

async function ownPod(
  door: object,
  deploymentId: string,
  podName: string,
  access?: Access
): Promise<{ namespace: string }> {
  const { namespace } = await own(door, deploymentId, access);
  const clusterId = await (await clusterRegistry(door)).clusterOf(namespace);
  const pod = await state(door).prisma.k8sObject.findFirst({
    where: { clusterId, kind: 'Pod', deploymentId, namespace, name: podName },
    select: { name: true }
  });
  if (!pod) throw new Error(`pod ${podName} does not belong to deployment ${deploymentId}`);
  return { namespace };
}

async function checkedExec(
  door: object,
  deploymentId: string,
  podName: string,
  userId: string
): Promise<(command: string | string[], opts: PodExecOptions) => Promise<PodExecResult>> {
  requireWrite(door);
  const { namespace } = await ownPod(door, deploymentId, podName, edit(userId, 'exec into pod'));
  return (command, opts) => runCommand(door, namespace, podName, command, opts);
}

async function createFromGitHub(
  door: object,
  [projectId, data, ...rest]: Parameters<CreateFromGitHub>
): Promise<Awaited<ReturnType<CreateFromGitHub>>> {
  return (await deployments(door)).createDeploymentFromGitHub(
    projectId,
    { ...data, createdByGraft: state(door).graft.id },
    ...rest
  );
}

async function createImageDeployment(
  door: object,
  [projectId, data, ...rest]: Parameters<CreateDeployment>
): Promise<Awaited<ReturnType<CreateDeployment>>> {
  return (await deployments(door)).createDeployment(
    projectId,
    { ...data, createdByGraft: state(door).graft.id },
    ...rest
  );
}

function listOwn(door: object): Promise<{ id: string; projectId: string; name: string }[]> {
  return state(door).prisma.deployment.findMany({
    where: { createdByGraft: state(door).graft.id },
    select: { id: true, projectId: true, name: true }
  });
}

async function updateImage(door: object, deploymentId: string, image: string, user: string) {
  const svc = await deployments(door);
  const { userId } = await own(door, deploymentId, edit(user, 'change deployment image'));
  return svc.updateDeploymentImage(deploymentId, image, userId!);
}

async function storeBranch(door: object, deploymentId: string, branch: string): Promise<void> {
  if (!isSafeGitRef(branch)) throw new Error('Invalid branch name');
  await state(door).prisma.deployment.update({
    where: { id: deploymentId },
    data: { githubBranch: branch }
  });
}

async function autoIngress(
  door: object,
  args: Parameters<AutoIngress>
): Promise<Awaited<ReturnType<AutoIngress>>> {
  requireWrite(door);
  const { IngressService } = await import('../../projects/ingress.service.js');
  return state(door)
    .moduleRef.get(IngressService, { strict: false })
    .createAutoIngressForDeployment(...args);
}

async function podLogs(door: object, namespace: string, podName: string, opts: PodLogOptions) {
  const { K8sWorkloadService } = await import('../../kubernetes/k8s-workload.service.js');
  const workload: K8sWorkloadService = state(door).moduleRef.get(K8sWorkloadService, {
    strict: false
  });
  return workload.getPodLogs(
    podName,
    namespace,
    opts.container,
    opts.tailLines ?? 100,
    opts.previous ?? false,
    opts.sinceSeconds
  );
}

function runCommand(
  door: object,
  namespace: string,
  podName: string,
  command: string | string[],
  opts: PodExecOptions
): Promise<PodExecResult> {
  const cmd = Array.isArray(command) ? command : ['/bin/sh', '-c', command];
  if (cmd.length === 0 || (typeof command === 'string' && !command.trim())) {
    throw new Error('command is required');
  }
  return runExec(door, namespace, podName, cmd, opts);
}

async function listFiles(exec: Exec, dir: string, container?: string): Promise<PodFileEntry[]> {
  const res = await exec(
    `cd ${shellQuote(dir)} && for f in .* *; do [ "$f" = . ] || [ "$f" = .. ] || [ ! -e "$f" ] && [ ! -L "$f" ] && continue; n=0; if [ -d "$f" ]; then t=dir; elif [ -f "$f" ]; then t=file; n=$(wc -c < "$f" 2>/dev/null || echo 0); else t=other; fi; printf '%s\\t%s\\t%s\\000' "$t" "$n" "$f"; done`,
    { container }
  );
  if (res.exitCode !== 0) throw new Error(res.stderr.trim() || `cannot list ${dir}`);
  return res.stdout
    .split('\0')
    .filter(Boolean)
    .map((line): PodFileEntry => {
      const [type, size, ...name] = line.split('\t');
      return {
        name: name.join('\t'),
        type: type as PodFileEntry['type'],
        size: type === 'file' ? Number(size) || 0 : 0
      };
    });
}

async function readFile(exec: Exec, path: string, container?: string): Promise<Buffer> {
  const res = await exec(`base64 < ${shellQuote(path)}`, { container });
  if (res.exitCode !== 0) throw new Error(res.stderr.trim() || `cannot read ${path}`);
  return Buffer.from(res.stdout.replace(/\s+/g, ''), 'base64');
}

async function writeFile(
  exec: Exec,
  path: string,
  content: string | Buffer,
  container?: string
): Promise<void> {
  const res = await exec(
    `mkdir -p "$(dirname ${shellQuote(path)})" && base64 -d > ${shellQuote(path)}`,
    { container, stdin: Buffer.from(content).toString('base64') }
  );
  if (res.exitCode !== 0) throw new Error(res.stderr.trim() || `cannot write ${path}`);
}

async function deleteFile(exec: Exec, path: string, container?: string): Promise<void> {
  const normalized = posix.normalize(path);
  if (normalized === '/' || normalized === '//') throw new Error('refusing to delete /');
  const res = await exec(`rm -rf -- ${shellQuote(normalized)}`, { container });
  if (res.exitCode !== 0) throw new Error(res.stderr.trim() || `cannot delete ${path}`);
}

async function attach(
  door: object,
  namespace: string,
  podName: string,
  opts: PodAttachOptions
): Promise<PtyHandle> {
  const kc = await kubeConfig(door, namespace);
  const container = opts.container || (await firstContainer(kc, namespace, podName));
  const tty = opts.tty ?? true;
  const stdin = new PassThrough();
  stdin.on('error', () => {});
  const output = new PassThrough();
  const ws = await new k8s.Attach(kc).attach(
    namespace,
    podName,
    container,
    output,
    tty ? null : output,
    stdin,
    tty
  );
  const exited = new Promise<{ ok: boolean; message: string | null }>((resolve) => {
    ws.on('close', () => {
      output.end();
      stdin.destroy();
      resolve({ ok: true, message: null });
    });
    ws.on('error', (err: Error) => {
      output.end();
      stdin.destroy();
      ws.close();
      resolve({ ok: false, message: err.message });
    });
  });
  return {
    stdin,
    output,
    resize(cols, rows) {
      if (ws.readyState !== 1) return;
      const msg = Buffer.from(JSON.stringify({ Width: cols, Height: rows }));
      ws.send(Buffer.concat([Buffer.from([4]), msg]));
    },
    pause: () => output.pause(),
    resume: () => output.resume(),
    close: () => ws.close(),
    exited
  };
}

async function clusterRegistry(door: object): Promise<ClusterRegistryService> {
  const { ClusterRegistryService: Registry } =
    await import('../../kubernetes/cluster-registry.service.js');
  return state(door).moduleRef.get(Registry, { strict: false });
}

async function kubeConfig(door: object, namespace: string): Promise<k8s.KubeConfig> {
  return (await clusterRegistry(door)).kcFor(namespace);
}

async function firstContainer(kc: k8s.KubeConfig, namespace: string, pod: string) {
  const { body } = await kc.makeApiClient(k8s.CoreV1Api).readNamespacedPod(pod, namespace);
  const name = body.spec?.containers?.[0]?.name;
  if (!name) throw new Error(`pod ${pod} has no containers`);
  return name;
}

async function runExec(
  door: object,
  namespace: string,
  pod: string,
  cmd: string[],
  opts: PodExecOptions
): Promise<PodExecResult> {
  const kc = await kubeConfig(door, namespace);
  const container = opts.container || (await firstContainer(kc, namespace, pod));
  const requested = Number(opts.timeoutMs);
  const timeoutMs = Number.isFinite(requested)
    ? Math.min(Math.max(requested, 1_000), 300_000)
    : 60_000;
  const out: Buffer[] = [];
  const err: Buffer[] = [];
  let truncated = false;
  const collect = (into: Buffer[]) => {
    const stream = new PassThrough();
    let size = 0;
    stream.on('data', (c: Buffer) => {
      if (size + c.length > MAX_EXEC_OUTPUT) {
        truncated = true;
        return;
      }
      size += c.length;
      into.push(c);
    });
    return stream;
  };
  const stdin = opts.stdin === undefined ? null : new PassThrough();
  return new Promise<PodExecResult>((resolve, reject) => {
    let socket: { close(): void } | undefined;
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const fail = (e: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket?.close();
      reject(e);
    };
    timer = setTimeout(() => fail(new Error(`exec timed out after ${timeoutMs}ms`)), timeoutMs);
    new k8s.Exec(kc)
      .exec(namespace, pod, container, cmd, collect(out), collect(err), stdin, false, (status) => {
        if (settled) return;
        if (truncated) {
          fail(new Error(`exec output exceeded ${MAX_EXEC_OUTPUT} bytes`));
          return;
        }
        settled = true;
        clearTimeout(timer);
        resolve({
          exitCode: exitCodeOf(status),
          stdout: Buffer.concat(out).toString('utf-8'),
          stderr: Buffer.concat(err).toString('utf-8')
        });
      })
      .then((ws) => {
        if (settled) {
          ws.close();
          return;
        }
        socket = ws;
        ws.on('close', () =>
          setImmediate(() => fail(new Error('exec connection closed without a status')))
        );
        if (stdin) stdin.end(opts.stdin);
      })
      .catch((e: Error) => fail(e));
  });
}

async function deployments(door: object, write = true): Promise<DeploymentsService> {
  if (write) requireWrite(door);
  const { DeploymentsService } = await import('../../projects/deployments.service.js');
  return state(door).moduleRef.get(DeploymentsService, { strict: false });
}

async function environments(door: object): Promise<EnvironmentsService> {
  requireWrite(door);
  const { EnvironmentsService } = await import('../../projects/environments.service.js');
  return state(door).moduleRef.get(EnvironmentsService, { strict: false });
}
