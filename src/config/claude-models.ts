// Which model names the claude CLI takes (https://code.claude.com/docs/en/model-config): an alias or a full model name.

export const CLAUDE_ALIASES = ['opus', 'sonnet', 'haiku', 'fable', 'best', 'opusplan', 'default'] as const;
/** claude-<family>-<version>[-<date>], and the older claude-<version>-<family>[-<date|latest>]. */
const FULL_NAME = /^claude-(?:(?:opus|sonnet|haiku|fable)(?:-\d{1,2}){1,2}|\d(?:-\d)?-(?:opus|sonnet|haiku))(?:-\d{8}|-latest)?$/;
/** Where Claude Code runs on a deployment that names its own models: its names cannot be known here. */
const OWN_NAMES = ['ANTHROPIC_BASE_URL', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY'];

/** Why claude cannot be given <model> (a bare name, not "<provider>/<model>"), or null when it can. */
export function claudeModelProblem(model: string, env: NodeJS.ProcessEnv): string | null {
  if (OWN_NAMES.some(name => env[name])) return null;
  const base = model.replace(/\[1m\]$/, '');
  if ((CLAUDE_ALIASES as readonly string[]).includes(base) || FULL_NAME.test(base)) return null;
  return `'${model}' is not a Claude model (use ${CLAUDE_ALIASES.join(', ')}, a full name such as claude-sonnet-5-5, or <provider>/<model>)`;
}
