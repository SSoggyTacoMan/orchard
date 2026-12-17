import { Injectable } from '@nestjs/common';
import { CloudflareApiError, EdgeCloudflareClient } from './cloudflare.client';
import { normalizeHost, type ZoneRecord } from './detect';
import { isOrchardRef, type ExistingRule, type RulePlan, type RuleSpec } from './cloudflare-rules';

export const ORCHARD_LIST_NAME = 'orchard_edge';
export const ORCHARD_RULE_REF = 'orchard_edge_origin_port';
export const ORCHARD_RULE_DESCRIPTION =
  'Orchard edge: send listed Orchard hosts to the mTLS origin port';
const ORIGIN_PHASE = 'http_request_origin';
const BULK_POLL_MS = 1_000;
const BULK_POLL_TRIES = 30;

export interface ListItem {
  id: string;
  hostname: string;
}

export interface OriginRule {
  id: string;
  ref?: string;
  expression: string;
  action: string;
  enabled?: boolean;
  action_parameters?: { origin?: { port?: number; host?: string } };
}

export interface AopCert {
  id: string;
  status: string;
  serial_number?: string;
  expires_on?: string;
}

export interface AopAssociation {
  hostname: string;
  cert_id?: string;
  enabled?: boolean | null;
  status?: string;
  updated_at?: string;
}

export const AOP_SETTLE_MS = 120_000;

export function listReadiness(
  hosts: string[],
  attached: Map<string, AopAssociation>,
  certId: string,
  now: number
): { attach: string[]; ready: string[] } {
  const attach: string[] = [];
  const ready: string[] = [];
  for (const host of hosts) {
    const current = attached.get(normalizeHost(host));
    if (!current || current.cert_id !== certId || current.enabled !== true) {
      attach.push(host);
      continue;
    }
    const at = current.updated_at ? Date.parse(current.updated_at) : NaN;
    if (Number.isFinite(at) && now - at >= AOP_SETTLE_MS) ready.push(host);
  }
  return { attach, ready };
}

export interface CustomHostname {
  id: string;
  hostname: string;
  status: string;
  ssl?: { status?: string };
  verification_errors?: string[];
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function originRuleExpression(listName = ORCHARD_LIST_NAME): string {
  return `(http.host in $${listName} and ssl)`;
}

export function wildcardCandidates(host: string, zoneName: string | null): string[] {
  const name = normalizeHost(host);
  const zone = zoneName ? normalizeHost(zoneName) : null;
  const labels = name.split('.');
  const out: string[] = [];
  for (let i = 1; i < labels.length - 1; i++) {
    const parent = labels.slice(i).join('.');
    if (zone && parent !== zone && !parent.endsWith(`.${zone}`)) break;
    out.push(`*.${parent}`);
  }
  return out;
}

@Injectable()
export class CloudflareEdge {
  constructor(private readonly client: EdgeCloudflareClient) {}

  isConfigured(): boolean {
    return this.client.isConfigured();
  }

  hasAccount(): boolean {
    return Boolean(this.client.credentials()?.accountId);
  }

  async zoneRecord(host: string, zoneName: string | null): Promise<ZoneRecord | null> {
    const zone = this.client.zonePath();
    for (const name of [normalizeHost(host), ...wildcardCandidates(host, zoneName)]) {
      const records = await this.client.must<any[]>(
        'GET',
        `${zone}/dns_records?name=${encodeURIComponent(name)}&per_page=20`
      );
      const hit = (records ?? []).find((r) => ['CNAME', 'A', 'AAAA'].includes(String(r?.type)));
      if (hit) {
        return {
          type: String(hit.type),
          content: String(hit.content),
          proxied: Boolean(hit.proxied)
        };
      }
    }
    return null;
  }

  async ensureList(): Promise<string> {
    const account = this.client.accountPath();
    const lists = await this.client.must<any[]>('GET', `${account}/rules/lists`);
    const existing = (lists ?? []).find((l) => l?.name === ORCHARD_LIST_NAME);
    if (existing) {
      if (existing.kind !== 'hostname') {
        throw new Error(`list ${ORCHARD_LIST_NAME} exists but is not a hostname list`);
      }
      return String(existing.id);
    }
    const created = await this.client.must<any>('POST', `${account}/rules/lists`, {
      name: ORCHARD_LIST_NAME,
      kind: 'hostname',
      description: 'Managed by Orchard edge. Hosts sent to the Orchard mTLS origin port.'
    });
    return String(created.id);
  }

  async listItems(listId: string): Promise<ListItem[]> {
    const account = this.client.accountPath();
    const out: ListItem[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 200; page++) {
      const r = await this.client.call<any[]>(
        'GET',
        `${account}/rules/lists/${listId}/items?per_page=500${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`
      );
      if (!r.ok) throw new CloudflareApiError(r.status, r.errors.map((e) => e.message).join('; '));
      for (const item of r.result ?? []) {
        const hostname = item?.hostname?.url_hostname;
        if (item?.id && hostname)
          out.push({ id: String(item.id), hostname: normalizeHost(hostname) });
      }
      cursor = r.resultInfo?.cursors?.after;
      if (!cursor) break;
    }
    return out;
  }

