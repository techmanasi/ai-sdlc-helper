// The checks between stages: the unit tests (through the runner adapters, a failure retried once), the integration
// suite, and test results at another commit.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runSuites, summary, holds, type RunAll } from '../runners/run.js';
import { suiteFiles } from '../runners/files.js';
import { globToRegex } from '../config/globs.js';
import { testRunDefaults } from '../config/settings.js';
import { spawnShell } from '../shell.js';
import type { RunResult } from '../runners/types.js';
import { at, tick, type Ctx } from './context.js';
import { keepError } from './errors.js';
import { checkAllowedFailures, isRedTest, type FailedTest } from './allow-failures.js';
import { redPattern, repairPattern } from './git.js';

const firstLines = (s: string | null, n = 20) => String(s || '').trim().split('\n').slice(0, n).map(l => `      ${l}`).join('\n');

/** A run's result as the agents read it in tests.log: a summary per suite, then each failure with its message. */
export function resultText(results: RunResult[]): string {
  const lines: string[] = [];
  for (const r of results) {
    lines.push(summary(r), `  command: ${r.command}`);
    for (const e of r.suiteErrors) lines.push(`  ERROR ${e.file || '(unknown file)'}: failed to run`, firstLines(e.message, 40));
    for (const t of r.tests.filter(x => x.status === 'failed')) lines.push(`  FAIL  ${t.file} :: ${t.name}`, firstLines(t.message));
    for (const f of r.retried?.flaky || []) lines.push(`  FLAKY ${f.file} :: ${f.name} (failed, then passed on retry)`);
  }
  return `${lines.join('\n')}\n`;
}

/** How the gates run the suites: tests.retry (default true) and tests.maxWorkers (default: the runner's own). */
const testRuns = (ctx: Ctx) => {
  const d = testRunDefaults(ctx.config.tests).pipeline;
  return { retry: d.retry, maxWorkers: d.maxWorkers ?? undefined };
};

/** Writes test output to tests.log and tests.json, reporting any flaky tests. */
function recordResults(ctx: Ctx, r: RunAll, logFile: string): void {
  fs.writeFileSync(logFile, resultText(r.results));
  fs.writeFileSync(at(ctx, `${ctx.log}/tests.json`), `${JSON.stringify(r.merged)}\n`);
  const flaky = r.merged.retried?.flaky || [];
  for (const f of flaky) ctx.out(`WARNING: flaky test failed, then passed on retry; not counted as a failure: ${f.file} :: ${f.name}`);
  if (flaky.length) {
    fs.appendFileSync(at(ctx, `${ctx.log}/flaky-tests.md`), flaky.map(f => `${f.file} :: ${f.name} :: first run: failed :: re-run: passed\n`).join(''));
  }
}

function redShasOf(ctx: Ctx): string[] {
  const shas: string[] = [];
  if (ctx.slug && ctx.git?.findCommits) {
    try { shas.push(...ctx.git.findCommits([redPattern(ctx.slug), repairPattern(ctx.slug)])); } catch { /* ignore */ }
  }
  if (ctx.redSha && !shas.includes(ctx.redSha)) shas.push(ctx.redSha);
  return shas;
}

/**
 * Test files that are known to fail or were introduced/modified for this feature:
 * 1. Failing tests or suite errors recorded in <log>/red.json.
 * 2. Failing tests or suite errors recorded in the previous attempt's <log>/tests.json.
 * 3. Test files modified or added in the task's red-tests / test-repair commits (or ctx.redSha).
 */
