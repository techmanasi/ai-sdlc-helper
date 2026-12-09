// What to do when an agent CLI is missing or signed out: the CLI's own message alone does not say.

const AGENTS: Record<string, { install: string; signIn: string }> = {
  claude: { install: 'install Claude Code (npm install -g @anthropic-ai/claude-code)', signIn: 'run claude auth login, or set ANTHROPIC_API_KEY' },
  codex: { install: 'install the OpenAI Codex CLI', signIn: 'run codex login' },
  agy: { install: 'install the Google Antigravity CLI', signIn: 'run agy and sign in, or verify your account' },
  opencode: { install: 'install OpenCode', signIn: 'run opencode auth login' },
};

const MISSING = /spawn \S+ ENOENT|command not found/i;
const SIGNED_OUT = /not logged in|please run \/login|401 unauthorized|authentication (failed|required)|not authenticated|missing bearer|invalid (x-)?api[ -]key|eligibility check failed|verify your account/i;

/**
 * <summary> of a failed agent, led by the fix when the CLI is missing or signed out; else <summary> as it is. <custom>:
 * the run used a custom provider, so a refused key is the provider's and signing in would not help.
 */
export function explainAgentFailure(agent: string, summary: string, said: string[] = [], { custom = false } = {}): string {
  const help = AGENTS[agent];
  if (!help) return summary;
  const text = [summary, ...said].join('\n');
  if (MISSING.test(text)) return `${agent} is not installed or not on PATH: ${help.install}, then retry. [${summary}]`;
  if (!custom && SIGNED_OUT.test(text)) return `${agent} is not signed in: ${help.signIn}, then retry. [${summary}]`;
  return summary;
}

/** The agent and the fix a run output names, when it stopped for a missing or signed-out CLI. */
export function agentSetupProblem(output: string): { agent: string; problem: string; fix: string } | null {
  const found = [...output.matchAll(/\b(claude|codex|agy|opencode) is not (signed in|installed or not on PATH): (.+?), then retry\./g)].pop();
  return found ? { agent: found[1], problem: `${found[1]} is not ${found[2]}`, fix: `${found[3]}, then retry.` } : null;
}
