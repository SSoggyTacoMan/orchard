import { BadRequestException } from '@nestjs/common';
import ipaddr from 'ipaddr.js';
import {
  DEFAULT_PRESETS,
  RATE_LIMIT_TIERS,
  type EdgePresets,
  type RateLimitTier
} from './edge.types';

export const MAX_COUNTRIES = 250;
export const MAX_IP_ENTRIES = 200;

const PRESET_KEYS = Object.keys(DEFAULT_PRESETS) as (keyof EdgePresets)[];
const COUNTRY = /^([A-Z]{2}|T1)$/;

function bool(name: string, value: unknown): boolean {
  if (typeof value !== 'boolean') throw new BadRequestException(`${name} must be true or false`);
  return value;
}

function list(name: string, value: unknown, max: number): string[] {
  if (!Array.isArray(value)) throw new BadRequestException(`${name} must be a list`);
  if (value.length > max) throw new BadRequestException(`${name} can hold at most ${max} entries`);
  return value.map((item) => {
    if (typeof item !== 'string' || !item.trim()) {
      throw new BadRequestException(`${name} entries must be text`);
    }
    return item.trim();
  });
}

function unique(values: string[]): string[] {
  return [...new Set(values)];
}

export function normalizeCountry(value: string): string | null {
  const code = value.trim().toUpperCase();
  return COUNTRY.test(code) ? code : null;
}

export function normalizeIpEntry(value: string): string | null {
  const raw = value.trim();
  try {
    if (raw.includes('/')) {
      const [addr, bits] = ipaddr.parseCIDR(raw);
      return `${addr.toString()}/${bits}`;
    }
    return ipaddr.process(raw).toString();
  } catch {
    return null;
  }
}

function ipList(name: string, value: unknown): string[] {
  return unique(
    list(name, value, MAX_IP_ENTRIES).map((entry) => {
      const normalized = normalizeIpEntry(entry);
      if (!normalized)
        throw new BadRequestException(`${entry} in ${name} isn't an IP address or range`);
      return normalized;
    })
  );
}

export function parsePresetsPatch(body: unknown): Partial<EdgePresets> {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new BadRequestException('Send the presets to change as an object');
  }
  const input = body as Record<string, unknown>;
  const unknown = Object.keys(input).filter((k) => !PRESET_KEYS.includes(k as keyof EdgePresets));
  if (unknown.length > 0) {
    throw new BadRequestException(`Unknown preset: ${unknown.join(', ')}`);
  }

  const patch: Partial<EdgePresets> = {};
  if (input.attackMode !== undefined) patch.attackMode = bool('attackMode', input.attackMode);
  if (input.botChallenge !== undefined)
    patch.botChallenge = bool('botChallenge', input.botChallenge);
  if (input.managedWaf !== undefined) patch.managedWaf = bool('managedWaf', input.managedWaf);
  if (input.rateLimit !== undefined) {
    if (!RATE_LIMIT_TIERS.includes(input.rateLimit as RateLimitTier)) {
      throw new BadRequestException(`rateLimit must be one of ${RATE_LIMIT_TIERS.join(', ')}`);
    }
    patch.rateLimit = input.rateLimit as RateLimitTier;
  }
  if (input.blockCountries !== undefined) {
    patch.blockCountries = unique(
      list('blockCountries', input.blockCountries, MAX_COUNTRIES).map((entry) => {
        const code = normalizeCountry(entry);
        if (!code) throw new BadRequestException(`${entry} isn't a two-letter country code`);
        return code;
      })
    );
  }
  if (input.ipAllow !== undefined) patch.ipAllow = ipList('ipAllow', input.ipAllow);
  if (input.ipDeny !== undefined) patch.ipDeny = ipList('ipDeny', input.ipDeny);
  return patch;
}

export function mergePresets(current: EdgePresets, patch: Partial<EdgePresets>): EdgePresets {
  const next: EdgePresets = { ...current, ...patch };
  const denied = new Set(next.ipDeny);
  const both = next.ipAllow.filter((entry) => denied.has(entry));
  if (both.length > 0) {
    throw new BadRequestException(`${both.join(', ')} can't be both allowed and blocked`);
  }
  return next;
}