export function targetTestFiles(ctx: Ctx): string[] {
  const files = new Set<string>();

  const redPath = at(ctx, `${ctx.log}/red.json`);
  if (fs.existsSync(redPath)) {
    try {
      const data = JSON.parse(fs.readFileSync(redPath, 'utf8'));
      for (const t of data.tests || []) {
        if (t.status === 'failed' && t.file) files.add(t.file);
      }
      for (const e of data.suiteErrors || []) {
        if (e.file) files.add(e.file);
      }
    } catch { /* ignore corrupted */ }
  }

  const testsJsonPath = at(ctx, `${ctx.log}/tests.json`);
  if (fs.existsSync(testsJsonPath)) {
    try {
      const data = JSON.parse(fs.readFileSync(testsJsonPath, 'utf8'));
      for (const t of data.tests || []) {
        if (t.status === 'failed' && t.file) files.add(t.file);
      }
      for (const e of data.suiteErrors || []) {
        if (e.file) files.add(e.file);
      }
    } catch { /* ignore corrupted */ }
  }

  if (ctx.git) {
    for (const sha of redShasOf(ctx)) {
      try {
        const changed = ctx.git.lines('diff', '--name-only', `${sha}^`, sha, '--', ...(ctx.layout?.testPathspecs || []));
        for (const f of changed) {
          if (f.trim()) files.add(f.trim());
        }
      } catch { /* if sha has no parent or git error, ignore */ }
    }
  }

  return [...files].filter(f => fs.existsSync(at(ctx, f)) && ctx.config.suites.some(s => holds(s, f)));
}

/** The test files the working tree adds, changes or deletes against HEAD (before the red commit exists), that a suite holds. */
export function newTestFiles(ctx: Ctx): string[] {
  const changed = ctx.git.lines('ls-files', '-m', '-o', '-d', '--exclude-standard', '--', ...(ctx.layout?.testPathspecs || []));
  return [...new Set(changed.map(f => f.trim()).filter(Boolean))].sort()
    .filter(f => fs.existsSync(at(ctx, f)) && ctx.config.suites.some(s => holds(s, f)));
}

/** Test files added or modified in the working tree or index relative to HEAD (including untracked files) that a suite holds. */
export function fixLoopTestFiles(ctx: Ctx): string[] {
  const specs = ctx.layout?.testPathspecs || [];
  const tracked = ctx.git.tryRun('diff', '--name-only', 'HEAD', '--', ...specs);
  const untracked = ctx.git.lines('ls-files', '--others', '--exclude-standard', '--', ...specs);
  const files = [
    ...(tracked ? tracked.split(/\r?\n/) : []),
    ...untracked,
  ].map(f => f.trim()).filter(Boolean);
  return [...new Set(files)].sort()
    .filter(f => fs.existsSync(at(ctx, f)) && ctx.config.suites.some(s => holds(s, f)));
}

/**
 * The tests that passed in the red gate's run and are new in this Red tests round: every test of a file that is not in
 * <base>, and, in a file that is, each test whose name does not appear in the file's content at <base>. Skipped and todo
 * tests are not passing. Reads <log>/tests.json; when it cannot, says so (keepError and a WARNING) and returns [].
 */
export function newPassingTests(ctx: Ctx, base: string, files: string[]): { file: string; name: string }[] {
  let tests: RunResult['tests'];
  try {
    tests = (JSON.parse(fs.readFileSync(at(ctx, `${ctx.log}/tests.json`), 'utf8')) as RunResult).tests;
    if (!Array.isArray(tests)) throw new Error('tests.json has no tests list');
  } catch (e) {
    keepError(ctx, 'red gate: read the per-test results', (e as Error).message);
    ctx.out(`WARNING: could not read ${ctx.log}/tests.json, so new tests that already pass were not checked (see ${ctx.log}/errors.log)`);
    return [];
  }
  const wanted = new Set(files);
  const baseTitles = new Map<string, BaseTitles | null>();
  const before = (f: string): BaseTitles | null => {
    if (!baseTitles.has(f)) {
      const text = ctx.git.tryRun('show', `${base}:${f}`);
      baseTitles.set(f, text === null ? null : titlesOf(text));
    }
    return baseTitles.get(f)!;
  };
  const found: { file: string; name: string }[] = [];
  for (const t of tests) {
    if (t.status !== 'passed' || !t.file || !wanted.has(t.file)) continue;
    const old = before(t.file);
    const known = old !== null && [t.name, ...leafNames(t.name)].some(n => old.has(n));
    if (!known) found.push({ file: t.file, name: t.name });
  }
  return found;
}

/**
 * The `file :: name` pairs that more than one reported result of <files> carries (each once, with its count), from <log>/tests.json.
 * Skipped and todo tests count too: a name must identify its test. When tests.json cannot be read, says so and returns [].
 */
