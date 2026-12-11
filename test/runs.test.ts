import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { afterAll, afterEach, beforeEach, describe, expect, test } from 'vitest';
import { readRunOptions, runOptionsFile, saveRunOptions } from '../src/runs/options.js';
import { main } from '../src/cli/main.js';
import { alive, killTree, projectRoot } from '../src/runs/records.js';
import { repoRulesFile } from '../src/permissions/index.js';
import { pipelineArgv, pipelineEnv, readCheckpoint, runContext, undoLast } from '../src/runs/index.js';
import { runView } from '../src/runs/view.js';
import { resolve } from '../src/config/settings.js';
import { tmp as mkTmp } from './helpers.js';

const GIT_ENV = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
const git = (cwd: string, ...args: string[]) => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...GIT_ENV } });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};

// The stand-in pipeline: records where and how it ran and what it inherited, writes a status.json, then sleeps,
// fails or pauses as the slug asks.
const STUB = `#!/bin/sh
slug="$1"; shift
echo "cwd=$(pwd -P) slug=$slug args=$* sdlc_slug=\${SDLC_SLUG:-} plugins=\${CLAUDE_CODE_PLUGIN_DIRS:-} leaked=\${FROM:-}\${SDLC_BASE:-}\${SDLC_WT_BASE:-}\${SDLC_MAX_PARALLEL:-}\${SDLC_ALLOW_MERGED:-}\${AI_SDLC_HELPER_PIPELINE_CMD:-}" >> ran.txt
mkdir -p "Docs/backlog/$slug/logs"
printf '{"slug":"%s","state":"running"}\\n' "$slug" > "Docs/backlog/$slug/logs/status.json"
echo "pipeline output for $slug"
case "$slug" in
  slow*) sleep 300 & echo $! > sleep.pid; wait $! ;;
  fail*) exit 1 ;;
  sig*) exit 143 ;;
  pause*) exit 2 ;;
esac
exit 0
`;
const SETTINGS = {
  suites: [{ name: 'app', dir: '.', runner: 'node-test', testCmd: 'npm test', testGlobs: ['test/**/*.test.js'] }],
  agent: { codeSearch: 'none' }, ui: { timezone: 'UTC' }, worktree: { link: ['server/node_modules', 'graft', 'missing'] },
};
const SLUGS = ['alpha', 'slow-one', 'slow-two', 'fail-one', 'pause-one', 'sig-one'];

let template: string;
function buildTemplate(): string {
  const base = mkTmp('runs-tpl-');
  const r = path.join(base, 'repo');
  const w = (rel: string, text: string) => { fs.mkdirSync(path.dirname(path.join(r, rel)), { recursive: true }); fs.writeFileSync(path.join(r, rel), text); };
  w('sdlc.config.json', JSON.stringify(SETTINGS));
  w('server/node_modules/x.js', '');
  w('graft/index', '');
  for (const s of SLUGS) w(`Docs/backlog/${s}/brief.md`, `# ${s}\n`);
  w('.gitignore', 'node_modules/\n/graft/\nran.txt\nsleep.pid\nsetup.txt\nDocs/backlog/*/logs/\n');
  git(r, 'init', '-q', '-b', 'main');
  // No background maintenance or gc: they create and delete files in .git while the template is copied.
  git(r, 'config', 'maintenance.auto', 'false');
  git(r, 'config', 'gc.auto', '0');
  git(r, 'add', '-A');
  git(r, 'commit', '-q', '-m', 'init');
  fs.writeFileSync(path.join(base, 'stub.sh'), STUB, { mode: 0o755 });
  return base;
}

let tmp: string;
let repo: string;
let wts: string;
let cfg: string;

beforeEach(() => {
  template ||= buildTemplate();
  tmp = fs.realpathSync(mkTmp('runs-'));
  repo = path.join(tmp, 'repo');
  wts = path.join(tmp, 'wts');
  cfg = path.join(tmp, 'config');
  fs.cpSync(path.join(template, 'repo'), repo, { recursive: true });
});

const reg = () => path.join(repo, '.git/sdlc-runs');
const record = (slug: string) => JSON.parse(fs.readFileSync(path.join(reg(), `${slug}.json`), 'utf8'));
const hasRecord = (slug: string) => fs.existsSync(path.join(reg(), `${slug}.json`));

afterEach(() => {
  for (const f of fs.existsSync(reg()) ? fs.readdirSync(reg()) : []) {
    if (!f.endsWith('.json')) continue;
    try { killTree(Number(JSON.parse(fs.readFileSync(path.join(reg(), f), 'utf8')).pid), 'SIGKILL'); } catch { /* none */ }
  }
  for (const d of [wts, path.join(tmp, 'other')]) {
    for (const slug of fs.existsSync(d) ? fs.readdirSync(d) : []) {
      try { process.kill(Number(fs.readFileSync(path.join(d, slug, 'sleep.pid'), 'utf8')), 'SIGKILL'); } catch { /* gone */ }
    }
  }
  spawnSync('pkill', ['-f', tmp]);
  fs.rmSync(tmp, { recursive: true, force: true });
});
afterAll(() => { if (template) fs.rmSync(template, { recursive: true, force: true }); });

const baseEnv = (): NodeJS.ProcessEnv => {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const k of Object.keys(env)) if (/^(SDLC_|FROM$|AI_SDLC_HELPER_)/.test(k)) delete env[k];
  return {
    ...env, ...GIT_ENV, SDLC_WT_BASE: wts, SDLC_PLUGIN_DIRS: '', AI_SDLC_HELPER_CONFIG_DIR: cfg,
    AI_SDLC_HELPER_PIPELINE_CMD: `sh ${path.join(template, 'stub.sh')}`,
  };
};

async function cli(args: string[], extra: NodeJS.ProcessEnv = {}, cwd = repo) {
  let stdout = '';
  let stderr = '';
  const status = await main(args, { out: t => { stdout += `${t}\n`; }, err: t => { stderr += `${t}\n`; }, env: { ...baseEnv(), ...extra }, cwd });
  await new Promise(r => setImmediate(r)); // let the test runner's messages through between git-heavy calls
  return { status, stdout, stderr };
}

async function until<T>(fn: () => T, ms = 30000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    try { const v = fn(); if (v) return v; } catch { /* not yet */ }
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise(r => setTimeout(r, 50));
  }
}
const finished = (slug: string) => until(() => hasRecord(slug) && record(slug).state === 'exited' && record(slug));
const sleeping = (slug: string, dir = wts) => until(() => {
  const f = path.join(dir, slug, 'sleep.pid');
  return record(slug).state === 'running' && fs.existsSync(f) && Number(fs.readFileSync(f, 'utf8')) || 0;
});
const ranLines = (wt: string) => fs.readFileSync(path.join(wt, 'ran.txt'), 'utf8').trim().split('\n');
const MERGED = (slug: string) => ['commit', '--allow-empty', '-q', '-m', `[red-tests] test(${slug}): add failing tests and spec/plan docs`];

