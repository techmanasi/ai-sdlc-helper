import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { execFile, spawnSync } from 'node:child_process';
import { which } from '../../shell.js';
import type { AgentHarness, HarnessDetection, HarnessInvocation, HarnessModel, HarnessResult, StageCompileOptions } from './types.js';

const MODEL_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
// A stand-in list is asked for again soon: one failed discovery must not decide for a day.
const FALLBACK_TTL_MS = 10 * 1000;
const LIST_TIMEOUT_MS = 20_000;

const run = promisify(execFile);
const fixedVariant = (model: string) => /-(low|medium|high|xhigh|max)$/i.test(model);

/** agy models lists ids and display names. The read-only /effort command reports capabilities. */
async function effortLevels(binary: string, model: string, env: NodeJS.ProcessEnv): Promise<string[] | undefined> {
  if (fixedVariant(model)) return [];
  const { stdout } = await run(binary, ['--model', model, '-p', '/effort', '--output-format', 'json'], { env, timeout: 5000 });
  const report = JSON.parse(stdout);
  const data = report.command?.data;
  if (report.command?.name === 'effort' && data?.adjustable === true && Array.isArray(data.available)) {
    return data.available.filter((level: unknown) => typeof level === 'string');
  }
  if (data?.adjustable === false) return [];
  throw new Error('agy /effort returned no effort metadata');
}

export class AgyHarness implements AgentHarness {
  readonly id = 'agy' as const;
  readonly name = 'Google Antigravity CLI';
  readonly defaultBinary = 'agy';
  /** Gemini ids go to the CLI as they are: no provider indirection. */
  readonly ownsModelIds = true;
  private modelCache: { models: HarnessModel[]; expiresAt: number } | null = null;
  private effortProblems: string[] = [];
  catalogWarnings(): string[] { return this.effortProblems; }
  private problem: string | null = null;

  cachedModel(id: string): HarnessModel | undefined { return this.modelCache?.models.find(model => model.id === id); }

  catalogProblem(): string | null { return this.problem; }

  /** An id that names its effort takes none, whether or not the models could be listed. */
  takesNoEffort(model: string): boolean { return fixedVariant(model); }

  selectStageModel(opts: { configuredModel?: string; configuredEffort?: string }): { model: string; effort?: string } {
    const model = opts.configuredModel || '';
    return { model, effort: opts.configuredEffort };
  }

  async detect(env: NodeJS.ProcessEnv = process.env): Promise<HarnessDetection> {
    const bin = which(this.defaultBinary, { env });
    if (!bin) {
      return { installed: false, error: 'agy binary not found on PATH' };
    }
    return { installed: true, path: bin };
  }

  invalidateModels(): void { this.modelCache = null; }

