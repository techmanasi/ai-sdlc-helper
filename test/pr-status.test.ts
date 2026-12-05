import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  PR_STATUS_FILE, clearPrCache, forgetPrStatus, forgetPrStatuses, getPrStatusAsync, getPrStatusCached, keepPrStatusIn, peekPrStatus, prefetchPrStatuses,
} from '../src/pipeline/finalise.js';
import { listCompletedTasksAsync } from '../src/runs/completed.js';
import { runContext } from '../src/runs/index.js';

let dir: string;
let env: NodeJS.ProcessEnv;

/** A gh that logs "+" at its start and "-" at its end, sleeps <sleep> seconds, then prints the JSON in out.json (or fails when fail exists). */
function ghShim(sleep: number): void {
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, 'gh'), `#!/bin/sh
echo + >> "${dir}/gh.log"
sleep ${sleep}
echo - >> "${dir}/gh.log"
[ -f "${dir}/fail" ] && exit 1
cat "${dir}/out.json"
`, { mode: 0o755 });
  env = { ...process.env, PATH: `${bin}:${process.env.PATH}` };
}
const answer = (state: string) => fs.writeFileSync(path.join(dir, 'out.json'), JSON.stringify({ url: 'https://github.com/o/r/pull/7', state, number: 7 }));
const starts = (): number => { try { return fs.readFileSync(path.join(dir, 'gh.log'), 'utf8').split('\n').filter(l => l === '+').length; } catch { return 0; } };
const ends = (): number => { try { return fs.readFileSync(path.join(dir, 'gh.log'), 'utf8').split('\n').filter(l => l === '-').length; } catch { return 0; } };
const maxAtOnce = (): number => {
  let n = 0; let max = 0;
  for (const l of fs.readFileSync(path.join(dir, 'gh.log'), 'utf8').split('\n')) { if (l === '+') max = Math.max(max, ++n); else if (l === '-') n--; }
  return max;
};
const until = async (f: () => boolean, ms = 5000) => { const t0 = Date.now(); while (!f()) { if (Date.now() - t0 > ms) throw new Error('timed out'); await new Promise(r => setTimeout(r, 20)); } };

/** Counts how often the event loop runs while <work> runs: a blocked loop counts almost none. */
async function ticksDuring<T>(work: () => Promise<T>): Promise<{ result: T; ticks: number }> {
  let ticks = 0;
  const timer = setInterval(() => ticks++, 20);
  try { return { result: await work(), ticks }; } finally { clearInterval(timer); }
}

beforeEach(() => { dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pr-status-'))); clearPrCache(); answer('OPEN'); });
afterEach(() => { vi.useRealTimers(); forgetPrStatuses(); });

describe('PR status without blocking', () => {
  test('a cold read answers pending at once, the refresh runs in the background, and the next read has the value and its age', async () => {
    ghShim(2);
    const first = getPrStatusCached(dir, 'branch-a', env);
    expect(ends()).toBe(0); // answered while gh was still running
    expect(first).toMatchObject({ status: null, pending: true, ageMs: null });
    await until(() => getPrStatusCached(dir, 'branch-a', env).status !== null);
    const second = getPrStatusCached(dir, 'branch-a', env);
    expect(second.status).toMatchObject({ state: 'OPEN', number: 7 });
    expect(second.pending).toBe(false);
    expect(second.stale).toBe(false);
    expect(second.ageMs).toBeGreaterThanOrEqual(0);
    expect(starts()).toBe(1);
  });

  test('asking while a refresh runs shares it, and the event loop keeps running', async () => {
    ghShim(0.8);
    const { result, ticks } = await ticksDuring(() => Promise.all([getPrStatusAsync(dir, 'b', env), getPrStatusAsync(dir, 'b', env)]));
    expect(result[0].status?.url).toContain('/pull/7');
    expect(result[1].status?.url).toContain('/pull/7');
    expect(starts()).toBe(1);
    expect(ticks).toBeGreaterThan(15);
  });

  test('an old value is returned at once and refreshed behind it; the refreshed value shows on the next call', async () => {
    ghShim(0.3);
    await getPrStatusAsync(dir, 'c', env);
    answer('MERGED');
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 120_000);
    const old = getPrStatusCached(dir, 'c', env);
    expect(old.status?.state).toBe('OPEN');
    expect(old.stale).toBe(true);
    vi.useRealTimers();
    await until(() => getPrStatusCached(dir, 'c', env).status?.state === 'MERGED');
    expect(starts()).toBe(2);
  });

  test('a gh failure keeps the old value and marks it stale', async () => {
    ghShim(0.1);
    await getPrStatusAsync(dir, 'd', env);
    fs.writeFileSync(path.join(dir, 'fail'), '');
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 120_000);
    getPrStatusCached(dir, 'd', env);
    vi.useRealTimers();
    await until(() => getPrStatusCached(dir, 'd', env).stale);
    const after = getPrStatusCached(dir, 'd', env);
    expect(after.status?.state).toBe('OPEN');
    expect(after.stale).toBe(true);
  });
});

