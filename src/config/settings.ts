import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CONFIG_FILE, exists, readJson, type Json } from '../util.js';
import {
  DEFAULT_GLOBS, RUNNERS, detect, detectPackage, isTypeScript, packageGlobs, packageManager, runnerCommand,
  type Language, type PackageManager, type Runner,
} from './detect.js';
import { INDEXER_SCHEMA, codeSearchErrors, codeSearchFor, type CodeIndexer } from './codeSearch.js';
import { expandGlob, globToRegex } from './globs.js';
import { NODE_MANAGERS, nodeRun, wrapCommand, type NodeRun } from './node.js';
import { AGENT_STAGES } from '../pipeline/context.js';
import { DEFAULT_REVIEW_LIMIT, parseReviewLimit, REVIEW_LIMIT_ENV, REVIEW_LIMIT_REQUIREMENT } from './review-limit.js';
import { projectNoteProblems } from './toolNotes.js';
import { traceSettings, type TraceSettings } from '../trace.js';
import { PERSONAL_KEYS, mergeAgent, personalAgentOf } from './personal.js';
import { findContaining, readRegistry, type ProjectOverrides } from '../registry/projects.js';

/** The agents a project can name: the built-in ones, and those the user declares (see pipeline/harness/declared.ts adds them). */
export const HARNESS_IDS: string[] = ['claude', 'agy', 'codex', 'opencode'];
export type HarnessName = 'claude' | 'agy' | 'codex' | 'opencode' | (string & {});
export const EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
/** Efforts only some other harnesses' models take (OpenCode lists them as model variants); the claude CLI does not. */
export const MODEL_EFFORTS = ['minimal', 'thinking', 'ultra'] as const;
export const ALL_EFFORTS = [...EFFORT_LEVELS, ...MODEL_EFFORTS] as const;

/** The environment variable that opts in to Codex's automatic approval under acceptEdits. */
export const CODEX_AUTO_APPROVE_ENV = 'SDLC_ALLOW_CODEX_AUTO_APPROVE';

/** The run-wide agent, model and effort of a command line (--agent, --model, --effort) or of the environment (SDLC_FORCE_*). */
export interface Force { agent?: string; model?: string; effort?: string }
export const FORCE_ENV = { agent: 'SDLC_FORCE_AGENT', model: 'SDLC_FORCE_MODEL', effort: 'SDLC_FORCE_EFFORT' } as const;

/** The forced values from the flags, else from SDLC_FORCE_* in <env>; <problem> says what is wrong with them, or is null. */
export function forceOf(flag: (name: string) => string | undefined, env: NodeJS.ProcessEnv): { force: Force; problem: string | null } {
  const force: Force = {};
  let problem: string | null = null;
  for (const k of ['agent', 'model', 'effort'] as const) {
    const fromFlag = flag(`--${k}`);
    const v = fromFlag || env[FORCE_ENV[k]] || '';
    if (!v) continue;
    force[k] = v;
    const name = fromFlag ? `--${k}` : FORCE_ENV[k];
    const allowed: readonly string[] | null = k === 'agent' ? HARNESS_IDS : k === 'effort' ? ALL_EFFORTS : null;
    if (allowed && !allowed.includes(v) && !problem) problem = `${name} must be one of ${allowed.join(', ')} (got ${v})`;
  }
  return { force, problem };
}

/** <force> as the SDLC_FORCE_* variables the pipeline reads. */
export const forceEnv = (force: Force = {}): Record<string, string> =>
  Object.fromEntries((['agent', 'model', 'effort'] as const).filter(k => force[k]).map(k => [FORCE_ENV[k], force[k] as string]));

/** What a stage overrides of the project's agent setup; a missing key keeps the project's. */
export interface StageSetting { harness?: HarnessName; model?: string; effort?: string }

export interface Suite {
  name: string;
  dir: string;
  runner: Runner;
  language: Language;
  packageManager: PackageManager;
  /** The test command as the project writes it, run from the project root. */
  testCmd: string;
  /** The test command as the pipeline and the agents run it (with the project's Node when it differs). */
  runCmd: string;
  testGlobs: string[];
  sourceGlobs: string[];
  setup: string | null;
  report: string | null;
  /** Free-form lower-case labels (python, behave): the suite's own plus the top-level list. Tool notes match on them. */
  tools: string[];
}