  private async waitBulk(operationId: string | undefined): Promise<void> {
    if (!operationId) return;
    const account = this.client.accountPath();
    for (let i = 0; i < BULK_POLL_TRIES; i++) {
      const op = await this.client.must<any>(
        'GET',
        `${account}/rules/lists/bulk_operations/${operationId}`
      );
      if (op?.status === 'completed') return;
      if (op?.status === 'failed') throw new Error(`list update failed: ${op?.error ?? 'unknown'}`);
      await sleep(BULK_POLL_MS);
    }
    throw new Error('list update did not finish in time');
  }

  async addListItems(listId: string, hosts: string[]): Promise<void> {
    if (hosts.length === 0) return;
    const r = await this.client.must<any>(
      'POST',
      `${this.client.accountPath()}/rules/lists/${listId}/items`,
      hosts.map((h) => ({ hostname: { url_hostname: normalizeHost(h) } }))
    );
    await this.waitBulk(r?.operation_id);
  }

  async removeListItems(listId: string, itemIds: string[]): Promise<void> {
    if (itemIds.length === 0) return;
    const r = await this.client.must<any>(
      'DELETE',
      `${this.client.accountPath()}/rules/lists/${listId}/items`,
      { items: itemIds.map((id) => ({ id })) }
    );
    await this.waitBulk(r?.operation_id);
  }

  async ensureOriginRule(port: number): Promise<string> {
    const zone = this.client.zonePath();
    const desired = {
      ref: ORCHARD_RULE_REF,
      description: ORCHARD_RULE_DESCRIPTION,
      expression: originRuleExpression(),
      action: 'route',
      action_parameters: { origin: { port } },
      enabled: true
    };
    const entry = await this.client.call<any>(
      'GET',
      `${zone}/rulesets/phases/${ORIGIN_PHASE}/entrypoint`
    );
    if (entry.status === 404) {
      const created = await this.client.must<any>(
        'PUT',
        `${zone}/rulesets/phases/${ORIGIN_PHASE}/entrypoint`,
        { rules: [desired] }
      );
      const rule = (created?.rules ?? []).find((r: OriginRule) => r.ref === ORCHARD_RULE_REF);
      return String(rule?.id ?? '');
    }
    if (!entry.ok || !entry.result) {
      throw new CloudflareApiError(entry.status, entry.errors.map((e) => e.message).join('; '));
    }
    const rulesetId = String(entry.result.id);
    const rules: OriginRule[] = entry.result.rules ?? [];
    const mine = rules.find((r) => r.ref === ORCHARD_RULE_REF);
    if (!mine) {
      const updated = await this.client.must<any>(
        'POST',
        `${zone}/rulesets/${rulesetId}/rules`,
        desired
      );
      const rule = (updated?.rules ?? []).find((r: OriginRule) => r.ref === ORCHARD_RULE_REF);
      return String(rule?.id ?? '');
    }
    const same =
      mine.expression === desired.expression &&
      mine.action === 'route' &&
      mine.action_parameters?.origin?.port === port &&
      !mine.action_parameters?.origin?.host &&
      mine.enabled !== false;
    if (!same) {
      await this.client.must<any>(
        'PATCH',
        `${zone}/rulesets/${rulesetId}/rules/${mine.id}`,
        desired
      );
    }
    return mine.id;
  }

  async removeOriginRule(): Promise<void> {
    const zone = this.client.zonePath();
    const entry = await this.client.call<any>(
      'GET',
      `${zone}/rulesets/phases/${ORIGIN_PHASE}/entrypoint`
    );
    if (entry.status === 404 || !entry.result) return;
    const mine = (entry.result.rules ?? []).find((r: OriginRule) => r.ref === ORCHARD_RULE_REF);
    if (!mine) return;
    await this.client.must('DELETE', `${zone}/rulesets/${entry.result.id}/rules/${mine.id}`);
  }

  async aopCerts(): Promise<AopCert[]> {
    return (
      (await this.client.must<AopCert[]>(
        'GET',
        `${this.client.zonePath()}/origin_tls_client_auth/hostnames/certificates`
      )) ?? []
    );
  }

  async aopCert(id: string): Promise<AopCert | null> {
    const r = await this.client.call<AopCert>(
      'GET',
      `${this.client.zonePath()}/origin_tls_client_auth/hostnames/certificates/${id}`
    );
    if (r.status === 404) return null;
    if (!r.ok) throw new CloudflareApiError(r.status, r.errors.map((e) => e.message).join('; '));
    return r.result;
  }

