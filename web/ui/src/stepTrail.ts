// The live status line above the stage tiles: "<Stage> › <Step> › <Agent> › <Model>", leaving out what does not apply.

import { agentStep } from 'ai-sdlc-helper/steps';

export interface TrailInput {
  stage: string;
  step: string;
  /** The running step's id (status.json step.id); the agent and model show only for a step that runs an agent. */
  stepId?: string;
  /** The stage's record in status.json models: the agent and the model handed to it. */
  record?: { harness?: string; harnessModel?: string };
  /** status.json model: the model the running agent was handed. */
  model?: string;
}

/** The trail's parts in order, without empty ones. */
export function stepTrail(input: TrailInput): string[] {
  const runsAgent = agentStep(input.stepId);
  const agent = input.record?.harness || '';
  const model = input.record?.harnessModel || input.model || '';
  return [input.stage, input.step, ...(runsAgent ? [agent, model] : [])].filter(Boolean);
}