export interface Config {
  root: string;
  backlogDir: string;
  suites: Suite[];
  integration: { cmd: string | null; ci: 'run' | 'skip' } | null;
  tests: TestRuns;
  ci: { waitMinutes: number };
  lint: string | null;
  /** The project's own typecheck command (none: no typecheck is run): the red gate runs it on the new test files. */
  typecheck: string | null;
  worktree: { base: string; link: string[] };
  git: { branchPrefix: string; base: string | null; conflictSuffixStart: number };
  agent: { harness: HarnessName; model: string | null; effort: string | null; stages: Record<string, StageSetting>; allowCommands: string[]; allowCodexAutoApprove: boolean; codeSearch: string; codeIndexer: CodeIndexer | null; notesDir: string };
  finalise: { envExample: boolean; maxFileBytes: number };
  /** Review: how many times its findings may send the run back through Red tests and Implement, and whether one agent or several models review. */
  review: {
    maxLoops: number; mode: 'single' | 'multi'; reviewers: number;
    /** Sync the branch with GitHub before each Red tests, Implement and Review round of Review's own fix loop (default true); false syncs once before Review. */
    syncEachRound: boolean;
  };
  ui: { timezone: string };
  /** The trace of repeating actions (src/trace.ts): on by default, rotating by size and age. */
  trace: TraceSettings;
  node: NodeRun;
}

/**
 * How the suites run, for the whole project rather than per suite: retrying and the worker limit are about the machine
 * and the pipeline's load (several runs at once), not about one suite, and the limit only applies to jest and vitest
 * anyway (mocha and node:test have none), so one block keeps the settings short.
 */
export interface TestRuns {
  /**
   * Run failed files once more before a failure counts (flaky tests are reported). null (not set): the pipeline gates
   * retry, `ai-sdlc-helper run` does not, so an agent checking one file sees the first outcome at once. true or false
   * applies to both; `run --retry` / `--no-retry` override it.
   */
  retry: boolean | null;
  /** The jest/vitest worker limit: a number, "auto" (half the CPUs, at least 1), or null (the runner's own default). */
  maxWorkers: number | 'auto' | null;
  /**
   * How preliminary tests run before implementation: 'scoped' (default) runs only the task's red tests,
   * 'full' runs the entire suite.
   */
  preliminary?: 'scoped' | 'full';
  /** Where the full suite runs: 'local' (default) or 'ci' (GitHub Actions, waited for after each Implement attempt). */
  fullSuite: 'local' | 'ci';
  /** Failing tests that do not block (files or globs, optionally "<file> > <test name>"); red tests are never allowed. */
  allowFailures: string[];
}

/** The worker count for a maxWorkers setting: undefined for no limit, "auto" as half the CPUs (at least 1). */
export function workerLimit(setting: TestRuns['maxWorkers'] | undefined, cpus: number = os.availableParallelism()): number | undefined {
  if (setting === null || setting === undefined) return undefined;
  return setting === 'auto' ? Math.max(1, Math.floor(cpus / 2)) : setting;
}

/** What tests.retry and tests.maxWorkers come to: for the pipeline gates and for `ai-sdlc-helper run` without flags. */
export function testRunDefaults(tests: Pick<TestRuns, 'retry' | 'maxWorkers'> | undefined, cpus?: number): Record<'pipeline' | 'run', { retry: boolean; maxWorkers: number | null }> {
  const maxWorkers = workerLimit(tests?.maxWorkers, cpus) ?? null;
  return {
    pipeline: { retry: tests?.retry ?? true, maxWorkers },
    run: { retry: tests?.retry ?? false, maxWorkers },
  };
}

export interface Resolved {
  config: Config | null;
  errors: string[];
  warnings: string[];
  file: string | null;
}

const SUITE_SCHEMA = {
  name: 'string', dir: 'string', runner: [...RUNNERS, 'auto'], testCmd: 'string',
  testGlobs: 'string[]', sourceGlobs: 'string[]', setup: 'string', report: 'string', tools: 'string[]',
};
/** `npm run <script>` for a project whose package.json has that script and whose settings name none. */
function detectedScript(root: string, script: 'lint' | 'typecheck'): string | null {
  let pkg: Json | null = null;
  try { pkg = readJson(path.join(root, 'package.json')) as Json | null; } catch { return null; }
  return pkg && pkg.scripts && typeof pkg.scripts === 'object' && typeof pkg.scripts[script] === 'string' && pkg.scripts[script].trim() ? `npm run ${script}` : null;
}

/** `npm run lint` for a project whose package.json has a lint script and whose settings name none: the green gate runs it. */
export function detectedLint(root: string): string | null {
  return detectedScript(root, 'lint');
}

/** `npm run typecheck` for a project whose package.json has a typecheck script and whose settings name none: the red gate runs it. */
export function detectedTypecheck(root: string): string | null {
  return detectedScript(root, 'typecheck');
}

