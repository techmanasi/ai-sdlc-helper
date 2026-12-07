// A run's own choice of agent, applied to the project's settings.
import { HARNESS_IDS, type Config, type HarnessName } from '../config/settings.js';
import { AGENT_STAGES } from './context.js';

/**
 * AGENT_<STAGE> picks one stage's harness for this run, as MODEL_<STAGE> does its model. The stage's model and effort in
 * sdlc.config.json were chosen for its own harness, so a different harness drops them. MODEL_<STAGE> and EFFORT_<STAGE>
 * still apply on top, when set (the UI clears those two when the agent changes, and an empty value is no override).
 * Returns an error message for an unknown harness, else null.
 */
export function applyStageAgentEnv(config: { agent: { stages: Record<string, any> } }, env: NodeJS.ProcessEnv): string | null {
  for (const st of AGENT_STAGES) {
    const key = st.toUpperCase().replace(/-/g, '_');
    const v = env[`AGENT_${key}`];
    if (!v) continue;
    if (!(HARNESS_IDS as readonly string[]).includes(v)) return `ERROR: AGENT_${key} must be one of ${HARNESS_IDS.join(', ')} (got ${v})`;
    const own = config.agent.stages[st] || {};
    const same = !own.harness || own.harness === v;
    const next: Record<string, unknown> = { ...own, harness: v as HarnessName };
    if (!same) { delete next.model; delete next.effort; }
    config.agent.stages = { ...config.agent.stages, [st]: next };
  }
  return null;
}

/**
 * --agent forces one harness for every stage, ahead of agent.stages. The project's model and effort were chosen for its
 * own harness, so they are dropped when another one is forced (--model and --effort still apply).
 */
export function applyForcedAgent(config: Config, agent: string): void {
  if (agent !== config.agent.harness) { config.agent.model = null; config.agent.effort = null; }
  config.agent.harness = agent as HarnessName;
  config.agent.stages = {};
}