  async listModels(_env: NodeJS.ProcessEnv = process.env): Promise<HarnessModel[]> {
    const fallback: HarnessModel[] = [
      { id: 'gemini-3.8-flash-high', name: 'Gemini 3.8 Flash (High)', harness: this.id, supportsEffort: false, supportedEfforts: [], description: 'Recommended: extreme speed, high reasoning, 1M context' },
      { id: 'gemini-3.8-flash-medium', name: 'Gemini 3.8 Flash (Medium)', harness: this.id, supportsEffort: false, supportedEfforts: [], description: 'Balanced speed and reasoning' },
      { id: 'gemini-3.8-pro', name: 'Gemini 3.8 Pro', harness: this.id, supportsEffort: true, defaultEffort: 'high', description: 'Deep reasoning for complex architectural refactoring' },
      { id: 'gpt-oss-120b-medium', name: 'GPT-OSS 120B (Medium)', harness: this.id, supportsEffort: false, supportedEfforts: [], description: 'Open-weight foundation model via Antigravity runtime' },
    ];
    if (this.modelCache && this.modelCache.expiresAt > Date.now()) return this.modelCache.models;
    this.effortProblems = [];
    const env = _env;
    const binary = env.AGY || which(this.defaultBinary, { env });
    const standIn = (why: string): HarnessModel[] => {
      this.problem = why;
      this.modelCache = { models: fallback, expiresAt: Date.now() + FALLBACK_TTL_MS };
      return fallback;
    };
    if (!binary) return standIn('agy was not found on PATH');
    // Not spawnSync: the UI server lists models while it serves other requests.
    const result = await new Promise<{ status: number | null; stdout: string; stderr: string; error?: Error }>(done => {
      execFile(binary, ['models'], { env, encoding: 'utf8', timeout: LIST_TIMEOUT_MS, maxBuffer: 1024 * 1024 }, (e, stdout, stderr) => {
        const code = (e as (Error & { code?: number | string }) | null)?.code;
        done({ status: !e ? 0 : typeof code === 'number' ? code : null, stdout, stderr, ...(e && typeof code !== 'number' ? { error: e } : {}) });
      });
    });
    if (result.status !== 0) {
      const said = result.error ? result.error.message : (result.stderr || '').trim().split('\n').pop() || '';
      return standIn(`'agy models' ${result.status === null ? 'did not finish' : `exited ${result.status}`}${said ? `: ${said.slice(0, 300)}` : ''}`);
    }
    const models: HarnessModel[] = [];
    for (const line of result.stdout.split(/\r?\n/)) {
      const [id, ...label] = line.trim().split(/\t+/);
      if (!id || !label.length) continue;
      models.push({ id, name: label.join(' '), harness: this.id });
    }
    await Promise.all(models.map(async model => {
      try {
        model.supportedEfforts = await effortLevels(binary, model.id, env);
      } catch (e) {
        this.effortProblems.push(`could not discover effort for ${model.id}: ${e instanceof Error ? e.message : String(e)}`);
      }
      model.supportsEffort = model.supportedEfforts && model.supportedEfforts.length > 0;
    }));
    if (!models.length) return standIn("'agy models' listed no model");
    this.problem = null;
    this.modelCache = { models, expiresAt: Date.now() + MODEL_CACHE_TTL_MS };
    return models;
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
      args.push('--mode', 'accept-edits');
    } else {
      args.push('--dangerously-skip-permissions');
    }

    // agy reads its own installed skills (the code indexer's among them) from outside the workspace; headless, that read
    // is refused unless a rule names it.
    const perms = [...opts.allowedCommands.map(agyRule), `read_file(${path.join(os.homedir(), '.gemini', 'skills')})`];
    args.push('--settings', JSON.stringify({ permissions: { allow: perms } }));

    args.push('--output-format', agyStreamJson(this.defaultBinary) ? 'stream-json' : 'json');

