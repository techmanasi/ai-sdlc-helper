// Stage agents: headless `claude -p` with the stage's prompt, model, tools and permission mode; the transcript is kept
// and whatever the agent was refused is recorded for the developer to allow or deny.
import fs from 'node:fs';
import { explainAgentFailure } from './agent-help.js';
import { extract, modeFor, rulesFor } from '../permissions/index.js';
import { toolNotes } from '../config/toolNotes.js';
import { agentFor, harnessFor, testDir, testFramework } from '../config/settings.js';
import { withOwnCli } from './launcher.js';
import { at, setAside, stamp, stop, stopIfAborted, tick, type AgentStage, type Ctx, type From } from './context.js';
import { HANDOFF_STAGES, consumeHandoff } from './handoff.js';
import { modelEnvOf, modelFlags, providerEnv, stageModel } from './models.js';
import { ciFailureInput, existingRedTestsInput, manualInput, mergeFailureInput, prCommentsInput, renderPrompt } from './prompts.js';
import { redCommitTestFiles } from './gates.js';
import { redPattern, repairPattern } from './git.js';
import { resumeHint } from './hints.js';
import { keepError } from './errors.js';
import { clearRetryNow, clearStopWait, retryNowPresent, stopWaitPresent, waitRecord, waitTick } from './status.js';
import { agentFacts, appendRound, changedBetween, debugLeftovers, roundWarnings, snapshot } from './observe.js';
import { defaultRegistry } from './harness/registry.js';
import { noteStageRoundAgent } from './round-record.js';
export { spawnAgentProcess, spawnClaude } from './agent-process.js';
export type { AgentRequest, AgentSpawn } from './agent-process.js';

/**
 * The reset or quota text ("resets 1:10am (Asia/Dubai)", "rate limit reached", "quota exceeded") when an agent's
 * execution output or error stream says it hit the account's rate, usage or quota limit, else null.
 * Supports Claude, OpenAI Codex, and Google Antigravity (agy).
 */