describe('the Completed list', () => {
  function project(n: number) {
    const repo = path.join(dir, 'repo');
    fs.mkdirSync(repo, { recursive: true });
    const run = (...a: string[]) => spawnSync('git', a, { cwd: repo, encoding: 'utf8' });
    run('init', '-q', '-b', 'main');
    const items = Array.from({ length: n }, (_, i) => `t${i}`);
    fs.mkdirSync(path.join(repo, 'Docs/backlog'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'Docs/backlog/index.md'), `# Backlog\n\n${items.map(s => `- [x] \`${s}\` - Feature: ${s}`).join('\n')}\n`);
    for (const s of items) { fs.mkdirSync(path.join(repo, 'Docs/backlog', s)); fs.writeFileSync(path.join(repo, 'Docs/backlog', s, 'brief.md'), `# ${s}\n`); }
    fs.writeFileSync(path.join(repo, 'README.md'), 'x');
    run('add', '-A');
    run('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init');
    return { repo, ctx: runContext(repo, env) };
  }

  test('5 tasks with a slow gh: at most 4 gh calls at once, the event loop keeps running, and the second call answers from the cache', async () => {
    ghShim(0.7);
    answer('MERGED');
    const { ctx } = project(5);
    const { result, ticks } = await ticksDuring(() => listCompletedTasksAsync(ctx));
    expect(result.map(t => t.slug).sort()).toEqual(['t0', 't1', 't2', 't3', 't4']);
    expect(starts()).toBe(5);
    expect(maxAtOnce()).toBe(4);
    expect(ticks).toBeGreaterThan(30);
    const again = await listCompletedTasksAsync(ctx); // every status is cached: no gh call starts, none is waited for
    expect(again).toHaveLength(5);
    expect(starts()).toBe(5);
  }, { retry: 2 }); // under a full-suite load a gh can wait more than its 3 s timeout just to start; the count then falls short
});

