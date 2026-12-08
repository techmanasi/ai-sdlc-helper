import { spawnSync } from '../trace.js';
import { defaultRegistry } from '../pipeline/harness/registry.js';
import path from 'node:path';
import { exists, readSettings } from '../util.js';
import { codeSearchErrors, codeSearchFor } from '../config/codeSearch.js';
import { nodeRun } from '../config/node.js';
import { agentFor, resolve, type Config } from '../config/settings.js';
import { AGENT_STAGES } from '../pipeline/context.js';
import { opencodeModelsFromPayload } from '../pipeline/harness/opencode/catalog.js';
import { shellArgv, which } from '../shell.js';

/** Runs a program and waits for it; status is null when it could not be started. */
export type Spawn = (cmd: string, args: string[], opts: { cwd?: string; env: NodeJS.ProcessEnv; windowsVerbatimArguments?: boolean; timeoutMs?: number }) =>
  { status: number | null; stdout: string; stderr: string };

export const defaultSpawn: Spawn = (cmd, args, { cwd, env, windowsVerbatimArguments, timeoutMs }) => {
  const r = spawnSync(cmd, args, { cwd, env, encoding: 'utf8', windowsVerbatimArguments, ...(timeoutMs ? { timeout: timeoutMs } : {}) });
  return { status: r.error ? null : r.status, stdout: r.stdout || '', stderr: r.stderr || (r.error ? r.error.message : '') };
};

export interface Check {
  name: string;
  ok: boolean;
  /** A failed required check makes doctor fail; the others are recommendations. */
  required: boolean;
  detail: string;
  /** How to fix it, when it failed. */
  fix?: string;
}

export interface DoctorOptions {
  env?: NodeJS.ProcessEnv;
  spawn?: Spawn;
  /** Finds a program on PATH (default: shell.ts which, with PATHEXT on Windows). */
  which?: (name: string, env: NodeJS.ProcessEnv) => string | null;
  /** The Node running the tool (process.versions.node). */
  nodeVersion?: string;
  /** Run each suite's test command once. */
  runTests?: boolean;
}

export const MIN_NODE = '18.18';

/** How long a sign-in question may take: gh asks the network. */
const SIGN_IN_TIMEOUT_MS = 10_000;
/** The command that says, by its exit code, whether an agent CLI is signed in. agy has none; opencode is checked by its models. */
const AGENT_SIGN_IN: Record<string, { args: string[]; fix: string }> = {
  claude: { args: ['auth', 'status'], fix: 'run claude auth login' },
  codex: { args: ['login', 'status'], fix: 'run codex login' },
  // agy has no status command: listing its models needs a signed-in account.
  agy: { args: ['models'], fix: 'run agy and sign in' },
};

/** The backlog folder: from the resolved settings, else a usable backlogDir in sdlc.config.json, else Docs/backlog. */
export function backlogDirOf(config: Config | null, root: string): string {
  if (config) return config.backlogDir;
  const own = readSettings(root).backlogDir;
  return (typeof own === 'string' && own.replace(/\/+$/, '')) || 'Docs/backlog';
}
const tail = (s: string, n = 5) => s.trim().split('\n').slice(-n).join('\n');

