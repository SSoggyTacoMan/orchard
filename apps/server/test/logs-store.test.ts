import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BadRequestException } from '@nestjs/common';
import {
  LogsService,
  cleanLevels,
  decodeLogCursor,
  encodeLogCursor,
  nextLogCursor
} from '../src/logs/logs.service';
import { rowsToEntries } from '../src/logs/entries';
import { exactTime } from '../src/logs/logsql';
import { parseJsonLines, type LogRow } from '../src/logs/victoria-logs.service';
import { parseRange } from '../src/logs/logs.controller';
import { clusterScope } from '../src/metrics/store-scope';

const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');

test('cursors round-trip a position and reject junk', () => {
  const position = {
    start: Date.parse('2026-10-28T09:00:00Z'),
    time: '2026-10-28T10:00:00.000000100Z',
    skip: 3
  };
  assert.deepEqual(decodeLogCursor(encodeLogCursor(position)), position);
  const hourAgo = Date.parse('2026-10-28T09:00:00Z');
  assert.deepEqual(decodeLogCursor(b64({ s: hourAgo, t: '2026-10-28T10:00:00.1Z', n: 0 })), {
    start: hourAgo,
    time: '2026-10-28T10:00:00.100000000Z',
    skip: 0
  });
  assert.equal(decodeLogCursor(null), null);
  assert.equal(decodeLogCursor(''), null);
  assert.equal(decodeLogCursor('not-a-cursor'), null);
  assert.equal(decodeLogCursor(`${encodeLogCursor(position)}=`), null);
  assert.equal(decodeLogCursor('a'.repeat(300)), null);
  const t = '2026-10-28T10:00:00Z';
  const start = Date.parse(t) - 1000;
  for (const bad of [
    { end: 'x' },
    { end: 1, s: 1 },
    [start, t, 0],
    { s: start, t, n: -1 },
    { s: start, t, n: 1.5 },
    { s: start, t, n: 100_001 },
    { s: start, t, n: '1' },
    { s: String(start), t, n: 0 },
    { s: -1, t, n: 0 },
    { s: start, t: `${t} | delete`, n: 0 },
    { s: start, t: '2026-10-28T10:00:00"', n: 0 },
    { s: start, t: Date.parse(t), n: 0 },
    { s: start, t, n: 0, extra: true },
    { s: Date.parse(t) + 1, t, n: 0 },
    { s: Date.parse(t) - 32 * 24 * 3600 * 1000, t, n: 0 },
    { s: start, t },
    null,
    'x'
  ]) {
    assert.equal(decodeLogCursor(b64(bad)), null, JSON.stringify(bad));
  }
});

test('legacy end cursors still decode', () => {
  assert.deepEqual(decodeLogCursor(b64({ end: 1730000000122 })), { end: 1730000000122 });
});

function fakeStore(rows: LogRow[]) {
  const queries: string[] = [];
  const key = (r: LogRow) => [exactTime(r._time)!, r._stream_id ?? '', r._msg ?? ''];
  const sorted = [...rows].sort((a, b) => {
    const [x, y] = [key(a), key(b)];
    for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i] ? 1 : -1;
    return 0;
  });
  return {
    queries,
    async query(logsql: string) {
      queries.push(logsql);
      const range = /_time:\[([^,]+), ([^\]]+)\]/.exec(logsql)!;
      const from = exactTime(new Date(range[1]).toISOString())!;
      const to = exactTime(new Date(range[2]).toISOString())!;
      const upTo = /_time:<=(\S+)/.exec(logsql)?.[1];
      const offset = Number(/ offset (\d+)/.exec(logsql)?.[1] ?? 0);
      const limit = Number(/ limit (\d+)$/.exec(logsql)![1]);
      return sorted
        .filter((r) => {
          const t = exactTime(r._time)!;
          return t >= from && t <= to && (!upTo || t <= upTo);
        })
        .slice(offset, offset + limit);
    }
  };
}

