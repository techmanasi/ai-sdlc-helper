import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { startServer, type RunningServer } from '../server/index.js';
import { defaultRegistry } from 'ai-sdlc-helper';
import { AgyHarness, ClaudeHarness, CodexHarness, OpencodeHarness, writeRegistry } from 'ai-sdlc-helper';

const GIT_ENV = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
const git = (cwd: string, ...args: string[]) => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...GIT_ENV } });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
};

// The stand-in pipeline. ask-*: writes two questions and pauses, then finishes once they are answered. perm-*: pauses on
// a refused command at Plan, then finishes when started again from Plan. Every run appends its arguments and MODEL_PLAN.
const STUB = `#!/bin/sh
slug="$1"; shift
echo "$slug $* model=\${MODEL_PLAN:-}" >> "$RAN_FILE"
d="Docs/backlog/$slug"; mkdir -p "$d/logs"
case "$slug" in
  ask-*)
    if [ -f "$d/questions.md" ] && [ "$(grep -c '^\\*\\*Answer:\\*\\* .' "$d/questions.md")" = 2 ]; then
      rm "$d/questions.md"; printf '{"state":"done","stage":"Commit"}' > "$d/logs/status.json"; exit 0
    fi
    printf '### Q1: One\\nFirst?\\n**Suggested:** yes\\n**Answer:**\\n\\n### Q2: Two\\nSecond?\\n**Suggested:** no\\n**Answer:**\\n' > "$d/questions.md"
    printf '{"state":"paused","stage":"Spec"}' > "$d/logs/status.json"; exit 2 ;;
  perm-*)
    if [ "$1" = "--from" ] && [ "$2" = "plan" ]; then exit 0; fi
    printf '{"pending":[{"stage":"plan","tool":"Bash","detail":"psql -c 1","rule":"Bash(psql:*)","protected":false}],"allow":[],"bypass":[],"denied":[]}' > "$d/logs/permissions.json"
    printf '{"state":"paused","stage":"Plan"}' > "$d/logs/status.json"; exit 2 ;;
esac
exit 0
`;

let base: string;
let repo: string;
let env: NodeJS.ProcessEnv;
let server: RunningServer;

beforeEach(async () => {
  base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'web-')));
  repo = path.join(base, 'shop');
  const w = (rel: string, text: string) => { fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true }); fs.writeFileSync(path.join(repo, rel), text); };
  w('sdlc.config.json', JSON.stringify({ suites: [{ name: 'app', dir: '.', runner: 'node-test', testCmd: 'npm test', testGlobs: ['test/**/*.test.js'] }], agent: { codeSearch: 'none' } }));
  w('Docs/backlog/index.md', '# Backlog\n\n- [ ] `ask-one` - Feature: Ask first\n- [ ] `perm-one` - Feature: Needs a command\n');
  w('Docs/backlog/ask-one/brief.md', '# ask-one\n');
  w('Docs/backlog/perm-one/brief.md', '# perm-one\n');
  w('.gitignore', 'Docs/backlog/*/logs/\n');
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'init');
  fs.writeFileSync(path.join(base, 'stub.sh'), STUB, { mode: 0o755 });
  env = {
    ...process.env, ...GIT_ENV,
    AI_SDLC_HELPER_CONFIG_DIR: path.join(base, 'config'),
    AI_SDLC_HELPER_PIPELINE_CMD: path.join(base, 'stub.sh'),
    SDLC_WT_BASE: path.join(base, 'wts'),
    RAN_FILE: path.join(base, 'ran.txt'),
    // The built-in agy model list: an agy installed on this machine reports its own models.
    AGY: '/definitely-not-an-agy-binary',
  };
  fs.mkdirSync(path.join(base, 'ui'));
  fs.writeFileSync(path.join(base, 'ui', 'index.html'), '<!doctype html><title>app</title>');
  server = await startServer({ port: 0, env, cwd: repo, uiDir: path.join(base, 'ui'), pollMs: 100, cli: ['/bin/sh', '-c', 'echo "$@"; exit 3', 'sh'] });
});

afterEach(async () => { await server.close(); });

interface Reply { status: number; headers: http.IncomingHttpHeaders; body: string; json: any }

/** One request to the server, with the token unless `token: false`. */
function request(method: string, p: string, o: { body?: unknown; headers?: Record<string, string>; token?: boolean } = {}): Promise<Reply> {
  return new Promise((res, rej) => {
    const headers: Record<string, string> = { ...(o.token === false ? {} : { 'x-sdlc-token': server.token }), ...o.headers };
    const data = o.body === undefined ? undefined : JSON.stringify(o.body);
    if (data && !headers['content-type']) headers['content-type'] = 'application/json';
    const req = http.request({ host: '127.0.0.1', port: server.port, method, path: p, headers }, r => {
      let body = '';
      r.on('data', d => { body += d; });
      r.on('end', () => { let json: any = null; try { json = JSON.parse(body); } catch { /* not JSON */ } res({ status: r.statusCode!, headers: r.headers, body, json }); });
    });
    req.on('error', rej);
    req.end(data);
  });
}
const get = (p: string) => request('GET', p);
const post = (p: string, body: unknown = {}) => request('POST', p, { body });