export function repeatedTestNames(ctx: Ctx, files: string[]): { file: string; name: string; count: number }[] {
  let tests: RunResult['tests'];
  try {
    tests = (JSON.parse(fs.readFileSync(at(ctx, `${ctx.log}/tests.json`), 'utf8')) as RunResult).tests;
    if (!Array.isArray(tests)) throw new Error('tests.json has no tests list');
  } catch (e) {
    keepError(ctx, 'red gate: read the per-test results', (e as Error).message);
    ctx.out(`WARNING: could not read ${ctx.log}/tests.json, so repeated test names were not checked (see ${ctx.log}/errors.log)`);
    return [];
  }
  const wanted = new Set(files);
  const counts = new Map<string, { file: string; name: string; count: number }>();
  for (const t of tests) {
    if (!t.file || !wanted.has(t.file)) continue;
    const key = `${t.file}\0${t.name}`;
    const c = counts.get(key);
    if (c) c.count++; else counts.set(key, { file: t.file, name: t.name, count: 1 });
  }
  return [...counts.values()].filter(c => c.count > 1);
}

interface BaseTitles { has(name: string): boolean }

/** A placeholder in a parameterised title: test.each's %s, %i, %j... and $name, or a template literal's ${...}. */
const PLACEHOLDER = /%[sdifjoOpc#]|\$\{[^}\n]*\}|\$[A-Za-z_][\w.]*/g;

/**
 * The test titles a file's text could hold. A title counts as a whole string literal, read with its escapes undone
 * ('the summariser\\'s union' holds "the summariser's union"). A literal with placeholders ('%s: the run stops',
 * `${name} stops`) holds every name it expands to, when it has enough fixed text (8 characters) not to match anything.
 */
function titlesOf(text: string): BaseTitles {
  const plain = text.replace(/\\(['"`\\])/g, '$1');
  const patterns: RegExp[] = [];
  for (const m of text.matchAll(/(['"`])((?:\\.|(?!\1)[^\\\n])*)\1/g)) {
    const literal = m[2].replace(/\\(.)/g, '$1');
    const fixed = literal.split(PLACEHOLDER);
    if (fixed.length < 2 || fixed.join('').trim().length < 8) continue;
    patterns.push(new RegExp(`^${fixed.map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*?')}$`, 's'));
  }
  return { has: name => ['\'', '"', '`'].some(q => plain.includes(`${q}${name}${q}`)) || patterns.some(p => p.test(name)) };
}

/** A test's title alone: its name joins describe titles and the title with spaces, so a file holds the title, not the name. A title counts only as a whole string literal. */
function leafNames(name: string): string[] {
  const words = name.split(' ');
  return words.map((_, i) => words.slice(i).join(' ')).slice(1);
}

/** The test files added or modified across all of the task's red-tests / test-repair commits (and ctx.redSha). */
export function redCommitTestFiles(ctx: Ctx): string[] {
  if (!ctx.git) return [];
  const shas = redShasOf(ctx);
  if (!shas.length) return [];
  const files = new Set<string>();
  for (const sha of shas) {
    try {
      const changed = ctx.git.lines('diff', '--name-only', `${sha}^`, sha, '--', ...(ctx.layout?.testPathspecs || []));
      for (const f of changed) {
        if (f.trim()) files.add(f.trim());
      }
    } catch { /* ignore */ }
  }
  return [...files].filter(f => fs.existsSync(at(ctx, f)) && ctx.config.suites.some(s => holds(s, f)));
}

/**
 * The unit tests of every suite, in the working tree, with tests.maxWorkers. Unless tests.retry is false, a failure is
 * run once more (the failed files) before it counts;
 * tests that failed and then passed are reported as flaky (WARNING, and a line in <log>/flaky-tests.md). Writes
 * <log>/tests.log (what the agents read) and <log>/tests.json (the RunResult).
 *
 * When opts.targetFiles is provided and non-empty:
 * Executes target files first (fail-fast gate). If any target test fails, records results and returns false
 * immediately without running the full test suite. Only when target tests pass (or if all suites were covered)
 * does it proceed to run the full suite for zero-trust verification (unless opts.onlyTargets is true).
 */
export function testsPass(ctx: Ctx, opts: { targetFiles?: string[]; onlyTargets?: boolean; noAllowFailures?: boolean; root?: string } = {}): boolean {
  const runRoot = opts.root || ctx.root;
  const logFile = at(ctx, `${ctx.log}/tests.log`);
  // The red gate (noAllowFailures) wants the new tests to fail: an allow entry must not turn their failure into a pass.
  const passes = (merged: RunResult): boolean => (opts.noAllowFailures ? merged.ok : passesWithAllowed(ctx, merged));
  // With the full suite in CI (and CI reachable) the local gate runs the red tests, and in Implement the files of earlier
  // CI side effects, and nothing else.
  const scoped = fullSuiteInCi(ctx);
  const wanted = [...(opts.targetFiles || [])];
  if (scoped && ctx.status && ctx.status.stage === 'Implement') wanted.push(...(ctx.ciSideEffectFiles || []));
  const targets = [...new Set(wanted)].filter(f => ctx.config.suites.some(s => holds(s, f)));

  if (targets.length > 0) {
    const fast = runSuites(ctx.config, { root: runRoot, ...testRuns(ctx), files: targets, env: ctx.env });
    if ('error' in fast) { fs.writeFileSync(logFile, `ERROR: ${fast.error}\n`); return false; }
    const allFiles = ctx.config.suites.flatMap(s => suiteFiles(runRoot, s));
    const final = scoped || opts.onlyTargets || (allFiles.length > 0 && allFiles.every(f => targets.includes(f)));
    if (!fast.merged.ok || final) {
      recordResults(ctx, fast, logFile);
      // passes() may append the allowed failures to the log just written.
      if (!passes(fast.merged)) return false;
      if (final) return true;
    }
  }

  // With the full suite in CI, a gate that has no scoped files runs nothing locally: the suite is CI's job, and a red
  // gate always has its new test files to run.
  if (scoped && !opts.noAllowFailures) {
    ctx.out('tests.fullSuite is "ci": no test files in scope here, so the full suite runs in CI only');
    return true;
  }
  const r = runSuites(ctx.config, { root: runRoot, ...testRuns(ctx), env: ctx.env });
  if ('error' in r) { fs.writeFileSync(logFile, `ERROR: ${r.error}\n`); return false; }
  recordResults(ctx, r, logFile);
  return passes(r.merged);
}

/**
 * Whether a run passes: it is ok, or every failure is waived by tests.allowFailures (each with a WARNING). A runner or file
 * error is never a waivable test, and a red test is never waived.
 */
function passesWithAllowed(ctx: Ctx, merged: RunResult): boolean {
  if (merged.ok) return true;
  const allow = ctx.config.tests.allowFailures || [];
  if (!allow.length || merged.suiteErrors.length) return false;
  const failed: FailedTest[] = [];
  for (const t of merged.tests) {
    if (t.status !== 'failed') continue;
    // An unidentified failure cannot match a file-based allow entry.
    if (!t.file) return false;
    failed.push({ file: t.file, name: t.name });
  }
  if (!failed.length) return false;
  const { allowed, blocked } = checkAllowedFailures(failed, allow, (f, n) => isRedTest(ctx, f, n), msg => ctx.out(msg));
  for (const a of allowed) ctx.out(`WARNING: allowed failure (tests.allowFailures): ${a.file} :: ${a.name}`);
  if (allowed.length) {
    const list = allowed.map(a => `  ALLOWED  ${a.file} :: ${a.name}`).join('\n');
    try { fs.appendFileSync(at(ctx, `${ctx.log}/tests.log`), `\nNot blocking (tests.allowFailures):\n${list}\n`); } catch { /* the WARNING lines say it */ }
  }
  return blocked.length === 0;
}

/** Runs <cmd> with bash from the root (a POSIX shell or cmd.exe on Windows), its output in <logFile>; resolves its exit code. */
export function runToLog(ctx: Ctx, cmd: string, logFile: string): Promise<number> {
  return new Promise(resolve => {
    const fd = fs.openSync(logFile, 'w');
    let done = false;
    const finish = (code: number) => { if (!done) { done = true; fs.closeSync(fd); resolve(code); } };
    const child = spawnShell(cmd, { bash: true, cwd: ctx.root, env: ctx.env, stdio: ['ignore', fd, fd], signal: ctx.signal });
    child.on('error', () => finish(127));
    child.on('close', code => finish(code === null ? 1 : code));
  });
}

/**
 * The integration suite: integration.cmd from the settings (none: nothing to run), output in <log>/integration.log. In CI
 * it is skipped with a warning unless SDLC_INTEGRATION_CI=run (or integration.ci "run" in the settings).
 */
export async function integrationPass(ctx: Ctx): Promise<boolean> {
  const integration = ctx.config.integration;
  if (!integration || !integration.cmd) return true;
  const logFile = at(ctx, `${ctx.log}/integration.log`);
  if (ctx.env.CI && (ctx.env.SDLC_INTEGRATION_CI || integration.ci || 'skip') !== 'run') {
    const warning = 'WARNING: integration tests skipped in CI; set SDLC_INTEGRATION_CI=run (or integration.ci "run") once CI can run them.';
    ctx.out(warning);
    fs.writeFileSync(logFile, `${warning}\n`);
    return true;
  }
  return (await runToLog(ctx, integration.cmd, logFile)) === 0;
}

/** The project's lint command (the `lint` setting, else its package.json lint script): none means nothing to check. Output in <log>/lint.log. */
export async function lintPass(ctx: Ctx): Promise<boolean> {
  if (!ctx.config.lint) return true;
  return (await runToLog(ctx, ctx.config.lint, at(ctx, `${ctx.log}/lint.log`))) === 0;
}

/** The unit tests, then the linter, then the integration suite; ctx.failLog names the log of the check that failed. */
export async function successCheck(ctx: Ctx, opts: { targetFiles?: string[] } = {}): Promise<boolean> {
  await tick();
  ctx.status?.beginStep?.('tests');
  const targets = opts.targetFiles ?? targetTestFiles(ctx);
  const unit = testsPass(ctx, { targetFiles: targets });
  await tick();
  if (!unit) { ctx.failLog = `${ctx.log}/tests.log`; return false; }
  if (ctx.config.lint) ctx.status?.beginStep?.('lint');
  if (!(await lintPass(ctx))) { ctx.failLog = `${ctx.log}/lint.log`; return false; }
  if (ctx.config.integration?.cmd) ctx.status?.beginStep?.('integration');
  if (!(await integrationPass(ctx))) { ctx.failLog = `${ctx.log}/integration.log`; return false; }
  return true;
}

/** Whether the full suite is CI's job for this run: the setting is on and CI is known to be reachable. */
const fullSuiteInCi = (ctx: Ctx): boolean => ctx.config.tests.fullSuite === 'ci' && ctx.ciAvailable === true;

/** Writes the RunResult of the tests in <root> to <out>; nothing when no suite runs. */
function writeResults(ctx: Ctx, root: string, out: string, files?: string[]): void {
  // With the full suite in CI, a snapshot with no files to run is not a reason to run every suite locally.
  if ((!files || files.length === 0) && fullSuiteInCi(ctx)) {
    ctx.out('tests.fullSuite is "ci": the full suite runs in CI, not here');
    return;
  }
  try {
    const opts: any = { root, maxWorkers: testRuns(ctx).maxWorkers, env: ctx.env };
    if (files && files.length > 0) opts.files = files;
    const r = runSuites(ctx.config, opts);
    if (!('error' in r)) fs.writeFileSync(out, `${JSON.stringify(r.merged)}\n`);
  } catch { /* the checks that read <out> report it */ }
}

/** The test results of the working tree, in <outRel>. */
export const resultsNow = (ctx: Ctx, outRel: string, files?: string[]): void => writeResults(ctx, ctx.root, at(ctx, outRel), files);

/**
 * The test files Test repair covers locally when the full suite runs in CI: the files of the task's red commit, the tests
 * that failed there, the files test-issues.md claims, and any test file changed since the tests were locked. Empty when
 * the full suite runs locally — or when the scope cannot be worked out — and the stage then runs every suite.
 */
export function repairTestFiles(ctx: Ctx, locked: string, claimsFile: string): string[] {
  if (!fullSuiteInCi(ctx)) return [];
  const files = new Set<string>([...targetTestFiles(ctx), ...redCommitTestFiles(ctx)]);
  try {
    for (const c of ctx.keys.claims(claimsFile)) files.add(ctx.keys.rootPath(c.file));
  } catch { /* an unreadable claim file is the pre-check's problem, not the scope's */ }
  const specs = ctx.layout?.testPathspecs || [];
  if (locked && ctx.git) {
    try {
      for (const f of ctx.git.testsChangedSince(locked, specs)) files.add(f);
      for (const f of ctx.git.lines('ls-files', '--others', '--exclude-standard', '--', ...specs)) files.add(f.trim());
    } catch { /* best effort: an empty scope runs every suite */ }
  }
  return [...files].filter(f => fs.existsSync(at(ctx, f)) && ctx.config.suites.some(s => holds(s, f))).sort();
}

function withWorktreeAt<T>(ctx: Ctx, sha: string, files: string[], fn: (wt: string) => T): T {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sdlc-at-'));
  const wt = path.join(tmp, 'wt');
  ctx.git.run('worktree', 'add', '-q', '--detach', wt, sha);
  try {
    for (const p of ctx.config.worktree?.link || []) {
      if (fs.existsSync(at(ctx, p)) && !fs.existsSync(path.join(wt, p))) {
        fs.mkdirSync(path.dirname(path.join(wt, p)), { recursive: true });
        fs.symlinkSync(at(ctx, p), path.join(wt, p));
      }
    }
    for (const f of files.filter(x => fs.existsSync(at(ctx, x)))) {
      fs.mkdirSync(path.dirname(path.join(wt, f)), { recursive: true });
      fs.copyFileSync(at(ctx, f), path.join(wt, f));
    }
    return fn(wt);
  } finally {
    // A worktree left registered blocks the next one at the same commit and keeps its folder: said, not hidden.
    try { ctx.git.run('worktree', 'remove', '--force', wt); } catch (e) {
      keepError(ctx, 'remove the temporary worktree', (e as Error).message);
      ctx.out(`WARNING: could not remove the temporary worktree ${wt} (see ${ctx.log}/errors.log; \`git worktree prune\` cleans it up)`);
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/**
 * The test results on <sha>'s source, with <files> copied from the working tree, in <outRel>. The commit is checked out
 * in a temporary worktree that shares the settings' worktree links (node_modules and the like).
 */
export function resultsAt(ctx: Ctx, sha: string, outRel: string, files: string[] = []): void {
  withWorktreeAt(ctx, sha, files, wt => {
    writeResults(ctx, wt, at(ctx, outRel), files.length > 0 ? files : undefined);
  });
}

/**
 * Runs testsPass against <sha>'s source (in a temporary detached worktree with <copyFiles> copied from the working tree),
 * writing <log>/tests.log and <log>/tests.json in the main worktree. Used by the red gate when prior implementation
 * commits exist on the branch so red tests are verified with implementation commits removed.
 */
export function testsPassAt(
  ctx: Ctx,
  sha: string,
  copyFiles: string[],
  opts: { targetFiles?: string[]; onlyTargets?: boolean; noAllowFailures?: boolean } = {},
): boolean {
  return withWorktreeAt(ctx, sha, copyFiles, wt => testsPass(ctx, { ...opts, root: wt }));
}

export interface GateFinding {
  kind: 'blocker' | 'missing-test';
  file: string;
  criterion: string;
  reason: string;
}

export type FixLoopGateResult =
  | { ok: true; acceptedFiles: string[]; needsImplement: boolean }
  | { ok: false; message: string };

const caseKey = (file: string, name: string): string => `${file}\0${name}`;

function isSuiteTestFile(ctx: Ctx, file: string): boolean {
  if (ctx.layout?.testPatterns?.length) {
    return ctx.layout.testPatterns.some(p => new RegExp(p).test(file));
  }
  for (const s of ctx.config.suites) {
    const prefix = s.dir === '.' ? '' : `${s.dir}/`;
    for (const g of s.testGlobs || []) {
      const pat = globToRegex(prefix + g.replace(/^\.\//, ''));
      if (new RegExp(pat).test(file)) return true;
    }
  }
  return false;
}

/** Copies non-test additions/modifications and removes non-test deletions relative to HEAD into a detached worktree. */
function overlayNonTestChanges(ctx: Ctx, wt: string): void {
  const tracked = ctx.git.tryRun('diff', '--name-only', 'HEAD') || '';
  const untracked = ctx.git.lines('ls-files', '--others', '--exclude-standard');
  const changed = [...new Set([...tracked.split(/\r?\n/), ...untracked].map(f => f.trim()).filter(Boolean))];
  const skipPrefixes = [ctx.log, ctx.docs].filter(Boolean).map(d => `${d.replace(/\/$/, '')}/`);
  for (const f of changed) {
    if (isSuiteTestFile(ctx, f)) continue;
    if (skipPrefixes.some(p => f.startsWith(p))) continue;
    const src = at(ctx, f);
    const dst = path.join(wt, f);
    if (fs.existsSync(src)) {
      if (fs.statSync(src).isFile()) {
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        fs.copyFileSync(src, dst);
      }
    } else {
      fs.rmSync(dst, { force: true });
    }
  }
}

/** Inventories pre-fix test cases in HEAD for existing changed test files, with current non-test changes overlaid. */
function priorTestInventory(ctx: Ctx, existingFiles: string[]): { keys: Set<string> } | { error: string } {
  try {
    return withWorktreeAt(ctx, 'HEAD', [], wt => {
      overlayNonTestChanges(ctx, wt);
      const r = runSuites(ctx.config, { root: wt, ...testRuns(ctx), files: existingFiles, env: ctx.env });
      if ('error' in r) return { error: r.error };
      if (r.merged.noReport || r.merged.suiteErrors.length > 0) {
        return { error: r.merged.suiteErrors[0]?.message || 'prior inventory produced no report' };
      }
      const keys = new Set<string>();
      for (const t of r.merged.tests) {
        if (t.file) keys.add(caseKey(t.file, t.name));
      }
      return { keys };
    });
  } catch (e) {
    return { error: (e as Error).message };
  }
}

/** Evaluates fix-loop Red tests per case against current code and origRedSha. */
export function evaluateFixLoopGate(ctx: Ctx, candidateFiles: string[], findings: GateFinding[]): FixLoopGateResult {
  const currentRun = runSuites(ctx.config, { root: ctx.root, ...testRuns(ctx), files: candidateFiles, env: ctx.env });
  if ('error' in currentRun) {
    fs.writeFileSync(at(ctx, `${ctx.log}/tests.log`), `ERROR: ${currentRun.error}\n`);
    return { ok: false, message: `RED GATE FAILED (fix loop): test runner failed: ${currentRun.error}. See ${ctx.log}/tests.log` };
  }
  recordResults(ctx, currentRun, at(ctx, `${ctx.log}/tests.log`));
  const merged = currentRun.merged;
  if (merged.noReport) {
    return { ok: false, message: `RED GATE FAILED (fix loop): test runner produced no report. See ${ctx.log}/tests.log` };
  }
  if (merged.suiteErrors.length > 0) {
    const first = merged.suiteErrors[0];
    return { ok: false, message: `RED GATE FAILED (fix loop): suite error in ${first.file || '(unknown file)'}: ${first.message.split('\n')[0]}. See ${ctx.log}/tests.log` };
  }
  const wanted = new Set(candidateFiles);
  const currentTests = merged.tests.filter(t => t.file && wanted.has(t.file));
  if (currentTests.length === 0) {
    return { ok: false, message: `RED GATE FAILED (fix loop): test runner reported no test cases for ${candidateFiles.join(', ')}. See ${ctx.log}/tests.log` };
  }
  const seen = new Set<string>();
  const dupes: string[] = [];
  for (const t of currentTests) {
    const k = caseKey(t.file!, t.name);
    if (seen.has(k)) dupes.push(`${t.file} :: ${t.name}`);
    else seen.add(k);
  }
  if (dupes.length > 0) {
    return { ok: false, message: `RED GATE FAILED (fix loop): duplicate test name(s) in candidate files:\n  ${[...new Set(dupes)].join('\n  ')}` };
  }

  const existingFiles = candidateFiles.filter(f => ctx.git.tryRun('cat-file', '-e', `HEAD:${f}`) !== null);
  let priorKeys = new Set<string>();
  if (existingFiles.length > 0) {
    const inv = priorTestInventory(ctx, existingFiles);
    if ('error' in inv) {
      return { ok: false, message: `RED GATE FAILED (fix loop): could not inventory pre-fix test cases: ${inv.error}. See ${ctx.log}/tests.log` };
    }
    priorKeys = inv.keys;
  }

  const candidates = currentTests.filter(t => !priorKeys.has(caseKey(t.file!, t.name)));
  if (candidates.length === 0) {
    return { ok: false, message: `RED GATE FAILED (fix loop): no newly added or renamed test case found in ${candidateFiles.join(', ')}. Changed assertions must use a new unique test name.` };
  }
  const skipped = candidates.filter(t => t.status === 'skipped');
  if (skipped.length > 0) {
    return { ok: false, message: `RED GATE FAILED (fix loop): new test case(s) were skipped on current code:\n  ${skipped.map(t => `${t.file} :: ${t.name}`).join('\n  ')}` };
  }

  const failingCandidates = candidates.filter(t => t.status === 'failed');
  const passingCandidates = candidates.filter(t => t.status === 'passed');

  if (passingCandidates.length > 0) {
    if (!ctx.origRedSha) {
      return { ok: false, message: 'RED GATE FAILED (fix loop): original red commit is unavailable to verify passing test(s).' };
    }
    const passingFiles = [...new Set(passingCandidates.map(t => t.file!))].sort();
    let baseRun: RunAll | { error: string };
    try {
      baseRun = withWorktreeAt(ctx, ctx.origRedSha, passingFiles, wt =>
        runSuites(ctx.config, { root: wt, ...testRuns(ctx), files: passingFiles, env: ctx.env }),
      );
    } catch (e) {
      return { ok: false, message: `RED GATE FAILED (fix loop): could not run baseline at ${ctx.origRedSha}: ${(e as Error).message}` };
    }
    if ('error' in baseRun) {
      return { ok: false, message: `RED GATE FAILED (fix loop): baseline runner failed: ${baseRun.error}` };
    }
    if (baseRun.merged.noReport || baseRun.merged.suiteErrors.length > 0) {
      const err = baseRun.merged.suiteErrors[0];
      const detail = err ? `${err.file || '(unknown file)'}: ${err.message.split('\n')[0]}` : 'no report';
      return { ok: false, message: `RED GATE FAILED (fix loop): baseline suite failed at original red commit (${detail}). Put implementation-only imports inside the test cases.` };
    }
    const insufficient: string[] = [];
    const vacuous: string[] = [];
    for (const c of passingCandidates) {
      const matches = baseRun.merged.tests.filter(t => t.file === c.file && t.name === c.name);
      if (matches.length === 0) insufficient.push(`${c.file} :: ${c.name} (missing at base commit)`);
      else if (matches.length > 1) insufficient.push(`${c.file} :: ${c.name} (ambiguous at base commit)`);
      else if (matches[0].status === 'skipped') insufficient.push(`${c.file} :: ${c.name} (skipped at base commit)`);
      else if (matches[0].status === 'passed') vacuous.push(`${c.file} :: ${c.name}`);
    }
    if (insufficient.length > 0) {
      return { ok: false, message: `RED GATE FAILED (fix loop): baseline verification produced insufficient evidence:\n  ${insufficient.join('\n  ')}` };
    }
    if (vacuous.length > 0) {
      return {
        ok: false,
        message: [
          'RED GATE FAILED: test(s) already pass at base commit and on current code:',
          ...vacuous.map(v => `  ${v}`),
          'Open findings:',
          ...findings.map(f => `  [${f.kind}] ${f.file}: ${f.criterion}: ${f.reason}`),
        ].join('\n'),
      };
    }
  }

  const blockers = findings.filter(f => f.kind === 'blocker');
  if (blockers.length > 0 && failingCandidates.length === 0) {
    return {
      ok: false,
      message: [
        'RED GATE FAILED: blocker finding has no failing test on current code.',
        'Open blocker findings:',
        ...blockers.map(f => `  [blocker] ${f.file}: ${f.criterion}: ${f.reason}`),
      ].join('\n'),
    };
  }

  const acceptedFiles = [...new Set(candidates.map(t => t.file!))].sort();
  return { ok: true, acceptedFiles, needsImplement: failingCandidates.length > 0 };
}
