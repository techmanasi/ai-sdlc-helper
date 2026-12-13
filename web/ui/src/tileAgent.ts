// The "agent · model" line of a stage tile: what the stage ran with once it ran, else what it is set to run with.

/** status.json's entry for one stage: newer runs also name the agent and the model handed to it ('' = its default). */
export interface StageModelRecord { model: string; effort: string; harness?: string; harnessModel?: string }
/** The agent settings a stage would take from the project, for a stage the run has no record of. */
export interface StageAgentSetting { harness?: string; model?: string }

export interface TileAgentInput {
  key: string;
  /** The stage's recorded rounds, oldest first: a finished round names the agent and model it ran with. */
  rounds?: ReadonlyArray<{ agent?: string; model?: string }>;
  /** The run's status.json models, by stage key (review-2 … are the further reviewers). */
  models?: Readonly<Record<string, StageModelRecord>>;
  setting?: StageAgentSetting;
  /** A pending stage picker change applies the next time this stage starts. */
  pick?: StageAgentSetting;
  running?: boolean;
}

const DEFAULT_HARNESS = 'claude';

function joined(harness: string, model: string | undefined): string {
  return `${harness} · ${model || 'default'}`;
}

/** The run's own record of <key>: the agent it named, or, on a run from before agents were recorded, the setting's agent. */
function recordedText(record: StageModelRecord, setting: StageAgentSetting | undefined): string {
  if (record.harness) return joined(record.harness, record.harnessModel);
  const harness = setting?.harness || DEFAULT_HARNESS;
  // Those runs recorded Claude's stage defaults; another agent without its own model was left to pick its default.
  return joined(harness, harness === DEFAULT_HARNESS ? record.model : setting?.model);
}

/** The further agents of a stage that runs several (Review's review-2, review-3 …), as " +N". */
function extraAgents(key: string, models: Readonly<Record<string, StageModelRecord>> | undefined): string {
  const pattern = new RegExp(`^${key}-\\d+$`);
  const n = Object.keys(models || {}).filter(k => pattern.test(k)).length;
  return n ? ` +${n}` : '';
}

/**
 * An idle stage shows its pending pick or last finished round. A running stage shows the current run's
 * recorded selection. The project setting supplies the fallback when the run has no record.
 */
export function tileAgentText(input: TileAgentInput): string {
  if (input.key === 'finalise') return 'no agent';
  if (input.pick && !input.running) {
    const harness = input.pick.harness || input.setting?.harness || DEFAULT_HARNESS;
    return joined(harness, input.pick.model) + extraAgents(input.key, input.models);
  }
  const record = input.models?.[input.key];
  const ran = input.running && record?.harness ? undefined : [...(input.rounds || [])].reverse().find(r => r.agent);
  const base = ran?.agent ? joined(ran.agent, ran.model)
    : record ? recordedText(record, input.setting)
      : joined(input.setting?.harness || DEFAULT_HARNESS, input.setting?.model);
  return base + extraAgents(input.key, input.models);
}

/**
 * The project's agent setting for <key>: the stage's own, else the project-wide one (its model only on the same agent).
 * Claude with no model set runs the built-in stage default (<defaults>, Claude names); another agent picks its own.
 */
export function stageAgentSetting(
  agent: { harness?: string; model?: string | null; stages?: Record<string, { harness?: string; model?: string }> } | undefined,
  key: string,
  defaults?: Readonly<Record<string, { model: string }>>,
): StageAgentSetting {
  const own = agent?.stages?.[key] || {};
  const harness = own.harness || agent?.harness || undefined;
  const sameAgent = !own.harness || own.harness === agent?.harness;
  const chosen = own.model || (sameAgent ? agent?.model || undefined : undefined);
  const model = chosen || ((harness || DEFAULT_HARNESS) === DEFAULT_HARNESS ? defaults?.[key]?.model || undefined : undefined);
  return { ...(harness ? { harness } : {}), ...(model ? { model } : {}) };
}