export const SCHEMA: Json = {
  $schema: 'string',
  backlogDir: 'string',
  suites: [SUITE_SCHEMA],
  tools: 'string[]',
  integration: { cmd: 'string', ci: ['run', 'skip'] },
  tests: { retry: 'boolean', maxWorkers: 'workers', preliminary: ['scoped', 'full'], fullSuite: ['local', 'ci'], allowFailures: 'string[]' },
  ci: { waitMinutes: 'minutes' },
  lint: 'string',
  typecheck: 'string',
  worktree: { base: 'string', link: 'string[]' },
  git: { branchPrefix: 'string', base: 'string', conflictSuffixStart: 'integer' },
  agent: {
    harness: HARNESS_IDS, model: 'string', effort: [...ALL_EFFORTS],
    stages: { '*': { harness: HARNESS_IDS, model: 'string', effort: [...ALL_EFFORTS] } },
    allowCommands: 'string[]', allowCodexAutoApprove: 'boolean', notesDir: 'string', codeSearch: 'string', codeSearchOrder: 'string[]', codeIndexers: { '*': INDEXER_SCHEMA } },
  finalise: { envExample: 'boolean', maxFileBytes: 'integer' },
  review: { maxLoops: 'reviewLimit', mode: ['single', 'multi'], reviewers: 'integer', syncEachRound: 'boolean' },
  ui: { timezone: 'string' },
  trace: { enabled: 'boolean', maxSizeKb: 'number', keepFiles: 'integer', maxAgeHours: 'number' },
  node: { version: 'string', manager: ['auto', ...NODE_MANAGERS, 'none'] },
};

/** Every way personal agent settings (harness, model, effort, stages, allowCodexAutoApprove) break the agent schema or name an unknown stage. */
export function personalErrors(agent: Json): string[] {
  const errors = Object.keys(agent).filter(k => !(PERSONAL_KEYS as readonly string[]).includes(k)).map(k => `agent.${k}: not a personal setting`);
  return errors.length ? errors : fileErrors({ agent });
}

/** Every way a whole sdlc.config.json breaks the schema, the code search rules, or the stage names of agent.stages. */
export function fileErrors(file: Json): string[] {
  const errors = validate(file, SCHEMA, '', []);
  if (!errors.length) errors.push(...codeSearchErrors(file));
  for (const st of Object.keys((file.agent && file.agent.stages) || {})) {
    if (!(AGENT_STAGES as readonly string[]).includes(st)) errors.push(`agent.stages.${st}: unknown stage (one of ${AGENT_STAGES.join(', ')})`);
  }
  return errors;
}

/** Every way <value> breaks <schema>, as "path: problem" lines. `{ '*': schema }` is a map: any key, each value checked. */
export function validate(value: unknown, schema: any, where: string, errors: string[]): string[] {
  const at = where || '(top level)';
  if (Array.isArray(schema) && typeof schema[0] === 'object') {
    if (!Array.isArray(value)) { errors.push(`${at}: must be a list`); return errors; }
    value.forEach((v, i) => validate(v, schema[0], `${where}[${i}]`, errors));
  } else if (Array.isArray(schema)) {
    if (!schema.includes(value)) errors.push(`${at}: must be one of ${schema.join(', ')} (got ${JSON.stringify(value)})`);
  } else if (schema === 'string[]') {
    if (!Array.isArray(value) || value.some(v => typeof v !== 'string' || !v)) errors.push(`${at}: must be a list of non-empty strings (got ${JSON.stringify(value)})`);
  } else if (schema === 'workers') {
    if (value !== null && value !== 'auto' && !(Number.isInteger(value) && (value as number) > 0)) {
      errors.push(`${at}: must be a whole number above 0, "auto" or null (got ${JSON.stringify(value)})`);
    }
  } else if (schema === 'minutes') {
    if (!Number.isInteger(value) || (value as number) < 1) errors.push(`${at}: must be a whole number of minutes, 1 or more (got ${JSON.stringify(value)})`);
  } else if (schema === 'reviewLimit') {
    if (typeof value !== 'number' || parseReviewLimit(value) === undefined) errors.push(`${at}: ${REVIEW_LIMIT_REQUIREMENT}`);
  } else if (schema === 'integer') {
    if (!Number.isInteger(value) || (value as number) < 0) errors.push(`${at}: must be a whole number`);
  } else if (schema === 'number') {
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) errors.push(`${at}: must be a number above 0`);
  } else if (schema === 'string') {
    if (typeof value !== 'string' || !value) errors.push(`${at}: must be a non-empty string`);
  } else if (schema === 'boolean') {
    if (typeof value !== 'boolean') errors.push(`${at}: must be true or false`);
  } else {
    if (!value || typeof value !== 'object' || Array.isArray(value)) { errors.push(`${at}: must be an object`); return errors; }
    for (const k of Object.keys(value)) {
      const p = where ? `${where}.${k}` : k;
      if (!schema['*'] && !Object.prototype.hasOwnProperty.call(schema, k)) errors.push(`${p}: unknown setting`);
      else validate((value as Json)[k], schema['*'] || schema[k], p, errors);
    }
  }
  return errors;
}

