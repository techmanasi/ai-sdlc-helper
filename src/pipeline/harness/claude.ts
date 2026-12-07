import { which } from '../../shell.js';
import type { AgentHarness, HarnessDetection, HarnessInvocation, HarnessModel, HarnessResult, StageCompileOptions } from './types.js';

let modelCache: { models: HarnessModel[]; expiresAt: number } | null = null;
const MODEL_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

export class ClaudeHarness implements AgentHarness {
  readonly id = 'claude' as const;
  readonly name = 'Anthropic Claude Code';
  readonly defaultBinary = 'claude';
  /** The one harness that resolves "<provider>/<model>" through a custom provider before it reaches its CLI. */
  readonly ownsModelIds = false;
  /** Its models are bare names (opus, sonnet, haiku): a "<provider>/<model>" on a claude stage is a provider, not an id. */
  ownsModel(): boolean { return false; }

  selectStageModel(opts: { defaultModel: string; defaultEffort: string; hasEffort: boolean; configuredModel?: string; configuredEffort?: string }): { model: string; effort?: string } {
    return {
      // stageModel has already resolved provider/model indirection; use the
      // provider-owned value rather than passing a raw registry spec through.
      model: opts.defaultModel,
      effort: opts.hasEffort ? opts.defaultEffort : undefined,
    };
  }

  async detect(env: NodeJS.ProcessEnv = process.env): Promise<HarnessDetection> {
    const bin = which(this.defaultBinary, { env });
    if (!bin) {
      return { installed: false, error: 'claude binary not found on PATH' };
    }
    return { installed: true, path: bin };
  }

  invalidateModels(): void { modelCache = null; }

  async listModels(_env: NodeJS.ProcessEnv = process.env): Promise<HarnessModel[]> {
    const fallback: HarnessModel[] = [
      { id: 'opus', name: 'Claude Opus', harness: this.id, supportsEffort: true, defaultEffort: 'medium', description: 'Latest Opus: complex reasoning' },
      { id: 'sonnet', name: 'Claude Sonnet', harness: this.id, supportsEffort: true, defaultEffort: 'medium', description: 'Latest Sonnet: daily coding' },
      { id: 'haiku', name: 'Claude Haiku', harness: this.id, supportsEffort: true, defaultEffort: 'medium', description: 'Latest Haiku: fast, simple tasks' },
      { id: 'fable', name: 'Claude Fable', harness: this.id, supportsEffort: true, defaultEffort: 'medium', description: 'Latest Fable: the hardest, longest tasks' },
    ];
    if (modelCache && modelCache.expiresAt > Date.now()) return modelCache.models;
    const token = _env.ANTHROPIC_API_KEY;
    if (!token) { modelCache = { models: fallback, expiresAt: Date.now() + MODEL_CACHE_TTL_MS }; return fallback; }
    try {
      const base = (_env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com').replace(/\/$/, '');
      const res = await fetch(`${base}/v1/models`, { headers: { 'x-api-key': token, 'anthropic-version': '2023-06-01' } });
      if (!res.ok) { modelCache = { models: fallback, expiresAt: Date.now() + MODEL_CACHE_TTL_MS }; return fallback; }
      const body = await res.json() as { data?: Array<{ id?: string; display_name?: string }> };
      const models = (body.data || []).filter(m => m.id).map(m => ({
        id: m.id as string,
        name: m.display_name || m.id as string,
        harness: this.id,
        supportsEffort: true,
        supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
        defaultEffort: 'medium',
      }));
      const out = models.length ? models : fallback;
      modelCache = { models: out, expiresAt: Date.now() + MODEL_CACHE_TTL_MS };
      return out;
    } catch {
      modelCache = { models: fallback, expiresAt: Date.now() + MODEL_CACHE_TTL_MS };
      return fallback;
    }
  }

  compileStageArgs(opts: StageCompileOptions): HarnessInvocation {
    const args: string[] = ['-p', opts.prompt];

    if (opts.model) {
      args.push('--model', opts.model);
    }
    if (opts.effort) {
      args.push('--effort', opts.effort);
    }

    if (opts.mode === 'acceptEdits') {
      args.push('--permission-mode', 'acceptEdits');
    } else {
      args.push('--permission-mode', opts.mode || 'bypass');
    }

    if (opts.allowedCommands.length > 0) {
      args.push('--allowedTools', ...opts.allowedCommands);
    }

    args.push('--output-format', 'json');

    if (opts.maxTurns) {
      args.push('--max-turns', String(opts.maxTurns));
    }

    return {
      command: this.defaultBinary,
      args,
      env: {},
    };
  }

  compileAuditArgs(opts: { prompt: string; model: string; effort?: string; cwd?: string }): HarnessInvocation {
    const args: string[] = ['-p', opts.prompt];
    if (opts.model) args.push('--model', opts.model);
    if (opts.effort) args.push('--effort', opts.effort);
    args.push('--allowedTools', 'Read', 'Glob', 'Grep', '--max-turns', '15');
    return { command: this.defaultBinary, args, env: {} };
  }

  parseOutput(stdoutText: string, stderrText: string): HarnessResult {
    const denials: Array<{ tool: string; detail: string; rule: string }> = [];
    let text = stdoutText;
    let rateLimitedUntil: Date | null = null;
    let rawJson: Record<string, unknown> | undefined;

    try {
      rawJson = JSON.parse(stdoutText);
      if (rawJson && typeof rawJson.result === 'string') {
        text = rawJson.result;
      }
      if (rawJson && rawJson.api_error === 'usage_limit_reached') {
        rateLimitedUntil = new Date(Date.now() + 5 * 60 * 1000);
      }
    } catch {
      // Not JSON output, keep raw stdout text
    }

    return {
      text,
      exitCode: stderrText.length > 0 && !stdoutText ? 1 : 0,
      denials,
      rateLimitedUntil,
      rawJson,
    };
  }
}
