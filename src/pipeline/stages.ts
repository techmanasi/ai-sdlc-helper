// The stages: Spec, Plan, Red tests, Implement, Test repair, Review and Finalise, each with its gate.
import fs from 'node:fs';
import path from 'node:path';
import { changed, mark } from '../changes/index.js';
import {
  diffcheck, mergeRetry, namecheck, precheck, redcheck, resumecheck, retryArgs, unclaimed,
} from '../testcheck/checks.js';
import { runSuites } from '../runners/run.js';
import { exists } from '../util.js';
import { answerQuestions, parseQuestions } from '../runs/view.js';
import { agentFor, harnessFor } from '../config/settings.js';
import { at, setAside, stamp, stop, stopIfAborted, tick, writeRunFile, type Ctx, type From } from './context.js';
import { checkStageAgent, promptValues, runAgent, runAudit, stageFlags, stageNotes } from './agent.js';
import {
  judgeFixTests, newPassingTests, newTestFiles, repeatedTestNames, redCommitTestFiles, repairTestFiles, resultsAt, resultsNow, runToLog, successCheck, testsPass, testsPassAt,
} from './gates.js';
import { finalisePattern, implementPattern, redPattern, repairPattern } from './git.js';
import { renderPrompt } from './prompts.js';
import { resumeCommand, resumeHint } from './hints.js';
import { finalise, firstLine, getPrFromBrief, markPrReady } from './finalise.js';
import { cleanRunMainBrief, linkPrInBrief } from './pr-link.js';
import { installDeps } from './deps.js';
import { beginBaseline, clock, endBaseline, restoreBaseline, reusableBaseline } from './tests-reuse.js';
import { agentLastMessage, appendRound, repeatedFailures } from './observe.js';
import { keepError } from './errors.js';
import { isCostFile, writeCostLog } from './cost-log.js';
import { withAnswerLines } from './questions.js';
import { openMovedPr } from './branch-move.js';
import { commitStageDocs } from './stage-docs.js';
import { ensurePushable, pushCheckSkipped } from './push-check.js';
import { AFTER_RESOLVE_CONFLICT_GRACE_MS, AFTER_RESOLVE_START_MS, CI_CONFLICTS, checkCiAvailability, isRejectedPush, waitForCiAndClassify, type CiStepResult } from './ci.js';
import { conflictingFiles, resolveConflictsStage } from './resolve-conflicts.js';
import { acceptRedTests, addTestEntries, readTestList } from './test-list.js';
import { ciFailureText, ciState, ciStatusLine, ciWarnings, duration, localCounts, setCiStatus } from './ci-rounds.js';
import { beginStageRound } from './round-record.js';
import { readRunOptions } from '../runs/options.js';
import { registryDir } from '../runs/records.js';

const short = (sha: string) => sha.slice(0, 7);
export { finalisePattern, implementPattern, redPattern, repairPattern };

/** Credits the files changed since the last mark to <stage> (<log>/stage-files.json, shown per stage in the pane). */
export function markStage(ctx: Ctx, stage: string): void {
  try { mark(at(ctx, `${ctx.log}/stage-files.json`), stage, { root: ctx.root, maxBytes: ctx.config.finalise.maxFileBytes }); } catch (e) {
    keepError(ctx, `mark the files of ${stage}`, (e as Error).message);
    ctx.out(`WARNING: could not record the files ${stage} changed (${ctx.log}/stage-files.json; see ${ctx.log}/errors.log)`);
  }
}