const systemTimezone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
const validTimezone = (tz: string) => { try { new Intl.DateTimeFormat('en', { timeZone: tz }); return true; } catch { return false; } };

/** A suite from the file, completed from detection in its folder and the runner's defaults. */
function completeSuite(s: Json, i: number, root: string, errors: string[], topTools: string[] = []): Omit<Suite, 'runCmd'> | null {
  const where = `suites[${i}]`;
  const dir = String(s.dir || '.').replace(/\/+$/, '') || '.';
  const abs = path.resolve(root, dir);
  if (!exists(abs) || !fs.statSync(abs).isDirectory()) { errors.push(`${where}.dir: folder ${dir} does not exist`); return null; }
  const found = detectPackage(abs, root);
  let runner: string = s.runner || 'auto';
  if (runner === 'auto') {
    if (!found) { errors.push(`${where}: no test runner found in ${dir}; set "runner"`); return null; }
    if (found.unknown) { errors.push(`${where}: the test script in ${dir} uses a runner that is not recognised; set "runner"`); return null; }
    if (!found.runner) { errors.push(`${where}: ${dir} matches ${found.candidates.join(' and ')} equally; set "runner"`); return null; }
    runner = found.runner;
  }
  if (runner === 'generic-junit' && (!s.testCmd || !s.report)) {
    errors.push(`${where}: runner generic-junit needs "testCmd" and "report" (the JUnit XML file it writes)`);
    return null;
  }
  const r = runner as Runner;
  const pm = found?.packageManager ?? packageManager(abs, root);
  const sameRunner = found && found.runner === r;
  let pkg: Json = {};
  try { pkg = readJson(path.join(abs, 'package.json')); } catch { /* none */ }
  return {
    name: s.name || (dir === '.' ? path.basename(root) : dir),
    dir, runner: r,
    language: found?.language ?? (isTypeScript(abs, root, {}) ? 'typescript' : 'javascript'),
    packageManager: pm,
    testCmd: s.testCmd || (sameRunner && found?.testCmd ? found.testCmd : runnerCommand(r, pm, dir)),
    testGlobs: s.testGlobs || (sameRunner && found?.testGlobs ? found.testGlobs : (packageGlobs(r, pkg, abs) || DEFAULT_GLOBS[r])),
    sourceGlobs: s.sourceGlobs || ['**'],
    setup: s.setup || null,
    report: s.report || null,
    tools: [...new Set([...(s.tools || []), ...topTools].map((t: string) => t.toLowerCase()))],
  };
}