function service(store: ReturnType<typeof fakeStore>) {
  const prisma = {
    deployment: { findUnique: async () => ({ name: 'api', namespace: 'ns' }) }
  };
  const observability = {
    getStructuredLogs: async () => {
      throw new Error('live read not expected');
    }
  };
  const scopes = { forNamespace: async () => clusterScope('home') };
  return new LogsService(
    prisma as any,
    { in: () => store } as any,
    observability as any,
    scopes as any
  );
}

const WINDOW = {
  start: Date.parse('2026-10-28T09:00:00Z'),
  end: Date.parse('2026-10-28T11:00:00Z')
};

test('the next cursor counts every row already returned at the boundary time', () => {
  const page = [
    { _time: '2026-10-28T10:00:01Z' },
    { _time: '2026-10-28T10:00:00.5Z' },
    { _time: '2026-10-28T10:00:00.500000000Z' }
  ];
  const first = decodeLogCursor(nextLogCursor(page, WINDOW.start)!);
  assert.deepEqual(first, { start: WINDOW.start, time: '2026-10-28T10:00:00.500000000Z', skip: 2 });
  const again = decodeLogCursor(
    nextLogCursor([{ _time: '2026-10-28T10:00:00.5Z' }], WINDOW.start, first as any)!
  );
  assert.equal((again as any).skip, 3);
  const moved = decodeLogCursor(
    nextLogCursor([{ _time: '2026-10-28T10:00:00.4Z' }], WINDOW.start, first as any)!
  );
  assert.equal((moved as any).skip, 1);
  assert.equal(nextLogCursor([{ _time: 'garbage' }], WINDOW.start), null);
  assert.equal(nextLogCursor([], WINDOW.start), null);
});

test('paging through a burst of lines sharing one timestamp returns every line once', async () => {
  const rows: LogRow[] = [];
  const at = (s: string, i: number, stream: string) =>
    rows.push({
      _time: s,
      _stream_id: stream,
      _msg: `line ${String(i).padStart(4, '0')}`,
      pod: stream
    });
  let i = 0;
  for (let n = 0; n < 50; n++) at(`2026-10-28T10:00:01.${String(n).padStart(3, '0')}Z`, i++, 'a');
  for (let n = 0; n < 1100; n++) at('2026-10-28T10:00:00.5Z', i++, n % 2 ? 'a' : 'b');
  for (let n = 0; n < 7; n++) at('2026-10-28T10:00:00.500000001Z', i++, 'b');
  for (let n = 0; n < 60; n++) at(`2026-10-28T09:59:59.${String(n).padStart(3, '0')}Z`, i++, 'b');
  const store = fakeStore(rows);
  const logs = service(store);
  const seen: string[] = [];
  let cursor: string | null = null;
  let pages = 0;
  do {
    const page = await logs.search('d', { ...WINDOW, limit: 300, cursor });
    assert.equal(page.source, 'store');
    seen.push(...page.entries.map((e) => e.message!));
    cursor = page.cursor;
    assert.equal(page.truncated, cursor !== null);
    pages++;
  } while (cursor && pages < 20);
  assert.equal(pages, Math.ceil(rows.length / 300));
  assert.equal(seen.length, rows.length);
  assert.deepEqual([...new Set(seen)].sort(), rows.map((r) => r._msg).sort());
  assert.ok(store.queries.slice(1).every((q) => / offset \d+ limit 301$/.test(q)));
});

test('a cursor keeps its own window whatever start and end come with it', async () => {
  const rows: LogRow[] = Array.from({ length: 5 }, (_, n) => ({
    _time: `2026-10-28T09:10:0${n}Z`,
    _msg: `old ${n}`,
    pod: 'a'
  }));
  const logs = service(fakeStore(rows));
  const first = await logs.search('d', { ...WINDOW, limit: 2 });
  const later = {
    start: Date.parse('2026-10-28T10:30:00Z'),
    end: Date.parse('2026-10-28T10:31:00Z')
  };
  const second = await logs.search('d', { ...later, limit: 2, cursor: first.cursor });
  assert.deepEqual(
    second.entries.map((e) => e.message),
    ['old 2', 'old 1']
  );
});