async function until<T>(read: () => Promise<T>, ok: (v: T) => boolean, ms = 20000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await read();
    if (ok(v)) return v;
    if (Date.now() > end) throw new Error(`timed out; last: ${JSON.stringify(v)}`);
    await new Promise(r => setTimeout(r, 100));
  }
}
const run = (slug: string) => get(`/api/projects/shop/runs/${slug}`).then(r => r.json);

describe('who may talk to the server', () => {
  test('without the token every request is refused, the API and the app alike', async () => {
    expect((await request('GET', '/api/session', { token: false })).status).toBe(401);
    expect((await request('GET', '/', { token: false })).status).toBe(401);
  });

  test('the opening URL turns the token into a cookie, which then signs requests in', async () => {
    const nearly = `${server.token.slice(0, -1)}${server.token.endsWith('A') ? 'B' : 'A'}`;
    for (const t of ['nope', '', nearly, server.token.slice(0, -1), `${server.token}x`]) {
      expect((await request('GET', `/?t=${t}`, { token: false })).status).toBe(401);
    }
    const open = await request('GET', `/?t=${server.token}`, { token: false });
    expect(open.status).toBe(302);
    const cookie = String(open.headers['set-cookie']).split(';')[0];
    expect(String(open.headers['set-cookie'])).toMatch(/HttpOnly; SameSite=Strict/);
    expect((await request('GET', '/api/session', { token: false, headers: { cookie } })).status).toBe(200);
  });

  test('a request naming another host is refused (DNS rebinding)', async () => {
    expect((await request('GET', '/api/session', { headers: { host: `evil.example:${server.port}` } })).status).toBe(421);
  });

  test('a change sent from another site, or not as JSON, is refused', async () => {
    expect((await request('POST', '/api/projects/shop/runs/ask-one/stop', { body: {}, headers: { origin: 'https://evil.example' } })).status).toBe(403);
    expect((await request('POST', '/api/projects/shop/runs/ask-one/stop', { body: {}, headers: { 'content-type': 'text/plain' } })).status).toBe(415);
    expect((await request('POST', '/api/projects/shop/runs/ask-one/stop', { body: {}, headers: { origin: `http://127.0.0.1:${server.port}` } })).status).toBe(200);
  });
});

describe('projects and the backlog', () => {
  test('the folder ui started in is offered unregistered, and adding it registers it', async () => {
    expect((await get('/api/projects')).json.projects).toEqual([{ name: 'shop', path: repo, registered: false }]);
    const added = await post('/api/projects', { path: repo });
    expect(added.json.ok).toBe(true);
    expect(added.json.projects).toEqual([{ name: 'shop', path: repo, registered: true }]);
    expect((await get('/api/projects/nope/board')).status).toBe(404);
  });

  test('doctor and settings report on the project', async () => {
    const checks = (await get('/api/projects/shop/doctor')).json.checks;
    expect(checks.map((c: any) => c.name)).toContain('git');
    const settings = (await get('/api/projects/shop/settings')).json;
    expect(settings.config.suites[0].name).toBe('app');
    expect(settings.raw).toContain('"suites"');
  });

  test('a new item lands in the backlog and on the board; a bad one is refused', async () => {
    const ok = await post('/api/projects/shop/backlog', { slug: 'add-csv', type: 'feature', title: 'Export CSV', brief: '# add-csv\n' });
    expect(ok.json.ok).toBe(true);
    const board = (await get('/api/projects/shop/board')).json;
    expect(board.items.map((i: any) => i.slug)).toEqual(['ask-one', 'perm-one', 'add-csv']);
    expect((await get('/api/projects/shop/backlog/add-csv')).json.brief).toBe('# add-csv\n');
    const bad = await post('/api/projects/shop/backlog', { slug: 'Add CSV', type: 'feature', title: 'x', brief: 'x' });
    expect(bad.status).toBe(400);
    expect(bad.json.error).toMatch(/slug/);
  });

  test('start: false adds a backlog item without starting a run; per-stage picks travel as env', async () => {
    const later = await post('/api/projects/shop/backlog', {
      slug: 'later-one', type: 'feature', title: 'Later', brief: '# later-one\n', start: false,
    });
    expect(later.json).toEqual(expect.objectContaining({ ok: true, started: null }));
    expect(fs.existsSync(path.join(repo, 'Docs/backlog/later-one/brief.md'))).toBe(true);
    expect((await get('/api/projects/shop/board')).json.items.map((i: any) => i.slug)).toContain('later-one');
    expect((await run('later-one')).state).toBe('not started');
    expect(fs.existsSync(env.RAN_FILE!)).toBe(false); // the stand-in pipeline was never invoked

    const picked = await post('/api/projects/shop/backlog', {
      slug: 'picked-one', type: 'feature', title: 'Picked', brief: '# picked-one\n', start: false,
      env: { AGENT_SPEC: 'agy', MODEL_SPEC: 'flash' },
    });
    expect(picked.status).toBe(200);
    expect(picked.json.started).toBe(null);
    const badEnv = await post('/api/projects/shop/backlog', {
      slug: 'bad-env', type: 'feature', title: 'Bad', brief: '# bad-env\n', env: { 'not a name': 'x' },
    });
    expect(badEnv.status).toBe(400);
    expect(badEnv.json.error).toMatch(/variable name/);
  });
});