/** The resolved settings for the project at <root>. `errors` is empty when the settings are usable. */
export function resolve(root: string, { env = process.env, agentFrom }: { env?: NodeJS.ProcessEnv; agentFrom?: string } = {}): Resolved {
  root = path.resolve(root);
  const errors: string[] = [];
  const warnings: string[] = [];
  const fileName = path.join(root, CONFIG_FILE);
  let file: Json = {};
  const hasFile = exists(fileName);
  if (hasFile) {
    try { file = readJson(fileName); } catch (e) {
      return { config: null, errors: [`${CONFIG_FILE}: not valid JSON (${(e as Error).message})`], warnings, file: fileName };
    }
    errors.push(...fileErrors(file));
    if (errors.length) return { config: null, errors: errors.map(e => `${CONFIG_FILE}: ${e}`), warnings, file: fileName };
  }

  // A run works in its own worktree, but its agent, model and effort come from the project it was started from (<agentFrom>):
  // that project's file, not the worktree's copy, which lacks whatever was saved after the branch was cut.
  let agentRoot = root;
  let projectLimit = file.review?.maxLoops;
  if (agentFrom && path.resolve(agentFrom) !== root) {
    agentRoot = path.resolve(agentFrom);
    const projectFile = path.join(agentRoot, CONFIG_FILE);
    let theirs: Json = {};
    try {
      theirs = exists(projectFile) ? readJson(projectFile) : {};
      projectLimit = theirs.review?.maxLoops;
    } catch { theirs = {}; }
    const notesDir = file.agent && file.agent.notesDir;
    const agent = { ...(theirs.agent && typeof theirs.agent === 'object' ? theirs.agent : {}), ...(notesDir ? { notesDir } : {}) };
    if (!notesDir) delete agent.notesDir;
    file = { ...file, agent };
    const bad = fileErrors({ agent });
    if (projectLimit !== undefined) validate(projectLimit, SCHEMA.review.maxLoops, 'review.maxLoops', bad);
    if (bad.length) return { config: null, errors: bad.map(e => `${CONFIG_FILE} of ${agentRoot}: ${e}`), warnings, file: fileName };
  }

  // Personal agent settings (this machine only) go on top of the file's, before anything reads them.
  const personal = personalAgentOf(agentRoot, env);
  if (personal) {
    const bad = personalErrors(personal);
    if (bad.length) return { config: null, errors: bad.map(e => `personal settings: ${e}`), warnings, file: fileName };
    file = { ...file, agent: mergeAgent(file.agent, personal) };
  }

  // Where the full suite runs and how long CI is waited for: the environment, then personal overrides, then the file.
  let mine: ProjectOverrides = {};
  try { mine = findContaining(readRegistry(env), root)?.overrides || {}; } catch { /* a corrupt registry is reported by the commands that read it */ }
  const modes = ['local', 'ci'];
  const envMode = env.SDLC_FULL_SUITE || '';
  const envAutoApprove = env[CODEX_AUTO_APPROVE_ENV] || '';
  const envWait = env.SDLC_CI_WAIT_MINUTES || '';
  const settingErrors: string[] = [];
  const runLimit = parseReviewLimit(env[REVIEW_LIMIT_ENV]);
  if (env[REVIEW_LIMIT_ENV] !== undefined && runLimit === undefined) settingErrors.push(`${REVIEW_LIMIT_ENV} ${REVIEW_LIMIT_REQUIREMENT}`);
  if (envMode && !modes.includes(envMode)) settingErrors.push(`SDLC_FULL_SUITE: must be one of ${modes.join(', ')} (got ${JSON.stringify(envMode)})`);
  if (envAutoApprove && !['0', '1'].includes(envAutoApprove)) settingErrors.push(`${CODEX_AUTO_APPROVE_ENV}: must be 0 or 1 (got ${JSON.stringify(envAutoApprove)})`);
  if (envWait && !(/^\d+$/.test(envWait) && Number(envWait) >= 1)) settingErrors.push(`SDLC_CI_WAIT_MINUTES: must be a whole number of minutes, 1 or more (got ${JSON.stringify(envWait)})`);
  const personalSettingErrors: string[] = [];
  if (mine.fullSuite !== undefined && !modes.includes(mine.fullSuite)) personalSettingErrors.push(`fullSuite: must be one of ${modes.join(', ')} (got ${JSON.stringify(mine.fullSuite)})`);
  if (mine.ciWaitMinutes !== undefined && !(Number.isInteger(mine.ciWaitMinutes) && mine.ciWaitMinutes >= 1)) {
    personalSettingErrors.push(`ciWaitMinutes: must be a whole number of minutes, 1 or more (got ${JSON.stringify(mine.ciWaitMinutes)})`);
  }
  if (personalSettingErrors.length) return { config: null, errors: personalSettingErrors.map(e => `personal settings: ${e}`), warnings, file: fileName };
  if (settingErrors.length) return { config: null, errors: settingErrors, warnings, file: fileName };
  const fullSuite = (envMode || mine.fullSuite || (file.tests && file.tests.fullSuite) || 'local') as 'local' | 'ci';
  const waitMinutes = envWait ? Number(envWait) : (mine.ciWaitMinutes ?? (file.ci && file.ci.waitMinutes) ?? 60);

  let suites: (Omit<Suite, 'runCmd'> | null)[];
  if (file.suites && file.suites.length) {
    suites = file.suites.map((s: Json, i: number) => completeSuite(s, i, root, errors, file.tools));
  } else {
    const found = detect(root);
    const known = found.filter(f => !f.unknown);
    for (const f of found.filter(f => f.unknown)) {
      warnings.push(`${f.dir}: skipped, its test script uses a runner that is not recognised (${f.evidence[0]}); add it to "suites" with a "runner"`);
    }
    if (!known.length) errors.push(`no test suite found; add "suites" to ${CONFIG_FILE}, or see suggestions with: ai-sdlc-helper suggest`);
    for (const f of known) {
      if (!f.runner) errors.push(`${f.dir} matches ${f.candidates.join(' and ')} equally; set its "runner" in ${CONFIG_FILE}`);
    }
    suites = known.filter(f => f.runner).map((f, i) => completeSuite({ dir: f.dir, runner: f.runner, name: f.name }, i, root, errors, file.tools));
  }
  const node = nodeRun(root, file.node || {}, env);
  if (node.warning) warnings.push(node.warning);
  const run = (cmd: string) => (node.switchTo && node.manager ? wrapCommand(cmd, node.switchTo, node.manager) : cmd);
  const done: Suite[] = suites.filter((s): s is Omit<Suite, 'runCmd'> => s !== null).map(s => ({ ...s, runCmd: run(s.testCmd) }));
  const names = done.map(s => s.name);
  for (const n of names.filter((n, i) => names.indexOf(n) !== i)) errors.push(`suite name "${n}" is used twice`);

  const ui = { timezone: (file.ui && file.ui.timezone) || systemTimezone() };
  if (!validTimezone(ui.timezone)) errors.push(`ui.timezone: unknown time zone "${ui.timezone}"`);
  const { settings: trace, errors: traceProblems } = traceSettings(file.trace, env);
  warnings.push(...traceProblems.filter(e => e.startsWith('SDLC_')));
  const search = codeSearchFor(root, file, env);
  if (search.warning) warnings.push(search.warning);
  const indexLink = search.indexer && search.indexer.index ? [search.indexer.index.split('/')[0]] : [];
  const defaultLinks = [...new Set([...done.map(s => (s.dir === '.' ? 'node_modules' : `${s.dir}/node_modules`)), 'node_modules', ...indexLink])];

  const notesDir = String((file.agent && file.agent.notesDir) || '.sdlc/notes').replace(/\/+$/, '');
  const notesRel = path.relative(root, path.resolve(root, notesDir));
  if (notesRel.startsWith('..') || path.isAbsolute(notesRel)) errors.push(`agent.notesDir: ${notesDir} is outside the project`);
  else if (file.agent && file.agent.notesDir && !exists(path.join(root, notesDir))) warnings.push(`agent.notesDir: folder ${notesDir} does not exist`);

  const config: Config = {
    root,
    backlogDir: String(file.backlogDir || 'Docs/backlog').replace(/\/+$/, ''),
    suites: done,
    integration: file.integration ? { cmd: file.integration.cmd || null, ci: file.integration.ci || 'skip' } : null,
    tests: {
      retry: file.tests && typeof file.tests.retry === 'boolean' ? file.tests.retry : null,
      maxWorkers: file.tests && file.tests.maxWorkers !== undefined ? file.tests.maxWorkers : null,
      ...(file.tests && file.tests.preliminary ? { preliminary: file.tests.preliminary } : {}),
      fullSuite,
      allowFailures: (file.tests && file.tests.allowFailures) || [],
    },
    ci: { waitMinutes },
    lint: file.lint ? run(file.lint) : detectedLint(root) ? run(detectedLint(root)!) : null,
    typecheck: file.typecheck ? run(file.typecheck) : detectedTypecheck(root) ? run(detectedTypecheck(root)!) : null,
    worktree: {
      base: (file.worktree && file.worktree.base) || '../{repo}-sdlc',
      link: (file.worktree && file.worktree.link) || defaultLinks,
    },
    git: {
      branchPrefix: (file.git && file.git.branchPrefix) || 'sdlc/',
      // A run started from another branch (SDLC_BASE) gets it as SDLC_RUN_BASE: its pull request, push check and conflicts use it.
      base: env.SDLC_RUN_BASE || (file.git && file.git.base) || null,
      conflictSuffixStart: (file.git && file.git.conflictSuffixStart) || 10001,
    },
    agent: {
      harness: (file.agent && file.agent.harness) || (env.SDLC_AGENT as HarnessName) || 'claude',
      model: (file.agent && file.agent.model) || null,
      effort: (file.agent && file.agent.effort) || null,
      stages: (file.agent && file.agent.stages) || {},
      allowCommands: (file.agent && file.agent.allowCommands) || [],
      allowCodexAutoApprove: envAutoApprove === '1' ? true : envAutoApprove === '0' ? false : file.agent?.allowCodexAutoApprove === true,
      codeSearch: search.codeSearch,
      codeIndexer: search.indexer,
      notesDir,
    },
    finalise: {
      envExample: (file.finalise && typeof file.finalise.envExample === 'boolean') ? file.finalise.envExample : true,
      maxFileBytes: (file.finalise && file.finalise.maxFileBytes) || 1024 * 1024,
    },
    review: {
      maxLoops: runLimit ?? projectLimit ?? DEFAULT_REVIEW_LIMIT,
      // SDLC_REVIEW_MODE and SDLC_REVIEW_REVIEWERS are the run's own choice (Run options): they win over the file.
      mode: ['single', 'multi'].includes(String(env.SDLC_REVIEW_MODE)) ? env.SDLC_REVIEW_MODE as 'single' | 'multi' : (file.review && file.review.mode) || 'single',
      reviewers: Math.min(5, Math.max(2, /^\d+$/.test(env.SDLC_REVIEW_REVIEWERS || '') ? Number(env.SDLC_REVIEW_REVIEWERS) : (file.review && file.review.reviewers) || 2)),
      // SDLC_REVIEW_SYNC_ROUNDS (0 or 1) is the run's own choice; else the file; else true.
      syncEachRound: env.SDLC_REVIEW_SYNC_ROUNDS === '0' ? false : env.SDLC_REVIEW_SYNC_ROUNDS === '1' ? true : !(file.review && file.review.syncEachRound === false),
    },
    ui,
    trace,
    node,
  };
  if (env.SDLC_AGENT && !file.agent?.harness && !HARNESS_IDS.includes(env.SDLC_AGENT)) {
    errors.push(`SDLC_AGENT: must be one of ${HARNESS_IDS.join(', ')} (got ${JSON.stringify(env.SDLC_AGENT)})`);
  }
  if (config.integration && !config.integration.cmd) errors.push('integration.cmd: must be set when "integration" is present');
  if (!errors.length) warnings.push(...projectNoteProblems(config));
  return { config: errors.length ? null : config, errors, warnings, file: hasFile ? fileName : null };
}