export function usageLimit(jsonFile: string, errFile?: string): string | null {
  const checkText = (text: string): string | null => {
    if (!text.trim()) return null;
    const mReset = /resets\s+[^\n"\\]*/i.exec(text);
    if (mReset) return mReset[0].trim();
    if (/insufficient_quota|quota_exceeded|exceeded your current quota|quota exceeded|RESOURCE_EXHAUSTED/i.test(text)) {
      return 'quota exceeded';
    }
    if (/usage_limit_reached|usage limit reached/i.test(text)) {
      return 'usage limit reached';
    }
    if (/rate_limit_exceeded|rate limit reached|rate limit exceeded|429 Too Many Requests|RATE_LIMITED/i.test(text)) {
      return 'rate limit reached';
    }
    return null;
  };

  // Only typed provider error events are inspected. The transcript also holds tool output and assistant text, which
  // can quote limit strings as ordinary source code, so it is never scanned as free text.
  const fromEvent = (event: Record<string, unknown>): string | null => {
    const err = (event.error ?? null) as { code?: unknown; message?: unknown } | null;
    const code = err?.code ?? event.code;
    if (code === 'rate_limit_exceeded' || code === 'rate_limit' || event.type === 'rate_limit') return 'rate limit reached';
    if (code === 'insufficient_quota' || code === 'quota_exceeded') return 'quota exceeded';
    const isError = event.type === 'error' || event.type === 'turn.failed' || err !== null;
    if (!isError) return null;
    const message = [code === 'usage_limit_reached' ? 'usage_limit_reached' : '', err?.message, typeof event.message === 'string' ? event.message : '']
      .filter((m): m is string => typeof m === 'string' && m.length > 0).join('\n');
    const hit = checkText(message);
    if (hit) return hit;
    return /hit your usage limit/i.test(message) ? 'usage limit reached' : null;
  };

  try {
    if (fs.existsSync(jsonFile)) {
      const raw = fs.readFileSync(jsonFile, 'utf8');
      let single: Record<string, unknown> | null = null;
      try {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) single = parsed as Record<string, unknown>;
      } catch { /* not a single object: JSONL */ }
      if (single) {
        const d = single as { api_error?: unknown; result?: unknown; is_error?: unknown; status?: unknown; error?: { code?: unknown; status?: unknown } };
        if (d.api_error === 'usage_limit_reached') {
          const m = /resets[^\n"\\]*/.exec(String(d.result || ''));
          return m ? m[0].trim() : 'resets later';
        }
        if (d.status === 'RATE_LIMITED' || d.error?.code === 429) return 'rate limit reached';
        if (d.status === 'QUOTA_EXCEEDED' || d.error?.status === 'RESOURCE_EXHAUSTED') return 'quota exceeded';
        const hit = fromEvent(single);
        if (hit) return hit;
        // The result of a failed run is the provider's message; the result of a successful run is the agent's own text.
        if (d.is_error === true && typeof d.result === 'string') {
          const fromResult = checkText(d.result);
          if (fromResult) return fromResult;
        }
      } else {
        for (const line of raw.split('\n')) {
          if (!line.trim()) continue;
          try {
            const event = JSON.parse(line);
            if (event && typeof event === 'object') {
              const hit = fromEvent(event as Record<string, unknown>);
              if (hit) return hit;
            }
          } catch { /* ignore non-JSON line */ }
        }
      }
    }
  } catch { /* ignore read failure */ }

  if (errFile && fs.existsSync(errFile)) {
    try {
      const errRaw = fs.readFileSync(errFile, 'utf8');
      const fromErr = checkText(errRaw);
      if (fromErr) return fromErr;
    } catch { /* ignore read failure */ }
  }

  return null;
}

export interface AgentFailureInfo {
  summary: string;
  details: string[];
}

/** The excerpt stored on a failed round: what the run output prints about the failure, capped for the JSONL row. */
/** A usage limit as the run output says it: the provider's own message when it gave one, else the reset it names. */
function limitText(limit: string, failure: AgentFailureInfo | undefined): string {
  const said = failure?.summary?.trim() ?? '';
  return said && said.toLowerCase().includes(limit.toLowerCase()) ? said : said ? `${limit} (${said})` : limit;
}

function failureExcerpt(failure: AgentFailureInfo): string {
  return [failure.summary, ...failure.details.filter(d => d !== failure.summary)].join('\n').slice(0, 1500);
}

/** Extracts readable error details from an agent's stderr, JSON output, or stdout logs. */
export function extractAgentFailure(base: string, rc: number): AgentFailureInfo {
  const details: string[] = [];
  let summary = '';
  let structuredSummary = '';

  const errFile = `${base}.err`;
  const jsonFile = `${base}.json`;
  const logFile = `${base}.log`;

  if (fs.existsSync(errFile)) {
    try {
      const errText = fs.readFileSync(errFile, 'utf8');
      const lines = errText.split('\n').map(l => l.trim()).filter(Boolean);
      for (const line of lines) {
        if (!details.includes(line)) details.push(line);
        if (/^reading additional input from stdin/i.test(line)) continue;
        if (!summary && /^(error|fatal|exception):/i.test(line)) {
          summary = line;
        }
      }
      if (!summary && lines.length > 0) {
        const candidate = lines.filter(l => !/^reading additional input from stdin/i.test(l)).pop();
        if (candidate) summary = candidate;
      }
    } catch { /* ignore */ }
  }

  if (fs.existsSync(jsonFile)) {
    try {
      const jsonText = fs.readFileSync(jsonFile, 'utf8');
      try {
        const d = JSON.parse(jsonText);
        // Claude reports a refusal (not logged in, ...) as its result, with is_error set.
        const msg = d.error?.message || d.message || d.api_error || d.error || (d.is_error ? d.result : null) || d.status;
        if (msg && typeof msg === 'string') {
          structuredSummary ||= msg;
          if (!details.includes(msg)) details.push(msg);
        }
      } catch {
        const lines = jsonText.split('\n').map(l => l.trim()).filter(Boolean);
        for (const line of lines) {
          try {
            const event = JSON.parse(line);
            const msg = event.error?.message
              || event.item?.error?.message
              || (event.item?.type === 'error' ? event.item.message : null)
              || event.message
              || (event.type === 'error' ? (typeof event.content === 'string' ? event.content : event.message) : null);
            if (msg && typeof msg === 'string') {
              structuredSummary ||= msg;
              if (!details.includes(msg)) details.push(msg);
            }
          } catch { /* non-JSON */ }
        }
      }
    } catch { /* ignore */ }
  }

  if (structuredSummary) summary = structuredSummary;
  // A timeout is why the agent stopped, whatever it printed before: the line leads, so the stored excerpt always keeps it.
  const timedOut = details.find(d => /^agent process timed out after \d+ms$/.test(d));
  if (timedOut) summary = timedOut;

  if (fs.existsSync(logFile) && (!summary || details.length === 0)) {
    try {
      const logText = fs.readFileSync(logFile, 'utf8');
      const lines = logText.split('\n').map(l => l.trim()).filter(Boolean);
      for (const line of lines.slice(-5)) {
        if (!details.includes(line)) details.push(line);
        if (!summary && /^(error|fatal|exception):/i.test(line)) summary = line;
      }
      if (!summary && lines.length > 0) summary = lines[lines.length - 1];
    } catch { /* ignore */ }
  }

  // A CLI that was not asked for JSON says why in plain text on its output (the agent check of claude does).
  if (!summary && fs.existsSync(jsonFile)) {
    try {
      const said = fs.readFileSync(jsonFile, 'utf8').split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('{')).pop();
      if (said) { summary = said.slice(0, 500); if (!details.includes(summary)) details.push(summary); }
    } catch { /* ignore */ }
  }

  if (!summary) {
    summary = `process exited with code ${rc}`;
  }

  return { summary, details: details.slice(0, 10) };
}

