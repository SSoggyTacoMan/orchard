import { Injectable } from '@nestjs/common';
import { InstanceConfigService } from '../instance-config/instance-config.service';
import { EDGE } from '../instance-config/instance-config.sections';
import type { VercelFirewall } from './vercel-firewall';
import { isPlainHost, normalizeHost } from './detect';

const API = 'https://api.vercel.com';
const TIMEOUT_MS = 15_000;
export const VERCEL_PROJECT_PREFIX = 'orchard-edge-';
export const VERCEL_TOKEN_ENV = 'ORCHARD_ORIGIN_TOKEN';
export const VERCEL_HEADER = 'x-orchard-origin';
export const VERCEL_HOST_HEADER = 'x-orchard-host';
export const VERCEL_CACHE_HEADER = 'x-vercel-enable-rewrite-caching';
export const VERCEL_CNAME = 'cname.vercel-dns.com';

export class VercelApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code: string | null = null
  ) {
    super(message);
  }
}

export interface VercelProject {
  id: string;
  name: string;
}

export interface VercelDomain {
  name: string;
  verified: boolean;
  verification?: { type: string; domain: string; value: string; reason?: string }[];
}

export interface VercelDomainConfig {
  misconfigured: boolean;
  recommendedCNAME?: { rank: number; value: string }[];
  recommendedIPv4?: { rank: number; value: string[] }[];
}

export interface VercelDeployment {
  id: string;
  url: string;
  readyState: string;
}

export function vercelHosts(hosts: string[]): string[] {
  return [...new Set(hosts.map(normalizeHost).filter(isPlainHost))].sort();
}

export function vercelConfig(destinationHost: string, hosts: string[]): string {
  const routes: object[] = vercelHosts(hosts).map((host) => ({
    src: '/(.*)',
    has: [{ type: 'host', value: host }],
    dest: `https://${destinationHost}/$1`,
    headers: { [VERCEL_CACHE_HEADER]: '0' },
    transforms: [
      {
        type: 'request.headers',
        op: 'set',
        target: { key: VERCEL_HEADER },
        args: `$${VERCEL_TOKEN_ENV}`,
        env: [VERCEL_TOKEN_ENV]
      },
      {
        type: 'request.headers',
        op: 'set',
        target: { key: VERCEL_HOST_HEADER },
        args: host
      }
    ]
  }));
  routes.push({ src: '/(.*)', status: 404 });
  return JSON.stringify({ routes }, null, 2);
}

@Injectable()
export class EdgeVercelClient {
  constructor(private readonly config: InstanceConfigService) {}

  credentials(): { token: string; teamId: string } | null {
    const token = (this.config.value(EDGE, 'vercelToken') || '').trim();
    const teamId = (this.config.value(EDGE, 'vercelTeamId') || '').trim();
    return token && teamId ? { token, teamId } : null;
  }

  isConfigured(): boolean {
    return this.credentials() !== null;
  }