describe('forgetting a PR status while a refresh is in flight', () => {
  const statusFile = (): string => path.join(dir, 'runs', PR_STATUS_FILE);
  const link = (n: number) => `https://github.com/o/r/pull/${n}`;
  const readSaved = (): Record<string, { val: { state: string } | null }> => {
    try { return (JSON.parse(fs.readFileSync(statusFile(), 'utf8')) as { entries: Record<string, { val: { state: string } | null }> }).entries; } catch { return {}; }
  };

  /**
   * A gh stand-in that captures its answer as soon as it starts, waits while `hold` (or `hold-graphql`) exists,
   * then prints that earlier answer: like GitHub changing while an in-flight gh call is still returning.
   */
  function gatedGh(): void {
    const bin = path.join(dir, 'bin');
    fs.mkdirSync(bin, { recursive: true });
    fs.writeFileSync(path.join(bin, 'gh'), `#!/usr/bin/env node
const fs = require('fs');
const dir = ${JSON.stringify(dir)};
const a = process.argv.slice(2);
fs.appendFileSync(dir + '/gh.log', '+\\n');
const callNum = fs.readFileSync(dir + '/gh.log', 'utf8').split('\\n').filter(l => l === '+').length;
const isGraphql = a[0] === 'api' && a[1] === 'graphql';
let body = '';
let failed = false;
if (isGraphql) {
  body = fs.readFileSync(dir + '/pages.json', 'utf8');
} else if (a[0] === 'pr' && a[1] === 'view') {
  const views = fs.existsSync(dir + '/views.json') ? JSON.parse(fs.readFileSync(dir + '/views.json', 'utf8')) : null;
  if (views && views[a[2]]) body = JSON.stringify(views[a[2]]);
  else if (fs.existsSync(dir + '/fail')) failed = true;
  else body = fs.readFileSync(dir + '/out.json', 'utf8');
}
const numberedGate = dir + '/hold-' + callNum;
const gate = isGraphql ? dir + '/hold-graphql' : (fs.existsSync(numberedGate) ? numberedGate : dir + '/hold');
const deadline = Date.now() + 2500;
const finish = () => {
  if (failed) {
    fs.appendFileSync(dir + '/gh.log', '-\\n');
    process.exit(1);
  }
  process.stdout.write(body);
  fs.appendFileSync(dir + '/gh.log', '-\\n');
};
const poll = () => {
  if (!fs.existsSync(gate) || Date.now() >= deadline) return finish();
  setTimeout(poll, 15);
};
poll();
`, { mode: 0o755 });
    env = { ...process.env, PATH: `${bin}:${process.env.PATH}` };
  }

  const hold = (name = 'hold') => fs.writeFileSync(path.join(dir, name), '');
  const release = (name = 'hold') => fs.rmSync(path.join(dir, name), { force: true });

  test('a background refresh forgotten while in flight does not write the old status to memory or pr-status.cache, and a later read asks again', async () => {
    gatedGh();
    keepPrStatusIn(dir, statusFile());
    // Another PR already in the cache must stay untouched when we forget only branch-f.
    fs.writeFileSync(path.join(dir, 'views.json'), JSON.stringify({
      other: { url: link(99), state: 'OPEN', number: 99 },
    }));
    await getPrStatusAsync(dir, 'other', env);
    fs.rmSync(path.join(dir, 'views.json'));

    await getPrStatusAsync(dir, 'branch-f', env);
    expect(starts()).toBe(2);
    expect(readSaved()['branch-f']?.val?.state).toBe('OPEN');

    // Make the cached entry stale, then trigger an in-flight background refresh that captures OPEN.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 120_000);
    hold();
    const staleRead = getPrStatusCached(dir, 'branch-f', env);
    expect(staleRead).toMatchObject({ status: { state: 'OPEN' }, stale: true });
    vi.useRealTimers();
    await until(() => starts() === 3);

    // While the refresh is in flight, the PR merges and forgetPrStatus is called.
    answer('MERGED');
    forgetPrStatus(dir, 'branch-f');
    expect(peekPrStatus(dir, 'branch-f')).toBeNull();
    expect(peekPrStatus(dir, link(7))).toBeNull();
    expect(readSaved()['branch-f']).toBeUndefined();
    expect(readSaved()[link(7)]).toBeUndefined();
    expect(readSaved().other?.val?.state).toBe('OPEN');

    // Let the in-flight refresh finish with its old OPEN answer.
    release();
    await until(() => ends() === 3);
    await new Promise(r => setTimeout(r, 100));

    expect(peekPrStatus(dir, 'branch-f')).toBeNull();
    expect(peekPrStatus(dir, link(7))).toBeNull();
    expect(readSaved()['branch-f']).toBeUndefined();
    expect(readSaved()[link(7)]).toBeUndefined();
    expect(readSaved().other?.val?.state).toBe('OPEN');

    // A later cached read must see pending (not OPEN with stale: false) and ask gh again.
    const nextRead = getPrStatusCached(dir, 'branch-f', env);
    expect(nextRead).toMatchObject({ status: null, pending: true, stale: false });
    await until(() => peekPrStatus(dir, 'branch-f') !== null);
    const fresh = getPrStatusCached(dir, 'branch-f', env);
    expect(fresh).toMatchObject({ status: { state: 'MERGED' }, stale: false, pending: false });
    expect(readSaved()['branch-f']?.val?.state).toBe('MERGED');
  });

  test('forgetting by PR URL while a branch refresh is in flight also discards the old status', async () => {
    gatedGh();
    keepPrStatusIn(dir, statusFile());
    hold();
    expect(getPrStatusCached(dir, 'branch-u', env)).toMatchObject({ status: null, pending: true });
    await until(() => starts() === 1);

    answer('MERGED');
    forgetPrStatus(dir, link(7));
    release();
    await until(() => ends() === 1);
    await new Promise(r => setTimeout(r, 100));

    expect(peekPrStatus(dir, 'branch-u')).toBeNull();
    expect(peekPrStatus(dir, link(7))).toBeNull();
    expect(readSaved()['branch-u']).toBeUndefined();
    expect(readSaved()[link(7)]).toBeUndefined();

    const again = await getPrStatusAsync(dir, 'branch-u', env);
    expect(again).toMatchObject({ status: { state: 'MERGED' }, stale: false, pending: false });
    expect(starts()).toBe(2);
  });

  test('a stale in-flight refresh that finishes after a post-forget refresh does not overwrite the new status', async () => {
    gatedGh();
    keepPrStatusIn(dir, statusFile());
    hold('hold-1');
    getPrStatusCached(dir, 'branch-race', env);
    await until(() => starts() === 1);

    answer('MERGED');
    forgetPrStatus(dir, 'branch-race');
    const fresh = await getPrStatusAsync(dir, 'branch-race', env);
    expect(fresh).toMatchObject({ status: { state: 'MERGED' }, stale: false, pending: false });
    expect(ends()).toBe(1); // call 2 finished while call 1 is still held

    release('hold-1');
    await until(() => ends() === 2);
    await new Promise(r => setTimeout(r, 100));

    expect(peekPrStatus(dir, 'branch-race')).toMatchObject({ status: { state: 'MERGED' }, stale: false });
    expect(readSaved()['branch-race']?.val?.state).toBe('MERGED');
  });

  test('a batched prefetch forgotten for one link while in flight does not cache or save the forgotten link', async () => {
    gatedGh();
    keepPrStatusIn(dir, statusFile());
    const makePage = (state: string) => JSON.stringify({
      data: {
        repository: {
          url: 'https://github.com/o/r',
          pullRequests: {
            pageInfo: { hasNextPage: false, endCursor: null },
            nodes: [1, 2, 3].map(n => ({ url: link(n), state, number: n, isDraft: false, headRefOid: `sha${n}`, mergeable: 'MERGEABLE', commits: { nodes: [] } })),
          },
        },
      },
    });
    fs.writeFileSync(path.join(dir, 'pages.json'), makePage('OPEN'));
    fs.writeFileSync(path.join(dir, 'views.json'), JSON.stringify({ [link(2)]: { url: link(2), state: 'MERGED', number: 2 } }));

    hold('hold-graphql');
    const prefetch = prefetchPrStatuses(dir, [link(1), link(2), link(3)], env);
    await until(() => starts() === 1);

    forgetPrStatus(dir, link(2));
    release('hold-graphql');
    const filled = await prefetch;

    expect(filled).toBe(2);
    expect(peekPrStatus(dir, link(1))?.status?.state).toBe('OPEN');
    expect(peekPrStatus(dir, link(3))?.status?.state).toBe('OPEN');
    expect(peekPrStatus(dir, link(2))).toBeNull();
    expect(readSaved()[link(1)]?.val?.state).toBe('OPEN');
    expect(readSaved()[link(3)]?.val?.state).toBe('OPEN');
    expect(readSaved()[link(2)]).toBeUndefined();

    const after = await getPrStatusAsync(dir, link(2), env);
    expect(after).toMatchObject({ status: { state: 'MERGED' }, stale: false, pending: false });
    expect(starts()).toBe(2);
  });

  test('a post-forget refresh running concurrently with a batched prefetch is not overwritten or dropped from inflight', async () => {
    gatedGh();
    keepPrStatusIn(dir, statusFile());
    fs.writeFileSync(path.join(dir, 'pages.json'), JSON.stringify({
      data: {
        repository: {
          url: 'https://github.com/o/r',
          pullRequests: {
            pageInfo: { hasNextPage: false, endCursor: null },
            nodes: [1, 2, 3].map(n => ({ url: link(n), state: 'OPEN', number: n, isDraft: false, headRefOid: `sha${n}`, mergeable: 'MERGEABLE', commits: { nodes: [] } })),
          },
        },
      },
    }));
    fs.writeFileSync(path.join(dir, 'views.json'), JSON.stringify({ [link(2)]: { url: link(2), state: 'MERGED', number: 2 } }));

    hold('hold-graphql');
    const prefetch = prefetchPrStatuses(dir, [link(1), link(2), link(3)], env);
    await until(() => starts() === 1);

    forgetPrStatus(dir, link(2));
    // Start a fresh read for link(2) that finishes MERGED before the prefetch finishes.
    const fresh = await getPrStatusAsync(dir, link(2), env);
    expect(fresh.status?.state).toBe('MERGED');

    release('hold-graphql');
    expect(await prefetch).toBe(2);
    expect(peekPrStatus(dir, link(2))?.status?.state).toBe('MERGED');
    expect(readSaved()[link(2)]?.val?.state).toBe('MERGED');
  });
});