  async uploadAopCert(certificate: string, privateKey: string): Promise<AopCert> {
    return this.client.must<AopCert>(
      'POST',
      `${this.client.zonePath()}/origin_tls_client_auth/hostnames/certificates`,
      { certificate, private_key: privateKey }
    );
  }

  async deleteAopCert(id: string): Promise<void> {
    const r = await this.client.call(
      'DELETE',
      `${this.client.zonePath()}/origin_tls_client_auth/hostnames/certificates/${id}`
    );
    if (r.status === 404) return;
    if (!r.ok) throw new CloudflareApiError(r.status, r.errors.map((e) => e.message).join('; '));
  }

  async setAopAssociations(config: AopAssociation[]): Promise<AopAssociation[]> {
    if (config.length === 0) return [];
    return (
      (await this.client.must<AopAssociation[]>(
        'PUT',
        `${this.client.zonePath()}/origin_tls_client_auth/hostnames`,
        { config }
      )) ?? []
    );
  }

  async aopAssociations(): Promise<AopAssociation[]> {
    const all: AopAssociation[] = [];
    for (let page = 1; page <= 100; page++) {
      const batch =
        (await this.client.must<AopAssociation[]>(
          'GET',
          `${this.client.zonePath()}/origin_tls_client_auth/hostnames?per_page=100&page=${page}`
        )) ?? [];
      all.push(...batch);
      if (batch.length < 100) break;
    }
    return all;
  }

  async aopAssociation(hostname: string): Promise<AopAssociation | null> {
    const r = await this.client.call<AopAssociation>(
      'GET',
      `${this.client.zonePath()}/origin_tls_client_auth/hostnames/${encodeURIComponent(normalizeHost(hostname))}`
    );
    if (r.status === 404) return null;
    if (!r.ok) throw new CloudflareApiError(r.status, r.errors.map((e) => e.message).join('; '));
    return r.result;
  }

  async findCustomHostname(host: string): Promise<CustomHostname | null> {
    const found = await this.client.must<CustomHostname[]>(
      'GET',
      `${this.client.zonePath()}/custom_hostnames?hostname=${encodeURIComponent(normalizeHost(host))}`
    );
    return (found ?? []).find((h) => normalizeHost(h.hostname) === normalizeHost(host)) ?? null;
  }

  async createCustomHostname(host: string): Promise<CustomHostname> {
    return this.client.must<CustomHostname>('POST', `${this.client.zonePath()}/custom_hostnames`, {
      hostname: normalizeHost(host),
      ssl: { method: 'http', type: 'dv', settings: { min_tls_version: '1.2' } }
    });
  }

  async deleteCustomHostname(id: string): Promise<void> {
    const r = await this.client.call('DELETE', `${this.client.zonePath()}/custom_hostnames/${id}`);
    if (r.status === 404) return;
    if (!r.ok) throw new CloudflareApiError(r.status, r.errors.map((e) => e.message).join('; '));
  }

  async phaseRules(phase: string): Promise<{ rulesetId: string | null; rules: ExistingRule[] }> {
    const entry = await this.client.call<any>(
      'GET',
      `${this.client.zonePath()}/rulesets/phases/${phase}/entrypoint`
    );
    if (entry.status === 404) return { rulesetId: null, rules: [] };
    if (!entry.ok || !entry.result) {
      throw new CloudflareApiError(entry.status, entry.errors.map((e) => e.message).join('; '));
    }
    return { rulesetId: String(entry.result.id), rules: entry.result.rules ?? [] };
  }

  private ruleBody(spec: RuleSpec) {
    return {
      ref: spec.ref,
      description: spec.description,
      expression: spec.expression,
      action: spec.action,
      enabled: spec.enabled,
      ...(spec.ratelimit ? { ratelimit: spec.ratelimit } : {})
    };
  }

  async applyRulePlan(phase: string, plan: RulePlan, rulesetId: string | null): Promise<void> {
    const zone = this.client.zonePath();
    let id = rulesetId;
    let toAdd = plan.add;
    if (!id) {
      if (toAdd.length === 0) return;
      const created = await this.client.must<any>(
        'PUT',
        `${zone}/rulesets/phases/${phase}/entrypoint`,
        {
          rules: toAdd.map((r) => this.ruleBody(r))
        }
      );
      id = String(created.id);
      toAdd = [];
    }
    for (const removeId of plan.remove) {
      const current = await this.phaseRules(phase);
      const rule = current.rules.find((r) => r.id === removeId);
      if (!rule || !isOrchardRef(rule.ref)) continue;
      await this.client.must('DELETE', `${zone}/rulesets/${id}/rules/${removeId}`);
    }
    for (const { id: ruleId, spec } of plan.update) {
      await this.client.must(
        'PATCH',
        `${zone}/rulesets/${id}/rules/${ruleId}`,
        this.ruleBody(spec)
      );
    }
    for (const spec of toAdd) {
      await this.client.must('POST', `${zone}/rulesets/${id}/rules`, this.ruleBody(spec));
    }
  }
}