  private async call<T>(
    method: string,
    path: string,
    body?: unknown
  ): Promise<{
    status: number;
    data: T | null;
    error: { code?: string; message?: string } | null;
  }> {
    const creds = this.credentials();
    if (!creds) throw new VercelApiError(0, "Vercel isn't connected");
    const sep = path.includes('?') ? '&' : '?';
    let response: Response;
    try {
      response = await fetch(`${API}${path}${sep}teamId=${encodeURIComponent(creds.teamId)}`, {
        method,
        headers: {
          Authorization: `Bearer ${creds.token}`,
          Accept: 'application/json',
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' })
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(TIMEOUT_MS)
      });
    } catch (e: any) {
      throw new VercelApiError(0, `couldn't reach Vercel (${e?.name || 'network error'})`);
    }
    const payload = (await response.json().catch(() => null)) as any;
    const error = payload?.error ?? null;
    return { status: response.status, data: response.ok ? (payload as T) : null, error };
  }

  private async must<T>(method: string, path: string, body?: unknown): Promise<T> {
    const r = await this.call<T>(method, path, body);
    if (r.data === null) {
      throw new VercelApiError(
        r.status,
        r.error?.message || `Vercel answered HTTP ${r.status}`,
        r.error?.code ?? null
      );
    }
    return r.data;
  }

  async findProject(name: string): Promise<VercelProject | null> {
    const r = await this.call<VercelProject>('GET', `/v9/projects/${encodeURIComponent(name)}`);
    if (r.status === 404) return null;
    if (r.data === null)
      throw new VercelApiError(r.status, r.error?.message || 'project lookup failed');
    return r.data;
  }

  async ensureProject(name: string): Promise<VercelProject> {
    const existing = await this.findProject(name);
    if (existing) return existing;
    return this.must<VercelProject>('POST', '/v11/projects', { name, framework: null });
  }

  async deleteProject(id: string): Promise<void> {
    const r = await this.call('DELETE', `/v9/projects/${encodeURIComponent(id)}`);
    if (r.status === 404 || r.status === 204 || r.status === 200) return;
    throw new VercelApiError(r.status, r.error?.message || 'project delete failed');
  }

  async setToken(projectId: string, value: string): Promise<void> {
    await this.must('POST', `/v10/projects/${encodeURIComponent(projectId)}/env?upsert=true`, {
      key: VERCEL_TOKEN_ENV,
      value,
      type: 'sensitive',
      target: ['production']
    });
  }

  async makePublic(projectId: string): Promise<void> {
    await this.must('PATCH', `/v9/projects/${encodeURIComponent(projectId)}`, {
      ssoProtection: null
    });
  }

  async deploy(
    project: VercelProject,
    destinationHost: string,
    hosts: string[]
  ): Promise<VercelDeployment> {
    return this.must<VercelDeployment>('POST', '/v13/deployments?skipAutoDetectionConfirmation=1', {
      name: project.name,
      project: project.id,
      target: 'production',
      files: [{ file: 'vercel.json', data: vercelConfig(destinationHost, hosts) }],
      projectSettings: {
        framework: null,
        buildCommand: null,
        outputDirectory: null,
        installCommand: null
      }
    });
  }

  async deployment(id: string): Promise<VercelDeployment | null> {
    const r = await this.call<VercelDeployment>(
      'GET',
      `/v13/deployments/${encodeURIComponent(id)}`
    );
    if (r.status === 404) return null;
    if (r.data === null)
      throw new VercelApiError(r.status, r.error?.message || 'deployment lookup failed');
    return r.data;
  }

  async projectDomains(projectId: string): Promise<VercelDomain[]> {
    const r = await this.must<{ domains: VercelDomain[] }>(
      'GET',
      `/v9/projects/${encodeURIComponent(projectId)}/domains?limit=100`
    );
    return r.domains ?? [];
  }

  async addDomain(projectId: string, name: string): Promise<VercelDomain> {
    const r = await this.call<VercelDomain>(
      'POST',
      `/v10/projects/${encodeURIComponent(projectId)}/domains`,
      {
        name
      }
    );
    if (r.data) return r.data;
    if (r.error?.code === 'domain_already_in_use' || r.status === 409) {
      const domains = await this.projectDomains(projectId);
      const mine = domains.find((d) => d.name === name);
      if (mine) return mine;
    }
    throw new VercelApiError(
      r.status,
      r.error?.message || 'adding the domain failed',
      r.error?.code ?? null
    );
  }

  async verifyDomain(projectId: string, name: string): Promise<VercelDomain | null> {
    const r = await this.call<VercelDomain>(
      'POST',
      `/v9/projects/${encodeURIComponent(projectId)}/domains/${encodeURIComponent(name)}/verify`
    );
    return r.data;
  }

  async removeDomain(projectId: string, name: string): Promise<void> {
    const r = await this.call(
      'DELETE',
      `/v9/projects/${encodeURIComponent(projectId)}/domains/${encodeURIComponent(name)}`
    );
    if (r.status === 404 || r.status === 200 || r.status === 204) return;
    throw new VercelApiError(r.status, r.error?.message || 'removing the domain failed');
  }

  async domainConfig(name: string): Promise<VercelDomainConfig | null> {
    const r = await this.call<VercelDomainConfig>(
      'GET',
      `/v6/domains/${encodeURIComponent(name)}/config`
    );
    return r.data;
  }

  async putFirewall(projectId: string, config: VercelFirewall): Promise<void> {
    await this.must(
      'PUT',
      `/v1/security/firewall/config?projectId=${encodeURIComponent(projectId)}`,
      config
    );
  }

  async readFirewall(projectId: string): Promise<any> {
    const r = await this.call<any>(
      'GET',
      `/v1/security/firewall/config/active?projectId=${encodeURIComponent(projectId)}`
    );
    return r.data;
  }
}