// --- Derived values --------------------------------------------------------------------------------------------------

/** The fixed folder in front of a suite's test globs (server/__tests__ for "__tests__/**" in server), or the suite folder. */
export function testDir(suite: Pick<Suite, 'dir' | 'testGlobs'>): string {
  const prefixes = suite.testGlobs.map(g => {
    const fixed: string[] = [];
    for (const p of g.split('/').slice(0, -1)) { if (/[*?[\]{}()!+@]/.test(p)) break; fixed.push(p); }
    return fixed;
  });
  let common = prefixes[0] || [];
  for (const p of prefixes) { let i = 0; while (i < common.length && common[i] === p[i]) i++; common = common.slice(0, i); }
  return [suite.dir === '.' ? '' : suite.dir, ...common].filter(Boolean).join('/') || '.';
}

export interface TestSpec {
  folder: string | null;
  globs: string[];
  /** For git: the folder, or ":(glob)" patterns. */
  pathspecs: string[];
  /** Regular expression sources matching test files by their path from the root. */
  patterns: string[];
}

/**
 * Where a suite's tests are: a folder when every glob takes all of one folder ("__tests__/**": server/__tests__), else the
 * globs themselves ("src/**\/*.test.ts": tests beside the source, whose folder also holds source). Paths are from the root.
 */