/** Starts a stage: its header ("== 1/6 Spec"), the previous stage's files, and the status ("Spec"). */
export function stage(ctx: Ctx, title: string): void {
  stopIfAborted(ctx);
  const name = title.replace(/^[0-9a-z]+(\/[0-9]+)? /, '').replace(/ \(.*/, '');
  beginStageRound(ctx, name);
  ctx.out('');
  ctx.out(`== ${title}`);
  markStage(ctx, ctx.status.stage);
  ctx.status.stage = name;
  ctx.status.agent = '';
  ctx.status.attempt = '';
  ctx.status.step = null; // the new stage names its own first step
  ctx.status.write();
  appendRound(at(ctx, ctx.log), { kind: 'stage', at: stamp(), stage: ctx.status.stage });
}

/** Records that the tests are locked at the current lockSha (<log>/attempts.jsonl); never throws. */
function recordLock(ctx: Ctx, source: 'red-tests' | 'test-repair'): void {
  try {
    // The tests the run wrote (the files of its red-tests and test-repair commits) are what the lock is about. A count
    // of tests is kept only when the results at red name them: a test file that cannot load yet reports none.
    let tests: number | null = null;
    try {
      const j = JSON.parse(fs.readFileSync(at(ctx, `${ctx.log}/red.json`), 'utf8'));
      if (Array.isArray(j?.tests) && j.tests.length > 0) tests = j.tests.length;
    } catch { /* red.json missing or unreadable */ }
    let files: number | null = null;
    try { files = redCommitTestFiles(ctx).length || null; } catch { /* not known */ }
    appendRound(at(ctx, ctx.log), { kind: 'lock', at: stamp(), sha: ctx.lockSha, origRedSha: ctx.origRedSha, source, tests, files });
  } catch { /* best effort */ }
}

/** Records that a guard found locked tests changed by an agent (<log>/attempts.jsonl). */
function recordGuard(ctx: Ctx, stageName: string, restored: string[]): void {
  appendRound(at(ctx, ctx.log), { kind: 'guard', at: stamp(), stage: stageName, restored });
}

const countLines = (file: string, re: RegExp) => (exists(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(l => re.test(l)).length : 0);

const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g');

/** One line per error of a linter's output (ESLint's stylish format: a file line, then `line:col  error  message  rule` lines). */
export function lintFailures(log: string): string[] {
  const out = lintEntries(log).map(e => e.text);
  if (!out.length) {
    const sample = log.split('\n').filter(l => /\berror\b/i.test(l)).slice(0, 5).map(l => `LINT: ${l.trim()}`);
    out.push(...sample);
  }
  return out;
}

/** The same lines, each with the file it belongs to (so a check can keep only the files it cares about). */
function lintEntries(log: string): { file: string; text: string }[] {
  const out: { file: string; text: string }[] = [];
  let file = '';
  for (const raw of log.split('\n')) {
    const line = raw.replace(ANSI, '');
    const hit = /^\s+(\d+):(\d+)\s+error\s+(.+?)(?:\s{2,}(\S+))?\s*$/.exec(line);
    if (hit) out.push({ file, text: `LINT: ${file || '(file)'}:${hit[1]}:${hit[2]} ${hit[3]}${hit[4] ? ` (${hit[4]})` : ''}` });
    else if (/^\S/.test(line) && !/^(✖|>|npm |\d+ problems?)/.test(line) && /[\\/]/.test(line) && !/\s/.test(line.trim())) file = line.trim();
  }
  return out;
}

/**
 * The typecheck codes that are the test file's own text rather than the code it tests: an import without the extension
 * the project's module resolution needs, a module-syntax mismatch, or a parse error. At the red gate the implementation
 * is not written yet, so "cannot find module", a missing export and a type mismatch are expected there; these codes are
 * not, and they still fail the project's typecheck after Implement, which may not edit a test file.
 */
const TEST_FILE_COMPILE_ERRORS = /^(?:TS1\d{3}|TS2834|TS2835|TS2792|TS1479|TS5097)$/;

/** One line per typecheck error of <files> in a `tsc` log (`path(line,col): error TSxxxx: message`). */
export function typecheckFailures(log: string, files: string[]): string[] {
  const out: string[] = [];
  for (const raw of log.split('\n')) {
    const hit = /^(.*?)\((\d+),(\d+)\): error (TS\d+): (.*)$/.exec(raw.replace(ANSI, ''));
    if (!hit || !TEST_FILE_COMPILE_ERRORS.test(hit[4])) continue;
    const file = hit[1].trim();
    if (!files.some(f => file === f || file.endsWith(`/${f}`))) continue;
    out.push(`TYPECHECK: ${file}(${hit[2]},${hit[3]}) ${hit[4]}: ${hit[5].trim()}`);
  }
  return out;
}

/**
 * The project's own static checks (lint, typecheck) on the test files this task added or changed, run at the red gate.
 * A test file the project cannot lint or compile is a defect in the tests, and only the Red tests agent may fix it:
 * Implement may not edit a test file, so the run would otherwise spend its attempts there or a full CI round trip.
 * Errors in any other file are ignored (at the red gate the code the tests describe does not exist yet), and a command
 * that is not configured is not run.
 */
export async function staticCheckFailures(ctx: Ctx, files: string[]): Promise<string[]> {
  const wanted = files.filter(f => f.trim() !== '');
  const fails: string[] = [];
  const logs: string[] = [];
  if (!wanted.length) return fails;
  const attributed = (file: string) => wanted.some(f => file === f || file.endsWith(`/${f}`));
  if (ctx.config.lint) {
    const logFile = at(ctx, `${ctx.log}/red-lint.log`);
    await runToLog(ctx, ctx.config.lint, logFile);
    const log = fs.readFileSync(logFile, 'utf8');
    logs.push(`$ ${ctx.config.lint}\n${log.trim()}`);
    fails.push(...lintEntries(log).filter(e => attributed(e.file)).map(e => e.text));
  }
  if (ctx.config.typecheck) {
    const logFile = at(ctx, `${ctx.log}/red-typecheck.log`);
    await runToLog(ctx, ctx.config.typecheck, logFile);
    const log = fs.readFileSync(logFile, 'utf8');
    logs.push(`$ ${ctx.config.typecheck}\n${log.trim()}`);
    fails.push(...typecheckFailures(log, wanted));
  }
  if (fails.length) writeRunFile(ctx, at(ctx, `${ctx.log}/red-checks.log`), `${logs.join('\n\n')}\n`);
  return fails;
}

/** The retry note of the red gate: the agent that wrote the test files fixes them, never the source. */
function staticRetryNote(fails: string[]): string {
  return [
    "The Red tests gate stopped the first attempt: the project's own static checks reject the test files you wrote, and no source change can fix that.",
    "Fix the test files only. A relative import needs the extension the project's module resolution requires (for example './x.js' under node16/nodenext), and every lint error must be gone:",
    fails.join('\n'),
  ].join('\n');
}

export function formatCheckFailures(ctx: Ctx): string[] {
  const testsJson = at(ctx, `${ctx.log}/tests.json`);
  const lines: string[] = [];
  if (exists(testsJson)) {
    try {
      const res = JSON.parse(fs.readFileSync(testsJson, 'utf8'));
      if (res && Array.isArray(res.suiteErrors)) {
        for (const e of res.suiteErrors) {
          const msg = String(e.message || '').trim().split('\n')[0];
          if (String(e.message || '').trim().includes('\n')) keepError(ctx, `suite ${e.file || '(unknown)'}`, String(e.message));
          lines.push(`ERROR: suite ${e.file || '(unknown)'} failed to run${msg ? `: ${msg}` : ''}`);
        }
      }
      if (res && Array.isArray(res.tests)) {
        const failed = res.tests.filter((t: any) => t.status === 'failed');
        for (const t of failed) {
          const msg = String(t.message || '').trim().split('\n')[0];
          if (String(t.message || '').trim().includes('\n')) keepError(ctx, `test ${t.file} :: ${t.name}`, String(t.message));
          lines.push(`FAIL: ${t.file} :: ${t.name}${msg ? ` (${msg})` : ''}`);
        }
      }
    } catch { /* best effort */ }
  }
  if (!lines.length && ctx.failLog && ctx.failLog.endsWith('/lint.log')) {
    const failFile = at(ctx, ctx.failLog);
    if (exists(failFile)) lines.push(...lintFailures(fs.readFileSync(failFile, 'utf8')));
  }
  if (!lines.length && ctx.failLog) {
    const failFile = at(ctx, ctx.failLog);
    if (exists(failFile)) {
      const raw = fs.readFileSync(failFile, 'utf8').trim().split('\n');
      const sample = raw.filter(l => /^(ERROR|FAIL|AssertionError)/.test(l.trim())).slice(0, 5);
      if (sample.length) {
        for (const s of sample) lines.push(s.trim());
      } else {
        lines.push(`checks failed (see ${ctx.failLog})`);
      }
    } else {
      lines.push(`checks failed (see ${ctx.failLog})`);
    }
  }
  return lines;
}

export const isAutoAccept = (ctx: Ctx): boolean => autoAccept(ctx).on;

/** Whether questions are auto-accepted, and what decided it: the run's saved choice, else SDLC_AUTO_ACCEPT. */
function autoAccept(ctx: Ctx): { on: boolean; saved: boolean; variable: boolean } {
  const val = ctx.env.SDLC_AUTO_ACCEPT;
  const variable = !!val && val !== '0' && val.toLowerCase() !== 'false';
  // The run's own saved choice (the run page's checkbox) wins over the environment, however the run was started.
  const saved = ctx.root && ctx.slug ? readRunOptions(registryDir(ctx.root), ctx.slug).autoAccept : undefined;
  return { on: saved ?? variable, saved: saved !== undefined, variable };
}

/**
 * What the run output says about auto-accept when questions wait in <where>: what is accepting them, or that a saved
 * "off" is overriding SDLC_AUTO_ACCEPT. '' when there is nothing to explain.
 */
export function autoAcceptLine(ctx: Ctx, where: string): string {
  const d = autoAccept(ctx);
  if (d.on) return `   ${d.saved ? 'auto-accept on (saved for this run)' : 'SDLC_AUTO_ACCEPT'}: auto-accepting suggestions in ${where}`;
  if (d.saved && d.variable) return `   auto-accept off (saved for this run): SDLC_AUTO_ACCEPT=${ctx.env.SDLC_AUTO_ACCEPT} is ignored; tick the box on the run page to change it`;
  return '';
}

export function autoAcceptQuestions(file: string): void {
  const text = fs.readFileSync(file, 'utf8');
  const qs = parseQuestions(text);
  if (qs.length > 0) {
    const answers: Record<string, string> = {};
    for (const q of qs) answers[String(q.n)] = 'accept';
    answerQuestions(file, answers);
  } else {
    fs.writeFileSync(file, text.replace(/^(\*\*Answer:\*\*)\s*$/gm, '$1 accept'));
  }
}

/**
 * An answered questions.md becomes the next round in decisions.md (so nothing is asked twice) and is removed; an
 * unanswered one pauses the run (exit 2).
 */
export function recordAnswers(ctx: Ctx, stage: 'Spec' | 'Plan'): void {
  const questions = at(ctx, `${ctx.docs}/questions.md`);
  const decisions = at(ctx, `${ctx.docs}/decisions.md`);
  if (!exists(questions)) return;
  fs.writeFileSync(questions, withAnswerLines(fs.readFileSync(questions, 'utf8')));
  const total = countLines(questions, /^### Q/);
  const answered = countLines(questions, /^\*\*Answer:\*\*\s*\S/);
  if (total === 0 || answered < total) {
    stop(ctx, `PAUSED: ${answered}/${total} questions answered in ${ctx.docs}/questions.md. Fill every '**Answer:**' line and rerun.`, 2, undefined, 'questions');
  }
  const round = countLines(decisions, /^## Round /) + 1;
  if (!exists(decisions)) fs.writeFileSync(decisions, `# Decisions for ${ctx.slug}\n`);
  const text = fs.readFileSync(questions, 'utf8');
  const body = text.replace(/\n$/, '').split('\n').filter(l => !l.startsWith('# ')).map(l => `${l}\n`).join('');
  fs.appendFileSync(decisions, `\n## Round ${round} (${stamp().slice(0, 10)})\n\n${body}`);
  appendRound(path.join(ctx.root, ctx.log), {
    kind: 'answers', at: new Date().toISOString(), stage,
    questions: parseQuestions(text).map(({ n, title, suggested, answer }) => ({
      n, title: title.slice(0, 2000), suggested: suggested.slice(0, 2000), answer: answer.slice(0, 2000),
    })),
  });
  setAside(ctx, [questions]);
  ctx.out(`   recorded round ${round} answers in ${ctx.docs}/decisions.md`);
}

/** The stop for a stage whose agent wrote no artifact: quote its last message and name its log, instead of stopping blankly. */
function notProduced(ctx: Ctx, agent: string, stage: string): never {
  const said = firstLine(agentLastMessage(at(ctx, `${ctx.log}/${agent}.json`)));
  return stop(ctx, `${stage} not produced${said ? `: ${agent} said "${said}"` : ''} (see ${ctx.log}/${agent}.log)`, 1, undefined, 'check-failed');
}

/** Questions left from the last stop: fills them when auto-accept is on, and says what decided. */
function settleWaiting(ctx: Ctx, questions: string): void {
  const line = autoAcceptLine(ctx, `${ctx.docs}/questions.md`);
  if (line) ctx.out(line);
  if (isAutoAccept(ctx)) autoAcceptQuestions(questions);
}

/** Spec: the agent writes specs-1.md, or questions.md (the run pauses for answers). */
export async function specStage(ctx: Ctx): Promise<void> {
  stage(ctx, '1/6 Spec');
  await tick();
  await checkStageAgent(ctx, 'spec');
  const questions = at(ctx, `${ctx.docs}/questions.md`);
  ctx.status?.beginStep?.('record-answers');
  if (exists(questions)) settleWaiting(ctx, questions);
  recordAnswers(ctx, 'Spec');
  const MAX_SPEC_ROUNDS = 5;
  let name = 'spec-1';
  while (true) {
    const round = countLines(at(ctx, `${ctx.docs}/decisions.md`), /^## Round /) + 1;
    name = `spec-${round}`;
    ctx.status.attempt = `${round}/${MAX_SPEC_ROUNDS}`;
    ctx.status.write();
    ctx.status?.beginStep?.('write-spec');
    await runAgent(ctx, name, 'spec');
    if (exists(questions)) {
      const line = autoAcceptLine(ctx, `${ctx.docs}/questions.md (round ${round})`);
      const accepting = isAutoAccept(ctx) && round < MAX_SPEC_ROUNDS;
      if (line && (accepting || !isAutoAccept(ctx))) ctx.out(line);
      if (accepting) {
        autoAcceptQuestions(questions);
        recordAnswers(ctx, 'Spec');
        continue;
      }
      stop(ctx, `PAUSED: new questions in ${ctx.docs}/questions.md. Fill each '**Answer:**' (write 'accept' to take the suggestion) and rerun.`, 2, undefined, 'questions');
    }
    break;
  }
  ctx.status?.beginStep?.('check-spec');
  if (!exists(at(ctx, `${ctx.docs}/specs-1.md`))) notProduced(ctx, name, 'Spec');
  await commitStageDocs(ctx, 'spec', 'add the spec');
}

/** Plan: the agent writes plan-1.md, or questions.md for open technical questions (the run pauses for answers). */
export async function planStage(ctx: Ctx): Promise<void> {
  stage(ctx, '2/6 Plan');
  await tick();
  if (!exists(at(ctx, `${ctx.docs}/specs-1.md`))) stop(ctx, `FROM=${ctx.from} but ${ctx.docs}/specs-1.md is missing: run Spec first`);
  await checkStageAgent(ctx, 'plan');
  const questions = at(ctx, `${ctx.docs}/questions.md`);
  if (ctx.from === 'plan') {
    ctx.status?.beginStep?.('record-answers');
    if (exists(questions)) settleWaiting(ctx, questions);
    recordAnswers(ctx, 'Plan');
  }
  const MAX_PLAN_ROUNDS = 5;
  for (let attempt = 1; attempt <= MAX_PLAN_ROUNDS; attempt++) {
    ctx.status.attempt = `${attempt}/${MAX_PLAN_ROUNDS}`;
    ctx.status.write();
    ctx.status?.beginStep?.('write-plan');
    await runAgent(ctx, 'plan', 'plan');
    if (exists(questions)) {
      const line = autoAcceptLine(ctx, `${ctx.docs}/questions.md (plan attempt ${attempt})`);
      const accepting = isAutoAccept(ctx) && attempt < MAX_PLAN_ROUNDS;
      if (line && (accepting || !isAutoAccept(ctx))) ctx.out(line);
      if (accepting) {
        autoAcceptQuestions(questions);
        recordAnswers(ctx, 'Plan');
        continue;
      }
      stop(ctx, `PAUSED: the Plan agent has open questions in ${ctx.docs}/questions.md. Fill each '**Answer:**' (write 'accept' to take the suggestion) and resume: ${resumeCommand(ctx.slug, 'plan')}`, 2, 'plan', 'questions');
    }
    break;
  }
  ctx.status?.beginStep?.('check-plan');
  if (!exists(at(ctx, `${ctx.docs}/plan-1.md`))) notProduced(ctx, 'plan', 'Plan');
  await commitStageDocs(ctx, 'plan', 'add the plan');
}

function hasImplSince(ctx: Ctx, firstRedSha: string): boolean {
  if (!firstRedSha || !ctx.git?.findCommits) return false;
  if (ctx.git.findCommits([implementPattern(ctx.slug), finalisePattern(ctx.slug)]).length > 0) return true;
  const specs = ctx.layout?.testPathspecs || [];
  const testFiles = new Set([
    ...ctx.git.lines('diff', '--name-only', firstRedSha, '--', ...specs),
    ...ctx.git.lines('ls-files', '--others', '--exclude-standard', '--', ...specs),
  ].map(f => f.trim()).filter(Boolean));
  const changedFiles = [
    ...ctx.git.lines('diff', '--name-only', firstRedSha),
    ...ctx.git.lines('ls-files', '--others', '--exclude-standard'),
  ].map(f => f.trim()).filter(Boolean);
  return changedFiles.some(f =>
    !testFiles.has(f)
    && f !== ctx.backlog
    && !f.startsWith(`${ctx.docs}/`)
    && !f.startsWith(`${ctx.log}/`));
}

/** What the Red tests agent reads on its one retry: the repeated names and the tests that already pass. */
function redRetryNote(repeated: string[], passing: string[]): string {
  const parts = ['The Red tests gate stopped the first attempt. Fix this before anything else.'];
  if (repeated.length) parts.push(`These test names repeat in the new tests. Give every test, and every row of a parameterised test, a unique name in its file (use the framework's placeholder, such as %s or $name):\n${repeated.join('\n')}`);
  if (passing.length) parts.push(`Each of these tests passes on the code before the change:\n${passing.join('\n')}\nIf it checks behaviour that already exists, delete it or rewrite it to check only the new behaviour. If it does check new behaviour, the spec or plan is missing something, so leave the test as it is.`);
  return parts.join('\n');
}

/** Red tests: the agent writes failing tests; they must fail (red gate), then they are committed and locked. */
export async function redTestsStage(
  ctx: Ctx,
  fix?: { round: number; findings: string[]; blockers: string[] },
): Promise<{ failing: boolean }> {
  stage(ctx, '3/6 Red tests (red gate)');
  await tick();
  if (!exists(at(ctx, `${ctx.docs}/plan-1.md`))) stop(ctx, `FROM=${ctx.from} but ${ctx.docs}/plan-1.md is missing: run Plan first`);
  await checkStageAgent(ctx, 'red-tests');
  const fixing = !!ctx.promptExtra?.REVIEW_FINDINGS;
  const priorList = fixing ? readTestList(ctx) : undefined;
  setAside(ctx, [`${ctx.log}/red.json`]);
  const existingRedShas = ctx.git.findCommits ? ctx.git.findCommits([redPattern(ctx.slug), repairPattern(ctx.slug)]) : [];
  const firstRedSha = (ctx.git.findCommits ? ctx.git.findCommits([redPattern(ctx.slug)])[0] : '') || existingRedShas[0] || '';
  if (existingRedShas.length) {
    ctx.redSha = existingRedShas[existingRedShas.length - 1];
    ctx.origRedSha = firstRedSha;
  }
  const existingTests = firstRedSha ? redCommitTestFiles(ctx) : [];
  const srcBefore = ctx.git.sourceHash ? ctx.git.sourceHash(ctx.layout.sourceDirs || [], ctx.layout.testPathspecs || [], ctx.config.backlogDir || '') : undefined;
  // What "new" means for the red gate: the tree before the agent ran, or before the first red commit on a resumed run.
  // Red tests for Review findings: the code is implemented already, so a new test must fail against the tree as it is now.
  let retryNote = '';
  // The handoff (pipeline finding and user instruction) is consumed by the first attempt; the retry still reads it, before its own note.
  const handed = ctx.handoff?.text ?? '';
  const baseSha = (firstRedSha && !fixing ? ctx.git.tryRun('rev-parse', '--verify', `${firstRedSha}^`)?.trim() : '') || ctx.git.head();
  // The agent runs at most twice: a retry (not in the Review fix loop) when the new tests repeat a name or already pass.
  const maxAttempts = fixing ? 1 : 2;
  // The budget the run page shows. A test file the project's static checks reject earns the one retry even in the Review
  // fix loop: the defect is in the tests, and only the Red tests agent may edit them.
  let limit = maxAttempts;
  let gateFiles: string[] = [];
  let failing = true;
  let covered: { file: string; name: string }[] = [];
  const fixStop = (head: string, detail: string[], opts?: { log?: string; detailCap?: number }): never => {
    const cap = opts?.detailCap ?? 5;
    const log = opts?.log ?? `${ctx.log}/tests.log`;
    const findingLines = (fix?.findings ?? []).map(f => `  finding: ${f.replace(/\s+/g, ' ').trim()}`);
    const roundHeader = fix ? [`Review fix loop (round ${fix.round}) findings:`] : [];
    const full = [`RED GATE FAILED: ${head}`, ...detail, ...roundHeader, ...findingLines, `See ${log}`].join('\n');
    keepError(ctx, 'red gate', full);
    const capLines = (xs: string[], max: number) =>
      xs.length > max ? [...xs.slice(0, max), `... and ${xs.length - max} more (see ${ctx.log}/errors.log)`] : xs;
    const shown = [
      `RED GATE FAILED: ${head}`,
      ...capLines(detail, cap),
      ...roundHeader,
      ...capLines(findingLines, 5),
      `See ${log}`,
    ].join('\n');
    stop(ctx, shown, 1, 'red-tests', 'check-failed');
  };
  for (let attempt = 1; ; attempt++) {
    ctx.status.attempt = `${attempt}/${limit}`;
    ctx.status.write();
    ctx.status?.beginStep?.('write-red-tests');
    if (attempt === 1) await runAgent(ctx, 'tests', 'red-tests');
    else {
      const before = ctx.promptExtra;
      ctx.promptExtra = { ...before, HANDOFF: [handed, retryNote].filter(Boolean).join('\n\n') };
      try { await runAgent(ctx, 'tests', 'red-tests'); } finally { ctx.promptExtra = before; }
    }
    await tick();
    ctx.status?.beginStep?.('check-red-tests-fail');
    if (srcBefore !== undefined && ctx.git.sourceHash!(ctx.layout.sourceDirs || [], ctx.layout.testPathspecs || [], ctx.config.backlogDir || '') !== srcBefore) {
      stop(ctx, 'GUARD FAILED: source files were modified during Red tests', 1, undefined, 'check-failed');
    }
    // Only the tests this task added or changed (or existing red tests on a resumed run) are run: the rest of the suite is
    // slow, and an unrelated failure there must not make a new test that passes look red.
    const added = newTestFiles(ctx);
    const allTaskTests = [...new Set([...existingTests, ...added])];
    if (fixing && added.length === 0) fixStop('the Red tests agent added or changed no test file', []);
    if (allTaskTests.length === 0) stop(ctx, `RED GATE FAILED: the Red tests agent added or changed no test file. See ${ctx.log}/tests.log`, 1, undefined, 'check-failed');
    gateFiles = added.length > 0 ? added : existingTests;
    // A test file the project's lint or typecheck rejects fails CI after Implement, which may not edit it: catch it here,
    // where the agent that wrote the test can fix it, before the suite is even run.
    const staticFails = await staticCheckFailures(ctx, allTaskTests);
    if (staticFails.length) {
      const commands = [ctx.config.lint, ctx.config.typecheck].filter(Boolean).join(', ');
      const head = `RED GATE FAILED: ${staticFails.length} static check failure(s) in the new test files (${commands}):`;
      if (attempt < 2) {
        ctx.out(`   .. Red tests retry (a new test file fails the project's static checks): running the Red tests agent once more`);
        limit = Math.max(limit, 2);
        retryNote = staticRetryNote(staticFails);
        continue;
      }
      if (fixing) fixStop(`${staticFails.length} static check failure(s) in the new test files (${commands}):`, staticFails, { log: `${ctx.log}/red-checks.log`, detailCap: 10 });
      keepError(ctx, 'red gate', `${head}\n${staticFails.join('\n')}`);
      const shown = staticFails.slice(0, 20).concat(staticFails.length > 20 ? [`... and ${staticFails.length - 20} more`] : []);
      stop(ctx, [head, ...shown, `See ${ctx.log}/red-checks.log`].join('\n'), 1, 'red-tests', 'check-failed');
    }
    const redPassed = hasImplSince(ctx, firstRedSha) && !fixing
      ? testsPassAt(ctx, firstRedSha, allTaskTests, { targetFiles: gateFiles, onlyTargets: true, noAllowFailures: true })
      : testsPass(ctx, { targetFiles: gateFiles, onlyTargets: true, noAllowFailures: true });
    if (fixing) {
      const judged = judgeFixTests(ctx, ctx.origRedSha || '', baseSha, gateFiles);
      const noOrig = !ctx.origRedSha ? ['no first red-tests commit to check against'] : [];
      if (judged.unreadable) {
        fixStop(`could not read the per-test results: ${judged.unreadable}`, []);
      }
      if (!redPassed && !judged.failing) {
        fixStop('the test run failed but reported no failing test', []);
      }
      if (fix?.blockers.length && !judged.failing) {
        const detail = [
          ...fix.blockers.map(b => `  blocker: ${b.replace(/\s+/g, ' ').trim()}`),
          ...judged.rejected.map(t => `  test: ${t.file} :: ${t.name}`),
          ...noOrig,
        ];
        fixStop('blocker finding(s) with no failing test on the current tree (a Review finding was wrong or already fixed)', detail);
      }
      if (judged.rejected.length) {
        const detail = [
          ...judged.rejected.map(t => `  test: ${t.file} :: ${t.name}`),
          ...noOrig,
        ];
        fixStop(`${judged.rejected.length} new test(s) pass on the current tree and are not shown to fail before Implement:`, detail);
      }
      if (!judged.failing && !judged.newPassing.length) {
        fixStop('no test fails and no new test was added, so the findings are not covered', []);
      }
      covered = judged.newPassing;
      failing = judged.failing;
      break;
    }
    if (redPassed) stop(ctx, `RED GATE FAILED: new tests pass before implementation. See ${ctx.log}/tests.log`, 1, undefined, 'check-failed');
    // A name that two new tests share cannot tell them apart in a result (and a re-run would mix them up): not in the fix loop.
    const repeated = fixing ? [] : repeatedTestNames(ctx, gateFiles);
    // Some new tests failing is not enough: a new test that already passes proves nothing about the new work.
    const vacuous = newPassingTests(ctx, baseSha, gateFiles);
    if (repeated.length === 0 && vacuous.length === 0) break;
    const repeatedList = repeated.map(t => `${t.file} :: ${t.name}`);
    const vacuousList = vacuous.map(t => `${t.file} :: ${t.name}`);
    const retryable = attempt < maxAttempts;
    if (retryable) {
      ctx.out(`   .. Red tests retry (${repeated.length} repeated name(s), ${vacuous.length} test(s) that already pass): running the Red tests agent once more`);
      retryNote = redRetryNote(repeatedList, vacuousList);
      continue;
    }
    if (repeated.length > 0) {
      const head = `RED GATE FAILED: ${repeated.length} test name(s) repeat in the new tests:`;
      keepError(ctx, 'red gate', `${head}\n${repeatedList.join('\n')}`);
      stop(ctx, [head, ...repeatedList.slice(0, 20), ...(repeatedList.length > 20 ? [`... and ${repeatedList.length - 20} more`] : [])].join('\n'), 1, 'red-tests', 'check-failed');
    }
    const shown = vacuousList.slice(0, 20).concat(vacuousList.length > 20 ? [`... and ${vacuousList.length - 20} more (see ${ctx.log}/red-passing.md)`] : []);
    const head = `RED GATE FAILED: ${vacuous.length} new test(s) already pass before implementation: they test behaviour that already exists, which the spec or plan did not identify as existing. Fix the spec or plan (mark that behaviour as existing), then run again from Spec or Plan.${maxAttempts > 1 ? ' (after one Red tests retry)' : ''}`;
    writeRunFile(ctx, at(ctx, `${ctx.log}/red-passing.md`), `${head}\n${vacuousList.join('\n')}\n`);
    keepError(ctx, 'red gate', `${head}\n${vacuousList.join('\n')}`);
    stop(ctx, [head, ...shown].join('\n'), 1, 'plan', 'check-failed');
  }
  await tick();
  ctx.status?.beginStep?.('lock-red-tests');
  ctx.git.run('add', '-A', '--', ctx.docs);
  ctx.git.addTests(ctx.layout.testPathspecs);
  const hasStaged = !firstRedSha || !ctx.git.findCommits || ctx.git.lines('diff', '--cached', '--name-only').some(f => f.trim() !== '' && !isCostFile(ctx, f));
  if (hasStaged) {
    const cost = await writeCostLog(ctx);
    if (cost.length) ctx.git.run('add', '--', ...cost);
    ctx.git.run('commit', '-q', '-m', `[red-tests] test(${ctx.slug}): add failing tests`);
    ctx.redSha = ctx.git.head();
  } else {
    ctx.redSha = existingRedShas[existingRedShas.length - 1] || ctx.git.head();
    ctx.out(` existing red tests in ${short(ctx.redSha)} are sufficient; no new test commit needed`);
  }
  ctx.origRedSha = firstRedSha || ctx.redSha;
  ctx.lockSha = ctx.git.head();
  const originalBase = firstRedSha ? ctx.git.run('rev-parse', `${firstRedSha}^`).trim() : baseSha;
  const changedInReview = fixing && hasStaged
    ? ctx.git.lines('diff', '--no-renames', '--name-only', `${ctx.redSha}^`, ctx.redSha, '--', ...ctx.layout.testPathspecs)
    : [];
  acceptRedTests(ctx, originalBase, gateFiles, priorList, changedInReview, covered);
  recordLock(ctx, 'red-tests');
  // The full suite in CI: the tests are locked, so push and open the draft PR now (a failed red gate never gets here).
  if (ctx.config.tests.fullSuite === 'ci') await openCi(ctx);
  else if (ctx.movedFrom) await openMovedPr(ctx);
  return { failing };
}

/** Whether the full suite runs in CI for this run: the setting is on and CI has not been given up on. */
const ciOn = (ctx: Ctx): boolean => ctx.config.tests.fullSuite === 'ci' && ctx.ciAvailable !== false;

/** The PR link recorded in brief.md, or null. */
function briefPr(ctx: Ctx): string | null {
  try { return getPrFromBrief(fs.readFileSync(at(ctx, `${ctx.docs}/brief.md`), 'utf8')); } catch { return null; }
}

/** From now on the run behaves as if tests.fullSuite were "local": says why, and records it for the run page. */
function fallBack(ctx: Ctx, reason: string): void {
  keepError(ctx, 'CI unavailable', reason);
  ctx.ciAvailable = false;
  ctx.ciFallbackReason = reason;
  ctx.status?.failStep?.(ctx.status.stage === 'Finalise' ? 'wait-for-ci' : 'run-full-suite-in-ci', `could not run: ${reason}`);
  ctx.out(`CI unavailable (${reason}): running the full suite locally`);
  setCiStatus(ctx, { state: 'unavailable: running locally', reason });
}

/** This step runs the full suite locally because CI did not start; unlike fallBack, CI stays on for the rest of the run. */
function localThisStep(ctx: Ctx, reason: string): void {
  keepError(ctx, 'CI did not start', reason);
  ctx.status?.failStep?.(ctx.status.stage === 'Finalise' ? 'wait-for-ci' : 'run-full-suite-in-ci', `could not run: ${reason}`);
  ctx.out(`CI did not start (${reason}): running the full suite locally for this step; CI stays on`);
  setCiStatus(ctx, { state: 'did not start: running locally', reason });
}

/**
 * Whether a refused push gets the push check. Not when the developer turned it off, not in Resolve conflicts (it works on
 * the pull request's own branch), and not on a kept attempt ("Fix with Implement"): that branch was reset to a rebased
 * result, so its push is rightly not a fast-forward, and the lease push at the end of the run is what updates origin.
 */
function mayCheckPush(ctx: Ctx): boolean {
  return !pushCheckSkipped(ctx.env) && ctx.status.stage !== 'Resolve conflicts' && ctx.env.SDLC_ON_ATTEMPT !== '1';
}

/** Where a run resumes when the push check stops it in <stage> (Red tests has committed its tests by then). */
const RESUME_AFTER: Record<string, From> = { 'Red tests': 'implement', Implement: 'implement', 'Test repair': 'test-repair', Review: 'review' };
const resumeKey = (ctx: Ctx): From => RESUME_AFTER[ctx.status.stage] || ctx.from;

/**
 * Implement's push was refused: the push check settles the branch (a fix, or a new branch), and the round goes on once
 * CI can be used on it. False when not (the run then pauses as for any push failure; a resume goes on from that branch).
 */
async function pushAfterCheck(ctx: Ctx): Promise<boolean> {
  await ensurePushable(ctx, { resume: resumeKey(ctx), fresh: false });
  const r = await checkCiAvailability(ctx);
  if (!r.available) return false;
  setCiStatus(ctx, { state: 'waiting', pr: r.pr ?? briefPr(ctx), ...(r.prDraft !== undefined ? { prDraft: r.prDraft } : {}) });
  return true;
}

/** Pushes the branch and opens (or finds) the draft PR; when CI cannot be used the run falls back to the local full suite. */
async function openCi(ctx: Ctx): Promise<void> {
  let r = await checkCiAvailability(ctx);
  // Origin refused the push: the push check settles the branch, and CI is asked once more (never in a loop).
  if (!r.available && r.rejected && mayCheckPush(ctx)) {
    await ensurePushable(ctx, { resume: resumeKey(ctx), fresh: false });
    r = await checkCiAvailability(ctx);
  }
  if (!r.available) { fallBack(ctx, r.reason || 'unknown'); return; }
  ctx.ciAvailable = true;
  setCiStatus(ctx, { state: 'waiting', pr: r.pr ?? briefPr(ctx), ...(r.prDraft !== undefined ? { prDraft: r.prDraft } : {}) });
}

/**
 * A resumed run (FROM implement, test-repair or review): the tests are locked at the commit the run continues from (the
 * branch head), so what the developer committed meanwhile (a merge of the base branch, say) is not a change to the tests.
 */
export function resumeAtTests(ctx: Ctx): void {
  ctx.lockSha = ctx.git.head();
  const firstRed = (ctx.git.findCommits ? ctx.git.findCommits([redPattern(ctx.slug)])[0] : '') || '';
  if (ctx.from === 'test-repair') {
    stage(ctx, '4b Test repair (only because the Implement agent claimed test defects)');
    ctx.redSha = ctx.git.findCommit([redPattern(ctx.slug)]);
    const errs = resumecheck(ctx.keys, ctx.redSha, `${ctx.docs}/test-issues.md`, ctx.slug, ctx.lockSha);
    if (errs.length) { ctx.err(errs.map(e => `REJECT: ${e}`).join('\n')); stop(ctx, null); }
  } else {
    // Review and Finalise resume from the latest locked tests (the red-tests commit, or the Test repair commit after it).
    ctx.redSha = ctx.git.findCommit([redPattern(ctx.slug), ...(ctx.from === 'review' || ctx.from === 'finalise' || ctx.from === 'resolve-conflicts' ? [repairPattern(ctx.slug)] : [])]);
    if (!ctx.redSha) stop(ctx, `FROM=${ctx.from} but no red-tests commit found for ${ctx.slug}`);
  }
  ctx.origRedSha = firstRed || ctx.redSha;
  ctx.out(`Resuming at ${ctx.from} from tests commit ${short(ctx.redSha)}`);
}

/** Implement: up to maxAttempts agent runs until the tests and the integration suite pass; the tests must not change. */
export async function implementStage(ctx: Ctx): Promise<boolean> {
  const { maxAttempts } = ctx.limits;
  stage(ctx, `4/6 Implement (green gate, max ${maxAttempts} attempts)`);
  await tick();
  const issues = at(ctx, `${ctx.docs}/test-issues.md`);
  if (exists(issues)) ctx.out('WARNING: test-issues.md exists and is moved to the logs/previous folder; use FROM=test-repair to resume at Test repair');
  setAside(ctx, [`${ctx.docs}/test-issues.md`]);
  // The agent is checked first, so a limit or a broken CLI stops in seconds, before the install and the tests.
  await checkStageAgent(ctx, 'implement');
  installDeps(ctx);
  await tick();
  // A resumed run (a new process) learns whether CI is reachable; an unchanged head that was already pushed is waited on first.
  const resumed = ctx.config.tests.fullSuite === 'ci' && ctx.from === 'implement';
  // Only a CI pause (which saved the attempts) left a wait to resume: a head pushed by Red tests, or after a failed
  // stage, is not waited on again.
  const pushedUnchanged = resumed && fs.existsSync(attemptsFile(ctx)) && headIsPushed(ctx);
  if (ctx.config.tests.fullSuite === 'ci' && ctx.ciAvailable === undefined) await openCi(ctx);
  const used = resumed ? takeAttempts(ctx) : (takeAttempts(ctx), 0);
  let last: { sha: string; result: CiStepResult } | null = null;
  // A restart reads a test log from the code as it is now: the newest completed baseline or attempt check with the same
  // fingerprint (head, edits, test list and settings) is restored, else a fresh baseline runs.
  if (ctx.fromN === 4) {
    const reuse = reusableBaseline(ctx);
    if (reuse && restoreBaseline(ctx, reuse)) {
      const ran = reuse.durationSec === undefined ? '' : ` (ran ${duration(reuse.durationSec * 1000, true)})`;
      const from = reuse.by === 'gate' ? 'the last attempt\'s test result' : 'result';
      const detail = `unchanged since ${clock(reuse.startedAt)}, ${from} reused${ran}`;
      ctx.status?.beginStep?.('run-baseline', detail);
      ctx.out(`   tests ${detail}: ${ctx.log}/baselines/${reuse.id}.log`);
    } else {
      const isScoped = ctx.config.tests?.preliminary !== 'full';
      ctx.status?.beginStep?.('run-baseline');
      const started = beginBaseline(ctx);
      testsPass(ctx, isScoped ? { testList: true, onlyTargets: true } : { full: true });
      endBaseline(ctx, started);
    }
    await tick();
  }
  // Fixed: the next CI run decides, and the merged result is checked before it is pushed.
  const fixed = () => setAside(ctx, [`${ctx.docs}/ci-failure.md`, `${ctx.docs}/merge-failure.md`]);
  let previousFails: string[] | null = null;
  if (pushedUnchanged && ciOn(ctx)) {
    // The wait that was interrupted: it does not use an attempt.
    const result = await awaitCi(ctx, ctx.git.head(), used);
    last = { sha: result.sha, result };
    if (settleCi(ctx, result, result.sha) === 'green') { fixed(); ctx.out(' CI green'); return true; }
  }
  for (let i = used + 1; i <= maxAttempts; i++) {
    const viaCi = ciOn(ctx);
    const started = new Date();
    const endRound = (status: string) => {
      const ended = new Date();
      ctx.out(`  start time: ${stamp(started)}  end time: ${stamp(ended)}  (${duration(ended.getTime() - started.getTime())})`);
      ctx.out(`  status: ${status}`);
    };
    if (viaCi) {
      const model = ctx.status.models?.implement;
      ctx.out(`Round ${i}: implement`);
      ctx.out(`  agent ${agentFor(ctx.config, 'implement').harness} is running implement with model ${model?.model || 'default'} and effort ${model?.effort || 'default'}`);
    } else ctx.out(` attempt ${i}`);
    ctx.status.attempt = `${i}/${maxAttempts}`;
    ctx.status?.beginStep?.('implement');
    await runAgent(ctx, `impl-${i}`, 'implement');
    await tick();
    ctx.status?.beginStep?.('check-tests-unchanged');
    const touched = ctx.git.testsChangedSince(ctx.lockSha, ctx.layout.testPathspecs);
    if (touched.length) {
      ctx.out('GUARD FAILED: tests were modified during implementation');
      recordGuard(ctx, ctx.status.stage, touched);
      for (const f of touched) ctx.out(f);
      stop(ctx, null, 1, undefined, 'check-failed');
    }
    await tick();
    if (viaCi) ctx.out('  Red tests: running locally');
    const check = beginBaseline(ctx, 'gate');
    const green = await successCheck(ctx, { testList: true, testsStep: viaCi ? 'run-red-tests' : 'run-unit-tests' });
    endBaseline(ctx, check);
    if (viaCi) {
      const n = localCounts(ctx);
      ctx.out(green ? `  Red tests: passed locally${n ? ` (${n.total} tests)` : ''}` : `  Red tests: failed locally${n ? ` (${n.failed} of ${n.total} tests failed)` : ''}`);
    }
    if (green && !viaCi) { fixed(); ctx.out(' tests and integration green'); return true; }
    if (green) {
      // The local gate passed: commit what this attempt changed, push, and let CI run the full suite on that commit.
      let sha: string;
      let committed = false;
      try {
        committed = await commitAttempt(ctx, i);
        ctx.git.run('push', '-u', 'origin', ctx.branch);
        sha = ctx.git.head();
      } catch (e) {
        const message = String((e as Error).message);
        keepError(ctx, 'implement push', message);
        // Origin refused it: the push check settles the branch and the round goes on as after a push.
        if (!(isRejectedPush(message) && mayCheckPush(ctx) && await pushAfterCheck(ctx))) {
          endRound('Push failed (paused)');
          setCiStatus(ctx, { state: 'timed out (paused)', reason: 'push failed' });
          saveAttempts(ctx, i - 1);
          return stop(ctx, `PAUSED: ${message.split('\n')[0]}. Fix it and resume with FROM=implement (${resumeCommand(ctx.slug, 'implement')})`, 2, 'implement');
        }
        sha = ctx.git.head();
      }
      let result: CiStepResult;
      if (!committed && last && last.sha === sha) result = last.result; // nothing new to check: CI already answered for this head
      else {
        try {
          const waited = await awaitCi(ctx, sha, i - 1);
          result = waited;
          sha = waited.sha; // a resolved conflict moves the head
        } catch (e) { endRound('Paused'); throw e; }
        last = { sha, result };
      }
      endRound(ciStatusLine(result, ctx.config.ci.waitMinutes));
      const kind = settleCi(ctx, result, sha);
      if (kind === 'green') { fixed(); return true; }
      if (kind === 'red') {
        await tick();
        const n = result.sideEffects.length;
        ctx.out(`   !! attempt ${i} failed in CI: ${n} side-effect failure${n === 1 ? '' : 's'}`);
        for (const f of result.sideEffects.slice(0, 8)) ctx.out(`      ${f.file || f.checkName}${f.testName ? ` :: ${f.testName}` : ''}`);
        continue;
      }
      // CI has no workflow (the rest of the stage runs locally), or did not start after Resolve conflicts (this gate only).
      if (await successCheck(ctx, { testList: true, testsStep: 'run-full-suite-locally' })) { fixed(); ctx.out(' tests and integration green'); return true; }
    } else if (viaCi) endRound('Red - local gate failed (see the test log)');
    await tick();
    const fails = formatCheckFailures(ctx);
    const same = repeatedFailures(previousFails, fails);
    const gateWarnings = same ? [`the same ${fails.length} failing check${fails.length > 1 ? 's' : ''} as attempt ${i - 1}: this round changed nothing about the result`] : [];
    appendRound(at(ctx, ctx.log), { kind: 'gate', at: stamp(), agent: `impl-${i}`, failing: fails, warnings: gateWarnings });
    for (const w of gateWarnings) ctx.out(`   !! observed after attempt ${i}: ${w}`);
    previousFails = fails;
    if (fails.length) {
      ctx.out(`   !! attempt ${i} failed: ${fails.length} failing check${fails.length > 1 ? 's' : ''}`);
      for (const f of fails.slice(0, 8)) ctx.out(`      ${f}`);
      if (fails.length > 8) ctx.out(`      ... and ${fails.length - 8} more`);
    } else {
      ctx.out(`   !! attempt ${i} failed (see ${ctx.failLog || `${ctx.log}/tests.log`})`);
    }
    if (exists(issues)) {
      ctx.out(`   agent claimed test defect in ${ctx.docs}/test-issues.md`);
    }
  }
  return false;
}

const attemptsFile = (ctx: Ctx): string => at(ctx, `${ctx.log}/ci-attempts.json`);

/** Remembers how many Implement attempts were used before a pause, so a resume keeps the budget. */
function saveAttempts(ctx: Ctx, attempts: number): void {
  try { writeRunFile(ctx, attemptsFile(ctx), `${JSON.stringify({ attempts })}\n`); } catch (e) {
    keepError(ctx, 'save the Implement attempts', (e as Error).message);
    ctx.out(`WARNING: could not save the Implement attempts used (${ctx.log}/ci-attempts.json): a resume starts the count again (see ${ctx.log}/errors.log)`);
  }
}

/** The attempts saved by a pause (0 when none); the working record is archived once consumed. */
function takeAttempts(ctx: Ctx): number {
  let n = 0;
  if (!fs.existsSync(attemptsFile(ctx))) return 0;
  try { n = Number(JSON.parse(fs.readFileSync(attemptsFile(ctx), 'utf8')).attempts) || 0; } catch (e) {
    keepError(ctx, 'read the Implement attempts', String(e));
    ctx.out(`WARNING: could not read the Implement attempts: ${String(e)}`);
  }
  setAside(ctx, [attemptsFile(ctx)]);
  return Math.max(0, n);
}

/** Whether the branch head is the one origin has: a resume on it need not push again. */
function headIsPushed(ctx: Ctx): boolean {
  try {
    const remote = String(ctx.git.run('rev-parse', '--verify', '--quiet', `refs/remotes/origin/${ctx.branch}`)).trim();
    return remote !== '' && remote === ctx.git.head();
  } catch { return false; }
}

/** Commits the files this attempt changed (Finalise's rules: baseline-filtered, no secrets, generated or large files), with the cost log. False when there are none. */
async function commitAttempt(ctx: Ctx, attempt: number): Promise<boolean> {
  let include: string[] = [];
  try { include = changed(at(ctx, `${ctx.log}/baseline.json`), { root: ctx.root, maxBytes: ctx.config.finalise.maxFileBytes }).include; } catch { include = []; }
  // The cost log alone is no work: it rides along only with a commit that has some.
  include = include.filter(f => !isCostFile(ctx, f));
  if (!include.length) return false;
  for (const f of await writeCostLog(ctx)) if (!include.includes(f)) include.push(f);
  ctx.git.run('add', '-A', '--', ...include);
  ctx.git.run('commit', '-q', '-m', `[implement] feat(${ctx.slug}): implement (attempt ${attempt})`, '-m', include.slice(0, 50).join('\n'), '--', ...include);
  return true;
}

/**
 * Waits for CI on <sha> and says what it found, with the commit CI ran on (`sha`). A timeout, or a CI query that fails,
 * pauses the run (exit 2): the attempts used so far (<usedBefore>) are kept for the resume. A PR that conflicts with its
 * base gets no CI at all: Resolve conflicts runs inline, then CI is awaited on the resolved head; a PR still conflicting
 * after that pauses the run.
 */
async function awaitCi(ctx: Ctx, sha: string, usedBefore: number, resolved = false): Promise<CiStepResult & { sha: string }> {
  const resume: From = ctx.status.stage === 'Finalise' ? 'finalise' : 'implement';
  const pr = ctx.status.ci?.pr || briefPr(ctx) || ctx.branch;
  const number = /\/pull\/(\d+)/.exec(pr)?.[1];
  const prName = number ? `PR #${number}` : pr;
  const ciStep = resume === 'finalise' ? 'wait-for-ci' : 'run-full-suite-in-ci';
  ctx.status?.beginStep?.(ciStep);
  ctx.out(`  Full suite in CI: running (${prName}, commit ${short(sha)})`);
  setCiStatus(ctx, { state: 'running', failingChecks: [], warnings: [], sha, runUrl: undefined, reason: undefined });
  const answeredBefore = ctx.ciLastResult !== undefined && ctx.ciLastResult.status !== 'unavailable';
  // After Resolve conflicts, GitHub first works out whether the PR merges, so CI gets longer to start (never past the CI wait).
  const startWaitMs = resolved ? Math.min(AFTER_RESOLVE_START_MS, ctx.config.ci.waitMinutes * 60_000) : undefined;
  const conflictGraceMs = resolved ? AFTER_RESOLVE_CONFLICT_GRACE_MS : undefined;
  let result = await waitForCiAndClassify(ctx, sha, { prUrl: pr, startTime: Date.now(), startWaitMs, conflictGraceMs, onRun: runUrl => setCiStatus(ctx, { state: 'running', runUrl }) });
  if (result.status === 'unavailable' && result.reason === CI_CONFLICTS) {
    const base = ctx.config.git.base || 'main';
    ctx.status?.failStep?.(ciStep, `could not run: ${prName} conflicts with ${base}`);
    if (resolved) {
      ctx.out(`  status: CI cannot run: ${prName} still conflicts with ${base} (paused)`);
      setCiStatus(ctx, { state: 'conflicts (paused)', reason: CI_CONFLICTS });
      saveAttempts(ctx, usedBefore);
      return stop(ctx, `PAUSED: CI cannot run: ${prName} still conflicts with ${base} after Resolve conflicts. Resolve the conflicts on GitHub or by hand, then resume with FROM=${resume} (${resumeCommand(ctx.slug, resume)}).`, 2, resume);
    }
    const files = prConflictFiles(ctx, base);
    const where = files?.length ? ` in ${files.length} file${files.length === 1 ? '' : 's'}: ${files.slice(0, 8).join(', ')}${files.length > 8 ? `, +${files.length - 8} more` : ''}` : '';
    ctx.out(`  status: CI cannot run: ${prName} conflicts with ${base}${where}. Resolve conflicts runs now`);
    setCiStatus(ctx, { state: 'conflicts: resolving', reason: `${CI_CONFLICTS}${where}` });
    ctx.status?.beginStep?.('resolve-pr-conflicts', number ? `#${number}` : prName);
    await resolveConflictsStage(ctx, { inline: { resume, caller: ctx.status.stage } });
    return awaitCi(ctx, ctx.git.head(), usedBefore, true);
  }
  // After Resolve conflicts pushed, CI decides if it starts on the new head; when it does not, this step alone runs the full
  // suite locally and CI stays on, so the next attempt goes to CI again (what CI last answered is kept). Otherwise "no
  // workflow" falls back only on the first wait (4.3); once CI has answered, a missing check is a CI problem: pause.
  if (result.status === 'unavailable' && resolved) {
    const minutes = Math.round((startWaitMs ?? 0) / 60_000);
    return { ...result, reason: `CI did not start on ${short(sha)} within ${minutes} min of Resolve conflicts`, localThisStep: true, sha };
  }
  if (result.status === 'unavailable' && answeredBefore) result = { ...result, status: 'timed-out', reason: `CI registered no check for ${short(sha)}` };
  ctx.ciLastResult = result;
  if (result.status === 'timed-out') {
    ctx.out(`  status: ${result.reason ? `${result.reason} (paused)` : ciStatusLine(result, ctx.config.ci.waitMinutes)}`);
    setCiStatus(ctx, { state: 'timed out (paused)' });
    saveAttempts(ctx, usedBefore);
    stop(ctx, `PAUSED: CI did not finish. To wait for it again, resume with FROM=implement (${resumeCommand(ctx.slug, 'implement')}).`, 2, 'implement');
  }
  return { ...result, sha };
}

/** The files the PR conflicts in with origin/<base> (fetched first), by a trial merge; null when it cannot be told. */
function prConflictFiles(ctx: Ctx, base: string): string[] | null {
  try {
    ctx.git.runTimeout(60_000, 'fetch', '-q', 'origin', base);
    return conflictingFiles(ctx.git, 'HEAD', `refs/remotes/origin/${base}`);
  } catch (e) {
    keepError(ctx, `list the files ${ctx.branch} conflicts in with origin/${base}`, (e as Error).message);
    ctx.out(`  WARNING: could not list the conflicting files (see ${ctx.log}/errors.log); Resolve conflicts finds them`);
    return null;
  }
}

/** Acts on a CI result on <sha>: green (remembered as the last green commit), red (side effects feed the next round), or fallback to the local full suite. */
function settleCi(ctx: Ctx, result: CiStepResult, sha: string): 'green' | 'red' | 'fallback' {
  if (result.status === 'unavailable' && result.localThisStep) {
    localThisStep(ctx, result.reason || 'CI did not start');
    return 'fallback';
  }
  if (result.status === 'unavailable') {
    fallBack(ctx, result.reason || 'no workflow');
    return 'fallback';
  }
  const failingChecks = [...new Set(result.sideEffects.map(f => f.checkName))];
  const green = result.status === 'green' || result.status === 'green-with-warnings';
  setCiStatus(ctx, { state: ciState(result), failingChecks: result.failingChecks || failingChecks, warnings: ciWarnings(result), sha, ...(green ? { greenSha: sha } : {}) });
  if (result.status === 'red') {
    addTestEntries(ctx, 'ci', result.sideEffects.filter(f => f.file).map(f => ({ file: f.file, name: f.testName })));
    const targets = readTestList(ctx).filter(t => t.state === 'active').map(t => t.name ? `${t.file} :: ${t.name}` : t.file);
    const text = ciFailureText(result, targets);
    keepError(ctx, 'Implement CI gate', text);
    try { writeRunFile(ctx, at(ctx, `${ctx.log}/tests.log`), text); } catch (e) {
      keepError(ctx, 'write the CI failures to tests.log', (e as Error).message);
      ctx.out(`WARNING: could not write CI's failures to ${ctx.log}/tests.log (see ${ctx.log}/errors.log)`);
    }
    ctx.failLog = `${ctx.log}/tests.log`;
    return 'red';
  }
  return 'green';
}

/** Re-runs the unclaimed failing tests of now.json once; those that pass are flaky (merged back as passed, listed). */
function retryUnclaimed(ctx: Ctx): void {
  const now = `${ctx.log}/now.json`;
  const issues = `${ctx.docs}/test-issues.md`;
  let keys: string[];
  try { keys = unclaimed(ctx.keys, now, issues); } catch (e) { ctx.err(`ERROR: ${(e as Error).message}`); stop(ctx, null, 1, undefined, 'error'); }
  if (!keys.length) return;
  setAside(ctx, fs.readdirSync(at(ctx, ctx.log)).filter(f => /^retry-.*\.json$/.test(f)).map(f => `${ctx.log}/${f}`));
  const outs: string[] = [];
  retryArgs(ctx.keys, keys).forEach(([file, ...names], i) => {
    const out = `${ctx.log}/retry-${i + 1}.json`;
    try {
      const r = runSuites(ctx.config, { root: ctx.root, files: [file], names, env: ctx.env });
      if ('error' in r) throw new Error(r.error);
      writeRunFile(ctx, at(ctx, out), `${JSON.stringify(r.merged)}\n`);
    } catch (e) {
      keepError(ctx, 'retry unclaimed tests', String(e));
      ctx.out(`WARNING: could not retry ${file}: ${String(e)}`);
    }
    outs.push(out);
  });
  setAside(ctx, [now], true);
  for (const key of mergeRetry(ctx.keys, now, issues, `${ctx.log}/flaky-tests.md`, outs)) ctx.out(`WARNING: flaky test passed on re-run, not rejected: ${key}`);
}

/**
 * Test repair, only when the Implement agent claimed test defects (test-issues.md): mechanical checks, the repair agent,
 * more checks, an independent auditor, then the tests are committed and locked again. Any reject restores the tests.
 */
export async function testRepairStage(ctx: Ctx): Promise<void> {
  stage(ctx, '4b Test repair (only because the Implement agent claimed test defects)');
  // Same as Review: a run resumed at Test repair is a new process that has not asked about CI yet.
  if (ctx.config.tests.fullSuite === 'ci' && ctx.ciAvailable === undefined) await openCi(ctx);
  await tick();
  await checkStageAgent(ctx, 'test-repair');
  ctx.status?.beginStep?.('read-claimed-defects');
  const specs = ctx.layout.testPathspecs;
  const issues = `${ctx.docs}/test-issues.md`;
  // With the full suite in CI, the two snapshots below run only the files this stage is responsible for; otherwise every
  // suite runs here.
  const scope = (): string[] => repairTestFiles(ctx, ctx.lockSha, issues);
  const reject = (why: string, hint = false): never => {
    ctx.out(`TEST REPAIR REJECTED: ${why}`);
    ctx.git.restoreTests(ctx.lockSha, specs);
    ctx.out(`   tests restored to ${ctx.lockSha}. See ${ctx.log}/ and ${issues}`);
    if (hint) resumeHint(ctx);
    return stop(ctx, null, 1, undefined, 'check-failed');
  };
  const rejects = (check: () => string[]) => {
    let errs: string[];
    try { errs = check(); } catch (e) { errs = [(e as Error).message]; }
    if (errs.length) ctx.err(errs.map(e => `REJECT: ${e}`).join('\n'));
    return errs.length > 0;
  };

  ctx.status?.beginStep?.('snapshot-test-results');
  resultsNow(ctx, `${ctx.log}/now.json`, scope());
  await tick();
  retryUnclaimed(ctx);
  await tick();
  const pre = () => { try { return precheck(ctx.keys, `${ctx.log}/now.json`, issues, ctx.limits.maxRepairTests); } catch (e) { return [(e as Error).message]; } };
  ctx.status?.beginStep?.('check-claims-fail');
  if (ctx.from === 'test-repair') {
    // FROM=test-repair: fail early, before any agent runs and before anything is restored.
    const errs = pre();
    writeRunFile(ctx, at(ctx, `${ctx.log}/precheck.err`), errs.map(e => `REJECT: ${e}\n`).join(''));
    if (errs.length) { ctx.err('REJECT: claims would not pass the pre-check'); ctx.err(errs.map(e => `REJECT: ${e}`).join('\n')); stop(ctx, null, 1, undefined, 'check-failed'); }
  }
  if (rejects(pre)) reject('claims fail pre-check (see above)', true);
  const claimedTests = ctx.keys.claims(issues).map(c => ({ file: ctx.keys.rootPath(c.file), name: c.name }));
  ctx.status?.beginStep?.('hash-sources');
  const srcBefore = ctx.git.sourceHash(ctx.layout.sourceDirs, specs, ctx.config.backlogDir);
  ctx.status.attempt = '1/1';
  ctx.status.write();
  ctx.status?.beginStep?.('repair-tests');
  await runAgent(ctx, 'test-repair', 'test-repair');
  await tick();
  ctx.status?.beginStep?.('check-source-untouched');
  const report = at(ctx, `${ctx.docs}/test-repair-1.md`);
  if (exists(report) && /^NO REPAIR NEEDED/m.test(fs.readFileSync(report, 'utf8'))) reject('repair agent says the tests are right; the source is wrong');
  if (ctx.git.sourceHash(ctx.layout.sourceDirs, specs, ctx.config.backlogDir) !== srcBefore) reject('source files were modified during test repair');
  ctx.status?.beginStep?.('check-only-claimed-changed');
  if (rejects(() => diffcheck(ctx.keys, ctx.lockSha, issues))) reject('diff check failed (see above)');
  await tick();
  writeRunFile(ctx, at(ctx, `${ctx.log}/test-repair.diff`), ctx.git.run('diff', ctx.lockSha, '--', ...specs));
  ctx.status?.beginStep?.('check-no-test-removed');
  resultsNow(ctx, `${ctx.log}/after.json`, scope());
  await tick();
  if (rejects(() => namecheck(ctx.keys, `${ctx.log}/red.json`, `${ctx.log}/after.json`))) reject('tests were removed or renamed');
  ctx.status?.beginStep?.('check-repaired-still-fail');
  const changedTests = [...new Set([...ctx.git.testsChangedSince(ctx.lockSha, specs), ...ctx.git.lines('ls-files', '--others', '--exclude-standard', '--', ...specs)])].sort();
  resultsAt(ctx, ctx.origRedSha, `${ctx.log}/repaired-on-red.json`, changedTests);
  await tick();
  if (rejects(() => redcheck(ctx.keys, `${ctx.log}/red.json`, `${ctx.log}/repaired-on-red.json`, issues))) reject('a repaired test no longer fails on the unimplemented source');

  ctx.status?.beginStep?.('audit-repair');
  const flags = stageFlags(ctx, 'test-audit');
  const auditPrompt = renderPrompt('test-audit', promptValues(ctx), ctx.guide, ctx.promptsDir, stageNotes(ctx, 'test-audit'), harnessFor(ctx.config, 'test-audit'));
  if ((await runAudit(ctx, auditPrompt, flags)) !== 0) reject('auditor failed to run', true);
  const audit = fs.readFileSync(at(ctx, `${ctx.log}/test-audit.log`), 'utf8');
  writeRunFile(ctx, at(ctx, `${ctx.docs}/test-audit.md`), audit);
  const verdict = audit.split('\n').filter(l => /^VERDICT: (VALID|INVALID)$/.test(l)).pop();
  if (verdict !== 'VERDICT: VALID') reject('independent auditor did not return VERDICT: VALID');
  await tick();
  addTestEntries(ctx, 'repair', claimedTests);
  if (!(await successCheck(ctx, { testList: true }))) reject(`checks still fail after an audited repair; see ${ctx.failLog}`);
  ctx.status?.beginStep?.('lock-repaired-tests');
  await writeCostLog(ctx);
  ctx.git.run('add', '-A', '--', ctx.docs);
  ctx.git.addTests(specs);
  ctx.git.run('commit', '-q', '-m', `[test-repair] test(${ctx.slug}): repair invalid tests (mechanically checked and audited)`);
  ctx.redSha = ctx.git.head();
  ctx.lockSha = ctx.redSha;
  recordLock(ctx, 'test-repair');
  ctx.out(` test repair accepted; tests locked again at ${short(ctx.redSha)}`);
}

/** Finalise: commits the cycle's files, ticks the backlog item, and optionally creates a PR. */
export async function finaliseStage(ctx: Ctx): Promise<void> {
  stage(ctx, '6/6 Finalise');
  await tick();
  ctx.status.attempt = '1/1';
  ctx.status.write();
  ctx.status?.beginStep?.('prepare-pr');
  let createPr = ctx.env.SDLC_CREATE_PR === '1' || ctx.env.CREATE_PR === '1';
  const optFile = path.join(ctx.root, ctx.log, 'finalise-options.json');
  if (fs.existsSync(optFile)) {
    try {
      const d = JSON.parse(fs.readFileSync(optFile, 'utf8'));
      if (typeof d.createPr === 'boolean') createPr = d.createPr;
    } catch { /* best effort */ }
  }
  // The PR opened after Red tests: from this run's status, or (a resumed run, a new process) the link in brief.md, read
  // before finalise() can record a PR of its own there.
  const opened = ctx.config.tests.fullSuite === 'ci' ? (ctx.status.ci?.pr || briefPr(ctx)) : null;
  const costFiles = await writeCostLog(ctx);
  const res = finalise({
    alongside: costFiles,
    git: ctx.git, slug: ctx.slug, docs: ctx.docs, baseline: `${ctx.log}/baseline.json`, backlog: ctx.backlog,
    maxBytes: ctx.config.finalise.maxFileBytes, envExample: ctx.config.finalise.envExample,
    createPr, baseBranch: ctx.config.git.base || undefined,
    out: l => ctx.out(l), err: l => ctx.err(l),
    keepError: (where, text) => keepError(ctx, where, text), linkPr: url => { linkPrInBrief(ctx, url); },
  });
  // A pull request that is merged already: a link an older version wrote into the main checkout's brief is taken out again.
  if (res.merged && res.pr) await cleanRunMainBrief(ctx, res.pr);
  // The full suite ran in CI: the PR opened as a draft after Red tests (never a second PR, no squashing) gets the pushed
  // head, and CI runs again when the commits since its last green changed more than the docs.
  const draft = opened || null;
  if (draft || ciOn(ctx)) {
    try { ctx.git.run('push', '-u', 'origin', ctx.branch); } catch (e) {
      keepError(ctx, 'finalise: push', (e as Error).message);
      ctx.err(`WARNING: git push to origin failed: ${firstLine((e as Error).message)} (the whole message is in ${ctx.log}/errors.log)`);
    }
  }
  if (ciOn(ctx)) await ciAfterChanges(ctx);
  // A finished run always leaves its PR ready for review: the draft CI opened (even with Create PR off) and a PR
  // finalise found already open are both marked ready. An already merged PR needs no marking.
  const pr = res.pr || draft;
  if (pr && !res.merged) {
    if (markPrReady(ctx.root, pr, ctx.env, text => keepError(ctx, 'gh pr ready', text))) {
      ctx.out(`Pull request ready for review: ${pr}`);
      if (ctx.status.ci) { ctx.status.ci = { ...ctx.status.ci, prDraft: false }; ctx.status.write(); }
    }
    else ctx.err(`WARNING: could not mark ${pr} ready for review (gh pr ready; see ${ctx.log}/errors.log)`);
  }
  if (pr) {
    ctx.out(`Review pull request: ${pr}`);
  } else {
    ctx.out(`Review with: git log --oneline ${ctx.redSha}~1..HEAD ; then open a PR.`);
  }
}

/**
 * The files outside the task's docs changed between the last commit CI was green on and <head>. Null when that is not
 * known (a resumed run, or a commit git cannot compare): CI must run again.
 */
function codeChangedSinceGreen(ctx: Ctx, head: string): string[] | null {
  const green = ctx.status.ci?.greenSha;
  if (!green) return null;
  if (green === head) return [];
  try {
    const docs = `${ctx.docs.replace(/\/+$/, '')}/`;
    return String(ctx.git.run('diff', '--name-only', green, head)).split('\n').map(l => l.trim()).filter(f => f && !f.startsWith(docs));
  } catch (e) {
    keepError(ctx, `finalise: compare ${short(green)} with ${short(head)}`, (e as Error).message);
    ctx.out(`WARNING: could not compare the pushed head with the last green commit ${short(green)}: CI runs again (see ${ctx.log}/errors.log)`);
    return null;
  }
}

/**
 * Finalise with the full suite in CI: when the pushed head changed files outside the docs since CI was last green (Review
 * may change the source), waits for CI on it the way Implement does (a timeout pauses). Red stops the run at Implement,
 * which reads the failures; green, or nothing but docs changed, goes on.
 */
async function ciAfterChanges(ctx: Ctx): Promise<void> {
  const head = ctx.git.head();
  const changedFiles = codeChangedSinceGreen(ctx, head);
  if (changedFiles && !changedFiles.length) return;
  ctx.status?.beginStep?.('wait-for-ci');
  ctx.out(changedFiles
    ? `Changed since CI was last green (${short(ctx.status.ci?.greenSha || '')}): ${changedFiles.slice(0, 8).join(', ')}${changedFiles.length > 8 ? ` and ${changedFiles.length - 8} more` : ''}`
    : 'No green CI result is known for the pushed changes: CI must run again');
  // A run resumed at Finalise (a new process) has not asked about CI yet.
  if (ctx.ciAvailable === undefined) {
    await openCi(ctx);
    if (!ciOn(ctx)) return localAfterChanges(ctx);
  }
  const result = await awaitCi(ctx, head, 0);
  ctx.out(`  status: ${ciStatusLine(result, ctx.config.ci.waitMinutes)}`);
  const kind = settleCi(ctx, result, result.sha);
  if (kind === 'green') return;
  if (kind === 'fallback') return localAfterChanges(ctx);
  const checks = ctx.status.ci?.failingChecks?.length ? ctx.status.ci.failingChecks : [...new Set(result.sideEffects.map(f => f.checkName))];
  const text = ciFailureText(result, []);
  keepError(ctx, `finalise: CI on ${short(head)}`, text);
  // The resumed Implement agent is given the failure (ci-failure.md) as well as tests.log.
  try { writeRunFile(ctx, at(ctx, `${ctx.docs}/ci-failure.md`), text); } catch (e) {
    keepError(ctx, 'write ci-failure.md', (e as Error).message);
    ctx.out(`WARNING: could not write ${ctx.docs}/ci-failure.md (see ${ctx.log}/errors.log)`);
  }
  for (const f of result.sideEffects.slice(0, 8)) ctx.out(`  ${f.file || f.checkName}${f.testName ? ` :: ${f.testName}` : ''}`);
  stop(ctx, `CI FAILED on ${short(head)} after the changes since Implement: ${checks.join(', ') || 'see the pull request'}. Resume at Implement to fix it (${resumeCommand(ctx.slug, 'implement')})`, 1, 'implement', 'check-failed');
}

/** CI cannot be used in Finalise: the full suite runs here instead; a failure stops the run at Implement. */
async function localAfterChanges(ctx: Ctx): Promise<void> {
  if (await successCheck(ctx)) return;
  keepError(ctx, 'finalise: local full suite', `checks failed after the changes since Implement; see ${ctx.failLog}`);
  stop(ctx, `Checks failed after the changes since Implement. See ${ctx.failLog}. Resume at Implement to fix it (${resumeCommand(ctx.slug, 'implement')})`, 1, 'implement', 'check-failed');
}
