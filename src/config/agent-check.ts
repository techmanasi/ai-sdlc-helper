// Agent, model and effort checked before they are saved or a run is started with them, by the same rules a run applies.
import path from 'node:path';
import { exists, type Json } from '../util.js';
import { applyForcedAgent, applyStageAgentEnv } from '../pipeline/overrides.js';
import { envModels, registryFile, stageProblems } from '../pipeline/models.js';
import { keepError } from '../pipeline/errors.js';
import type { From } from '../pipeline/context.js';
import { agentFor, forceOf, resolve, type Config } from './settings.js';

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

/** Why a run of the project at <root> started with <env> would refuse its agent, model or effort. */
export async function startProblems(root: string, env: NodeJS.ProcessEnv, from?: From): Promise<string[]> {
  const { config, errors } = resolve(root, { env });
  if (!config) return errors;
  const bad = applyStageAgentEnv(config, env);
  if (bad) return [bad];
  const { force, problem } = forceOf(() => undefined, env);
  if (problem) return [`ERROR: ${problem}`];
  if (force.agent) applyForcedAgent(config, force.agent);
  return stageProblems(
    { env, fromFile: envModels(root, env), registryFile: registryFile(env), project: st => agentFor(config, st), force },
    { from, keys: true },
  );
}

/** Keeps in the item's errors.log why a run refused to start, before it had a log of its own. */
export function keepSetupError(root: string, slug: string | undefined, text: string): void {
  const backlog = resolve(root, { env: {} }).config?.backlogDir;
  if (!backlog || !slug || !exists(path.join(root, backlog, slug, 'brief.md'))) return;
  keepError({ root, log: `${backlog}/${slug}/logs` }, 'start', text);
}
