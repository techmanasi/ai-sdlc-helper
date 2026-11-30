// Every step of every stage, in ONE place. The pipeline names a step only by its id (Status.beginStep writes the id to
// status.json and logs/attempts.jsonl); the run screen and the CLI turn the id into words with stepText. A wording
// change is one edit here. No Node imports: the web UI imports this module too (ai-sdlc-helper/steps).

/** How a step reads. */
export interface StepDef {
  /** The sentence the run screen shows while the step runs ("Running the unit tests"). */
  label: string;
  /** The short form an attempt row's pills use ("Unit tests"); the label when absent. */
  short?: string;
  /** True for a step that runs an agent: the status line then names the agent and the model. */
  agent?: boolean;
  /**
   * What the step's words link: a word of the label (and of the short form) to the run's CI checks, or the step's
   * detail (the text after ": ") to the pull request.
   */
  link?: { text: string; to: 'ci' } | { detail: true; to: 'pr' };
  /** A step that runs only when needed: it is in its stage's list (for its position) but never shown as planned. */
  dynamic?: boolean;
}

const CI_LINK = { text: 'CI', to: 'ci' } as const;

/** Each id is a slug of what the step does. */
export const STEP_DEFS = {
  'check-agent': { label: 'Checking the agent can run', agent: true },
  'record-answers': { label: 'Recording your answers' },
  'write-spec': { label: 'Writing the spec', agent: true },
  'check-spec': { label: 'Checking the spec was written' },
  'write-plan': { label: 'Writing the plan', agent: true },
  'check-plan': { label: 'Checking the plan was written' },
  'check-push': { label: 'Checking the branch can be pushed' },
  'write-red-tests': { label: 'Writing the failing tests', agent: true },
  'check-red-tests-fail': { label: 'Checking the new tests fail' },
  'lock-red-tests': { label: 'Committing and locking the tests' },
  'install-deps': { label: 'Installing dependencies' },
  'run-baseline': { label: 'Running the tests to see where things stand' },
  implement: { label: 'Implementing', agent: true },
  'check-tests-unchanged': { label: 'Checking the tests were not changed', short: 'Tests unchanged' },
  'run-red-tests': { label: 'Running the red tests', short: 'Red tests' },
  'run-unit-tests': { label: 'Running the unit tests', short: 'Unit tests' },
  'run-lint': { label: 'Running lint', short: 'Lint' },
  'run-integration-tests': { label: 'Running the integration tests', short: 'Integration tests' },
  'run-full-suite-in-ci': { label: 'Running the full suite in CI', short: 'Full suite in CI', link: CI_LINK },
  'run-full-suite-locally': { label: 'Running the full suite locally: CI has no workflow', short: 'Full suite locally', link: CI_LINK, dynamic: true },
  // GitHub runs no CI for a PR that conflicts with its base; Implement then runs Resolve conflicts (its agent) inline.
  'resolve-pr-conflicts': { label: 'Resolving conflicts PR', agent: true, dynamic: true, link: { detail: true, to: 'pr' } },
  'read-claimed-defects': { label: 'Reading the test defects the Implement agent claimed' },
  'snapshot-test-results': { label: 'Recording the current test results and re-running unclaimed failures' },
  'check-claims-fail': { label: 'Checking each claimed test really fails' },
  'hash-sources': { label: 'Recording the source files so edits can be detected' },
  'repair-tests': { label: 'Repairing the claimed tests', agent: true },
  'check-source-untouched': { label: 'Checking the source was not touched' },
  'check-only-claimed-changed': { label: 'Checking only the claimed tests changed' },
  'check-no-test-removed': { label: 'Checking no test was removed or renamed' },
  'check-repaired-still-fail': { label: 'Checking the repaired tests still fail without the implementation' },
  'audit-repair': { label: 'Independent audit of the repair', agent: true },
  'lock-repaired-tests': { label: 'Committing and locking the repaired tests' },
  'review-code': { label: 'Reviewing the code', agent: true },
  'undo-review-changes': { label: 'Undoing anything the review changed' },
  'save-recovery-point': { label: 'Saving a recovery point' },
  'rebase-onto-base': { label: 'Rebasing onto the base branch' },
  'resolve-conflicts': { label: 'Resolving the conflicting files', agent: true },
  'review-resolution': { label: 'Independent review of a doubted resolution', agent: true },
  'push-with-lease': { label: 'Pushing with the lease' },
  'prepare-pr': { label: 'Committing the work and preparing the pull request' },
  'wait-for-ci': { label: 'Waiting for CI on the changes since Implement', link: CI_LINK },
} as const satisfies Record<string, StepDef>;

export type StepId = keyof typeof STEP_DEFS;

/** The steps of each stage in order, keyed by the stage name as the status file carries it ("Test repair"). */
export const STAGE_STEPS: Record<string, readonly StepId[]> = {
  Spec: ['check-agent', 'record-answers', 'write-spec', 'check-spec'],
  Plan: ['check-agent', 'record-answers', 'write-plan', 'check-plan', 'check-push'],
  'Red tests': ['check-agent', 'write-red-tests', 'check-red-tests-fail', 'lock-red-tests'],
  Implement: [
    'check-agent', 'install-deps', 'run-baseline', 'implement', 'check-tests-unchanged', 'run-red-tests', 'run-unit-tests',
    'run-lint', 'run-integration-tests', 'run-full-suite-in-ci', 'resolve-pr-conflicts', 'run-full-suite-locally',
  ],
  'Test repair': [
    'check-agent', 'read-claimed-defects', 'snapshot-test-results', 'check-claims-fail', 'hash-sources', 'repair-tests',
    'check-source-untouched', 'check-only-claimed-changed', 'check-no-test-removed', 'check-repaired-still-fail',
    'audit-repair', 'run-unit-tests', 'run-lint', 'run-integration-tests', 'lock-repaired-tests',
  ],
  // Review only reports: it runs no checks of its own, and whatever it leaves in the tree is undone.
  Review: ['check-agent', 'review-code', 'undo-review-changes'],
  'Resolve conflicts': [
    'save-recovery-point', 'rebase-onto-base', 'resolve-conflicts', 'review-resolution', 'run-unit-tests',
    'run-integration-tests', 'push-with-lease',
  ],
  Finalise: ['prepare-pr', 'wait-for-ci'],
};