describe('running a pipeline from the browser', () => {
  test('a run paused on questions is answered and resumed until done', async () => {
    const started = await post('/api/projects/shop/runs/ask-one/start');
    expect(started.json).toEqual(expect.objectContaining({ ok: true, code: 0 }));
    const paused = await until(() => run('ask-one'), v => v.state === 'paused');
    expect(paused.questions.map((q: any) => q.title)).toEqual(['One', 'Two']);
    expect((await get('/api/projects/shop/runs/ask-one/file?path=questions.md')).json.text).toContain('### Q1: One');
    expect((await get('/api/projects/shop/runs/ask-one/file?path=../../../sdlc.config.json')).status).toBe(400);

    const half = await post('/api/projects/shop/runs/ask-one/answers', { answers: { 1: 'yes' } });
    expect(half.json).toEqual(expect.objectContaining({ total: 2, answered: 1, resumed: null }));
    const all = await post('/api/projects/shop/runs/ask-one/answers', { answers: { 2: 'accept' } });
    expect(all.json.resumed).toEqual(expect.objectContaining({ ok: true }));
    expect((await until(() => run('ask-one'), v => v.state === 'done')).questions).toEqual([]);
  });

  test('refused actions are decided and the run resumes at the refused stage', async () => {
    await post('/api/projects/shop/runs/perm-one/start', { env: { MODEL_PLAN: 'haiku' } });
    const paused = await until(() => run('perm-one'), v => v.state === 'paused');
    expect(paused.permissions).toEqual([expect.objectContaining({ tool: 'Bash', rule: 'Bash(psql:*)' })]);
    const decided = await post('/api/projects/shop/runs/perm-one/permissions', { which: 'all', choice: 'always' });
    expect(decided.json).toEqual(expect.objectContaining({ pending: 0, resumed: expect.objectContaining({ ok: true }) }));
    await until(() => run('perm-one'), v => v.state === 'done');
    expect(fs.readFileSync(path.join(base, 'ran.txt'), 'utf8').trim().split('\n')).toEqual(['perm-one  model=haiku', 'perm-one --from plan model=haiku']);
    expect(JSON.parse(fs.readFileSync(path.join(repo, '.claude/sdlc-permissions.json'), 'utf8')).allow).toEqual(['Bash(psql:*)']);
    expect((await post('/api/projects/shop/runs/perm-one/permissions', { which: 'all', choice: 'allow' })).status).toBe(404);
  });

  test('a note on start is written as the user part of the run\'s handoff, for the chosen stage; too long a note is refused', async () => {
    const long = await post('/api/projects/shop/runs/ask-one/start', { from: 'plan', note: 'x'.repeat(4001) });
    expect(long.status).toBe(400);
    expect(long.json.error).toMatch(/4000/);
    expect((await post('/api/projects/shop/runs/ask-one/start', { from: 'plan', note: 5 })).status).toBe(400);
    expect((await run('ask-one')).handoff).toBeNull();

    const started = await post('/api/projects/shop/runs/ask-one/start', { from: 'plan', note: `  ${'y'.repeat(4000)}  ` });
    expect(started.json).toEqual(expect.objectContaining({ ok: true }));
    const v = await run('ask-one');
    expect(v.handoff).toEqual({ to: 'plan', user: { note: 'y'.repeat(4000), at: expect.any(String) } });
  });

  test('an empty note leaves the handoff alone', async () => {
    await post('/api/projects/shop/runs/ask-one/start', { from: 'plan', note: '   ' });
    expect((await run('ask-one')).handoff).toBeNull();
  });

  test('bad input is refused before anything runs', async () => {
    expect((await post('/api/projects/shop/runs/BAD/start')).status).toBe(400);
    expect((await post('/api/projects/shop/runs/ask-one/start', { env: { 'NOT A NAME': 'x' } })).status).toBe(400);
    expect((await post('/api/projects/shop/runs/ask-one/start', { from: '../x' })).status).toBe(400);
    expect(fs.existsSync(path.join(base, 'ran.txt'))).toBe(false);
  });

  test('discard removes the run and its worktree', async () => {
    await post('/api/projects/shop/runs/ask-one/start');
    await until(() => run('ask-one'), v => v.state === 'paused');
    const d = await post('/api/projects/shop/runs/ask-one/discard');
    expect(d.json.ok).toBe(true);
    expect((await run('ask-one')).state).toBe('not started');
    expect(fs.existsSync(path.join(base, 'wts', 'ask-one'))).toBe(false);
  });

  test('runs options endpoint saves PR creation setting and refuses if Finalise already started', async () => {
    await post('/api/projects/shop/runs/ask-one/start');
    await until(() => run('ask-one'), v => v.state === 'paused');
    const optRes = await post('/api/projects/shop/runs/ask-one/options', { createPr: true });
    expect(optRes.status).toBe(200);
    expect(optRes.json.createPr).toBe(true);

    const v = await run('ask-one');
    expect(v.createPr).toBe(true);
  });

  test('completed tasks and archiving endpoints', async () => {
    // Mark ask-one completed in index.md
    const indexPath = path.join(repo, 'Docs/backlog/index.md');
    fs.writeFileSync(indexPath, '# Backlog\n\n- [x] `ask-one` - Feature: Completed ask\n- [ ] `perm-one` - Feature: Other\n');

    const completed = await get('/api/projects/shop/completed');
    expect(completed.status).toBe(200);
    expect(completed.json.completed.some((c: any) => c.slug === 'ask-one')).toBe(true);

    const detail = await get('/api/projects/shop/completed/ask-one');
    expect(detail.status).toBe(200);
    expect(detail.json.slug).toBe('ask-one');
    expect(detail.json.archived).toBe(false);

    // Archive ask-one
    const arc = await post('/api/projects/shop/archive/ask-one');
    expect(arc.status).toBe(200);
    expect(arc.json.ok).toBe(true);

    const afterArc = await get('/api/projects/shop/completed/ask-one');
    expect(afterArc.json.archived).toBe(true);
  });
});