describe('start', () => {
  test('start refuses a checkout belonging to another project', async () => {
    const wt = path.join(wts, 'alpha');
    fs.mkdirSync(wt, { recursive: true });
    git(wt, 'init', '-q', '-b', 'main');
    git(wt, 'commit', '--allow-empty', '-qm', 'foreign project');
    const result = await cli(['start', 'alpha']);
    if (result.status === 0) await finished('alpha');
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(wt);
    expect(fs.existsSync(path.join(wt, 'ran.txt'))).toBe(false);
    expect(fs.existsSync(path.join(wt, 'sdlc.config.json'))).toBe(false);
  });

  test('--agent, --model and --effort reach the pipeline as SDLC_FORCE_*, over the shell\'s; without them nothing is set', async () => {
    const stub = path.join(tmp, 'force-stub.sh');
    fs.writeFileSync(stub, '#!/bin/sh\necho "${SDLC_FORCE_AGENT:-}/${SDLC_FORCE_MODEL:-}/${SDLC_FORCE_EFFORT:-}" > force.txt\n', { mode: 0o755 });
    const own = { AI_SDLC_HELPER_PIPELINE_CMD: `sh ${stub}` };
    expect((await cli(['start', 'alpha', '--agent=agy', '--model', 'gemini-3.8-pro', '--effort', 'high'], { ...own, SDLC_FORCE_AGENT: 'codex' })).status).toBe(0);
    await finished('alpha');
    expect(fs.readFileSync(path.join(wts, 'alpha', 'force.txt'), 'utf8').trim()).toBe('agy/gemini-3.8-pro/high');
    expect((await cli(['restart', 'alpha', '--yes', '--effort', 'low'], own)).status).toBe(0);
    await until(() => hasRecord('alpha') && record('alpha').state === 'exited' && fs.readFileSync(path.join(wts, 'alpha', 'force.txt'), 'utf8').trim() === '//low');
  });

  test('runs the pipeline in its own worktree on sdlc/<slug>, records the run, links the shared folders, and reuses all of it', async () => {
    const r = await cli(['start', 'alpha']);
    expect(r.status).toBe(0);
    const wt = path.join(wts, 'alpha');
    expect(r.stdout).toContain(`started alpha (pid ${record('alpha').pid}) in ${wt} on sdlc/alpha`);
    const rec = await finished('alpha');
    expect(rec).toMatchObject({ slug: 'alpha', worktree: wt, state: 'exited', exit_code: '0', interrupted: false, branch: 'sdlc/alpha', base: 'main', message: '' });
    expect(rec.started).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d$/);
    expect(rec.finished).toMatch(/^\d{4}-\d\d-\d\dT/);
    expect(git(wt, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('sdlc/alpha');
    expect(git(repo, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('main');
    expect(ranLines(wt)[0]).toBe(`cwd=${fs.realpathSync(wt)} slug=alpha args= sdlc_slug=alpha plugins= leaked=`);
    expect(fs.readFileSync(path.join(wt, 'Docs/backlog/alpha/logs/run.out'), 'utf8')).toContain('pipeline output for alpha');

    // the shared folders are links, kept out of git status and out of every commit; a missing one is skipped
    expect(fs.lstatSync(path.join(wt, 'server/node_modules')).isSymbolicLink()).toBe(true);
    expect(fs.lstatSync(path.join(wt, 'graft')).isSymbolicLink()).toBe(true);
    expect(fs.existsSync(path.join(wt, 'missing'))).toBe(false);
    expect(git(wt, 'status', '--porcelain', '--untracked-files=all')).toBe('');
    git(wt, 'add', 'server');
    expect(git(wt, 'diff', '--cached', '--name-only')).toBe('');

    expect((await cli(['start', 'alpha'])).status).toBe(0);
    await until(() => ranLines(wt).length === 2 && record('alpha').state === 'exited');
    expect(fs.readFileSync(path.join(repo, '.git/info/exclude'), 'utf8').split('\n').filter(l => l === '/graft')).toHaveLength(1);
  });

  test('the pipeline gets --from, SDLC_SLUG and the plugin folders, but none of the controls\' own variables', async () => {
    const extra = { SDLC_BASE: 'main', SDLC_MAX_PARALLEL: '2', SDLC_ALLOW_MERGED: '1', SDLC_PLUGIN_DIRS: '/x/guard' };
    expect((await cli(['start', 'alpha', '--from', 'plan'], { ...extra, FROM: 'implement' })).status).toBe(0);
    await finished('alpha');
    expect(ranLines(path.join(wts, 'alpha'))[0]).toMatch(/slug=alpha args=--from plan sdlc_slug=alpha plugins=\/x\/guard leaked=$/);
    expect(record('alpha').from).toBe('plan');
    // FROM alone (as the control pane passes it) becomes --from
    expect((await cli(['start', 'alpha'], { FROM: 'implement' })).status).toBe(0);
    await until(() => ranLines(path.join(wts, 'alpha')).length === 2);
    expect(ranLines(path.join(wts, 'alpha'))[1]).toMatch(/args=--from implement .*leaked=$/);

    const bad = await cli(['start', 'alpha', '--from', 'bogus']);
    expect(bad.status).toBe(2);
    expect(bad.stderr).toContain('--from must be one of spec, plan, red-tests, implement, test-repair, review, finalise');
  });

  test('records failing and paused exit codes; copies a brief not committed yet', async () => {
    await cli(['start', 'fail-one']);
    expect(await finished('fail-one')).toMatchObject({ exit_code: '1', interrupted: false });
    // A run that ended from a signal (exit 128+n) is interrupted even though nobody asked for a stop.
    await cli(['start', 'sig-one']);
    expect(await finished('sig-one')).toMatchObject({ exit_code: '143', interrupted: true, stoppedBy: 'signal', message: 'killed by signal 15 from outside, not by Stop' });
    await cli(['start', 'pause-one']);
    expect(await finished('pause-one')).toMatchObject({ exit_code: '2' });

    fs.mkdirSync(path.join(repo, 'Docs/backlog/fresh'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'Docs/backlog/fresh/brief.md'), '# fresh\n');
    expect((await cli(['start', 'fresh'])).status).toBe(0);
    expect(fs.readFileSync(path.join(wts, 'fresh/Docs/backlog/fresh/brief.md'), 'utf8')).toBe('# fresh\n');
    await finished('fresh');
  });

  test('a bad slug is a usage error; a missing brief creates nothing and is recorded with its reason', async () => {
    expect((await cli(['start', '../etc'])).status).toBe(2);
    expect((await cli(['start', 'Bad'])).status).toBe(2);
    expect((await cli(['start'])).status).toBe(2);
    expect((await cli(['start', 'alpha', 'beta'])).status).toBe(2);

    const r = await cli(['start', 'nope']);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('Missing Docs/backlog/nope/brief.md');
    expect(fs.existsSync(path.join(wts, 'nope'))).toBe(false);
    expect(git(repo, 'branch', '--list', 'sdlc/nope')).toBe('');
    expect(record('nope')).toMatchObject({ state: 'exited', exit_code: '1', message: 'Missing Docs/backlog/nope/brief.md', worktree: '', pid: 0 });
  });

  test('refuses an item already merged into the base (exit 5) and records why; SDLC_ALLOW_MERGED runs it; a slug prefix is not merged', async () => {
    git(repo, ...MERGED('alpha'));
    const r = await cli(['start', 'alpha']);
    expect(r.status).toBe(5);
    expect(fs.existsSync(path.join(wts, 'alpha'))).toBe(false);
    expect(record('alpha').message).toMatch(/alpha is already merged into main/);
    expect((await cli(['start', 'alpha'], { SDLC_ALLOW_MERGED: '1' })).status).toBe(0);
    await finished('alpha');

    git(repo, ...MERGED('fail-one-two'));
    expect((await cli(['start', 'fail-one'])).status).toBe(0);
    await finished('fail-one');
  });

  test('--from resolve-conflicts with no worktree and no local branch makes the worktree from origin\'s PR branch; with the branch nowhere it refuses', async () => {
    const origin = path.join(tmp, 'origin.git');
    git(tmp, 'init', '-q', '--bare', origin);
    git(repo, 'remote', 'add', 'origin', origin);
    git(repo, 'checkout', '-q', '-b', 'sdlc/alpha');
    fs.writeFileSync(path.join(repo, 'task.txt'), 'the task\n');
    git(repo, 'add', 'task.txt');
    git(repo, 'commit', '-q', '-m', 'feat(alpha): implement');
    git(repo, 'push', '-q', 'origin', 'sdlc/alpha');
    git(repo, 'checkout', '-q', 'main');
    git(repo, 'branch', '-q', '-D', 'sdlc/alpha');

    expect((await cli(['start', 'alpha', '--from', 'resolve-conflicts'])).status).toBe(0);
    await finished('alpha');
    expect(git(path.join(wts, 'alpha'), 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('sdlc/alpha');
    expect(fs.readFileSync(path.join(wts, 'alpha', 'task.txt'), 'utf8')).toBe('the task\n');
    expect(ranLines(path.join(wts, 'alpha'))[0]).toContain('args=--from resolve-conflicts');

    const r = await cli(['start', 'fail-one', '--from', 'resolve-conflicts']);
    expect(r.status).toBe(1);
    expect(record('fail-one').message).toBe('Nothing to resolve: branch sdlc/fail-one is neither here nor on origin.');
    expect(fs.existsSync(path.join(wts, 'fail-one'))).toBe(false);
    expect(git(repo, 'branch', '--list', 'sdlc/fail-one')).toBe('');
  });

  /** An origin whose sdlc/alpha has one commit (message and file given), with no local branch left. */
  function originWithBranch(message: string, file: string): string {
    const origin = path.join(tmp, 'origin.git');
    git(tmp, 'init', '-q', '--bare', origin);
    git(repo, 'remote', 'add', 'origin', origin);
    git(repo, 'push', '-q', 'origin', 'main');
    git(repo, 'checkout', '-q', '-b', 'sdlc/alpha');
    fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    fs.writeFileSync(path.join(repo, file), 'from github\n');
    git(repo, 'add', '-f', file);
    git(repo, 'commit', '-q', '-m', message);
    git(repo, 'push', '-q', 'origin', 'sdlc/alpha');
    git(repo, 'checkout', '-q', 'main');
    git(repo, 'branch', '-q', '-D', 'sdlc/alpha');
    return git(origin, 'rev-parse', 'sdlc/alpha');
  }

  test('any stage with no local branch continues the task\'s branch from origin with tracking, before the agent runs; the run record names it', async () => {
    const tip = originWithBranch('chore(alpha): CI failure report', 'Docs/backlog/alpha/ci-failure.md');
    const stub = path.join(tmp, 'seen-stub.sh');
    fs.writeFileSync(stub, '#!/bin/sh\ntest -f "Docs/backlog/$1/ci-failure.md" && echo yes > seen.txt\ngit push -q origin HEAD 2>push.err && echo pushed > pushed.txt\n', { mode: 0o755 });
    expect((await cli(['start', 'alpha', '--from', 'implement'], { AI_SDLC_HELPER_PIPELINE_CMD: `sh ${stub}` })).status).toBe(0);
    const rec = await finished('alpha');
    const wt = path.join(wts, 'alpha');
    expect(rec.branch).toBe('sdlc/alpha');
    expect(git(wt, 'rev-parse', 'HEAD')).toBe(tip);
    expect(git(wt, 'rev-parse', '--abbrev-ref', '@{upstream}')).toBe('origin/sdlc/alpha');
    expect(fs.readFileSync(path.join(wt, 'seen.txt'), 'utf8').trim()).toBe('yes');
    expect(fs.readFileSync(path.join(wt, 'pushed.txt'), 'utf8').trim()).toBe('pushed');
  });

  test('a stranger\'s branch of that name on origin is not continued: the run gets sdlc/alpha_2 from origin\'s base, and the record names it', async () => {
    const theirs = originWithBranch('someone else\'s work', 'elsewhere/file.txt');
    expect((await cli(['start', 'alpha'])).status).toBe(0);
    const rec = await finished('alpha');
    const wt = path.join(wts, 'alpha');
    expect(rec.branch).toBe('sdlc/alpha_2');
    expect(git(wt, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('sdlc/alpha_2');
    expect(git(wt, 'rev-parse', 'HEAD')).toBe(git(repo, 'rev-parse', 'main'));
    expect(git(repo, 'rev-parse', 'refs/remotes/origin/sdlc/alpha')).toBe(theirs);
    // the next start continues on the record's branch, not on the stranger's
    expect((await cli(['start', 'alpha'])).status).toBe(0);
    await until(() => record('alpha').state === 'exited' && ranLines(wt).length === 2);
    expect(record('alpha').branch).toBe('sdlc/alpha_2');
  });

  test('--from resolve-conflicts on an item already merged is success (exit 0) with no worktree; any other start is still refused', async () => {
    git(repo, ...MERGED('alpha'));
    const r = await cli(['start', 'alpha', '--from', 'resolve-conflicts']);
    expect(r.status).toBe(0);
    expect(record('alpha')).toMatchObject({ state: 'exited', exit_code: '0', worktree: '', pid: 0 });
    expect(record('alpha').message).toBe('alpha is already merged into main: nothing to resolve');
    expect(fs.existsSync(path.join(wts, 'alpha'))).toBe(false);
    expect((await cli(['start', 'alpha'])).status).toBe(5);
  });

  test('a base without the committed settings is refused before any worktree is made, with what to do', async () => {
    git(repo, 'branch', 'other', 'main');
    // a base that has the brief but not sdlc.config.json
    git(repo, 'checkout', '-q', '-b', 'no-config');
    git(repo, 'rm', '-q', 'sdlc.config.json');
    git(repo, 'commit', '-q', '-m', 'drop settings');
    git(repo, 'checkout', '-q', 'main');
    const r = await cli(['start', 'alpha'], { SDLC_BASE: 'no-config' });
    expect(r.status).toBe(1);
    expect(record('alpha').message).toBe('sdlc.config.json is not committed on no-config, which the worktree starts from. '
      + 'Commit it to no-config, or start from a branch that has it: SDLC_BASE=<branch> (or git.base in sdlc.config.json).');
    expect(fs.existsSync(path.join(wts, 'alpha'))).toBe(false);
    expect(git(repo, 'branch', '--list', 'sdlc/alpha')).toBe('');
    expect((await cli(['start', 'alpha'], { SDLC_BASE: 'other' })).status).toBe(0);
    await finished('alpha');
  });

  test('uncommitted settings in the working tree are mirrored into the new worktree when no explicit base is given', async () => {
    git(repo, 'rm', '-q', 'sdlc.config.json');
    git(repo, 'commit', '-q', '-m', 'clean base without config');
    fs.writeFileSync(path.join(repo, 'sdlc.config.json'), JSON.stringify({ suites: [] }));
    fs.mkdirSync(path.join(repo, 'Docs/backlog/mirror-cfg'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'Docs/backlog/mirror-cfg/brief.md'), '# mirror-cfg\n');
    const r = await cli(['start', 'mirror-cfg']);
    expect(r.status).toBe(0);
    const wtConfig = path.join(wts, 'mirror-cfg', 'sdlc.config.json');
    expect(fs.existsSync(wtConfig)).toBe(true);
    expect(JSON.parse(fs.readFileSync(wtConfig, 'utf8'))).toEqual({ suites: [] });
    await finished('mirror-cfg');
  });

  test('refuses a slug already running (exit 4) and more than the cap (exit 3, SDLC_MAX_PARALLEL or maxParallel); two run when the cap allows', async () => {
    expect((await cli(['start', 'slow-one'])).status).toBe(0);
    await sleeping('slow-one');

    let r = await cli(['start', 'slow-two'], { SDLC_MAX_PARALLEL: '1' });
    expect(r.status).toBe(3);
    expect(record('slow-two').message).toMatch(/at most 1 pipelines may run at once/);
    expect(fs.existsSync(path.join(wts, 'slow-two'))).toBe(false);

    // the project's maxParallel in the registry
    fs.mkdirSync(cfg, { recursive: true });
    fs.writeFileSync(path.join(cfg, 'projects.json'), JSON.stringify({ version: 1, projects: [{ name: 'demo', path: repo, addedAt: 'x', overrides: { maxParallel: 1 } }] }));
    expect((await cli(['start', 'slow-two'])).status).toBe(3);
    expect((await cli(['start', 'slow-two'], { SDLC_MAX_PARALLEL: 'x' })).status).toBe(1);
    fs.rmSync(path.join(cfg, 'projects.json'));

    r = await cli(['start', 'slow-one']);
    expect(r.status).toBe(4);
    expect(r.stderr).toContain('slow-one is already running');
    expect(record('slow-one').state).toBe('running');

    expect((await cli(['start', 'slow-two'])).status).toBe(0);
    await sleeping('slow-two');
    expect(record('slow-one').worktree).not.toBe(record('slow-two').worktree);
  });

  test('suite setup commands run once in a new worktree; a failed setup is recorded and runs again on the next start', async () => {
    const marker = path.join(tmp, 'fail-setup');
    fs.writeFileSync(marker, '');
    const settings = { ...SETTINGS, suites: [{ ...SETTINGS.suites[0], setup: `echo ran >> setup.txt; test ! -e ${marker}` }] };
    fs.writeFileSync(path.join(repo, 'sdlc.config.json'), JSON.stringify(settings));
    git(repo, 'commit', '-q', '-am', 'setup');
    const wt = path.join(wts, 'alpha');

    await cli(['start', 'alpha']);
    expect(await finished('alpha')).toMatchObject({ exit_code: '1' });
    expect(record('alpha').message).toMatch(/^setup of suite app failed \(exit 1\)/);
    expect(fs.existsSync(path.join(wt, 'ran.txt'))).toBe(false);

    fs.rmSync(marker);
    await cli(['start', 'alpha']);
    expect(await until(() => record('alpha').exit_code === '0' && record('alpha'))).toMatchObject({ message: '' });
    await cli(['start', 'alpha']);
    await until(() => ranLines(wt).length === 2 && record('alpha').state === 'exited');
    expect(fs.readFileSync(path.join(wt, 'setup.txt'), 'utf8')).toBe('ran\nran\n');
    expect(fs.readFileSync(path.join(wt, 'Docs/backlog/alpha/logs/run.out'), 'utf8')).toContain('setup app (');
  });
});

describe('stop and status', () => {
  test('status lists each run; stop interrupts a running pipeline and everything it started', async () => {
    await cli(['start', 'alpha']);
    await finished('alpha');
    await cli(['start', 'slow-one']);
    const sleepPid = await sleeping('slow-one');
    const pid = record('slow-one').pid;
    expect(alive(pid)).toBe(true);
    let out = (await cli(['status'])).stdout;
    expect(out).toMatch(/^exited\s+alpha {2}exit 0$/m);
    expect(out).toMatch(new RegExp(`^running\\s+slow-one {2}pid ${pid}$`, 'm'));
    const json = JSON.parse((await cli(['status', '--json'])).stdout);
    expect(json.map((r: any) => [r.slug, r.run])).toEqual([['alpha', 'exited'], ['slow-one', 'running']]);

    const r = await cli(['stop', 'slow-one']);
    expect(r.status).toBe(0);
    expect(r.stdout).toBe('stopped slow-one\n');
    expect(record('slow-one')).toMatchObject({ state: 'exited', interrupted: true, stoppedBy: 'you' });
    expect(alive(pid)).toBe(false);
    await until(() => !alive(sleepPid));
    out = (await cli(['status'])).stdout;
    expect(out).toMatch(/^interrupted\s+slow-one/m);

    expect((await cli(['stop', 'alpha'])).stdout).toBe('alpha is not running\n');
    expect((await cli(['stop', 'ghost'])).status).toBe(1);
    expect((await cli(['status', 'extra'])).status).toBe(2);
  });

  test('a supervisor that died without finishing is closed as interrupted by the readers', async () => {
    await cli(['start', 'slow-one']);
    await sleeping('slow-one');
    killTree(record('slow-one').pid, 'SIGKILL');
    await until(() => !alive(record('slow-one').pid));
    expect((await cli(['status'])).stdout).toMatch(/^interrupted\s+slow-one/m);
    expect(record('slow-one')).toMatchObject({ state: 'exited', interrupted: true, stoppedBy: 'gone' });
    expect(record('slow-one').message).toMatch(/^supervisor \d+ is gone \(killed or crashed\) during /);
    expect((await cli(['watch', 'slow-one'])).stdout).toContain('run: interrupted');
  });

  test('stop leaves a live process alone when a finished run\'s pid was reused', async () => {
    const child = spawn('sleep', ['300'], { stdio: 'ignore' });
    try {
      fs.mkdirSync(reg(), { recursive: true });
      fs.writeFileSync(path.join(reg(), 'alpha.json'), JSON.stringify({
        slug: 'alpha', worktree: '', pid: child.pid, started: '2026-01-01T00:00:00', state: 'exited', exit_code: '0',
        interrupted: false, finished: '2026-01-01T00:01:00', message: '',
      }));
      const r = await cli(['stop', 'alpha']);
      expect(r.status).toBe(0);
      expect(r.stdout).toBe('alpha is not running\n');
      expect(alive(child.pid)).toBe(true);
    } finally { child.kill('SIGKILL'); }
  });

  test('stop does not signal a live process whose start time is not the record\'s', async () => {
    const child = spawn('sleep', ['300'], { stdio: 'ignore' });
    try {
      fs.mkdirSync(reg(), { recursive: true });
      fs.writeFileSync(path.join(reg(), 'alpha.json'), JSON.stringify({
        slug: 'alpha', worktree: '', pid: child.pid, started: '2026-01-01T00:00:00', state: 'running', exit_code: '',
        interrupted: false, finished: '', message: '', supervisor: { pid: child.pid, start: 'Mon Jan  1 00:00:00 2001' },
      }));
      const r = await cli(['stop', 'alpha']);
      expect(r.status).toBe(0);
      expect(r.stdout).toBe('alpha is not running\n');
      expect(alive(child.pid)).toBe(true);
    } finally { child.kill('SIGKILL'); }
  });
});

describe('discard and restart', () => {
  test('discard refuses an unrelated directory at the worktree path', async () => {
    const wt = path.join(wts, 'alpha');
    fs.mkdirSync(wt, { recursive: true });
    const notes = path.join(wt, 'notes.txt');
    fs.writeFileSync(notes, 'personal notes');
    const result = await cli(['discard', 'alpha', '--yes']);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(wt);
    expect(fs.readFileSync(notes, 'utf8')).toBe('personal notes');
  });

  test('an unrelated linked checkout in the same repository stays intact', async () => {
    const wt = path.join(wts, 'alpha');
    git(repo, 'worktree', 'add', '-qb', 'personal', wt);
    const notes = path.join(wt, 'notes.txt');
    fs.writeFileSync(notes, 'personal notes');
    const refused = await cli(['discard', 'alpha', '--yes']);
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain(wt);
    expect(fs.readFileSync(notes, 'utf8')).toBe('personal notes');
  });

  test('a locked worktree survives discard and restart with its record and branch', async () => {
    expect((await cli(['start', 'alpha'])).status).toBe(0);
    const before = await finished('alpha');
    git(repo, 'worktree', 'lock', before.worktree);
    for (const command of ['discard', 'restart']) {
      const result = await cli([command, 'alpha', '--yes']);
      expect(result.status).toBe(1);
      expect(result.stderr).toMatch(/locked/i);
      expect(record('alpha')).toEqual(before);
      expect(git(before.worktree, 'branch', '--show-current')).toBe('sdlc/alpha');
    }
  });

  test('a choice saved before the first start is discarded too, behind --yes', async () => {
    saveRunOptions(reg(), 'alpha', { autoAccept: false });
    const ask = await cli(['discard', 'alpha']);
    expect(ask.status).toBe(6);
    expect(ask.stdout).toContain('saved run options');
    expect(ask.stdout).not.toMatch(/commit\(s\)/);
    expect(readRunOptions(reg(), 'alpha')).toEqual({ autoAccept: false });
    expect((await cli(['discard', 'alpha', '--yes'])).status).toBe(0);
    expect(readRunOptions(reg(), 'alpha')).toEqual({});
    expect((await cli(['discard', 'alpha', '--yes'])).status).toBe(1);
  });

  test('saving a choice replaces the file whole: a reader of the old one never sees it cut short', () => {
    saveRunOptions(reg(), 'alpha', { autoAccept: false });
    const old = fs.openSync(runOptionsFile(reg(), 'alpha'), 'r');
    saveRunOptions(reg(), 'alpha', { autoAccept: true });
    expect(JSON.parse(fs.readFileSync(old, 'utf8'))).toEqual({ autoAccept: false });
    fs.closeSync(old);
    expect(readRunOptions(reg(), 'alpha')).toEqual({ autoAccept: true });
    expect(fs.readdirSync(path.dirname(runOptionsFile(reg(), 'alpha')))).toEqual(['alpha.json']);
  });

  test("a restart keeps the run's saved auto-accept choice; a discard forgets it", async () => {
    await finishedRunWithWork();
    saveRunOptions(reg(), 'alpha', { autoAccept: false });
    expect((await cli(['restart', 'alpha', '--yes'])).status).toBe(0);
    await finished('alpha');
    expect(readRunOptions(reg(), 'alpha')).toEqual({ autoAccept: false });
    expect((await cli(['discard', 'alpha', '--yes'])).status).toBe(0);
    expect(readRunOptions(reg(), 'alpha')).toEqual({});
  });

  async function finishedRunWithWork(slug = 'alpha') {
    expect((await cli(['start', slug])).status).toBe(0);
    await finished(slug);
    return addWork(slug);
  }
  function addWork(slug = 'alpha') {
    const wt = record(slug).worktree;
    fs.writeFileSync(path.join(wt, 'stray.txt'), 'work\n');
    git(wt, 'add', 'stray.txt');
    git(wt, 'commit', '-q', '-m', 'stray work');
    fs.writeFileSync(path.join(wt, 'uncommitted.txt'), 'wip\n');
    return { wt, tip: git(repo, 'rev-parse', `sdlc/${slug}`) };
  }

  test('discarding a run whose folder is gone leaves every other worktree\'s entry alone', async () => {
    const { wt } = await finishedRunWithWork();
    const other = `${wt}-other`;
    git(repo, 'worktree', 'add', '-q', '-b', 'mine', other);
    fs.renameSync(other, `${other}-unmounted`);
    fs.renameSync(wt, `${wt}-moved`);

    expect((await cli(['discard', 'alpha', '--yes'])).status).toBe(0);
    const listed = git(repo, 'worktree', 'list', '--porcelain');
    expect(listed).toContain('branch refs/heads/mine');
    expect(listed).not.toContain('branch refs/heads/sdlc/alpha');
  });

  test('discard needs --yes (exit 6); with it the worktree, branch and record go, and the saved tip brings the work back', async () => {
    const { wt, tip } = await finishedRunWithWork();
    let r = await cli(['discard', 'alpha']);
    expect(r.status).toBe(6);
    expect(r.stdout).toContain('1 commit(s) not in main, 1 uncommitted file(s)');
    expect(fs.existsSync(wt)).toBe(true);

    r = await cli(['discard', 'alpha', '--yes']);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain(`git branch sdlc/alpha ${tip}`);
    expect(fs.existsSync(wt)).toBe(false);
    expect(git(repo, 'branch', '--list', 'sdlc/alpha')).toBe('');
    expect(hasRecord('alpha')).toBe(false);
    expect(fs.readFileSync(path.join(reg(), 'alpha.discarded'), 'utf8').trim()).toBe(`git branch sdlc/alpha ${tip}`);
    expect(git(repo, 'worktree', 'list').split('\n')).toHaveLength(1);
    expect(git(repo, 'status', '--porcelain')).toBe('');
    git(repo, 'reflog', 'expire', '--expire=now', '--all');
    git(repo, 'gc', '-q', '--prune=now');
    git(repo, 'branch', 'sdlc/alpha', tip);
    expect(git(repo, 'log', '-1', '--format=%s', 'sdlc/alpha')).toBe('stray work');

    expect((await cli(['discard', 'ghost', '--yes'])).status).toBe(1);
    expect((await cli(['discard'])).status).toBe(2);
    expect((await cli(['discard', 'alpha', '--nope'])).status).toBe(2);
  });

  test('discard keeps all copies of the item and other items', async () => {
    await finishedRunWithWork();
    for (const ref of ['refs/sdlc-steps/alpha/implement/1-a', 'refs/sdlc-checkpoints/alpha', 'refs/sdlc-steps/alpha-b/plan/1-a']) git(repo, 'update-ref', ref, 'main');
    const refs = () => git(repo, 'for-each-ref', '--format=%(refname) %(objectname)', 'refs/sdlc-steps/', 'refs/sdlc-checkpoints/');
    const before = refs();
    const log = path.join(record('alpha').worktree, 'Docs/backlog/alpha/logs/tests.log');
    fs.writeFileSync(log, 'test output from the discarded run');
    expect((await cli(['discard', 'alpha', '--yes'])).status).toBe(0);
    expect(refs()).toBe(before);
    const history = path.join(reg(), 'discarded/alpha');
    const [archive] = fs.readdirSync(history);
    expect(fs.readFileSync(path.join(history, archive, 'alpha/logs/tests.log'), 'utf8')).toBe('test output from the discarded run');
    expect(JSON.parse(fs.readFileSync(path.join(history, archive, 'alpha.json'), 'utf8')).state).toBe('exited');
    // The copies of this item (not alpha-b's) are also bundled into the archive.
    const listed = fs.readFileSync(path.join(history, archive, 'copies.txt'), 'utf8').trim().split('\n').sort();
    expect(listed).toEqual(['refs/sdlc-checkpoints/alpha', 'refs/sdlc-steps/alpha/implement/1-a']);
    expect(git(repo, 'bundle', 'list-heads', path.join(history, archive, 'copies.bundle')).split('\n').map(l => l.split(' ')[1]).sort()).toEqual(listed);
  });

  test('discard deletes only the branch the run is on now: a moved run whose record still names the first branch keeps that one', async () => {
    const { wt, tip } = await finishedRunWithWork();
    // The run moved to sdlc/alpha_2 in its worktree; the record (corrected only when a run exits) still says sdlc/alpha.
    git(wt, 'checkout', '-q', '-b', 'sdlc/alpha_2');
    git(wt, 'commit', '-q', '--allow-empty', '-m', 'moved work');
    const moved = git(wt, 'rev-parse', 'HEAD');
    expect(record('alpha').branch).toBe('sdlc/alpha');
    let r = await cli(['discard', 'alpha']);
    expect(r.stdout).toContain(`worktree ${wt}, branch sdlc/alpha_2 (`);
    r = await cli(['discard', 'alpha', '--yes']);
    expect(r.status).toBe(0);
    expect(git(repo, 'branch', '--list', 'sdlc/alpha_2')).toBe('');
    expect(git(repo, 'rev-parse', 'sdlc/alpha')).toBe(tip);
    expect(r.stdout).toContain(`To get the branch back: git branch sdlc/alpha_2 ${moved}`);
  });

  test('discard with a worktree that names no branch: it says the name is the record\'s, and deletes that one branch only', async () => {
    const { wt, tip } = await finishedRunWithWork();
    git(repo, 'branch', 'sdlc/alpha_2', tip);
    git(wt, 'checkout', '-q', '--detach');
    const r = await cli(['discard', 'alpha', '--yes']);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("The branch to delete, sdlc/alpha, is the run record's: the run's worktree does not say which branch it is on.");
    expect(git(repo, 'branch', '--list', 'sdlc/alpha')).toBe('');
    expect(git(repo, 'rev-parse', 'sdlc/alpha_2')).toBe(tip);
  });

  // What the pipeline records after each stage (logs/stage-files.json): the files credited to it, and the tree at the last mark.
  const credit = (wt: string, stages: Record<string, string[]>) => fs.writeFileSync(
    path.join(wt, 'Docs/backlog/alpha/logs/stage-files.json'), JSON.stringify({ marker: { files: {}, head: git(wt, 'rev-parse', 'HEAD') }, stages }));

  // The stage the run stopped at (logs/status.json), which is the only one discard-stage accepts.
  const stoppedAt = (wt: string, stage: string) => {
    const file = path.join(wt, 'Docs/backlog/alpha/logs/status.json');
    let cur: Record<string, unknown> = {};
    try { cur = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* none yet */ }
    fs.writeFileSync(file, JSON.stringify({ ...cur, stage }));
  };

  test('discard-stage deletes the files the stage made but preserves the worktree and branch', async () => {
    expect((await cli(['start', 'alpha'])).status).toBe(0);
    await finished('alpha');
    const wt = path.join(wts, 'alpha');
    fs.writeFileSync(path.join(wt, 'stage-change.txt'), 'temporary\n');
    credit(wt, { Implement: ['stage-change.txt'] });
    stoppedAt(wt, 'Implement');
    const r = await cli(['discard-stage', 'alpha', '--from', 'implement']);
    expect(r.status).toBe(0);
    expect(fs.existsSync(path.join(wt, 'stage-change.txt'))).toBe(false);
    expect(fs.existsSync(wt)).toBe(true);
    expect(git(repo, 'show-ref', '--verify', '--quiet', 'refs/heads/sdlc/alpha')).toBe('');
    expect(r.stdout).toContain('ready to retry');
  });

  test('discard-stage touches only that stage: the documents of the earlier stages stay, and so do the logs', async () => {
    expect((await cli(['start', 'alpha'])).status).toBe(0);
    await finished('alpha');
    const wt = path.join(wts, 'alpha');
    const docs = path.join(wt, 'Docs/backlog/alpha');
    fs.writeFileSync(path.join(docs, 'specs-1.md'), 'spec\n');
    fs.writeFileSync(path.join(docs, 'plan-1.md'), 'plan\n');
    fs.writeFileSync(path.join(docs, 'test-cases-1.md'), 'cases\n');
    fs.writeFileSync(path.join(wt, 'stage-change.txt'), 'temporary\n');
    fs.writeFileSync(path.join(wt, 'in-flight.txt'), 'made after the last mark\n');
    credit(wt, { Spec: ['Docs/backlog/alpha/specs-1.md'], Plan: ['Docs/backlog/alpha/plan-1.md'], 'Red tests': ['Docs/backlog/alpha/test-cases-1.md', 'stage-change.txt', 'Docs/backlog/alpha/specs-1.md'] });
    stoppedAt(wt, 'Red tests');
    const refused = await cli(['discard-stage', 'alpha', '--from', 'plan']);
    expect(refused.status).toBe(2);
    expect(fs.readFileSync(path.join(docs, 'plan-1.md'), 'utf8')).toBe('plan\n');
    const r = await cli(['discard-stage', 'alpha', '--from', 'red-tests']);
    expect(r.status).toBe(0);
    expect(fs.readFileSync(path.join(docs, 'specs-1.md'), 'utf8')).toBe('spec\n'); // credited to Spec as well: not taken back
    expect(fs.readFileSync(path.join(docs, 'plan-1.md'), 'utf8')).toBe('plan\n');
    expect(fs.existsSync(path.join(docs, 'test-cases-1.md'))).toBe(false);
    expect(fs.existsSync(path.join(wt, 'stage-change.txt'))).toBe(false);
    expect(fs.existsSync(path.join(wt, 'in-flight.txt'))).toBe(false); // changed since the last mark: the stage in progress
    expect(fs.existsSync(path.join(docs, 'logs/status.json'))).toBe(true);
    const marks = JSON.parse(fs.readFileSync(path.join(docs, 'logs/stage-files.json'), 'utf8'));
    expect(Object.keys(marks.stages).sort()).toEqual(['Plan', 'Spec']); // Red tests is forgotten
    expect(JSON.parse(fs.readFileSync(path.join(docs, 'logs/status.json'), 'utf8'))).toMatchObject({ stage: 'Red tests', state: 'ready', resume_from: 'red-tests' }); // the run stays at Red tests, the next to run
    // Plan is now the last stage that ran, so it can go next; Red tests and later stages cannot
    expect((await cli(['discard-stage', 'alpha', '--from', 'implement'])).status).toBe(2);
    expect((await cli(['discard-stage', 'alpha', '--from', 'red-tests'])).status).toBe(2);
    expect(fs.readFileSync(path.join(docs, 'plan-1.md'), 'utf8')).toBe('plan\n');
    expect((await cli(['discard-stage', 'alpha', '--from', 'plan'])).status).toBe(0);
    expect(fs.existsSync(path.join(docs, 'plan-1.md'))).toBe(false);
    expect(fs.readFileSync(path.join(docs, 'specs-1.md'), 'utf8')).toBe('spec\n');
    expect(JSON.parse(fs.readFileSync(path.join(docs, 'logs/status.json'), 'utf8'))).toMatchObject({ stage: 'Plan', state: 'ready', resume_from: 'plan' });
    expect(Object.keys(JSON.parse(fs.readFileSync(path.join(docs, 'logs/stage-files.json'), 'utf8')).stages)).toEqual(['Spec']);
    expect((await cli(['discard-stage', 'alpha', '--from', 'spec'])).status).toBe(0);
    expect(fs.existsSync(path.join(docs, 'specs-1.md'))).toBe(false);
    expect(JSON.parse(fs.readFileSync(path.join(docs, 'logs/status.json'), 'utf8'))).toMatchObject({ stage: 'Spec', state: 'ready', resume_from: 'spec' });
    expect((await cli(['discard-stage', 'alpha'])).status).toBe(2); // nothing before Spec is left to discard
  });

  test('discard-stage refuses an unrelated directory at the worktree path, as discard does', async () => {
    const wt = path.join(wts, 'alpha');
    const logs = path.join(wt, 'Docs/backlog/alpha/logs');
    fs.mkdirSync(logs, { recursive: true });
    fs.writeFileSync(path.join(logs, 'status.json'), JSON.stringify({ stage: 'Implement' }));
    fs.writeFileSync(path.join(logs, 'stage-files.json'), JSON.stringify({ marker: null, stages: { Implement: ['notes.txt'] } }));
    fs.writeFileSync(path.join(wt, 'notes.txt'), 'personal notes');
    const r = await cli(['discard-stage', 'alpha', '--from', 'implement']);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(wt);
    expect(fs.readFileSync(path.join(wt, 'notes.txt'), 'utf8')).toBe('personal notes');
  });

  test('discard-stage never deletes a path stage-files.json puts outside the worktree', async () => {
    expect((await cli(['start', 'alpha'])).status).toBe(0);
    await finished('alpha');
    const wt = path.join(wts, 'alpha');
    const outside = path.join(wts, 'outside.txt');
    fs.writeFileSync(outside, 'keep me\n');
    credit(wt, { Implement: ['../outside.txt'] });
    stoppedAt(wt, 'Implement');
    const r = await cli(['discard-stage', 'alpha', '--from', 'implement']);
    expect(fs.readFileSync(outside, 'utf8')).toBe('keep me\n');
    expect(r.status).toBe(1);
  });

  // A stopped run's status as the pipeline leaves it: the stage, the stop's state and the stage it said to resume at.
  const stopped = (wt: string, slug: string, stage: string, state: string, resumeFrom: string) => fs.writeFileSync(
    path.join(wt, `Docs/backlog/${slug}/logs/status.json`), JSON.stringify({ slug, state, stage, attempt: '2/2', note: 'waiting', resume_from: resumeFrom }));

  test('discarding a failed stage keeps the run at that stage, ready to retry it: the stage before is not shown as stopped', async () => {
    await cli(['start', 'fail-one']);
    expect(await finished('fail-one')).toMatchObject({ exit_code: '1' });
    const wt = record('fail-one').worktree;
    fs.writeFileSync(path.join(wt, 'red.test.txt'), 'red\n');
    fs.writeFileSync(path.join(wt, 'Docs/backlog/fail-one/logs/stage-files.json'), JSON.stringify({ marker: { files: {}, head: git(wt, 'rev-parse', 'HEAD') }, stages: { Spec: ['a'], Plan: ['b'], 'Red tests': ['red.test.txt'] } }));
    stopped(wt, 'fail-one', 'Red tests', 'failed', 'plan');
    const ctx = runContext(repo, baseEnv());
    expect(runView(ctx, 'fail-one', { changes: false, checkPr: false }).state).toBe('failed');

    expect((await cli(['discard-stage', 'fail-one', '--from', 'red-tests'])).status).toBe(0);
    const v = runView(ctx, 'fail-one', { changes: false, checkPr: false });
    expect(v.state).toBe('ready');
    expect(v.stage).toBe('Red tests');
    expect(v.resumeFrom).toBe('red-tests');
    expect(v.recovery).toBeNull();
    expect(v.discardedStage?.stage).toBe('Red tests');
    expect(v.note).toBe('');
    expect(v.attempt).toBe('');
    expect(v.discardable).toBe('Plan'); // the last stage that ran; its work is kept until it is discarded too
    expect(v.stageFiles.Plan).toEqual(['b']);
    // discarding Plan next moves the run to Plan, ready to retry it; Spec is then the one that can go
    expect((await cli(['discard-stage', 'fail-one', '--from', 'plan'])).status).toBe(0);
    expect(runView(ctx, 'fail-one', { changes: false, checkPr: false })).toMatchObject({ state: 'ready', stage: 'Plan', resumeFrom: 'plan', discardable: 'Spec', recovery: null });
  });

  test('discarding a paused stage keeps the run at that stage, ready, not waiting; a new start ends it', async () => {
    await cli(['start', 'pause-one']);
    expect(await finished('pause-one')).toMatchObject({ exit_code: '2' });
    const wt = record('pause-one').worktree;
    fs.writeFileSync(path.join(wt, 'Docs/backlog/pause-one/logs/stage-files.json'), JSON.stringify({ marker: { files: {}, head: git(wt, 'rev-parse', 'HEAD') }, stages: { Spec: ['a'], Plan: ['b'] } }));
    stopped(wt, 'pause-one', 'Plan', 'paused', 'plan');
    expect((await cli(['discard-stage', 'pause-one', '--from', 'plan'])).status).toBe(0);
    const ctx = runContext(repo, baseEnv());
    expect(runView(ctx, 'pause-one', { changes: false, checkPr: false })).toMatchObject({ state: 'ready', stage: 'Plan', resumeFrom: 'plan', recovery: null, discardable: 'Spec' });

    // a run started after the discard is not ready, even while status.json still says so
    await new Promise(r => setTimeout(r, 1100));
    await cli(['start', 'pause-one']);
    await finished('pause-one');
    expect(runView(ctx, 'pause-one', { changes: false, checkPr: false }).state).toBe('paused');
  });

  test('a start after discard takes nothing from an older run branch that is still there', async () => {
    const { wt } = await finishedRunWithWork();
    // The run moved to a second branch, so Discard removes only that one and the first attempt's branch stays.
    git(wt, 'checkout', '-q', '-b', 'sdlc/alpha_2');
    expect((await cli(['discard', 'alpha', '--yes'])).status).toBe(0);
    const old = git(repo, 'rev-parse', 'sdlc/alpha');
    const origin = path.join(tmp, 'origin.git');
    git(repo, 'clone', '-q', '--bare', repo, origin);
    git(repo, 'remote', 'add', 'origin', origin);
    git(repo, 'fetch', '-q', 'origin');

    expect((await cli(['start', 'alpha'])).status).toBe(0);
    await finished('alpha');
    expect(record('alpha').branch).not.toBe('sdlc/alpha');
    expect(fs.existsSync(path.join(record('alpha').worktree, 'stray.txt'))).toBe(false);
    expect(git(repo, 'rev-parse', 'sdlc/alpha')).toBe(old);
    // the new branch follows nothing yet, or the pipeline would take it for one deleted from GitHub
    expect(git(repo, 'for-each-ref', '--format=%(upstream)', `refs/heads/${record('alpha').branch}`)).toBe('');
  });

  test('a refused start after discard does not send the retry to the discarded branch', async () => {
    expect((await cli(['start', 'alpha'])).status).toBe(0);
    await finished('alpha');
    const wt = record('alpha').worktree;
    fs.writeFileSync(path.join(wt, 'Docs/backlog/alpha/work.md'), 'work\n');
    git(wt, 'add', 'Docs/backlog/alpha/work.md');
    git(wt, 'commit', '-q', '-m', 'feat(alpha): work');
    const tip = git(repo, 'rev-parse', 'sdlc/alpha');
    const origin = path.join(tmp, 'origin.git');
    git(tmp, 'init', '-q', '--bare', origin);
    git(repo, 'remote', 'add', 'origin', origin);
    git(repo, 'push', '-q', 'origin', 'sdlc/alpha');
    expect((await cli(['discard', 'alpha', '--yes'])).status).toBe(0);

    // The next start is refused by the parallel cap, which records an exited run with no worktree.
    expect((await cli(['start', 'slow-one'], { SDLC_MAX_PARALLEL: '1' })).status).toBe(0);
    await sleeping('slow-one');
    expect((await cli(['start', 'alpha'], { SDLC_MAX_PARALLEL: '1' })).status).toBe(3);
    expect(record('alpha')).toMatchObject({ worktree: '', state: 'exited' });
    expect((await cli(['stop', 'slow-one'])).status).toBe(0);

    // The retry must not take the discarded branch (still on origin) for this attempt's.
    expect((await cli(['start', 'alpha'])).status).toBe(0);
    await finished('alpha');
    expect(record('alpha').branch).not.toBe('sdlc/alpha');
    expect(fs.existsSync(path.join(record('alpha').worktree, 'Docs/backlog/alpha/work.md'))).toBe(false);
    expect(git(origin, 'rev-parse', 'sdlc/alpha')).toBe(tip);
  });

  test('a branch put back after discard, with the saved command, is continued', async () => {
    const { tip } = await finishedRunWithWork();
    expect((await cli(['discard', 'alpha', '--yes'])).status).toBe(0);
    git(repo, 'branch', 'sdlc/alpha', tip);

    expect((await cli(['start', 'alpha'])).status).toBe(0);
    await finished('alpha');
    expect(record('alpha').branch).toBe('sdlc/alpha');
    expect(fs.existsSync(path.join(record('alpha').worktree, 'stray.txt'))).toBe(true);
  });

  test('discard works when the worktree was deleted by hand, and uses the record\'s path when the settings changed', async () => {
    const { wt } = await finishedRunWithWork();
    fs.rmSync(wt, { recursive: true, force: true });
    expect((await cli(['discard', 'alpha', '--yes'])).status).toBe(0);
    expect(git(repo, 'branch', '--list', 'sdlc/alpha')).toBe('');
    expect(git(repo, 'worktree', 'list').split('\n')).toHaveLength(1);

    const other = path.join(tmp, 'other');
    await cli(['start', 'fail-one']);
    await finished('fail-one');
    const old = record('fail-one').worktree;
    // the worktree base moved since the run started: the record still finds the old worktree
    expect((await cli(['changes', 'fail-one'], { SDLC_WT_BASE: other })).stdout).toBe('0 0\n');
    const r = await cli(['discard', 'fail-one', '--yes'], { SDLC_WT_BASE: other });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain(`worktree ${old}`);
    expect(fs.existsSync(old)).toBe(false);
    expect(git(repo, 'worktree', 'list').split('\n')).toHaveLength(1);
  });

  test('a running pipeline: discard refuses it (exit 4), restart replaces it, discard --yes --stop stops and deletes it', async () => {
    await cli(['start', 'slow-one']);
    await sleeping('slow-one');
    const oldPid = record('slow-one').pid;

    expect((await cli(['discard', 'slow-one', '--yes'])).status).toBe(4);
    expect((await cli(['discard', 'slow-one', '--stop'])).status).toBe(6);
    expect(alive(oldPid)).toBe(true);

    expect((await cli(['restart', 'slow-one', '--yes'])).status).toBe(0);
    expect(alive(oldPid)).toBe(false);
    await until(() => record('slow-one').pid !== oldPid && sleeping('slow-one'));
    expect(record('slow-one').interrupted).toBe(false);

    const pid = record('slow-one').pid;
    const sleepPid = Number(fs.readFileSync(path.join(wts, 'slow-one/sleep.pid'), 'utf8'));
    expect((await cli(['discard', 'slow-one', '--yes', '--stop'])).status).toBe(0);
    expect(alive(pid)).toBe(false);
    await until(() => !alive(sleepPid));
    expect(fs.existsSync(path.join(wts, 'slow-one'))).toBe(false);
    expect(git(repo, 'branch', '--list', 'sdlc/slow-one')).toBe('');
    expect(hasRecord('slow-one')).toBe(false);
  });

  test('restart needs --yes (exit 6); with it the run starts again from scratch, unless the item is already merged (exit 5)', async () => {
    expect((await cli(['restart', 'alpha'])).status).toBe(0); // nothing to discard: it simply starts
    await finished('alpha');
    const { wt, tip } = addWork();
    expect((await cli(['restart', 'alpha'])).status).toBe(6);
    expect(fs.existsSync(path.join(wt, 'stray.txt'))).toBe(true);

    const r = await cli(['restart', 'alpha', '--yes', '--from', 'spec']);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain(`git branch sdlc/alpha ${tip}`);
    await finished('alpha');
    expect(fs.existsSync(path.join(wt, 'stray.txt'))).toBe(false);
    expect(fs.existsSync(path.join(wt, 'uncommitted.txt'))).toBe(false);
    expect(ranLines(wt)).toHaveLength(1);
    expect(ranLines(wt)[0]).toContain('args=--from spec');
    expect(git(repo, 'rev-parse', 'sdlc/alpha')).toBe(git(repo, 'rev-parse', 'main'));

    addWork();
    git(repo, ...MERGED('alpha'));
    expect((await cli(['restart', 'alpha', '--yes'])).status).toBe(5);
    expect(fs.existsSync(path.join(wt, 'stray.txt'))).toBe(true);
  });
});

describe('watch', () => {
  const writeStatus = (dir: string, slug: string, text: string) => {
    fs.mkdirSync(path.join(dir, 'Docs/backlog', slug, 'logs'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'Docs/backlog', slug, 'logs/status.json'), `${text}\n`);
  };

  test('shows the status.json, run state, files and last 5 run.out lines of the worktree, or of a run in place', async () => {
    expect((await cli(['watch'])).status).toBe(2);
    expect((await cli(['watch', 'Bad'])).status).toBe(2);
    let r = await cli(['watch', 'alpha']);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('No pipeline for alpha');

    writeStatus(repo, 'alpha', '{"slug":"alpha","state":"in-place"}');
    r = await cli(['watch', 'alpha']);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('{"slug":"alpha","state":"in-place"}');

    await cli(['start', 'alpha']);
    await finished('alpha');
    const wt = record('alpha').worktree;
    writeStatus(wt, 'alpha', '{"slug":"alpha","stage":"Red tests"}');
    fs.writeFileSync(path.join(wt, 'in-worktree.txt'), 'x');
    fs.writeFileSync(path.join(repo, 'in-main-tree.txt'), 'x');
    fs.writeFileSync(path.join(wt, 'Docs/backlog/alpha/logs/run.out'), `${Array.from({ length: 9 }, (_, i) => `line${i + 1}`).join('\n')}\n`);
    r = await cli(['watch', 'alpha']);
    expect(r.status).toBe(0);
    const lines = r.stdout.trim().split('\n');
    expect(lines[0]).toBe('{"slug":"alpha","stage":"Red tests"}');
    expect(lines[1]).toBe('run: finished, exit code 0');
    expect(r.stdout).toContain('?? in-worktree.txt');
    expect(r.stdout).not.toContain('in-main-tree.txt');
    expect(lines.slice(-6)).toEqual(['--- run.out (last 5 lines)', 'line5', 'line6', 'line7', 'line8', 'line9']);

    for (const bad of ['abc', '0', '-1']) expect([bad, (await cli(['watch', 'alpha', '--follow', bad])).status]).toEqual([bad, 2]);
    expect((await cli(['watch', 'alpha', '7'])).status).toBe(2); // seconds without --follow
  });

  test('--follow refreshes until the run ends', async () => {
    await cli(['start', 'slow-one']);
    await sleeping('slow-one');
    let stdout = '';
    const watching = main(['watch', 'slow-one', '--follow', '0.1'], { out: t => { stdout += `${t}\n`; }, err: () => {}, env: baseEnv(), cwd: repo });
    await until(() => stdout.split('\x1b[2J').length - 1 >= 2);
    expect(stdout).toContain('{"slug":"slow-one","state":"running"}');
    await cli(['stop', 'slow-one']);
    expect(await watching).toBe(0);
    expect(stdout.trim().split('\n').some(l => l.includes('run: interrupted (stopped by the user or a signal)'))).toBe(true);
  });
});

describe('changes', () => {
  const writeIn = (dir: string, rel: string) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), 'x\n');
  };
  const commit = (dir: string, msg: string) => { git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', msg); };
  async function pipeline(slug: string) {
    await cli(['start', slug]);
    await finished(slug);
    return record(slug).worktree as string;
  }

  test('counts committed, uncommitted and renamed files in the worktree; --json lists them; errors for an unknown or deleted worktree', async () => {
    const a = await pipeline('alpha');
    writeIn(a, 'a.txt'); writeIn(a, 'b.txt');
    commit(a, 'two files');
    writeIn(a, 'c.txt');
    fs.appendFileSync(path.join(a, 'Docs/backlog/alpha/brief.md'), 'more\n');
    writeIn(repo, 'in-main-tree.txt');
    expect(await cli(['changes', 'alpha'])).toEqual({ status: 0, stdout: '4 2\n', stderr: '' });
    expect((await cli(['changes', 'alpha'], {}, a)).stdout).toBe('4 2\n'); // from inside the worktree: the same numbers
    const j = JSON.parse((await cli(['changes', '--json', 'alpha'])).stdout);
    expect(j).toEqual({ slug: 'alpha', worktree: a, changed: 4, uncommitted: 2, files: ['Docs/backlog/alpha/brief.md', 'a.txt', 'b.txt', 'c.txt'] });

    const f = await pipeline('fail-one');
    git(f, 'mv', 'Docs/backlog/fail-one/brief.md', 'Docs/backlog/fail-one/renamed.md');
    writeIn(f, 'my notes.txt');
    expect(JSON.parse((await cli(['changes', 'fail-one', '--json'])).stdout)).toMatchObject({
      changed: 2, uncommitted: 2, files: ['Docs/backlog/fail-one/renamed.md', 'my notes.txt'],
    });

    let r = await cli(['changes', 'ghost']);
    expect([r.status, r.stdout, r.stderr]).toEqual([1, '', 'No pipeline for ghost\n']);
    expect((await cli(['changes', 'Bad'])).status).toBe(2);
    expect((await cli(['changes', 'alpha', 'beta'])).stderr).toContain('usage: ai-sdlc-helper changes');

    // --all: every recorded run in one JSON line, an error for one that cannot be counted
    fs.rmSync(f, { recursive: true, force: true });
    r = await cli(['changes', '--all']);
    expect(r.status).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual({ runs: { alpha: { changed: 4, uncommitted: 2 }, 'fail-one': { error: 'Worktree for fail-one is gone' } } });
    r = await cli(['changes', '--all', 'alpha', 'ghost']);
    expect(JSON.parse(r.stdout)).toEqual({ runs: { alpha: { changed: 4, uncommitted: 2 }, ghost: { error: 'No pipeline for ghost' } } });
    expect((await cli(['changes', '--all', 'Bad'])).status).toBe(2);

    // the snapshot sub-commands still work beside the run forms
    const baseline = path.join(tmp, 'baseline.json');
    expect((await cli(['changes', 'snapshot', baseline])).status).toBe(0);
    expect(JSON.parse(fs.readFileSync(baseline, 'utf8')).files).toHaveProperty(['in-main-tree.txt']);
  });

  test('counts against the base in the record', async () => {
    const a = await pipeline('alpha');
    git(repo, 'branch', 'root', 'main');
    writeIn(a, 'w.txt'); commit(a, 'w');
    fs.writeFileSync(path.join(repo, 'm.txt'), 'm\n'); commit(repo, 'main moves');
    expect((await cli(['changes', 'alpha'])).stdout).toBe('1 0\n');
    const f = path.join(reg(), 'alpha.json');
    fs.writeFileSync(f, JSON.stringify({ ...record('alpha'), base: 'no-such-ref' }));
    expect((await cli(['changes', 'alpha'])).stdout).toBe('0 0\n');
  });
});

describe('permit and --project', () => {
  test('permit decides in the run\'s worktree, also from another checkout; always saves the rule in the run\'s project (an older record: the main working tree)', async () => {
    const runner = path.join(tmp, 'runner');
    git(repo, 'worktree', 'add', '-q', '--detach', runner, 'main');
    const wt = path.join(tmp, 'wts', 'alpha');
    const state = path.join(wt, 'Docs/backlog/alpha/logs/permissions.json');
    fs.mkdirSync(path.dirname(state), { recursive: true });
    fs.writeFileSync(state, JSON.stringify({ pending: [{ stage: 'red-tests', tool: 'Bash', detail: 'cd x && ls', rule: 'Bash(cd:*)', protected: false }], allow: [], bypass: [], denied: [] }));
    fs.mkdirSync(reg(), { recursive: true });
    fs.writeFileSync(path.join(reg(), 'alpha.json'), JSON.stringify({ slug: 'alpha', worktree: wt, pid: 0, state: 'exited', exit_code: '2' }));

    const r = await cli(['permit', 'alpha', 'always', 'all'], { SDLC_WT_BASE: path.join(tmp, 'elsewhere') }, runner);
    expect([r.status, r.stdout]).toEqual([0, '0\n']);
    expect(JSON.parse(fs.readFileSync(state, 'utf8')).allow).toEqual(['Bash(cd:*)']);
    expect(JSON.parse(fs.readFileSync(path.join(repo, '.claude/sdlc-permissions.json'), 'utf8')).allow).toEqual(['Bash(cd:*)']);
    expect(fs.existsSync(path.join(runner, '.claude/sdlc-permissions.json'))).toBe(false);
    expect((await cli(['permit', 'ghost', 'allow'], {}, runner)).stderr).toContain('No pipeline for ghost');
  });

  test('--project names a registered project, from any folder', async () => {
    fs.mkdirSync(cfg, { recursive: true });
    fs.writeFileSync(path.join(cfg, 'projects.json'), JSON.stringify({ version: 1, projects: [{ name: 'demo', path: repo, addedAt: 'x' }] }));
    const away = fs.realpathSync(os.tmpdir());
    expect((await cli(['start', 'alpha', '--project', 'demo'], {}, away)).status).toBe(0);
    await finished('alpha');
    expect((await cli(['status', '--project', 'demo'], {}, away)).stdout).toMatch(/^exited\s+alpha/m);
    expect((await cli(['changes', 'alpha', '--project', 'demo'], {}, away)).stdout).toBe('0 0\n');
    const r = await cli(['status', '--project', 'nope'], {}, away);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('"nope" is not a registered project');
    expect((await cli(['status', '--project'], {}, away)).status).toBe(2);
  });
});

describe('the pipeline command', () => {
  test('is this tool\'s own `pipeline`, or the command line in AI_SDLC_HELPER_PIPELINE_CMD', () => {
    const own = pipelineArgv('alpha', 'review', {});
    expect(own[0]).toBe(process.execPath);
    expect(own[1]).toMatch(/[/\\]bin\.js$/);
    expect(own.slice(2)).toEqual(['pipeline', 'alpha', '--from', 'review']);
    expect(pipelineArgv('alpha', undefined, { AI_SDLC_HELPER_PIPELINE_CMD: 'my-pipeline --x' })).toEqual(['sh', '-c', 'my-pipeline --x "$@"', 'sh', 'alpha']);
  });
});

describe('a project that is one worktree of a bigger repository', () => {
  test('uses its own settings (base, backlog item), and a run worktree maps back to it, also for saved rules', async () => {
    // another checkout of the same repository, on its own branch, with settings that start runs from that branch
    const trial = path.join(tmp, 'trial');
    git(repo, 'worktree', 'add', '-q', '-b', 'trial', trial, 'main');
    fs.writeFileSync(path.join(trial, 'sdlc.config.json'), JSON.stringify({ ...SETTINGS, git: { base: 'trial' } }));
    fs.mkdirSync(path.join(trial, 'Docs/backlog/trial-only'), { recursive: true });
    fs.writeFileSync(path.join(trial, 'Docs/backlog/trial-only/brief.md'), '# trial-only\n');
    git(trial, 'add', '-A');
    git(trial, 'commit', '-q', '-m', 'trial settings');
    const trialTip = git(trial, 'rev-parse', 'HEAD');

    const r = await cli(['start', 'trial-only'], {}, trial);
    expect([r.status, r.stderr]).toEqual([0, '']);
    const rec = await finished('trial-only');
    expect(rec).toMatchObject({ base: 'trial', root: trial, exit_code: '0' });
    const wt = path.join(wts, 'trial-only');
    expect(git(wt, 'merge-base', '--is-ancestor', trialTip, 'HEAD')).toBe('');

    // from inside the run's worktree, commands work on the checkout that started it, not on the main working tree
    expect(projectRoot(wt)).toBe(trial);
    expect(projectRoot(trial)).toBe(trial);
    expect(projectRoot(repo)).toBe(repo);
    expect(repoRulesFile(wt)).toBe(path.join(trial, '.claude/sdlc-permissions.json'));
    const st = await cli(['status'], {}, wt);
    expect(st.stdout).toMatch(/exited +trial-only/);
  });
});

describe('runs of other checkouts of the repository', () => {
  test('status and changes --all list this project\'s runs only; a record without a root belongs to the main working tree', async () => {
    fs.mkdirSync(reg(), { recursive: true });
    const other = path.join(tmp, 'other-checkout');
    git(repo, 'worktree', 'add', '-q', '-b', 'other', other, 'main');
    fs.writeFileSync(path.join(reg(), 'mine.json'), JSON.stringify({ slug: 'mine', worktree: '', pid: 0, state: 'exited', exit_code: '0', root: repo }));
    fs.writeFileSync(path.join(reg(), 'legacy.json'), JSON.stringify({ slug: 'legacy', worktree: '', pid: 0, state: 'exited', exit_code: '2' }));
    fs.writeFileSync(path.join(reg(), 'theirs.json'), JSON.stringify({ slug: 'theirs', worktree: '', pid: 0, state: 'exited', exit_code: '0', root: other }));
    const slugs = (out: string) => out.split('\n').filter(Boolean).map(l => l.trim().split(/\s+/)[1]).sort();
    expect(slugs((await cli(['status'])).stdout)).toEqual(['legacy', 'mine']);
    expect(slugs((await cli(['status'], {}, other)).stdout)).toEqual(['theirs']);
    expect(JSON.parse((await cli(['status', '--json'], {}, other)).stdout).map((r: { slug: string }) => r.slug)).toEqual(['theirs']);
  });

  test('pipelineEnv passes SDLC_AUTO_ACCEPT to the pipeline while stripping CONTROL_ENV', () => {
    const ctx = {
      root: repo,
      env: { SDLC_AUTO_ACCEPT: '1', SDLC_BASE: 'main', SDLC_WT_BASE: '../wts', FROM: 'plan', OTHER_VAR: 'val' },
    } as any;
    const env = pipelineEnv(ctx, 'item-slug');
    expect(env.SDLC_AUTO_ACCEPT).toBe('1');
    expect(env.OTHER_VAR).toBe('val');
    expect(env.SDLC_SLUG).toBe('item-slug');
    expect(env.SDLC_BASE).toBeUndefined();
    expect(env.SDLC_WT_BASE).toBeUndefined();
    expect(env.FROM).toBeUndefined();
  });

  test('a run started from another branch (SDLC_BASE) gives the pipeline that branch as its git.base, for its pull request, push check and conflicts', () => {
    const env = pipelineEnv(runContext(repo, { ...baseEnv(), SDLC_BASE: 'feat/ui' }), 'item-slug');
    expect(env.SDLC_BASE).toBeUndefined();
    expect(resolve(repo, { env }).config?.git.base).toBe('feat/ui');
    const plain = pipelineEnv(runContext(repo, { ...baseEnv(), SDLC_RUN_BASE: 'stale' }), 'item-slug');
    expect(resolve(repo, { env: plain }).config?.git.base).toBeNull();
  });
});

describe('undo last start', () => {
  test('puts the branch, the files and the record back as they were before the last start, and saves what it threw away', async () => {
    expect((await cli(['start', 'alpha'])).status).toBe(0);
    await finished('alpha');
    const wt = path.join(wts, 'alpha');
    // Work that exists before the start that gets undone: a commit, an uncommitted edit and an untracked file.
    fs.writeFileSync(path.join(wt, 'kept.txt'), 'one\n');
    git(wt, 'add', 'kept.txt'); git(wt, 'commit', '-q', '-m', 'earlier work');
    const head = git(wt, 'rev-parse', 'HEAD');
    fs.writeFileSync(path.join(wt, 'kept.txt'), 'one edited\n');
    fs.writeFileSync(path.join(wt, 'notes.txt'), 'untracked\n');
    git(wt, 'update-ref', 'refs/sdlc-checkpoints/alpha', head);
    const before = record('alpha');
    expect((await cli(['start', 'alpha', '--from', 'implement'])).status).toBe(0);
    expect(git(wt, 'rev-parse', `refs/sdlc-checkpoint-history/alpha/${head}`)).toBe(head);
    await finished('alpha');
    // What that start did: a commit, an edit, a deleted file and a new file.
    fs.writeFileSync(path.join(wt, 'kept.txt'), 'overwritten\n');
    git(wt, 'commit', '-qam', 'the wrong stage');
    fs.rmSync(path.join(wt, 'notes.txt'));
    fs.writeFileSync(path.join(wt, 'new.txt'), 'made by the wrong stage\n');
    const ctx = runContext(repo, baseEnv());
    expect(readCheckpoint(ctx, 'alpha')?.head).toBe(head);

    const r = await undoLast(ctx, 'alpha', { stop: true });
    expect(r.code).toBe(0);
    expect(git(wt, 'rev-parse', 'HEAD')).toBe(head);
    expect(fs.readFileSync(path.join(wt, 'kept.txt'), 'utf8')).toBe('one edited\n');
    expect(fs.readFileSync(path.join(wt, 'notes.txt'), 'utf8')).toBe('untracked\n');
    expect(fs.existsSync(path.join(wt, 'new.txt'))).toBe(false);
    expect(record('alpha').started).toBe(before.started);
    // The undone state is kept, and a second undo has nothing to undo.
    expect(git(wt, 'show', 'refs/sdlc-checkpoints/alpha-undone:new.txt')).toBe('made by the wrong stage');
    expect((await undoLast(ctx, 'alpha')).code).toBe(1);
  });

  test('a first start has nothing to undo', async () => {
    expect((await cli(['start', 'alpha'])).status).toBe(0);
    await finished('alpha');
    expect((await undoLast(runContext(repo, baseEnv()), 'alpha')).code).toBe(1);
  });

  test('discard forgets its checkpoint: a start in a fresh worktree offers no undo of the discarded run', async () => {
    expect((await cli(['start', 'alpha'])).status).toBe(0);
    await finished('alpha');
    // A second start of the same worktree saves a checkpoint.
    expect((await cli(['start', 'alpha'])).status).toBe(0);
    await finished('alpha');
    const ctx = runContext(repo, baseEnv());
    expect(readCheckpoint(ctx, 'alpha')).not.toBeNull();

    expect((await cli(['discard', 'alpha', '--yes'])).status).toBe(0);
    // The start after a discard makes a new worktree, which takes no checkpoint: the old one must not come back.
    expect((await cli(['start', 'alpha'])).status).toBe(0);
    await finished('alpha');
    expect(runView(ctx, 'alpha', { changes: false, checkPr: false }).undo).toBeNull();
    const undone = await undoLast(ctx, 'alpha');
    expect(undone.code).toBe(1);
    expect(undone.err.join('\n')).toContain('Nothing to undo');
  });
});

describe('a run that moved to a new branch', () => {
  test('the record names the worktree\'s branch: at the end of a run that moved, and at a later start', async () => {
    const stub = path.join(tmp, 'move-stub.sh');
    fs.writeFileSync(stub, '#!/bin/sh\ngit checkout -q -b "sdlc/${1}_2"\n', { mode: 0o755 });
    expect((await cli(['start', 'alpha'], { AI_SDLC_HELPER_PIPELINE_CMD: `sh ${stub}` })).status).toBe(0);
    const wt = path.join(wts, 'alpha');
    const rec = await finished('alpha');
    expect(git(wt, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('sdlc/alpha_2');
    expect(rec.branch).toBe('sdlc/alpha_2');

    // Started again, the worktree is still on the moved branch, so the new record and the message say so.
    const r = await cli(['start', 'alpha']);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain(`in ${wt} on sdlc/alpha_2`);
    expect((await finished('alpha')).branch).toBe('sdlc/alpha_2');
    expect(git(repo, 'branch', '--list', 'sdlc/alpha')).not.toBe('');
  });

  test('a branch that is not the run\'s is not taken for it', async () => {
    expect((await cli(['start', 'alpha'])).status).toBe(0);
    await finished('alpha');
    // sdlc/alpha-2 is the branch an item named alpha-2 would have.
    git(path.join(wts, 'alpha'), 'checkout', '-q', '-b', 'sdlc/alpha-2');
    expect((await cli(['start', 'alpha'])).status).toBe(0);
    expect((await finished('alpha')).branch).toBe('sdlc/alpha');
  });
});