test('a legacy end cursor pages as it used to', async () => {
  const rows: LogRow[] = Array.from({ length: 3 }, (_, n) => ({
    _time: `2026-10-28T10:00:0${n}Z`,
    _msg: `m ${n}`,
    pod: 'a'
  }));
  const store = fakeStore(rows);
  const legacy = b64({ end: Date.parse('2026-10-28T10:00:01Z') });
  const page = await service(store).search('d', { ...WINDOW, cursor: legacy });
  assert.deepEqual(
    page.entries.map((e) => e.message),
    ['m 1', 'm 0']
  );
  assert.ok(!store.queries[0].includes('_time:<='));
});

test('a tampered cursor is refused before the store is asked', async () => {
  const store = fakeStore([]);
  const logs = service(store);
  for (const cursor of [
    'junk',
    b64({ s: WINDOW.start, t: '2026-10-28T10:00:00Z | delete', n: 0 }),
    b64({ s: WINDOW.start, t: '2026-10-28T10:00:00Z', n: 1e9 })
  ]) {
    await assert.rejects(logs.search('d', { ...WINDOW, cursor }), BadRequestException);
  }
  assert.equal(store.queries.length, 0);
});

test('a stored row lends its level to the entry built from it, not to one with the same time', () => {
  const entries = rowsToEntries([
    {
      _time: '2026-12-08T10:00:01Z',
      _msg: '{"time":"2026-12-08T09:00:00Z","msg":"disk full"}',
      pod: 'a',
      level: 'error'
    },
    {
      _time: '2026-12-08T09:00:00Z',
      _msg: '{"msg":"tick"}',
      pod: 'a',
      level: 'info'
    }
  ]);
  const by = Object.fromEntries(entries.map((e) => [e.message, e.level]));
  assert.deepEqual(by, { 'disk full': 'ERROR', tick: 'INFO' });
});

test('stored rows sort by real time even when the store trims trailing zeros', () => {
  const entries = rowsToEntries([
    { _time: '2026-12-08T10:00:00.5Z', _msg: 'later', pod: 'a' },
    { _time: '2026-12-08T10:00:00Z', _msg: 'earlier', pod: 'a' }
  ]);
  assert.deepEqual(
    entries.map((e) => e.message),
    ['later', 'earlier']
  );
});

test('levels are lower-cased and unknown ones dropped', () => {
  assert.deepEqual(cleanLevels(['ERROR', ' warn ', 'bogus', 'info']), ['error', 'warn', 'info']);
  assert.deepEqual(cleanLevels(undefined), []);
});

test('jsonl parsing skips broken lines', () => {
  assert.deepEqual(parseJsonLines('{"a":"1"}\nnot json\n\n{"b":"2"}\n'), [{ a: '1' }, { b: '2' }]);
});

test('stored rows fold stack traces per pod and come back newest first', () => {
  const rows = [
    { _time: '2026-10-28T10:00:00.000000000Z', _msg: 'Error: boom', pod: 'api-1', level: 'error' },
    {
      _time: '2026-10-28T10:00:00.000000100Z',
      _msg: '    at handler (/app/index.js:4:9)',
      pod: 'api-1'
    },
    {
      _time: '2026-10-28T10:00:05.000000000Z',
      _msg: 'listening on 3000',
      pod: 'api-2',
      level: 'info'
    }
  ];
  const entries = rowsToEntries(rows);
  assert.equal(entries.length, 2);
  assert.equal(entries[0].metadata?.pod, 'api-2');
  assert.equal(entries[1].metadata?.pod, 'api-1');
  assert.equal(entries[1].lines.length, 2);
  assert.match(entries[1].raw, /at handler/);
});

test('ranges default to the last hour and are bounded', () => {
  const { start, end } = parseRange(undefined, '7200000');
  assert.equal(end - start, 3600000);
  assert.throws(() => parseRange('10', '5'));
  assert.throws(() => parseRange('1', String(40 * 24 * 3600 * 1000)));
});