    return {
      command: this.defaultBinary,
      args,
      env: {},
    };
  }

  compileAuditArgs(opts: { prompt: string; model: string; effort?: string; cwd?: string }): HarnessInvocation {
    const args: string[] = ['-p', opts.prompt, '--output-format', 'json'];
    if (opts.model) args.push('--model', opts.model);
    if (opts.effort) args.push('--effort', opts.effort);
    return { command: this.defaultBinary, args, env: {} };
  }

  /**
   * A stream-json run leaves one event per line in <file>. Keep that stream beside it (<file>.stream) and replace <file>
   * with the final result, as `--output-format json` prints it, plus the path of each refused tool. Everything that reads
   * the result file then works the same for both formats. A file that is not a stream is left as it is.
   */
  normalizeOutput(file: string): void {
    let text: string;
    try { text = fs.readFileSync(file, 'utf8'); } catch { return; }
    const result = streamResult(text);
    if (!result) return;
    fs.writeFileSync(file.replace(/\.json$/, '') + '.stream', text);
    fs.writeFileSync(file, JSON.stringify(result));
  }

  parseOutput(stdoutText: string, stderrText: string): HarnessResult {
    const denials: Array<{ tool: string; detail: string; rule: string }> = [];
    let text = stdoutText;
    let rateLimitedUntil: Date | null = null;
    let rawJson: Record<string, unknown> | undefined;

    try {
      rawJson = JSON.parse(stdoutText);
      if (rawJson && typeof rawJson.response === 'string') {
        text = rawJson.response;
      }
      if (rawJson && Array.isArray(rawJson.denied_actions)) {
        for (const action of rawJson.denied_actions) {
          denials.push({
            tool: String(action.tool || action.tool_name || action.action || 'command'),
            detail: String(action.detail || action.command || ''),
            rule: String(action.rule || ''),
          });
        }
      }
      if (rawJson && (rawJson.status === 'RATE_LIMITED' || rawJson.status === 'QUOTA_EXCEEDED')) {
        rateLimitedUntil = new Date(Date.now() + 5 * 60 * 1000);
      }
    } catch {
      // Not JSON output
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

/**
 * A permission rule in agy's words. The pipeline's rules are Claude tool names: a bare "Bash" means every shell command and
 * "Bash(<target>)" one target. agy asks for "command" permissions and only reads command(<target>), with command(*) for
 * every command; a rule such as command(Bash) matches nothing, so the run was refused again after the user allowed it.
 */
export function agyRule(rule: string): string {
  if (rule === 'Bash') return 'command(*)';
  // An MCP server's tools (the code indexer's): agy asks for them as mcp permissions on <server>/<tool>.
  const mcp = /^mcp__([^_(][^(]*?)(?:__.*)?$/.exec(rule);
  if (mcp) return `mcp(${mcp[1]}/*)`;
  // A refused agy tool other than a command (read_file, write_file, …) is allowed under its own name, for any target.
  if (/^[a-z]+(?:_[a-z]+)+$/.test(rule)) return `${rule}(*)`;
  const target = rule.match(/^Bash\((.*)\)$/);
  return `command(${target ? target[1] : rule})`;
}

const streamSupport = new Map<string, boolean>();

/**
 * Whether this agy prints `--output-format stream-json` (its --help names it). An older agy, or one that cannot be asked,
 * gets `json`: the run then names a refused tool without its path. SDLC_AGY_OUTPUT=json forces `json`.
 */
export function agyStreamJson(bin: string): boolean {
  if (process.env.SDLC_AGY_OUTPUT === 'json') return false;
  let known = streamSupport.get(bin);
  if (known === undefined) {
    try {
      const r = spawnSync(bin, ['--help'], { encoding: 'utf8', timeout: 10_000 });
      known = /--output-format[^\n]*stream-json/.test(`${r.stdout || ''}${r.stderr || ''}`);
    } catch { known = false; }
    streamSupport.set(bin, known);
  }
  return known;
}

/**
 * The result of an agy stream-json run: the final `result` event, with `detail` (the path) on each denied action, taken from
 * the failed tool steps (`permission check failed for read_file "<path>": …`). Null when the text is not a stream with a result.
 */
export function streamResult(text: string): Record<string, any> | null {
  let result: Record<string, any> | null = null;
  const refused: Array<{ tool: string; path: string }> = [];
  for (const line of text.split('\n').filter(l => l.trim())) {
    let event: any;
    try { event = JSON.parse(line); } catch { return null; }
    if (!event || typeof event !== 'object' || typeof event.event !== 'string') return null;
    if (event.event === 'result' && event.result && typeof event.result === 'object') result = { ...event.result };
    const step = event.step_update;
    const message = step?.state === 'ERROR' ? step?.tool_info?.error?.message : undefined;
    const m = typeof message === 'string' ? /permission check failed for (\w+) "([^"]*)"/.exec(message) : null;
    if (m) refused.push({ tool: m[1], path: m[2] });
  }
  if (!result) return null;
  const denied: Array<Record<string, any>> = Array.isArray(result.denied_actions) ? result.denied_actions.map((a: any) => ({ ...a })) : [];
  for (const r of refused) {
    const open = denied.find(a => (a.action === r.tool || a.tool === r.tool) && !a.detail);
    if (open) open.detail = r.path; else denied.push({ action: r.tool, detail: r.path });
  }
  if (denied.length) result.denied_actions = denied;
  return result;
}
