// The checks between stages: the unit tests (through the runner adapters, a failure retried once), the integration
// suite, and test results at another commit.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { runSuites, summary, holds, mergeResults, type RunAll } from '../runners/run.js';
import { suiteFiles } from '../runners/files.js';
import { testRunDefaults } from '../config/settings.js';
import { spawnShell } from '../shell.js';
import { norm, type RunResult } from '../runners/types.js';
import { at, setAside, tick, writeRunFile, type Ctx } from './context.js';
import { keepError } from './errors.js';
import { checkAllowedFailures, isRedTest, type FailedTest } from './allow-failures.js';
import { readTestList, dropTests, conflictChanged, type TestListEntry } from './test-list.js';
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
  writeRunFile(ctx, logFile, resultText(r.results));
  writeRunFile(ctx, at(ctx, `${ctx.log}/tests.json`), `${JSON.stringify(r.merged)}\n`);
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

export interface FixJudgement {
  failing: boolean;
  newPassing: { file: string; name: string }[];
  rejected: { file: string; name: string }[];
  unreadable?: string;
}

/** Judges fix-loop Red tests: checks for current-tree failures and verifies any new passing tests failed at origRed. */
export function judgeFixTests(ctx: Ctx, origRed: string, base: string, files: string[]): FixJudgement {
  let report: RunResult;
  try {
    report = JSON.parse(fs.readFileSync(at(ctx, `${ctx.log}/tests.json`), 'utf8')) as RunResult;
    if (!Array.isArray(report.tests)) throw new Error('tests.json has no tests list');
  } catch (e) {
    const why = (e as Error).message;
    keepError(ctx, 'red gate: read the per-test results', why);
    return { failing: false, newPassing: [], rejected: [], unreadable: why };
  }
  const wanted = new Set(files);
  const failing = report.tests.some(t => t.status === 'failed' && (!t.file || wanted.has(t.file)))
    || (report.suiteErrors || []).some(e => e.file === null || wanted.has(e.file));
  const newPassing = newPassingTests(ctx, base, files);
  if (!newPassing.length) return { failing, newPassing, rejected: [] };
  if (!origRed) return { failing, newPassing, rejected: newPassing };

  const specs = ctx.layout.testPathspecs;
  const copy = [...new Set([
    ...ctx.git.testsChangedSince(origRed, specs),
    ...ctx.git.lines('ls-files', '--others', '--exclude-standard', '--', ...specs),
    ...newPassing.map(t => t.file),
  ])];
  const rel = `${ctx.log}/fix-red-${randomUUID()}.json`;
  let before: RunResult;
  try {
    resultsAt(ctx, origRed, rel, copy, [...new Set(newPassing.map(t => t.file))]);
    before = JSON.parse(fs.readFileSync(at(ctx, rel), 'utf8')) as RunResult;
    if (!Array.isArray(before.tests)) throw new Error('fix-red results have no tests list');
  } catch (e) {
    keepError(ctx, 'red gate: read fix-loop baseline results', (e as Error).message);
    return { failing, newPassing, rejected: newPassing };
  } finally {
    setAside(ctx, [rel]);
  }
  const rejected = newPassing.filter(t => {
    const matching = before.tests.filter(r => r.file === t.file && norm(r.name) === norm(t.name));
    if (matching.length > 0) {
      const hasFailed = matching.some(r => r.status === 'failed');
      const hasPassed = matching.some(r => r.status === 'passed');
      return !(hasFailed && !hasPassed);
    }
    return !(before.suiteErrors || []).some(e => e.file === t.file);
  });
  return { failing, newPassing, rejected };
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
export function titlesOf(text: string): BaseTitles {
  const plain = text.replace(/\\(['"`\\])/g, '$1');
  const normalized = norm(plain);
  const patterns: RegExp[] = [];
  for (const m of text.matchAll(/(['"`])((?:\\.|(?!\1)[^\\\n])*)\1/g)) {
    const literal = m[2].replace(/\\(.)/g, '$1');
    const fixed = norm(literal).split(PLACEHOLDER);
    if (fixed.length < 2 || fixed.join('').trim().length < 8) continue;
    patterns.push(new RegExp(`^${fixed.map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*?')}$`, 's'));
  }
  return { has: name => ['\'', '"', '`'].some(q => normalized.includes(`${q}${name}${q}`)) || patterns.some(p => p.test(name)) };
}

/** A test's title alone: its name joins describe titles and the title with spaces, so a file holds the title, not the name. A title counts only as a whole string literal. */
export function leafNames(name: string): string[] {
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

/** A gate error is part of the runner report too, so the next attempt sees why a green command failed. */
function gateError(file: string | null, message: string): RunResult {
  return { suite: 'test list', runner: 'gate', ok: false, command: '', exitCode: 1, tests: [], suiteErrors: [{ file, message }] };
}

function runTestList(ctx: Ctx, groups: Map<string, TestListEntry[]>, logFile: string): boolean {
  const results: RunResult[] = [];
  const fileResults = new Map<string, RunResult[]>();
  const notes: string[] = [];
  const note = (message: string) => {
    notes.push(message);
    keepError(ctx, 'test name filter', message);
    ctx.out(message);
  };
  const run = (suite: string, files: string[], names?: string[]): RunResult => {
    try {
      const result = runSuites(ctx.config, { root: ctx.root, env: ctx.env, ...testRuns(ctx), suite, files, names });
      return 'error' in result ? gateError(files[0], result.error) : result.merged;
    } catch (e) {
      return gateError(files[0], String(e));
    }
  };
  const unsupported = new Set<string>();
  const fileOnly = new Set<string>();
  const pendingDrops: TestListEntry[] = [];
  for (const suite of ctx.config.suites) {
    const files = [...groups.keys()].filter(f => holds(suite, f));
    if (!files.length) continue;
    if (suite.runner === 'node-test' || suite.runner === 'generic-junit') {
      unsupported.add(suite.runner);
      for (const file of files) fileOnly.add(file);
      results.push(run(suite.name, files));
      continue;
    }
    for (const file of files) {
      const entries = groups.get(file)!;
      const start = results.length;
      const names = entries.flatMap(e => e.name ? [e.name] : []);
      const whole = entries.some(e => e.whole);
      let result = run(suite.name, [file], whole ? undefined : names);
      const reported = (name: string) => result.tests.filter(t => t.file === file && t.name === name);
      const missed = names.filter(name => !reported(name).some(t => t.status !== 'skipped'));
      if (!whole && missed.length) {
        const why = missed.map(name => `${name} (${reported(name).length ? 'skipped' : 'missing'})`).join(', ');
        note(`Running the whole file ${file} because the name filter did not run: ${why}`);
        if (!result.ok) keepError(ctx, 'test name filter', resultText([result]));
        result = run(suite.name, [file]);
      }
      results.push(result);
      if (whole || missed.length) {
        if (!result.tests.some(t => t.file === file && t.status !== 'skipped')) {
          results.push(gateError(file, 'No test ran in the whole file'));
        }
        for (const entry of entries) {
          if (!entry.name) continue;
          const matches = reported(entry.name);
          if (matches.some(t => t.status === 'passed')) continue;
          if (!matches.length && conflictChanged(ctx, entry)) pendingDrops.push(entry);
          else results.push(gateError(file, `Expected test did not pass in the whole file: ${entry.name}`));
        }
      }
      fileResults.set(file, [...(fileResults.get(file) || []), ...results.slice(start)]);
    }
  }
  if (unsupported.size) note(`${[...unsupported].join(', ')} runs the scoped files without a name filter`);
  for (const file of groups.keys()) {
    if (!ctx.config.suites.some(s => holds(s, file))) results.push(gateError(file, 'No configured suite holds this file'));
  }
  const merged = mergeResults(results);
  recordResults(ctx, { results, merged }, logFile);
  if (notes.length) fs.appendFileSync(logFile, notes.join('\n') + '\n');
  const passed = passesWithAllowed(ctx, merged, (file, name) => !!groups.get(file)?.some(e => e.name === name)
    || (fileOnly.has(file) && isRedTest(ctx, file, name)));
  if (!passed) keepError(ctx, 'test list', resultText(results));
  const dropped = pendingDrops.filter(e => {
    const reports = fileResults.get(e.file)!;
    return (passed || reports.every(r => r.ok)) && !reports.some(r => r.tests.some(t => t.name === e.name));
  });
  if (dropped.length) dropTests(ctx, dropped, 'Resolve conflicts changed the file and the whole file passed');
  return passed;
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
export function testsPass(ctx: Ctx, opts: { targetFiles?: string[]; testList?: boolean; full?: boolean; onlyTargets?: boolean; noAllowFailures?: boolean; root?: string } = {}): boolean {
  if (opts.noAllowFailures) setAside(ctx, [`${ctx.log}/tests.json`]);
  const runRoot = opts.root || ctx.root;
  const logFile = at(ctx, `${ctx.log}/tests.log`);
  // The red gate (noAllowFailures) wants the new tests to fail: an allow entry must not turn their failure into a pass.
  const passes = (merged: RunResult): boolean => (opts.noAllowFailures ? merged.ok : passesWithAllowed(ctx, merged));
  // With the full suite in CI (and CI reachable) the local gate runs the red tests, and in Implement the files of earlier
  // CI side effects, and nothing else.
  const scoped = !opts.full && fullSuiteInCi(ctx);
  if (opts.testList) {
    const groups = new Map<string, TestListEntry[]>();
    for (const entry of readTestList(ctx)) {
      if (entry.state !== 'active') continue;
      if (!groups.has(entry.file)) groups.set(entry.file, []);
      groups.get(entry.file)!.push(entry);
    }
    if (!groups.size) ctx.out('No active tests in the test list');
    if (!runTestList(ctx, groups, logFile)) return false;
    if (scoped || (opts.onlyTargets && groups.size > 0)) return true;
  }
  const targets = [...new Set(opts.targetFiles)].filter(f => ctx.config.suites.some(s => holds(s, f)));

  if (targets.length > 0) {
    const fast = runSuites(ctx.config, { root: runRoot, ...testRuns(ctx), files: targets, env: ctx.env });
    if ('error' in fast) { keepError(ctx, 'unit tests', fast.error); writeRunFile(ctx, logFile, `ERROR: ${fast.error}\n`); return false; }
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
  if ('error' in r) { keepError(ctx, 'unit tests', r.error); writeRunFile(ctx, logFile, `ERROR: ${r.error}\n`); return false; }
  recordResults(ctx, r, logFile);
  const passed = passes(r.merged);
  if (!passed) keepError(ctx, 'unit tests', resultText(r.results));
  return passed;
}

/**
 * Whether a run passes: it is ok, or every failure is waived by tests.allowFailures (each with a WARNING). A runner or file
 * error is never a waivable test, and a red test is never waived.
 */
function passesWithAllowed(ctx: Ctx, merged: RunResult, protectedTest = (file: string, name?: string) => isRedTest(ctx, file, name)): boolean {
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
  const { allowed, blocked } = checkAllowedFailures(failed, allow, protectedTest, msg => ctx.out(msg));
  for (const a of allowed) ctx.out(`WARNING: allowed failure (tests.allowFailures): ${a.file} :: ${a.name}`);
  if (allowed.length) {
    const list = allowed.map(a => `  ALLOWED  ${a.file} :: ${a.name}`).join('\n');
    try { fs.appendFileSync(at(ctx, `${ctx.log}/tests.log`), `\nNot blocking (tests.allowFailures):\n${list}\n`); } catch (e) { keepError(ctx, 'record allowed failures', String(e)); }
  }
  return blocked.length === 0;
}

/** Runs <cmd> with bash from the root (a POSIX shell or cmd.exe on Windows), its output in <logFile>; resolves its exit code. */
export function runToLog(ctx: Ctx, cmd: string, logFile: string): Promise<number> {
  return new Promise(resolve => {
    setAside(ctx, [logFile]);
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
    writeRunFile(ctx, logFile, `${warning}\n`);
    return true;
  }
  return (await runToLog(ctx, integration.cmd, logFile)) === 0;
}

/** The project's lint command (the `lint` setting, else its package.json lint script): none means nothing to check. Output in <log>/lint.log. */
export async function lintPass(ctx: Ctx): Promise<boolean> {
  if (!ctx.config.lint) return true;
  return (await runToLog(ctx, ctx.config.lint, at(ctx, `${ctx.log}/lint.log`))) === 0;
}

/**
 * The unit tests, then the linter, then the integration suite; ctx.failLog names the log of the check that failed.
 * `testsStep` names what the test run is on the run screen: the red tests only, or the full suite run locally.
 */
export async function successCheck(
  ctx: Ctx, opts: { targetFiles?: string[]; testList?: boolean; testsStep?: 'run-unit-tests' | 'run-red-tests' | 'run-full-suite-locally' } = {},
): Promise<boolean> {
  await tick();
  ctx.status?.beginStep?.(opts.testsStep ?? 'run-unit-tests');
  const unit = testsPass(ctx, opts.testList ? { testList: true, ...(opts.targetFiles ? { targetFiles: opts.targetFiles } : {}) } : { targetFiles: opts.targetFiles ?? targetTestFiles(ctx) });
  await tick();
  if (!unit) { ctx.failLog = `${ctx.log}/tests.log`; return false; }
  if (ctx.config.lint) ctx.status?.beginStep?.('run-lint');
  if (!(await lintPass(ctx))) { ctx.failLog = `${ctx.log}/lint.log`; return false; }
  if (ctx.config.integration?.cmd) ctx.status?.beginStep?.('run-integration-tests');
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
    if ('error' in r) throw new Error(r.error);
    writeRunFile(ctx, out, `${JSON.stringify(r.merged)}\n`);
  } catch (e) {
    keepError(ctx, 'test results', String(e));
    ctx.out(`WARNING: could not record test results in ${out}: ${String(e)}`);
  }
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
export function resultsAt(ctx: Ctx, sha: string, outRel: string, files: string[] = [], runFiles = files): void {
  withWorktreeAt(ctx, sha, files, wt => {
    writeResults(ctx, wt, at(ctx, outRel), runFiles);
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