/** Everything the pipeline needs to run on the project at <dir>, checked one by one. */
export function doctor(dir: string, opts: DoctorOptions = {}): Check[] {
  const env = opts.env || process.env;
  const spawn = opts.spawn || defaultSpawn;
  const node = opts.nodeVersion || process.versions.node;
  const checks: Check[] = [];
  const add = (c: Check) => { checks.push(c); };

  const [major, minor] = node.split('.').map(Number);
  add({ name: 'tool Node', ok: major > 18 || (major === 18 && minor >= 18), required: true, detail: `the tool runs on Node ${node} (needs ${MIN_NODE} or newer)`,
    fix: `install Node ${MIN_NODE} or newer for the tool (the project may keep its own version)` });

  const gitV = spawn('git', ['--version'], { env });
  add({ name: 'git', ok: gitV.status === 0, required: true, detail: gitV.status === 0 ? gitV.stdout.trim() : 'git is not on PATH', fix: 'install git' });
  const top = gitV.status === 0 ? spawn('git', ['-C', dir, 'rev-parse', '--show-toplevel'], { env }) : null;
  const isRepo = Boolean(top && top.status === 0);
  const root = isRepo ? path.resolve(top!.stdout.trim()) : dir;
  add({ name: 'git repository', ok: isRepo, required: true, detail: isRepo ? root : `${dir} is not in a git repository`,
    fix: `run git init in ${dir}, or point doctor at a git repository` });

  const { config, errors, warnings } = resolve(root, { env });
  const whichFn = (opts.which || ((name, e) => which(name, { env: e })));
  const used = new Set<string>(config ? [config.agent.harness, ...AGENT_STAGES.map(st => agentFor(config, st).harness)] : env.SDLC_AGENT ? [env.SDLC_AGENT] : []);
  // Recommendations only: a CLI may work with an API key while reporting no sign-in. The output is not repeated (it can
  // name the account), and a question that could not be asked is never read as signed in.
  const signIn = (bin: string, found: string, args: string[], fix: string) => {
    const r = spawn(found, args, { env, timeoutMs: SIGN_IN_TIMEOUT_MS });
    const asked = `${bin} ${args.join(' ')}`;
    add({ name: `${bin} sign-in`, ok: r.status === 0, required: false,
      detail: r.status === 0 ? 'signed in' : r.status === null ? `could not check: ${asked} did not finish` : `not signed in: ${asked} exited ${r.status}`,
      fix });
  };
  const cli = (bin: string, label: string, fix: string) => {
    const found = whichFn(bin, env);
    add({ name: `${label} CLI`, ok: found !== null, required: true, detail: found !== null ? found : `the ${bin} command is not on PATH`, fix });
  };
  const opencodeCli = (found: string | null) => {
    add({ name: 'opencode CLI', ok: found !== null, required: true,
      detail: found !== null ? found : 'the opencode command is not on PATH',
      fix: 'install OpenCode and make sure opencode is on PATH' });
    if (found === null) return;
    const result = spawn(found, ['api', 'get', '/api/model'], { env });
    let count: number | null = null;
    if (result.status === 0) {
      try { count = opencodeModelsFromPayload(JSON.parse(result.stdout)).length; } catch { count = null; }
    }
    add({ name: 'opencode models', ok: count !== null && count > 0, required: false,
      detail: count !== null
        ? (count > 0 ? `${count} OpenCode model${count === 1 ? '' : 's'} reachable` : 'OpenCode is reachable, but no OpenCode Console models were returned')
        : 'OpenCode models are not reachable; the CLI may not be authenticated',
      fix: 'run opencode auth login, then retry model discovery' });
  };

  if (used.size === 0 || (used.size === 1 && used.has('claude'))) {
    const claude = whichFn('claude', env);
    const codex = whichFn('codex', env);
    const agy = whichFn('agy', env);
    const opencode = whichFn('opencode', env);
    if (used.size === 0 && !claude && codex) {
      add({ name: 'codex CLI', ok: true, required: true, detail: codex, fix: '' });
    } else if (used.size === 0 && !claude && agy) {
      add({ name: 'agy CLI', ok: true, required: true, detail: agy, fix: '' });
    } else if (used.size === 0 && !claude && opencode) {
      opencodeCli(opencode);
    } else {
      add({ name: 'claude CLI', ok: claude !== null, required: true,
        detail: claude !== null ? claude : 'the claude command is not on PATH',
        fix: 'install Claude Code (npm install -g @anthropic-ai/claude-code) and make sure claude is on PATH' });
    }
  } else {
    // Every harness the project uses (its default and any agent.stages entry) must be installed.
    if (used.has('claude')) cli('claude', 'claude', 'install Claude Code (npm install -g @anthropic-ai/claude-code) and make sure claude is on PATH');
    if (used.has('codex')) cli('codex', 'codex', 'install OpenAI Codex CLI and make sure codex is on PATH');
    if (used.has('agy')) cli('agy', 'agy', 'install Google Antigravity CLI and make sure agy is on PATH');
    if (used.has('opencode')) opencodeCli(whichFn('opencode', env));
    for (const id of used) {
      const declared = ['claude', 'codex', 'agy', 'opencode'].includes(id) ? undefined : defaultRegistry.get(id);
      if (declared) cli(declared.defaultBinary, id, `install ${declared.name} and make sure ${declared.defaultBinary} is on PATH`);
    }
  }

  for (const [bin, how] of Object.entries(AGENT_SIGN_IN)) {
    const check = checks.find(c => c.name === `${bin} CLI`);
    if (check?.ok) signIn(bin, check.detail, how.args, how.fix);
  }

  const gh = whichFn('gh', env);
  const inCi = config?.tests.fullSuite === 'ci';
  add({ name: 'gh', ok: gh !== null, required: false,
    detail: gh !== null ? gh : `the gh command is not on PATH: no pull requests${inCi ? ', and tests.fullSuite "ci" falls back to the full suite locally' : ''}`,
    fix: 'install the GitHub CLI (https://cli.github.com)' });
  if (gh !== null) signIn('gh', gh, ['auth', 'status'], 'run gh auth login');

  add({ name: 'settings', ok: !errors.length && config !== null, required: true,
    detail: errors.length ? errors.join('; ') : `settings resolve${warnings.length ? ` (${warnings.length} warning${warnings.length > 1 ? 's' : ''})` : ''}`,
    fix: `fix sdlc.config.json (see: ai-sdlc-helper show ${root}); without tests, see: ai-sdlc-helper suggest ${root}` });

  const file = readSettings(root);
  const n = config ? config.node : nodeRun(root, file.node || {}, env);
  add({ name: 'project Node', ok: !n.warning, required: false,
    detail: n.warning || (n.switchTo ? `commands run with Node ${n.switchTo} through ${n.manager}` : `commands run with Node ${n.current}`),
    fix: 'install fnm, Volta or nvm, or set "node": { "version": "current" } in sdlc.config.json' });

  const search = codeSearchFor(root, codeSearchErrors(file).length ? {} : file, env);
  add({ name: 'code indexer', ok: !search.warning, required: false,
    detail: search.codeSearch === 'none' ? (search.warning || 'code search uses Grep and Glob (agent.codeSearch is "none")') : `code search uses ${search.codeSearch}`,
    fix: `see the indexers with: ai-sdlc-helper code-search ${root} --list` });

  if (config && isRepo) {
    const untracked = spawn('git', ['-C', root, 'ls-files', '--others', '--exclude-standard', '--', config.agent.notesDir], { env });
    const files = untracked.status === 0 ? untracked.stdout.split('\n').filter(Boolean) : [];
    add({ name: 'project notes', ok: files.length === 0, required: false,
      detail: files.length ? `untracked in ${config.agent.notesDir}: ${files.join(', ')}; a run in a worktree does not see them` : `${config.agent.notesDir} has no untracked files`,
      fix: `commit ${config.agent.notesDir}, or list it in worktree.link in sdlc.config.json` });
  }

  const backlogDir = backlogDirOf(config, root);
  const index = path.join(root, backlogDir, 'index.md');
  add({ name: 'backlog index', ok: exists(index), required: true, detail: exists(index) ? `${backlogDir}/index.md` : `${backlogDir}/index.md is missing`,
    fix: `run ai-sdlc-helper add ${root}, or create ${backlogDir}/index.md` });

  if (opts.runTests && config) {
    for (const s of config.suites) {
      const a = shellArgv(s.runCmd, { env });
      const r = spawn(a.file, a.args, { cwd: root, env, windowsVerbatimArguments: a.windowsVerbatimArguments });
      add({ name: `tests: ${s.name}`, ok: r.status === 0, required: true,
        detail: r.status === 0 ? `${s.runCmd} passed` : `${s.runCmd} exited ${r.status ?? 'without starting'}${tail(r.stderr || r.stdout) ? `:\n${tail(r.stderr || r.stdout)}` : ''}`,
        fix: `make the suite pass (run it yourself: ${s.runCmd})` });
    }
  }
  return checks;
}

/** Whether every required check passed. */
export const doctorOk = (checks: Check[]): boolean => checks.every(c => c.ok || !c.required);