/**
 * Usage limits stop the stage at once unless waiting is switched on: SDLC_LIMIT_RETRY seconds between tries (default 0 = off),
 * SDLC_LIMIT_MAX_WAIT seconds in all (default 6 h, only used when waiting is on).
 */
export function limitWait(env: NodeJS.ProcessEnv): { retry: number; maxWait: number } {
  const num = (v: string | undefined, d: number) => (v !== undefined && v !== '' && Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : d);
  return { retry: num(env.SDLC_LIMIT_RETRY, 0), maxWait: num(env.SDLC_LIMIT_MAX_WAIT, 21600) };
}

/** Waits <ms>, or less when the run is aborted. */
const sleep = (ms: number, signal?: AbortSignal) => new Promise<void>(resolve => {
  const t = setTimeout(done, ms);
  function done() { clearTimeout(t); signal?.removeEventListener('abort', done); resolve(); }
  signal?.addEventListener('abort', done);
});

/** Plan reads the published docs and type definitions of a new library from the web (it is installed only in Implement). */
export const PLAN_TOOLS = ['WebFetch', 'WebSearch', 'mcp__context7'];

/** One agent process: command, arguments, and the files its output goes to (one file when both are the same). */
/** The sentence of the Implement prompt about the linter: empty for a project without one. */
export const lintNote = (ctx: Ctx): string => ctx.config.lint
  ? `The pipeline's green gate also runs the linter ('${ctx.config.lint}') after the tests; its output is in ${ctx.log}/lint.log. Before you finish, run it and fix every error it reports in the source: never silence an error by disabling a rule, adding an ignore comment or editing the lint configuration. Lint errors left in the source fail the gate.`
  : '';

/** The sentence of the Red tests prompt about the linter: the tests are linted too. Empty for a project without one. */
export const lintTestsNote = (ctx: Ctx): string => ctx.config.lint
  ? `The pipeline's green gate also lints the project ('${ctx.config.lint}'), your test files included. Before you finish, run it and fix every error it reports in the test files you wrote (unused imports, import paths the project's lint rules restrict, and the like); never silence an error by disabling a rule, adding an ignore comment or editing the lint configuration.`
  : '';

/** The {{PLACEHOLDER}} values of the run's prompts. */
export function promptValues(ctx: Ctx): Record<string, string> {
  return {
    DOCS: ctx.docs, LOG: ctx.log, TEST_DIR: testDir(ctx.config.suites[0]), TEST_CMD: ctx.layout.testCmd, TEST_FILE_CMD: ctx.testFileCmd, FETCH_CMD: ctx.fetchCmd,
    LINT_NOTE: lintNote(ctx), LINT_TESTS_NOTE: lintTestsNote(ctx), RED_SHA: ctx.origRedSha || ctx.redSha, SLUG: ctx.slug, TEST_FRAMEWORK: testFramework(ctx.config), TEST_FILES: ctx.layout.testFiles || `${testDir(ctx.config.suites[0])}/`,
    REVIEW_ROUND: '1', REVIEW_FILE: 'review.json', REVIEW_FINDINGS: '', REVIEW_INPUTS: '', NEW_FILES: '', HANDOFF: ctx.handoff?.text ?? '', ...ctx.promptExtra,
  };
}

