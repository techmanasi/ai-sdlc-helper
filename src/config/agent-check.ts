// Agent, model and effort checked before they are saved or a run is started with them, by the same rules a run applies.
import path from 'node:path';
import { exists, type Json } from '../util.js';
import { applyForcedAgent, applyStageAgentEnv } from '../pipeline/overrides.js';
import { envModels, firstAgentStage, registryFile, stageProblems } from '../pipeline/models.js';
import { keepError } from '../pipeline/errors.js';
import { AGENT_STAGES, type AgentStage, type From } from '../pipeline/context.js';
import { modeFor } from '../permissions/index.js';
import { CODEX_AUTO_APPROVE_ENV, agentFor, forceOf, harnessFor, resolve, type Config, type Force } from './settings.js';

const OVERRIDE = /^(SDLC_FORCE_(AGENT|MODEL|EFFORT)|SDLC_(MODEL|EFFORT)|(AGENT|MODEL|EFFORT)_[A-Z0-9_]+)$/;

/** Whether <env> chooses an agent, model or effort. */
export const choosesAgent = (env: Record<string, unknown>): boolean => Object.keys(env).some(k => OVERRIDE.test(k) && Boolean(env[k]));

const configOf = (agent: Json, env: NodeJS.ProcessEnv) => ({
  agent: { harness: agent.harness || env.SDLC_AGENT || 'claude', model: agent.model || null, effort: agent.effort || null, stages: agent.stages || {} },
}) as unknown as Config;

/**
 * What saving <after> in place of <before> (agent settings) would newly break. Problems that were already there do not
 * block an unrelated change. Provider keys are not needed to save: the run's environment supplies them.
 */
export async function saveProblems(before: Json, after: Json, env: NodeJS.ProcessEnv): Promise<string[]> {
  const own = Object.fromEntries(Object.entries(env).filter(([k]) => !OVERRIDE.test(k)));
  const problems = (agent: Json) => {
    const config = configOf(agent, own);
    return stageProblems({ env: own, registryFile: registryFile(own), project: st => agentFor(config, st) }, { keys: false });
  };
  const old = new Set(await problems(before));
  return (await problems(after)).filter(p => !old.has(p));
}

type PreparedConfig = { config: Config; force: Force } | { errors: string[] };

function prepareConfig(root: string, env: NodeJS.ProcessEnv): PreparedConfig {
  const { config, errors } = resolve(root, { env });
  if (!config) return { errors };
  const bad = applyStageAgentEnv(config, env);
  if (bad) return { errors: [bad] };
  const { force, problem } = forceOf(() => undefined, env);
  if (problem) return { errors: [`ERROR: ${problem}`] };
  if (force.agent) applyForcedAgent(config, force.agent);
  return { config, force };
}

/**
 * Why a run would refuse Codex under acceptEdits without an opt-in, or null when allowed.
 * Checks every write/execute stage reachable from <from> (including the Review fix loop when maxLoops > 0).
 */
export function autoApproveRefusal(config: Config, from?: From, docsDir?: string): string | null {
  if (config.agent.allowCodexAutoApprove) return null;
  const runs = new Set<AgentStage>([
    'spec', 'plan', 'red-tests', 'implement', 'test-repair', 'resolve-conflicts',
    config.review.mode === 'multi' ? 'review-summary' : 'review',
  ]);
  const fixLoop = from !== 'finalise' && from !== 'resolve-conflicts' && config.review.maxLoops > 0;
  const first = firstAgentStage(from);
  const affected = AGENT_STAGES.filter((st, i) =>
    runs.has(st)
    && (i >= first || (fixLoop && ['red-tests', 'implement', 'test-repair'].includes(st)))
    && harnessFor(config, st) === 'codex'
    && (!docsDir || modeFor(docsDir, st) === 'acceptEdits'),
  );
  if (!affected.length) return null;
  const more = affected.length - 1;
  const suffix = more ? ` (and ${more} more stage${more > 1 ? 's' : ''})` : '';
  return `ERROR: stage ${affected[0]}: Codex under acceptEdits runs with --approve-for-me in its workspace-write sandbox (automatic approval, no per-command allow-list). To allow it, set agent.allowCodexAutoApprove: true in sdlc.config.json (or in your personal agent settings), or set ${CODEX_AUTO_APPROVE_ENV}=1 in the environment${suffix}`;
}

/** Why a run of the project at <root> started with <env> would refuse its agent, model or effort. */
export async function startProblems(root: string, env: NodeJS.ProcessEnv, from?: From, docsDir?: string): Promise<string[]> {
  const prep = prepareConfig(root, env);
  if ('errors' in prep) return prep.errors;
  const { config, force } = prep;
  const problems = await stageProblems(
    { env, fromFile: envModels(root, env), registryFile: registryFile(env), project: st => agentFor(config, st), force },
    { from, keys: true },
  );
  const refusal = autoApproveRefusal(config, from, docsDir);
  if (refusal) problems.push(refusal);
  return problems;
}

/** Whether a run that chooses no agent, model or effort would still be refused for Codex auto-approval. */
export function autoApproveProblems(root: string, env: NodeJS.ProcessEnv, from?: From, docsDir?: string): string[] {
  const prep = prepareConfig(root, env);
  if ('errors' in prep) return prep.errors.filter(e => e.startsWith(CODEX_AUTO_APPROVE_ENV));
  const refusal = autoApproveRefusal(prep.config, from, docsDir);
  return refusal ? [refusal] : [];
}

/** Keeps in the item's errors.log why a run refused to start, before it had a log of its own. */
export function keepSetupError(root: string, slug: string | undefined, text: string): void {
  const backlog = resolve(root, { env: {} }).config?.backlogDir;
  if (!backlog || !slug || !exists(path.join(root, backlog, slug, 'brief.md'))) return;
  keepError({ root, log: `${backlog}/${slug}/logs` }, 'start', text);
}