test('the auto-accept choice is saved with the run, before its first start and after, and the run page reads it back', async () => {
  const url = '/api/projects/shop/runs/ask-one';
  expect((await get(url)).json.autoAccept).toBeUndefined();
  expect((await post(`${url}/options`, { autoAccept: false })).json).toMatchObject({ ok: true, autoAccept: false });
  expect((await get(url)).json.autoAccept).toBe(false);
  expect((await post(`${url}/options`, { autoAccept: true })).status).toBe(200);
  expect((await get(url)).json.autoAccept).toBe(true);
});

test('a refused options request saves nothing', async () => {
  const url = '/api/projects/shop/runs/ask-one';
  fs.mkdirSync(path.join(repo, 'Docs/backlog/ask-one/logs'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'Docs/backlog/ask-one/logs/status.json'), JSON.stringify({ state: 'running', stage: 'Finalise' }));
  expect((await post(`${url}/options`, { autoAccept: true, createPr: true })).status).toBe(400);
  expect((await post(`${url}/options`, { autoAccept: 'yes' })).status).toBe(400);
  expect((await get(url)).json.autoAccept).toBeUndefined();
  expect((await post(`${url}/options`, { autoAccept: true })).status).toBe(200);
});

test('a start that arrives while the choice is being saved waits for the save', async () => {
  const url = '/api/projects/shop/runs/ask-one';
  const body = JSON.stringify({ autoAccept: false });
  // The save's request is here but its body is not complete yet.
  const save = http.request({ host: '127.0.0.1', port: server.port, method: 'POST', path: `${url}/options`, headers: { 'x-sdlc-token': server.token, 'content-type': 'application/json', 'content-length': body.length } });
  const saved = new Promise<number>((res, rej) => { save.on('response', r => { r.resume(); res(r.statusCode!); }); save.on('error', rej); });
  save.write(body.slice(0, 5));
  await new Promise(r => setTimeout(r, 200));
  let started = false;
  const start = post(`${url}/start`, {}).then(r => { started = true; return r; });
  await new Promise(r => setTimeout(r, 600));
  expect(started).toBe(false);
  save.end(body.slice(5));
  expect(await saved).toBe(200);
  expect((await start).status).toBe(200);
});

test('a PR sync shows its progress in its own project only, also when another has a run of the same name', async () => {
  const other = path.join(base, 'other');
  fs.cpSync(repo, other, { recursive: true });
  writeRegistry([{ name: 'shop', path: repo, addedAt: 'x' }, { name: 'other', path: other, addedAt: 'x' }], env);
  const bin = path.join(base, 'slow-gh');
  fs.mkdirSync(bin);
  // gh answers only when told to, so the sync is still in flight however slow or fast the machine is.
  const release = path.join(base, 'gh-release');
  fs.writeFileSync(path.join(bin, 'gh'), '#!/bin/sh\necho "$@" >> "$GH_RELEASE.asked"\nn=0\nwhile [ ! -f "$GH_RELEASE" ] && [ $n -lt 100 ]; do sleep 0.1; n=$((n+1)); done\nexit 1\n', { mode: 0o755 });
  // The server copies its environment when it starts, so it is started again with this gh on its PATH.
  await server.close();
  env = { ...env, PATH: `${bin}:${env.PATH}`, GH_RELEASE: release };
  server = await startServer({ port: 0, env, cwd: repo, uiDir: path.join(base, 'ui'), pollMs: 100, cli: ['/bin/sh', '-c', 'echo "$@"; exit 3', 'sh'] });
  const progress = (project: string) => get(`/api/projects/${project}/runs/ask-one/pr-sync-progress`).then(r => r.json.label as string);
  let ended: Reply | undefined;
  const sync = post('/api/projects/shop/runs/ask-one/pr-sync').then(r => (ended = r));
  try {
    const seen = await until(async () => ({ label: await progress('shop'), ended: ended?.body }), s => s.label !== '' || s.ended !== undefined);
    // A sync that ended without ever showing its progress says what it answered.
    expect(seen.ended).toBeUndefined();
    expect(await progress('other')).toBe('');
    // It is this stand-in that was asked, not the machine's own gh.
    await until(async () => fs.existsSync(`${release}.asked`), asked => asked);
  } finally {
    fs.writeFileSync(release, '');
    await sync;
  }
  expect(await progress('shop')).toBe('');
});