/** The model flags and provider environment of <stage>; prints the model line and records it in the status. */
export function stageFlags(ctx: Ctx, stage: AgentStage): { args: string[]; env: Record<string, string>; model: string; effort: string; hasEffort: boolean } {
  const sm = stageModel(stage, modelEnvOf(ctx));
  ctx.status.model = sm.model;
  ctx.status.effort = sm.effort;
  const detail = !sm.provider.effortFlag ? '(provider without effort)' : sm.effort ? `effort=${sm.effort}` : '(model default effort)';
  ctx.out(`   model=${sm.model || `(${harnessFor(ctx.config, stage)}'s own default)`} ${detail}`);
  return { args: modelFlags(sm), env: providerEnv(sm.provider), model: sm.provider.model, effort: sm.effort, hasEffort: sm.provider.effortFlag && Boolean(sm.effort) };
}

/** "<agent>:<model>" a stage runs with (the agent's own default when no model is chosen). Two reviewers with the same one are not independent. */
export function stageModelKey(ctx: Ctx, stage: AgentStage): string {
  const agent = stageAgent(ctx, stage);
  return `${agent.harness}:${agent.model || '(default)'}`;
}

/** The agent <stage> runs with and the model handed to it: '' when that agent's own default picks the model. */
export function stageAgent(ctx: Ctx, stage: AgentStage): { harness: string; model: string } {
  const harness = defaultRegistry.get(harnessFor(ctx.config, stage)) || defaultRegistry.get('claude')!;
  const sm = stageModel(stage, modelEnvOf(ctx));
  const sel = harnessSelection(ctx, stage, { model: sm.provider.model, effort: sm.effort, hasEffort: sm.provider.effortFlag }, harness);
  return { harness: harness.id, model: sel.model || '' };
}

/** The tool notes for <stage>: `when:` sections look at the last gate run's tests.log and at test-issues.md. */
export function stageNotes(ctx: Ctx, stage: AgentStage): string {
  const read = (file: string) => { try { return fs.readFileSync(at(ctx, file), 'utf8'); } catch { return ''; } };
  return toolNotes(stage, ctx.config, { testsLog: read(`${ctx.log}/tests.log`), testIssues: read(`${ctx.docs}/test-issues.md`) });
}

/**
 * A model belongs to its harness. The global stage defaults are Claude names,
 * so a different harness with no explicit model of its own must let its CLI select its
 * account default instead of translating that name to another provider.
 */
function harnessSelection(
  ctx: Ctx,
  stage: AgentStage,
  flags: { model: string; effort: string; hasEffort: boolean },
  harness: { id: string; selectStageModel?: (opts: { defaultModel: string; defaultEffort: string; hasEffort: boolean; configuredModel?: string; configuredEffort?: string }) => { model: string; effort?: string } },
): { model: string; effort?: string } {
  const selected = agentFor(ctx.config, stage);
  const up = stage.toUpperCase().replace(/-/g, '_');
  const configuredModel = ctx.force?.model || ctx.env[`MODEL_${up}`] || (selected.harness === harness.id ? selected.model : undefined) || ctx.env.SDLC_MODEL;
  const effort = flags.hasEffort ? flags.effort || undefined : undefined;
  const selection = harness.selectStageModel?.({
    defaultModel: flags.model,
    defaultEffort: flags.effort,
    hasEffort: flags.hasEffort,
    configuredModel,
    configuredEffort: effort,
  });
  return { model: selection?.model ?? configuredModel ?? '', effort };
}

/** The variable a "Raise timeout" retry sets: `<stage>:<ms>`, a longer limit for that stage's next agent only. */
export const RETRY_TIMEOUT_ENV = 'SDLC_RETRY_TIMEOUT';
const retryTimeoutUsed = new WeakSet<object>();
/**
 * The longer limit (ms) the retry asked for <stage>, once per pipeline: the retried stage's first agent gets it, and later
 * rounds and stages keep the usual limit. Undefined when not asked for, for another stage, or already used.
 */
export function takeRetryTimeout(ctx: { env: NodeJS.ProcessEnv }, stage: string): number | undefined {
  const m = /^([a-z0-9-]+):(\d+)$/.exec(ctx.env[RETRY_TIMEOUT_ENV] || '');
  if (!m || m[1] !== stage || retryTimeoutUsed.has(ctx)) return undefined;
  const ms = Number(m[2]);
  if (!(ms > 0)) return undefined;
  retryTimeoutUsed.add(ctx);
  return ms;
}

/**
 * Runs the agent of <stage>, logged as <name> (<log>/<name>.json, .err and .log). Exits 2 when it was refused an action
 * (recorded in permissions.json), 1 when it failed.
 */
/** Removes the Retry now signal; a failure is kept in errors.log and said on stderr, never swallowed. */
function dropRetryNow(ctx: Ctx, logDir: string): void {
  try { clearRetryNow(logDir); } catch (e) {
    keepError(ctx, 'remove the retry-now signal', (e as Error).message);
    ctx.err(`WARNING: could not remove ${ctx.log}/retry-now (see ${ctx.log}/errors.log)`);
  }
}

export async function runAgent(ctx: Ctx, name: string, stage: AgentStage, promptName: string = stage): Promise<void> {
  stopIfAborted(ctx);
  const harnessId = harnessFor(ctx.config, stage);
  const harness = defaultRegistry.get(harnessId) || defaultRegistry.get('claude')!;
  let prompt = renderPrompt(promptName, promptValues(ctx), ctx.guide, ctx.promptsDir, stageNotes(ctx, stage), harness.id);
  if (stage !== 'test-repair' && stage !== 'test-audit') {
    prompt += manualInput(at(ctx, ctx.docs), stage, testDir(ctx.config.suites[0]));
    prompt += prCommentsInput(at(ctx, ctx.docs));
    if (stage === 'implement') prompt += ciFailureInput(at(ctx, ctx.docs)) + mergeFailureInput(at(ctx, ctx.docs), promptValues(ctx), ctx.promptsDir);
    if (stage === 'red-tests' && ctx.git?.findCommits) {
      const existingShas = ctx.git.findCommits([redPattern(ctx.slug), repairPattern(ctx.slug)]);
      if (existingShas.length) prompt += existingRedTestsInput(ctx.docs, existingShas, redCommitTestFiles(ctx));
    }
  }
  ctx.out(`   -> agent: ${name}`);
  appendRound(at(ctx, ctx.log), { kind: 'start', at: stamp(), stage, agent: name });
  const flags = stageFlags(ctx, stage);
  ctx.status.agent = name;
  ctx.status.agentStarted = stamp();
  ctx.status.write();
  // Rules the developer granted (this run's and the repository's) are added; a protected-path grant runs this stage without permission checks.
  const allowed = [...ctx.allowed, ...(stage === 'plan' ? PLAN_TOOLS : []), ...rulesFor(at(ctx, ctx.docs), ctx.permRepo)];
  const mode = modeFor(at(ctx, ctx.docs), stage);
  if (mode !== 'acceptEdits') ctx.out('   (permission checks are off for this stage: you allowed a protected path)');
  const base = at(ctx, `${ctx.log}/${name}`);

  const selection = harnessSelection(ctx, stage, flags, harness);
  noteStageRoundAgent(ctx, stage, harness.id, selection.model || flags.model);

  const invocation = harness.compileStageArgs({
    prompt,
    stage,
    model: selection.model,
    effort: selection.effort,
    mode,
    allowedCommands: allowed,
    cwd: ctx.root,
    maxTurns: ctx.limits.maxTurns,
  });

  // A usage limit is not the agent's failure. By default the stage stops at once; with SDLC_LIMIT_RETRY set, wait for the
  // reset and run the same agent again.
  const { retry, maxWait } = limitWait(ctx.env);
  const roundStart = Date.now();
  const before = snapshot(ctx.git);
  let waited = 0;
  let rc: number;
  const timeoutMs = takeRetryTimeout(ctx, stage);
  for (;;) {
    // Copied, not moved: the files stay where they are until the agent writes over them.
    setAside(ctx, [`${base}.json`, `${base}.err`, `${base}.log`], true);
    rc = await ctx.spawnAgent({
      ...(timeoutMs ? { timeoutMs } : {}),
      command: invocation.command,
      args: invocation.args,
      cwd: ctx.root, env: withOwnCli(ctx, { ...ctx.env, ...flags.env, ...invocation.env }), stdout: `${base}.json`, stderr: `${base}.err`, signal: ctx.signal,
    });
    await tick();
    try { harness.normalizeOutput?.(`${base}.json`); } catch { /* the raw output stays as it is */ }
    const limit = usageLimit(`${base}.json`, `${base}.err`);
    if (!limit) break;
    // A stop on the limit records the attempt first, so the round keeps the provider's message after the next round
    // writes over <name>.json.
    const failure = extractAgentFailure(base, rc || 1);
    const recordLimit = () => observeRound(ctx, name, stage, base, rc || 1, before, roundStart, failure);
    if (retry <= 0) {
      recordLimit();
      ctx.status.note = '';
      ctx.status.wait = undefined;
      ctx.status.write();
      ctx.out(`   !! agent '${name}' hit the usage limit (${limit}); stopping immediately, see ${ctx.log}/${name}.err`);
      stop(ctx, `agent '${name}' hit the usage limit: ${limitText(limit, failure)}`, 1, undefined, 'limit');
    }
    if (waited >= maxWait) {
      recordLimit();
      ctx.status.note = '';
      ctx.status.wait = undefined;
      ctx.status.write();
      stop(ctx, `   !! agent '${name}' hit the usage limit (${limit}) and it did not reset within ${maxWait}s`, 1, undefined, 'limit');
    }
    if (waited === 0) ctx.out(`   .. usage limit reached (${limit}): retrying '${name}' every ${retry}s`);
    ctx.status.note = `usage limit, ${limit}`;
    ctx.status.wait = waitRecord(limit);
    ctx.status.write();
    const logDir = at(ctx, ctx.log);
    const outcome = await waitTick({
      seconds: retry,
      sleep: ms => sleep(ms, ctx.signal),
      stopRequested: () => stopWaitPresent(logDir),
      retryRequested: () => retryNowPresent(logDir),
    });
    if (outcome === 'retry') {
      // Retry now: the user asks for the agent again before the next scheduled try; the wait stays recorded until it runs.
      dropRetryNow(ctx, logDir);
      ctx.out(`   .. retrying '${name}' now at your request`);
    }
    if (outcome === 'stop') {
      // The signal is a user decision, not an agent failure: the run pauses where it can be resumed.
      try { clearStopWait(logDir); } catch (e) {
        keepError(ctx, 'remove the stop-wait signal', (e as Error).message);
        ctx.err(`WARNING: could not remove ${ctx.log}/stop-wait (see ${ctx.log}/errors.log)`);
      }
      dropRetryNow(ctx, logDir);
      ctx.status.note = '';
      ctx.status.wait = undefined;
      ctx.status.write();
      const line = `   !! agent '${name}' stopped waiting for the usage limit at your request; resume at ${ctx.status.stage || stage}`;
      keepError(ctx, 'stop waiting', line);
      stop(ctx, line, 2, undefined, 'stopped');
    }
    stopIfAborted(ctx);
    waited += retry;
  }
  // A Retry now clicked while the agent was already running again would end the next wait at once: drop it.
  if (ctx.status.note || ctx.status.wait) dropRetryNow(ctx, at(ctx, ctx.log));
  if (ctx.status.note || ctx.status.wait) {
    ctx.out(`   .. usage limit over, '${name}' ran`);
    ctx.status.note = '';
    ctx.status.wait = undefined;
    ctx.status.write();
  }
  let pending = 0;
  try {
    pending = extract({ jsonFile: `${base}.json`, logFile: `${base}.log`, stateFile: at(ctx, `${ctx.log}/permissions.json`), stage, cwd: ctx.root, errFile: `${base}.err`, allowed });
  } catch { pending = 0; }
  // Read the failure before recording the round: the row carries the same summary and details the output below prints.
  const failure = rc !== 0 ? extractAgentFailure(base, rc) : undefined;
  if (failure) failure.summary = explainAgentFailure(harness.id, failure.summary, failure.details, { custom: Boolean(flags.env.ANTHROPIC_BASE_URL) });
  observeRound(ctx, name, stage, base, rc, before, roundStart, failure);
  if (pending > 0) {
    stop(ctx, `   !! agent '${name}' was refused ${pending} action(s): allow or deny them in the pane (or: ai-sdlc-helper permit ${ctx.slug} allow|always|deny all), then resume at ${stage}`, 2, undefined, 'permission');
  }
  if (failure) {
    if (/model.*(?:not supported|unknown|invalid|not found)/i.test(failure.summary)) {
      harness.catalog?.invalidateCache();
    }
    ctx.out(`   !! agent '${name}' failed, see ${ctx.log}/${name}.log`);
    if (stage === 'test-repair') resumeHint(ctx);
    if (failure.summary) {
      ctx.out(`      failure (exit ${rc}): ${failure.summary}`);
    }
    for (const d of failure.details) {
      if (d !== failure.summary) ctx.out(`      ${d}`);
    }
    if (fs.existsSync(`${base}.err`) && fs.statSync(`${base}.err`).size > 0) {
      ctx.out(`      see ${ctx.log}/${name}.err`);
    }
    stop(ctx, `agent '${name}' failed: ${failure.summary}`, 1, undefined, 'error');
  }
  // The agent that was given the handoff finished: the note is done (Review's note is set aside once its round ends, so every reviewer reads it).
  if (ctx.handoff && HANDOFF_STAGES.includes(stage as From) && !stage.startsWith('review') && !ctx.promptExtra?.HANDOFF) {
    ctx.handoff = undefined;
    consumeHandoff(ctx);
  }
}

/**
 * A stage's first step: asks the stage's agent, read-only, to reply OK, so a usage limit, a missing model or a broken CLI
 * stops the stage in seconds instead of after installing dependencies or minutes of tests. The reply is not judged: only the
 * exit code and the usage-limit check; with SDLC_LIMIT_RETRY set, a limit is left to the stage's agent to wait out. Off with SDLC_AGENT_CHECK=off. Output: <log>/agent-check.{json,err,log}.
 */
export async function checkAgent(ctx: Ctx, stage: AgentStage): Promise<void> {
  if (ctx.env.SDLC_AGENT_CHECK === 'off') return;
  stopIfAborted(ctx);
  const harness = defaultRegistry.get(harnessFor(ctx.config, stage)) || defaultRegistry.get('claude')!;
  const flags = stageFlags(ctx, stage);
  const selection = harnessSelection(ctx, stage, flags, harness);
  const base = at(ctx, `${ctx.log}/agent-check`);
  const inv = harness.compileAuditArgs({ prompt: 'Reply with the single word OK. Do not read or change any file.', model: selection.model, effort: selection.effort, cwd: ctx.root });
  const started = Date.now();
  ctx.out(`   checking that ${harness.id}${selection.model ? ` · ${selection.model}` : ''} can run before the stage starts`);
  setAside(ctx, [`${base}.json`, `${base}.err`]);
  const rc = await ctx.spawnAgent({
    timeoutMs: 120_000,
    command: inv.command, args: inv.args, cwd: ctx.root,
    env: withOwnCli(ctx, { ...ctx.env, ...flags.env, ...inv.env }), stdout: `${base}.json`, stderr: `${base}.err`, signal: ctx.signal,
  });
  await tick();
  try { harness.normalizeOutput?.(`${base}.json`); } catch { /* the raw output stays as it is */ }
  const who = `${harness.id}${selection.model ? ` · ${selection.model}` : ''}`;
  const limit = usageLimit(`${base}.json`, `${base}.err`);
  // No attempt row: the check is not an attempt. The stop reason, with the agent's own message, is the round's error.
  const failure = limit || rc !== 0 ? extractAgentFailure(base, rc || 1) : undefined;
  if (failure && !limit) failure.summary = explainAgentFailure(harness.id, failure.summary, failure.details, { custom: Boolean(flags.env.ANTHROPIC_BASE_URL) });
  // With limit waiting on, the stage's own agent waits for the reset, so the check does not stop the run.
  if (limit && limitWait(ctx.env).retry > 0) { ctx.out(`   agent check: ${who} hit the usage limit (${limitText(limit, failure)}); the stage's agent waits for the reset`); return; }
  if (limit) stop(ctx, `agent check: ${who} hit the usage limit before the stage started: ${limitText(limit, failure)}`, 1, undefined, 'limit');
  if (failure) {
    const line = `agent check: ${who} failed before the stage started: ${failure.summary || `exit ${rc}`}`;
    keepError(ctx, 'agent check', [line, ...failure.details].join('\n'));
    stop(ctx, line, 1, undefined, 'error');
  }
  ctx.out(`   agent check: ${who} answered in ${Math.round((Date.now() - started) / 1000)}s`);
}

/** The 'agent-check' step at the start of a stage that runs an agent (see checkAgent). */
export async function checkStageAgent(ctx: Ctx, stage: AgentStage): Promise<void> {
  if (ctx.env.SDLC_AGENT_CHECK === 'off') return;
  ctx.status?.beginStep?.('check-agent');
  await checkAgent(ctx, stage);
}

/** Records what the round did (<log>/attempts.jsonl) and names in the run output whatever shows it did no work. */
function observeRound(ctx: Ctx, name: string, stage: AgentStage, base: string, rc: number, before: Map<string, string>, started: number, failure?: AgentFailureInfo): void {
  try {
    const facts = agentFacts(`${base}.json`);
    const filesChanged = changedBetween(before, snapshot(ctx.git));
    const editsCode = stage === 'implement' || stage === 'test-repair';
    const model = ctx.status?.models?.[stage]?.model;
    const warnings = roundWarnings(
      { exitCode: rc, responseChars: facts.responseChars, denied: facts.denied, filesChanged },
      { editsCode, debug: editsCode ? debugLeftovers(ctx.git, filesChanged) : [] },
    );
    appendRound(at(ctx, ctx.log), {
      kind: 'agent', at: stamp(), stage, agent: name,
      durationSec: facts.durationSec ?? Math.round((Date.now() - started) / 100) / 10,
      exitCode: rc, responseChars: facts.responseChars, turns: facts.turns, tokens: facts.tokens,
      ...(facts.usage ? { usage: facts.usage } : {}), ...(model ? { model } : {}),
      denied: facts.denied, filesChanged, warnings,
      ...(rc !== 0 ? { error: failure ? failureExcerpt(failure) : `process exited with code ${rc}` } : {}),
      ...(fs.existsSync(`${base}.log`) ? { log: `${name}.log` } : {}),
    });
    for (const w of warnings) ctx.out(`   !! observed in '${name}': ${w}`);
  } catch (e) {
    // Observability never stops a run, but a round it could not record is said.
    keepError(ctx, `record the round of '${name}'`, e instanceof Error ? (e.stack || e.message) : String(e));
    ctx.out(`   WARNING: could not record what '${name}' did in ${ctx.log}/attempts.jsonl (see ${ctx.log}/errors.log)`);
  }
}

/**
 * A read-only agent (the independent test auditor, the conflict reviewers): raw output in <log>/<name>.json, parsed markdown in
 * <log>/<name>.log. <stage> picks its agent and model (default test-audit), <name> its files (default test-audit). Resolves its exit code.
 */
export async function runAudit(
  ctx: Ctx, prompt: string, flags: { args: string[]; env: Record<string, string>; model?: string; effort?: string },
  who: { stage?: AgentStage; name?: string } = {},
): Promise<number> {
  const stage: AgentStage = who.stage || 'test-audit';
  const name = who.name || 'test-audit';
  const rawFile = at(ctx, `${ctx.log}/${name}.json`);
  const errFile = at(ctx, `${ctx.log}/${name}.err`);
  const logFile = at(ctx, `${ctx.log}/${name}.log`);
  const harnessId = harnessFor(ctx.config, stage);
  const harness = defaultRegistry.get(harnessId) || defaultRegistry.get('claude')!;
  const sm = flags.effort === undefined && harness.id !== 'claude' ? stageModel(stage, modelEnvOf(ctx)) : undefined;
  const effort = flags.effort ?? sm?.effort ?? '';
  const selection = harnessSelection(ctx, stage, { model: flags.model || '', effort, hasEffort: Boolean(effort) }, harness);
  noteStageRoundAgent(ctx, stage, harness.id, selection.model || flags.model || '');
  const inv = harness.compileAuditArgs({
    prompt,
    model: selection.model,
    effort: selection.effort,
    cwd: ctx.root,
  });
  setAside(ctx, [rawFile, errFile, logFile]);
  const rc = await ctx.spawnAgent({
    command: inv.command,
    args: inv.args,
    cwd: ctx.root,
    env: withOwnCli(ctx, { ...ctx.env, ...flags.env, ...inv.env }),
    stdout: rawFile,
    stderr: errFile,
    signal: ctx.signal,
  });

  if (rc !== 0) {
    const failure = extractAgentFailure(at(ctx, `${ctx.log}/${name}`), rc);
    if (/model.*(?:not supported|unknown|invalid|not found)/i.test(failure.summary)) {
      harness.catalog?.invalidateCache();
    }
  }

  const stdoutText = fs.existsSync(rawFile) ? fs.readFileSync(rawFile, 'utf8') : '';
  const stderrText = fs.existsSync(errFile) ? fs.readFileSync(errFile, 'utf8') : '';

  const parsed = harness.parseOutput(stdoutText, stderrText, ctx.root);
  const textToWrite = parsed.text || stdoutText || stderrText;
  fs.writeFileSync(logFile, textToWrite.endsWith('\n') ? textToWrite : `${textToWrite}\n`);

  return rc;
}