export function testSpec(suite: Pick<Suite, 'dir' | 'testGlobs'>): TestSpec {
  const prefix = suite.dir === '.' ? '' : `${suite.dir}/`;
  const globs = suite.testGlobs.map(g => prefix + g.replace(/^\.\//, ''));
  const whole = globs.map(g => g.match(/^([^*?[\]{}()!+@]+?)\/\*\*(?:\/\*)?$/)).filter((m): m is RegExpMatchArray => m !== null).map(m => m[1]);
  const dir = whole.length === globs.length && new Set(whole).size === 1 ? whole[0] : null;
  if (dir) return { folder: dir, globs, pathspecs: [dir], patterns: [`^${dir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/`] };
  return { folder: null, globs, pathspecs: [...new Set(globs.flatMap(expandGlob))].map(g => `:(glob)${g}`), patterns: globs.map(globToRegex) };
}

/** The test files in words, for prompts and skills ({{TEST_FILES}}). */
export const testFiles = (config: Pick<Config, 'suites'>): string =>
  config.suites.map(testSpec).map(t => (t.folder ? `${t.folder}/` : `files matching ${t.globs.join(' or ')}`)).join('; ');

/** The project commands the stage agents may run: each suite's test command, lint, typecheck, and agent.allowCommands. */
export const agentRules = (config: Config): string[] => [...new Set([
  ...config.suites.map(s => `Bash(${s.runCmd}:*)`),
  ...(config.lint ? [`Bash(${config.lint}:*)`] : []),
  ...(config.typecheck ? [`Bash(${config.typecheck}:*)`] : []),
  ...config.agent.allowCommands.map(c => `Bash(${c}:*)`),
])];

/** The tools every stage agent may use: file tools, code search, the project commands, read-only git. */
/**
 * Read-only commands every stage agent may run without a prompt. No find (-exec, -delete), no interpreters, curl or
 * wget: web reads go through `ai-sdlc-helper fetch` (GET only, allowed hosts), added by the pipeline.
 */
export const READ_ONLY_COMMANDS = [
  'cd', 'cat', 'head', 'tail', 'wc', 'grep', 'rg', 'stat', 'file', 'diff', 'sort', 'uniq', 'cut', 'tr', 'jq', 'which',
  'command -v', 'readlink', 'realpath', 'dirname', 'basename', 'git show', 'git ls-files', 'git rev-parse', 'git blame',
  'git worktree list', 'git grep', 'git cat-file', 'tree', 'du', 'date', 'echo', 'npm ls', 'npm view',
];
/** Read-only commands allowed only exactly as written (no arguments). */
export const READ_ONLY_EXACT = ['pwd', 'git branch --show-current', 'npm --version'];

export function allowedTools(config: Config): string[] {
  const ix = config.agent.codeIndexer || { tools: [], commands: [] };
  const bash = (cmd: string) => `Bash(${cmd}:*)`;
  return [...new Set([
    'Read', 'Write', 'Edit', 'Glob', 'Grep',
    ...ix.tools,
    ...agentRules(config),
    ...ix.commands.map(bash),
    bash('ls'), bash('git status'), bash('git diff'), bash('git log'),
    ...READ_ONLY_COMMANDS.map(bash), ...READ_ONLY_EXACT.map(c => `Bash(${c})`),
  ])];
}

const FRAMEWORK_TEXT: Record<Runner, string> = {
  jest: 'Jest tests (describe/test and expect; mock with jest.fn and jest.mock)',
  vitest: "Vitest tests (import { describe, it, expect, vi } from 'vitest'; mock with vi.fn and vi.mock)",
  mocha: 'Mocha tests (describe/it, with node:assert or the assertion library the project already uses)',
  'node-test': "node:test tests (describe/it from 'node:test', assert from 'node:assert/strict')",
  'generic-junit': 'tests in the style the project already uses',
};
/** How the tests are written, for prompts and skills ({{TEST_FRAMEWORK}}): per suite, its runner and language. */
export function testFramework(config: Pick<Config, 'suites'>): string {
  const one = (s: Suite) => `${FRAMEWORK_TEXT[s.runner]}, in ${s.language === 'typescript' ? 'TypeScript' : 'JavaScript'}`;
  return config.suites.length === 1 ? one(config.suites[0]) : config.suites.map(s => `for ${s.dir}/: ${one(s)}`).join('; ');
}

/** Test-repair keys name test files relative to this folder: the suite's folder when there is one suite, else the root. */
export const keyDir = (config: Pick<Config, 'suites'>): string => (config.suites.length === 1 ? config.suites[0].dir : '.');

export interface Layout {
  root: string;
  backlogDir: string;
  testDirs: string[];
  sourceDirs: string[];
  testCmd: string;
  keyDir: string;
  testFiles: string;
  testPathspecs: string[];
  testPatterns: string[];
}

/** The folders the pipeline guards and compares: tests (read-only after Red tests) and source (the rest of each suite). */
export const layout = (config: Config): Layout => ({
  root: config.root, backlogDir: config.backlogDir, testDirs: config.suites.map(testDir), sourceDirs: config.suites.map(s => s.dir),
  testCmd: config.suites.map(s => s.runCmd).join(' && '), keyDir: keyDir(config), testFiles: testFiles(config),
  testPathspecs: config.suites.flatMap(s => testSpec(s).pathspecs), testPatterns: config.suites.flatMap(s => testSpec(s).patterns),
});

/** The folder that holds the pipeline worktrees ("../{repo}-sdlc" by default). */
export const worktreeBase = (config: Pick<Config, 'root' | 'worktree'>): string =>
  path.resolve(config.root, config.worktree.base.replace(/\{repo\}/g, path.basename(config.root)));

/**
 * The agent setup of <stage>: its own agent.stages entry first, then the project's. The project's model and effort were
 * chosen for the project's harness, so a stage that runs another harness gets them only from its own entry.
 */
export function agentFor(config: Config, stage: string): { harness: HarnessName; model?: string; effort?: string } {
  const own = (config.agent.stages || {})[stage] || {};
  const harness = own.harness || config.agent.harness;
  const same = harness === config.agent.harness;
  const model = own.model || (same && config.agent.model) || undefined;
  const effort = own.effort || (same && config.agent.effort) || undefined;
  return { harness, ...(model ? { model } : {}), ...(effort ? { effort } : {}) };
}

/** The harness that runs <stage>. */
export const harnessFor = (config: Config, stage: string): HarnessName => agentFor(config, stage).harness;
