// New dependencies: Plan confirms a package's API from its published docs and lists exact versions under
// "## Dependencies" in plan-1.md; Implement starts by installing them. No stage before Implement installs anything.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { wrapCommand } from '../config/node.js';
import type { PackageManager } from '../config/detect.js';
import { runShell } from '../shell.js';
import { exists, shellWord } from '../util.js';
import { at, stamp, stop, type Ctx } from './context.js';
import { keepError } from './errors.js';
import { clock } from './tests-reuse.js';

export interface PlannedDeps { runtime: string[]; dev: string[]; bad: string[] }

const EXACT = /^(@[a-z0-9._~-]+\/)?[a-z0-9._~-]+@[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$/;

/**
 * The packages a plan lists under "## Dependencies", one per line: `- runtime: name@1.2.3` or `- dev: name@1.2.3`
 * (backticks allowed). <bad> holds the entries that do not name an exact version.
 */
export function plannedDeps(planText: string): PlannedDeps {
  const out: PlannedDeps = { runtime: [], dev: [], bad: [] };
  let on = false;
  for (const line of planText.split('\n')) {
    if (line.startsWith('## ')) { on = line.trim() === '## Dependencies'; continue; }
    const m = on && /^[-*] +(runtime|dev): *`?([^` ]+)`?.*$/.exec(line);
    if (!m) continue;
    if (!EXACT.test(m[2])) out.bad.push(m[2]);
    else out[m[1] as 'runtime' | 'dev'].push(m[2]);
  }
  return out;
}

/** The install commands of a package manager: a clean install from the lockfile, and adding exact versions. */
export function installCommands(pm: PackageManager, specs: string[], { dev = false, scripts = false } = {}): { clean: string; add: string } {
  const list = specs.map(shellWord).join(' ');
  const noScripts = scripts ? '' : ' --ignore-scripts';
  switch (pm) {
    case 'pnpm': return { clean: 'pnpm install --frozen-lockfile', add: `pnpm add --save-exact${noScripts}${dev ? ' -D' : ''} ${list}` };
    case 'yarn': return { clean: 'yarn install --frozen-lockfile', add: `yarn add --exact${noScripts}${dev ? ' -D' : ''} ${list}` };
    case 'bun': return { clean: 'bun install --frozen-lockfile', add: `bun add --exact${noScripts}${dev ? ' -d' : ''} ${list}` };
    default: return { clean: 'npm ci --no-audit --no-fund', add: `npm install --save-exact --no-audit --no-fund${noScripts}${dev ? ' -D' : ''} ${list}` };
  }
}

/**
 * Installs the plan's dependencies into the first suite's package, with its package manager and the project's Node.
 * Install scripts are skipped unless SDLC_DEP_SCRIPTS=run. In a worktree, a node_modules that is a link to the main
 * checkout's is first replaced by the worktree's own clean install, so the main checkout's packages never change.
 * <log>/deps.json keeps the planned list and the package files after an install: while they and node_modules are as
 * they were, a restart installs nothing. It begins the 'install' step.
 */
export function installDeps(ctx: Ctx): void {
  // The step begins once, with what this install does: a skip says so on its pill.
  const begin = (detail = '') => ctx.status?.beginStep?.('install-deps', detail);
  const plan = at(ctx, `${ctx.docs}/plan-1.md`);
  if (!exists(plan)) { begin(); return; }
  const deps = plannedDeps(fs.readFileSync(plan, 'utf8'));
  if (deps.bad.length || (!deps.runtime.length && !deps.dev.length)) begin();
  for (const b of deps.bad) ctx.out(`ERROR: dependency '${b}' in ${ctx.docs}/plan-1.md must be name@<exact version>`);
  if (deps.bad.length) stop(ctx, null, 1);
  if (!deps.runtime.length && !deps.dev.length) return;
  const suite = ctx.config.suites[0];
  const dir = path.join(ctx.root, suite.dir);
  const record = at(ctx, `${ctx.log}/deps.json`);
  const modules = path.join(dir, 'node_modules');
  const installed = (): string => depsFingerprint(dir, deps);
  const done = fs.lstatSync(modules, { throwIfNoEntry: false });
  const last = readRecord(record);
  if (last && done?.isDirectory() && last.fingerprint === installed()) {
    begin(`unchanged since ${clock(last.at)}, not reinstalled`);
    ctx.out(`   dependencies unchanged since ${clock(last.at)}: not reinstalled`);
    return;
  }
  begin();
  const node = ctx.config.node;
  const wrap = (cmd: string) => (node.switchTo && node.manager ? wrapCommand(cmd, node.switchTo, node.manager) : cmd);
  const log = at(ctx, `${ctx.log}/deps.log`);
  fs.writeFileSync(log, '');
  const sh = (cmd: string) => {
    const r = runShell(wrap(cmd), { cwd: dir, env: ctx.env, maxBuffer: 64 * 1024 * 1024 });
    fs.appendFileSync(log, `$ ${cmd}\n${r.stdout || ''}${r.stderr || ''}`);
    if (r.status !== 0) stop(ctx, `ERROR: ${cmd.split(' ').slice(0, 2).join(' ')} failed, see ${ctx.log}/deps.log`, 1);
  };
  const scripts = ctx.env.SDLC_DEP_SCRIPTS === 'run';
  if (done?.isSymbolicLink()) {
    ctx.out(`   replacing the shared ${path.posix.join(suite.dir, 'node_modules')} link with this worktree's own install`);
    fs.unlinkSync(modules);
    sh(installCommands(suite.packageManager, []).clean);
  }
  if (deps.runtime.length) {
    ctx.out(`   installing dependencies: ${deps.runtime.join(' ')}`);
    sh(installCommands(suite.packageManager, deps.runtime, { scripts }).add);
  }
  if (deps.dev.length) {
    ctx.out(`   installing dev dependencies: ${deps.dev.join(' ')}`);
    sh(installCommands(suite.packageManager, deps.dev, { dev: true, scripts }).add);
  }
  try { fs.writeFileSync(record, `${JSON.stringify({ fingerprint: installed(), at: stamp() }, null, 2)}\n`); } catch (e) {
    keepError(ctx, 'record the installed dependencies', (e as Error).message);
    ctx.out(`WARNING: could not write ${ctx.log}/deps.json; the next restart installs again (see ${ctx.log}/errors.log)`);
  }
}

const LOCKS = ['package.json', 'package-lock.json', 'npm-shrinkwrap.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lock', 'bun.lockb'];

/** The planned list and the package files of <dir>, as they are after an install. */
function depsFingerprint(dir: string, deps: PlannedDeps): string {
  const h = crypto.createHash('sha1').update(JSON.stringify([deps.runtime, deps.dev]));
  for (const f of LOCKS) {
    const file = path.join(dir, f);
    h.update(`\0${f}\0`);
    if (fs.existsSync(file)) h.update(fs.readFileSync(file));
  }
  return h.digest('hex');
}

function readRecord(file: string): { fingerprint: string; at: string } | null {
  try {
    const r = JSON.parse(fs.readFileSync(file, 'utf8')) as { fingerprint?: unknown; at?: unknown };
    return typeof r.fingerprint === 'string' && typeof r.at === 'string' ? { fingerprint: r.fingerprint, at: r.at } : null;
  } catch { return null; } // no record (the first install) or an unreadable one: install
}
