// The live status line above the stage tiles: "<Stage> › <Step> › <Agent> › <Model>", leaving out what does not apply.

/** Steps that run an agent: only these name the agent and model in the trail (tests, lint, install run none). */
const AGENT_STEPS: ReadonlySet<string> = new Set(['agent', 'agent-check']);

export interface TrailInput {
  stage: string;
  step: string;
  /** The running step's key (status.json step.key); the agent and model show only for an agent step. */
  stepKey?: string;
  /** The stage's record in status.json models: the agent and the model handed to it. */
  record?: { harness?: string; harnessModel?: string };
  /** status.json model: the model the running agent was handed. */
  model?: string;
}

/** The trail's parts in order, without empty ones. */
export function stepTrail(input: TrailInput): string[] {
  const agentStep = !!input.stepKey && AGENT_STEPS.has(input.stepKey);
  const agent = input.record?.harness || '';
  const model = input.record?.harnessModel || input.model || '';
  return [input.stage, input.step, ...(agentStep ? [agent, model] : [])].filter(Boolean);
}