test('the board streams as Server-Sent Events', async () => {
  const first = await new Promise<string>((res, rej) => {
    const req = http.get({ host: '127.0.0.1', port: server.port, path: '/api/events?project=shop', headers: { 'x-sdlc-token': server.token } }, r => {
      let text = '';
      r.on('data', d => { text += d; if (text.includes('\n\n')) { req.destroy(); res(text); } });
    });
    req.on('error', rej);
  });
  expect(first).toMatch(/^event: board\ndata: \{/);
  expect(JSON.parse(first.split('data: ')[1]).items.map((i: any) => i.slug)).toEqual(['ask-one', 'perm-one']);
});

test('the command palette runs a command line of the tool in the project', async () => {
  const r = await post('/api/projects/shop/command', { args: ['status', '--json'] });
  expect(r.json).toEqual(expect.objectContaining({ code: 3, stdout: 'status --json\n', timedOut: false }));
  expect((await post('/api/projects/shop/command', { args: 'status' })).status).toBe(400);
});

test('the built app is served, with index.html for the app routes and nothing outside its folder', async () => {
  expect((await get('/')).body).toContain('<title>app</title>');
  expect((await get('/run/ask-one')).body).toContain('<title>app</title>');
  expect((await get('/..%2f..%2fshop%2fsdlc.config.json')).status).toBe(404);
});

describe('editing a project\'s setup', () => {
  const settingsUrl = '/api/projects/shop/settings';

  test('reports a valid environment quiet time in rounded seconds and ignores invalid values', async () => {
    await post('/api/projects', { path: repo });
    for (const [value, expected] of [[undefined, null], ['5000', 5], ['1500', 2], ['500', null], ['abc', null], ['Infinity', null]] as const) {
      if (value === undefined) delete env.SDLC_BOARD_SILENCE_MS;
      else env.SDLC_BOARD_SILENCE_MS = value;
      expect((await get(settingsUrl)).json.boardSilenceEnvSeconds).toBe(expected);
    }
  });

  test('quiet time override is saved, validated and removed through the API', async () => {
    await post('/api/projects', { path: repo });
    const url = '/api/projects/shop/overrides';
    const saved = await post(url, { patch: { boardSilenceSeconds: 7 } });
    expect(saved.status).toBe(200);
    expect(saved.json).toEqual({ ok: true });
    expect((await get(settingsUrl)).json.overrides.boardSilenceSeconds).toBe(7);
    for (const value of [0, -5, 1.5, '5', {}]) {
      const bad = await post(url, { patch: { boardSilenceSeconds: value } });
      expect(bad.status).toBe(400);
      expect(bad.json.errors).toEqual(['boardSilenceSeconds: must be a whole number of seconds, 1 or more']);
      expect((await get(settingsUrl)).json.overrides.boardSilenceSeconds).toBe(7);
    }
    expect((await post(url, { patch: { boardSilenceSeconds: null } })).status).toBe(200);
    expect((await get(settingsUrl)).json.overrides).not.toHaveProperty('boardSilenceSeconds');
  });

  test('settings?refresh=1 drops every harness model list before listing; a plain read does not', async () => {
    const dropped: string[] = [];
    const spies = [ClaudeHarness, AgyHarness, CodexHarness, OpencodeHarness].map(H => {
      const original = H.prototype.invalidateModels;
      H.prototype.invalidateModels = function (this: { id: string }) { dropped.push(this.id); return original.call(this as never); };
      return () => { H.prototype.invalidateModels = original; };
    });
    try {
      await post('/api/projects', { path: repo });
      expect((await get(settingsUrl)).status).toBe(200);
      expect(dropped).toEqual([]);
      const fresh = await get(`${settingsUrl}?refresh=1`);
      expect(fresh.status).toBe(200);
      expect(dropped.sort()).toEqual(['agy', 'claude', 'codex', 'opencode']);
      expect(Object.keys(fresh.json.models)).toEqual(['claude', 'agy', 'codex', 'opencode']);
    } finally { spies.forEach(restore => restore()); }
  });

  test('the settings reply carries what the form needs: hash, harnesses, stages, overrides and the active runs', async () => {
    await post('/api/projects', { path: repo });
    const s = (await get(settingsUrl)).json;
    expect(s).toMatchObject({ harnesses: ['claude', 'agy', 'codex', 'opencode'], overrides: {}, registered: true, activeRuns: [] });
    expect(s.stages).toEqual(['spec', 'plan', 'red-tests', 'implement', 'test-repair', 'test-audit', 'review', 'review-2', 'review-3', 'review-4', 'review-5', 'review-summary', 'resolve-conflicts',
      'resolve-review-1', 'resolve-review-2', 'resolve-review-3', 'resolve-review-4', 'resolve-review-5', 'resolve-judge']);
    expect(s.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(s.efforts).toEqual(['low', 'medium', 'high', 'xhigh', 'max']);
    expect(s.stageDefaults.review).toEqual({ model: 'opus', effort: 'medium' });
    expect(Object.keys(s.models)).toEqual(['claude', 'agy', 'codex', 'opencode']);
    // Only OpenCode runs one model through several providers: only its picker gets a provider filter.
    expect(s.multipleProviderHarnesses).toEqual(['opencode']);
    expect(s.models.claude.map((m: any) => m.id)).toEqual(['opus', 'sonnet', 'haiku', 'fable']);
    expect(s.models.claude.find((m: any) => m.id === 'haiku').supportsEffort).toBe(true);
    expect(s.models.agy.map((m: any) => m.id)).toEqual(['gemini-3.8-flash-high', 'gemini-3.8-flash-medium', 'gemini-3.8-pro', 'gpt-oss-120b-medium']);
    expect(Array.isArray(s.models.opencode)).toBe(true);
    expect(s.models.codex.length).toBeGreaterThan(0);
    expect(s.models.codex.some((m: any) => m.supportsEffort)).toBe(true);
  });

  test('switching the default agent and giving a stage another one changes only those keys, and the next read shows them', async () => {
    const before = JSON.parse(fs.readFileSync(path.join(repo, 'sdlc.config.json'), 'utf8'));
    const hash = (await get(settingsUrl)).json.hash;
    // A save checks the models against each agent's own list: these stand in for whatever CLIs this machine has.
    const lists = (['codex', 'agy'] as const).map(id => vi.spyOn(defaultRegistry.get(id)!, 'listModels')
      .mockResolvedValue([{ id: id === 'codex' ? 'o3-mini' : 'gemini-3.8-pro', name: 'm', harness: id }]));
    const r = await post(settingsUrl, { patch: { agent: { harness: 'codex', model: 'o3-mini', effort: 'high', stages: { review: { harness: 'agy', model: 'gemini-3.8-pro' } } } }, hash });
    expect(r.status).toBe(200);
    expect(r.json.ok).toBe(true);
    const after = JSON.parse(fs.readFileSync(path.join(repo, 'sdlc.config.json'), 'utf8'));
    expect(after).toEqual({ ...before, agent: { ...before.agent, harness: 'codex', model: 'o3-mini', effort: 'high', stages: { review: { harness: 'agy', model: 'gemini-3.8-pro' } } } });
    const s = (await get(settingsUrl)).json;
    expect(s.config.agent).toMatchObject({ harness: 'codex', model: 'o3-mini', effort: 'high', stages: { review: { harness: 'agy', model: 'gemini-3.8-pro' } } });
    expect(s.hash).toBe(r.json.hash);
    lists.forEach(l => l.mockRestore());
  });

  test('a save or a start that a run would refuse is a 400, and writes nothing', async () => {
    await post('/api/projects', { path: repo });
    const file = path.join(repo, 'sdlc.config.json');
    const before = fs.readFileSync(file, 'utf8');
    for (const url of [settingsUrl, '/api/projects/shop/overrides']) {
      const ultra = await post(url, { patch: { agent: { effort: 'ultra' } } });
      expect(ultra.status).toBe(400);
      expect(ultra.json.errors[0]).toContain("invalid effort 'ultra'");
      expect((await post(url, { patch: { agent: { model: 'no-such-model' } } })).status).toBe(400);
    }
    expect(fs.readFileSync(file, 'utf8')).toBe(before);
    for (const action of ['start', 'restart']) {
      const bad = await post(`/api/projects/shop/runs/some-item/${action}`, { env: { SDLC_FORCE_AGENT: 'bogus' } });
      expect(bad.status).toBe(400);
      expect(bad.json.error).toContain('SDLC_FORCE_AGENT must be one of');
    }
    const add = await post('/api/projects/shop/backlog', { slug: 'refused-item', type: 'feature', title: 'x', brief: 'x', start: true, env: { SDLC_FORCE_EFFORT: 'bogus' } });
    expect(add.status).toBe(400);
    expect(fs.existsSync(path.join(repo, 'Docs/backlog/refused-item'))).toBe(false);
  });

  test('a bad value is a 400 with the CLI\'s wording; a stale hash is a 400 and neither touches the file', async () => {
    const file = path.join(repo, 'sdlc.config.json');
    const before = fs.readFileSync(file, 'utf8');
    const bad = await post(settingsUrl, { patch: { agent: { harness: 'gpt' } } });
    expect(bad.status).toBe(400);
    expect(bad.json.errors).toEqual(['sdlc.config.json: agent.harness: must be one of claude, agy, codex, opencode (got "gpt")']);
    const stale = await post(settingsUrl, { patch: { agent: { harness: 'agy' } }, hash: 'f'.repeat(64) });
    expect(stale.status).toBe(400);
    expect(stale.json.errors[0]).toContain('changed since you opened it');
    expect((await post(settingsUrl, { patch: 'x' })).status).toBe(400);
    expect(fs.readFileSync(file, 'utf8')).toBe(before);
  });

  test('the personal overrides are saved in the registry, shown back, and cleared with null; an unregistered project is a 404', async () => {
    expect((await post('/api/projects/shop/overrides', { patch: { maxParallel: 2 } })).status).toBe(404);
    await post('/api/projects', { path: repo });
    const r = await post('/api/projects/shop/overrides', { patch: { maxParallel: 2, worktreeBase: '/tmp/wts' } });
    expect(r.json.ok).toBe(true);
    expect((await get(settingsUrl)).json.overrides).toEqual({ maxParallel: 2, worktreeBase: '/tmp/wts' });
    expect((await post('/api/projects/shop/overrides', { patch: { maxParallel: 0 } })).json.errors).toEqual(['maxParallel: must be a whole number above 0']);
    await post('/api/projects/shop/overrides', { patch: { maxParallel: null, worktreeBase: null } });
    expect((await get(settingsUrl)).json.overrides).toEqual({});
  });

  test('personal agent settings sit above the file, are saved in the registry, and each setting says which one it comes from', async () => {
    await post(settingsUrl, { patch: { agent: { harness: 'claude', model: 'sonnet' } } });
    await post('/api/projects', { path: repo });
    const saved = await post('/api/projects/shop/overrides', { patch: { agent: { model: 'haiku', stages: { review: { harness: 'codex' } } } } });
    expect(saved.json.ok).toBe(true);
    const s = (await get(settingsUrl)).json;
    expect(s.config.agent).toMatchObject({ harness: 'claude', model: 'haiku', stages: { review: { harness: 'codex' } } });
    expect(s.fileAgent).toEqual({ harness: 'claude', model: 'sonnet' });
    expect(s.personalAgent).toEqual({ model: 'haiku', stages: { review: { harness: 'codex' } } });
    expect(s.sources).toEqual({ harness: 'project', model: 'personal', stages: { review: { harness: 'personal' } } });
    expect(s.files).toEqual({ project: path.join(repo, 'sdlc.config.json'), personal: path.join(base, 'config', 'projects.json') });
    expect(JSON.parse(fs.readFileSync(path.join(repo, 'sdlc.config.json'), 'utf8')).agent.model).toBe('sonnet');
    const bad = await post('/api/projects/shop/overrides', { patch: { agent: { harness: 'gpt' } } });
    expect(bad.status).toBe(400);
    expect(bad.json.errors).toEqual(['agent.harness: must be one of claude, agy, codex, opencode (got "gpt")']);
  });

  test('a run that is paused is named as keeping the old setup', async () => {
    await post('/api/projects', { path: repo });
    await post('/api/projects/shop/runs/ask-one/start', {});
    await until(() => run('ask-one'), v => v.state === 'paused');
    const r = await post(settingsUrl, { patch: { agent: { harness: 'agy' } } });
    expect(r.json.activeRuns).toEqual(['ask-one']);
  });
});

describe('release regressions', () => {
  test('authentication tolerates unrelated malformed cookies and rejects an invalid token cookie', async () => {
    const session = (cookie: string, token = false) => request('GET', '/api/session', { token, headers: { cookie } });
    expect((await session(`prefs=100%; sdlc_t=${server.token}`)).status).toBe(200);
    expect((await session('sdlc_t=%', true)).status).toBe(200);
    expect((await session('sdlc_t=%')).status).toBe(401);
  });

  test('malformed paths give a client error on API and static routes', async () => {
    for (const route of ['/api/projects/%ZZ', '/%ZZ']) expect((await get(route)).status).toBe(400);
  });

  test('warmup reports an unreadable project list and settles', async () => {
    await server.close();
    server = await startServer({ port: 0, env: { ...env, SDLC_WARM_PR_CACHE: '1' }, cwd: repo, warmPrDelayMs: 50 });
    const file = path.join(env.AI_SDLC_HELPER_CONFIG_DIR!, 'projects.json');
    fs.writeFileSync(file, '{');
    const warn = vi.spyOn(process.stdout, 'write');
    try {
      await server.prWarmup();
      expect(warn.mock.calls.some(([s]) => String(s).includes('projects.json'))).toBe(true);
      expect(fs.readFileSync(file, 'utf8')).toBe('{');
      expect((await get('/')).status).toBe(200);
    } finally { warn.mockRestore(); }
  });

  test.each([null, 'text', 123, []].map(body => ({ body })))('editor refuses non-object body $body', async ({ body }) => {
    const r = await request('PUT', '/api/editor', { body });
    expect(r.status).toBe(400);
    expect(r.json.error).toMatch(/body.*object/i);
  });

  test('settings refuse null project configuration without changing it', async () => {
    await post('/api/projects', { path: repo });
    const file = path.join(repo, 'sdlc.config.json');
    fs.writeFileSync(file, 'null');
    for (const r of [await get('/api/projects/shop/settings'), await post('/api/projects/shop/overrides', { patch: { agent: { effort: 'high' } } })]) {
      expect(r.status).toBe(400);
      expect(JSON.stringify(r.json)).toMatch(/sdlc.config.json.*object/);
    }
    expect(fs.readFileSync(file, 'utf8')).toBe('null');
  });

  test('discard-stage checks agent choices from the requested stage', async () => {
    const r = await post('/api/projects/shop/runs/ask-one/discard-stage', { stage: 'review', env: { MODEL_SPEC: 'nonexistent-spec-model' } });
    // Validation passes. The action itself refuses because there is no worktree.
    expect(r.status).toBe(200);
    expect(r.json.ok).toBe(false);
  });
});

test('item files are read from their verified canonical path', async () => {
  const dir = path.join(repo, 'Docs/backlog/ask-one');
  fs.symlinkSync('brief.md', path.join(dir, 'alias.md'));
  const read = vi.spyOn(fs, 'readFileSync');
  try {
    const r = await get('/api/projects/shop/runs/ask-one/file?path=alias.md');
    expect(r.status).toBe(200);
    expect(r.json.text).toBe('# ask-one\n');
    expect(read.mock.calls.map(([file]) => file)).not.toContain(path.join(dir, 'alias.md'));
  } finally { read.mockRestore(); }
});

test('an item read refuses a resolved path outside its folder before opening it', async () => {
  const dir = path.join(repo, 'Docs/backlog/ask-one');
  const candidate = path.join(dir, 'note.md');
  fs.writeFileSync(candidate, 'test fixture');
  const resolved = fs.realpathSync;
  const differentFolder = path.join(base, 'other', 'note.md');
  const paths = vi.spyOn(fs, 'realpathSync').mockImplementation((file, options) =>
    file === candidate ? differentFolder : resolved(file, options));
  const read = vi.spyOn(fs, 'readFileSync');
  try {
    const r = await get('/api/projects/shop/runs/ask-one/file?path=note.md');
    expect(r.status).toBe(400);
    expect(r.json.error).toContain('not a file of ask-one');
    expect(read.mock.calls.map(([file]) => file)).not.toContain(differentFolder);
  } finally { read.mockRestore(); paths.mockRestore(); }
});

describe('Codex auto-approval start checks', () => {
  const settingsUrl = '/api/projects/shop/settings';
  const startUrl = '/api/projects/shop/runs/ask-one/start';
  async function configure(agent: object, review: object = {}) {
    const config = JSON.parse(fs.readFileSync(path.join(repo, 'sdlc.config.json'), 'utf8'));
    fs.writeFileSync(path.join(repo, 'sdlc.config.json'), JSON.stringify({ ...config, agent, review }));
  }

  test('C41 refuses a configured Codex start before making a worktree', async () => {
    await configure({ harness: 'codex' });
    const reply = await post(startUrl);
    expect(reply.status).toBe(400);
    expect(reply.body).toContain('SDLC_ALLOW_CODEX_AUTO_APPROVE=1');
    expect(fs.existsSync(path.join(base, 'wts'))).toBe(false);
  });

  test('C42 refuses backlog creation with start before writing the item', async () => {
    await configure({ harness: 'codex' });
    const reply = await post('/api/projects/shop/backlog', { slug: 'codex-new', type: 'feature', title: 'New', brief: 'New', start: true });
    expect(reply.status).toBe(400);
    expect(reply.body).toContain('SDLC_ALLOW_CODEX_AUTO_APPROVE=1');
    expect(fs.existsSync(path.join(repo, 'Docs/backlog/codex-new'))).toBe(false);
  });

  test('C43 refuses restart with configured Codex', async () => {
    await configure({ harness: 'codex' });
    const reply = await post('/api/projects/shop/runs/ask-one/restart');
    expect(reply.status).toBe(400);
    expect(reply.body).toContain('SDLC_ALLOW_CODEX_AUTO_APPROVE=1');
  });

  test('C46 saved run behaviour opt-in permits start', async () => {
    await configure({ harness: 'codex' });
    expect((await post(startUrl)).status).toBe(400);
    expect((await post('/api/projects', { path: repo })).status).toBe(200);
    expect((await request('PUT', '/api/projects/shop/run-behaviour', { body: { env: { SDLC_ALLOW_CODEX_AUTO_APPROVE: '1' } } })).status).toBe(200);
    expect((await post(startUrl)).status).toBe(200);
  });

  test('C47 start respects the requested stage', async () => {
    await configure({ stages: { spec: { harness: 'codex' } } }, { maxLoops: 0 });
    expect((await post(startUrl, { from: 'spec' })).status).toBe(400);
    expect((await post(startUrl, { from: 'review' })).status).toBe(200);
  });

  test('C48 a resumed run honours its saved bypass', async () => {
    expect((await post('/api/projects/shop/runs/perm-one/start')).status).toBe(200);
    const view = await until(() => run('perm-one'), v => v.state === 'paused');
    await configure({ stages: { plan: { harness: 'codex' } } });
    const resume = '/api/projects/shop/runs/perm-one/start';
    expect((await post(resume, { from: 'plan' })).status).toBe(400);
    const file = path.join(view.dir, 'Docs/backlog/perm-one/logs/permissions.json');
    fs.writeFileSync(file, JSON.stringify({ pending: [], allow: [], bypass: ['plan'], denied: [] }));
    expect((await post(resume, { from: 'plan' })).status).toBe(200);
  });

  test('C44 settings report the opt-in source', async () => {
    await configure({ allowCodexAutoApprove: true });
    expect((await get(settingsUrl)).json.sources).toMatchObject({ allowCodexAutoApprove: 'project' });
  });

  test('C45 settings allow saving Codex before opting in', async () => {
    await configure({ harness: 'codex' });
    expect((await post(startUrl)).status).toBe(400);
    await configure({ harness: 'claude' });
    expect((await post(settingsUrl, { patch: { agent: { harness: 'codex' } } })).status).toBe(200);
  });
});