/** The steps each stage is planned to run: its list without the steps that run only when needed. */
export const PLANNED_STEPS: Record<string, readonly StepId[]> = Object.fromEntries(
  Object.entries(STAGE_STEPS).map(([stage, ids]) => [stage, ids.filter(id => !(STEP_DEFS[id] as StepDef).dynamic)]),
);

export const isStepId = (id: unknown): id is StepId => typeof id === 'string' && Object.prototype.hasOwnProperty.call(STEP_DEFS, id);

export const stepDef = (id: string | undefined): StepDef | undefined => (isStepId(id) ? STEP_DEFS[id] : undefined);

/** True for a step that runs an agent. */
export const agentStep = (id: string | undefined): boolean => !!stepDef(id)?.agent;

/** A step as status.json and attempts.jsonl record it. `label` is only in records written before the ids. */
export interface StepRef { id?: string; detail?: string; label?: string }

/**
 * The words for a recorded step: its label (or short form), then ": <detail>" when the step gave one. An id this table
 * does not know (a record from before the ids, or from a newer version) shows the label the record carries, else the id.
 */
export function stepText(step: StepRef, form: 'label' | 'short' = 'label'): string {
  const def = stepDef(step.id);
  if (!def) return step.label || step.id || '';
  const base = form === 'short' ? def.short ?? def.label : def.label;
  return step.detail ? `${base}: ${step.detail}` : base;
}

/** Where a step's link goes. */
export type StepLinkTo = 'ci' | 'pr';

/** <text> split around the step's linked word (or detail), for a screen that renders the link; null when it links nothing. */
export function stepLinkParts(id: string | undefined, text: string): { before: string; word: string; after: string; to: StepLinkTo } | null {
  const link = stepDef(id)?.link;
  if (!link) return null;
  if ('detail' in link) {
    const at = text.indexOf(': ');
    return at < 0 || !text.slice(at + 2) ? null : { before: text.slice(0, at + 2), word: text.slice(at + 2), after: '', to: link.to };
  }
  const at = text.indexOf(link.text);
  if (at < 0) return null;
  return { before: text.slice(0, at), word: link.text, after: text.slice(at + link.text.length), to: link.to };
}

// Records written before the ids name a step by a key that only meant something within its stage ('agent', 'tests').
const LEGACY: Record<string, Record<string, StepId>> = {
  Spec: { 'agent-check': 'check-agent', answers: 'record-answers', agent: 'write-spec', check: 'check-spec' },
  Plan: { 'agent-check': 'check-agent', answers: 'record-answers', agent: 'write-plan', check: 'check-plan', 'push-check': 'check-push' },
  'Red tests': { 'agent-check': 'check-agent', agent: 'write-red-tests', gate: 'check-red-tests-fail', commit: 'lock-red-tests' },
  Implement: {
    'agent-check': 'check-agent', install: 'install-deps', baseline: 'run-baseline', agent: 'implement', guard: 'check-tests-unchanged',
    tests: 'run-unit-tests', lint: 'run-lint', integration: 'run-integration-tests',
  },
  'Test repair': {
    'agent-check': 'check-agent', trigger: 'read-claimed-defects', snapshot: 'snapshot-test-results', precheck: 'check-claims-fail',
    hash: 'hash-sources', agent: 'repair-tests', guard: 'check-source-untouched', diff: 'check-only-claimed-changed',
    names: 'check-no-test-removed', red: 'check-repaired-still-fail', audit: 'audit-repair', tests: 'run-unit-tests', lint: 'run-lint',
    integration: 'run-integration-tests', commit: 'lock-repaired-tests',
  },
  Review: { 'agent-check': 'check-agent', agent: 'review-code', guard: 'undo-review-changes' },
  'Resolve conflicts': {
    prepare: 'save-recovery-point', rebase: 'rebase-onto-base', resolve: 'resolve-conflicts', review: 'review-resolution',
    tests: 'run-unit-tests', integration: 'run-integration-tests', push: 'push-with-lease',
  },
  Finalise: { commit: 'prepare-pr', ci: 'wait-for-ci' },
};

/**
 * The id of a recorded step: its `id`, or for a record from before the ids, the id its stage's `key` stood for. A legacy
 * label carries any detail after ": ", so the detail is split off it. Undefined when neither names a known step.
 */
export function recordedStep(stage: string, rec: { id?: unknown; key?: unknown; label?: unknown; detail?: unknown }): StepRef | undefined {
  const str = (v: unknown) => (typeof v === 'string' ? v : '');
  if (str(rec.id)) return { id: str(rec.id), ...(str(rec.detail) ? { detail: str(rec.detail) } : {}) };
  const key = str(rec.key);
  const label = str(rec.label);
  const id = LEGACY[stage]?.[key];
  if (!id) return key || label ? { id: key, ...(label ? { label } : {}) } : undefined;
  const base = STEP_DEFS[id].label;
  const detail = label.startsWith(`${base}: `) ? label.slice(base.length + 2) : '';
  return { id, ...(detail ? { detail } : {}) };
}
