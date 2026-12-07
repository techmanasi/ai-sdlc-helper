/**
 * Pluggable Agent Harness types for multi-agent CLI execution.
 * Decouples the pipeline engine from proprietary coding agent CLIs (Claude Code, Google Antigravity, OpenAI Codex, etc.)
 * and provides an open plugin extension architecture for adding any third-party or internal coding agent.
 */

export type BuiltinHarnessId = 'claude' | 'agy' | 'codex' | 'opencode';
export type HarnessId = BuiltinHarnessId | (string & {});

export type StageName = 'spec' | 'plan' | 'red-tests' | 'implement' | 'test-repair' | 'test-audit' | 'review' | 'review-2' | 'review-3' | 'review-4' | 'review-5' | 'review-summary' | 'resolve-conflicts'
  | 'resolve-review-1' | 'resolve-review-2' | 'resolve-review-3' | 'resolve-review-4' | 'resolve-review-5' | 'resolve-judge';

export interface HarnessModel {
  /** Unique model identifier within the harness, e.g. "gemini-3.8-flash-high", "o3-mini", or "opus" */
  id: string;
  /** Human-readable display label, e.g. "Gemini 3.8 Flash (High)", "OpenAI o3-mini", "Claude Opus 4.6" */
  name: string;
  /**
   * The model's own id in its provider's catalog, e.g. OpenRouter's "openai/gpt-6.2-sol-pro". A stage config may name a
   * model by this display name; the harness resolves it to the provider-routed id the CLI needs. Absent when the id is
   * already the provider's name.
   */
  displayName?: string;
  /** Owning harness identifier */
  harness: HarnessId;
  /** Whether reasoning effort can be configured for this model */
  supportsEffort?: boolean;
  /** The effort/variant identifiers accepted by this model, when discovered. */
  supportedEfforts?: string[];
  /** Default reasoning effort, if supported */
  defaultEffort?: string;
  /** Provider identity exposed by a multi-provider harness such as OpenCode. */
  providerId?: string;
  /** Provider display name, when the catalog supplies one. */
  providerName?: string;
  /** Optional context window limit or description */
  description?: string;
}

export interface HarnessDetection {
  installed: boolean;
  path?: string;
  version?: string;
  error?: string;
  /** Optional dynamic model API reachability, when the harness can discover models. */
  models?: { reachable: boolean; count?: number };
}

export interface PermissionRule {
  type: 'command' | 'file_read' | 'file_write';
  pattern: string;
}

export interface StageCompileOptions {
  prompt: string;
  stage: StageName;
  /** Omit to use this harness's configured/account default model. */
  model?: string;
  effort?: string;
  mode: 'acceptEdits' | 'bypass' | 'bypassPermissions';
  allowedCommands: string[];
  maxTurns?: number;
  env?: NodeJS.ProcessEnv;
  cwd?: string;
}

export interface HarnessInvocation {
  /** CLI binary name or absolute path (e.g. "claude", "agy", "codex", or a custom binary) */
  command: string;
  /** Process arguments */
  args: string[];
  /** Environment variables to merge into process execution */
  env: Record<string, string>;
  /** Optional temporary settings/configuration file created for this session */
  tempSettingsFile?: string;
}

export interface HarnessResult {
  /** Extracted primary text response from the agent */
  text: string;
  /** Process exit code */
  exitCode: number;
  /** Intercepted tool actions that were denied and require developer decision */
  denials: Array<{ tool: string; detail: string; rule: string }>;
  /** Reset timestamp if the agent hit an account rate/usage limit */
  rateLimitedUntil?: Date | null;
  /** Optional token usage details */
  usage?: {
    inputTokens?: number;
    outputTokens?: number;
    thinkingTokens?: number;
    totalTokens?: number;
  };
  /** Complete raw parsed JSON payload, if available */
  rawJson?: Record<string, unknown>;
}

/** Pluggable adapter contract for dynamically discovering and validating models per harness. */
export interface ModelCatalogAdapter {
  readonly harnessId: HarnessId;
  /** Query the live or cached model catalog */
  listModels(env?: NodeJS.ProcessEnv): Promise<HarnessModel[]>;
  /** Get the harness default model identifier, if known */
  getDefaultModel(env?: NodeJS.ProcessEnv): Promise<string | undefined>;
  /** Validate whether a model identifier is supported by the active account/backend */
  validateModel(modelId: string, env?: NodeJS.ProcessEnv): Promise<boolean>;
  /** Invalidate any cached catalog (e.g. after a model-incompatibility error) */
  invalidateCache(): void;
  catalogProblem?(): string | null;
  catalogWarnings?(): string[];
  /** Return a model already loaded into this adapter without triggering discovery. */
  getCachedModel?(modelId: string): HarnessModel | undefined;
}

/** Core contract every coding agent harness must implement. */
export interface AgentHarness {
  readonly id: HarnessId;
  readonly name: string;
  readonly defaultBinary: string;

  /**
   * Whether this CLI takes model identifiers as they are (its own ids) rather than having them resolved through a
   * custom provider. Defaults to true: the claude harness resolves "<provider>/<model>" itself and sets it to false.
   */
  readonly ownsModelIds?: boolean;
  /** Whether this CLI can only be given an effort together with a model. */
  readonly effortNeedsModel?: boolean;

  /**
   * Whether <model> is an identifier this harness's CLI understands, so a model left on another stage's harness can be
   * named as a mismatch instead of looked up as a provider. Defaults to "<id>/...": the ids a harness lists are its own.
   */
  ownsModel?(model: string): boolean;

  /**
   * Whether one model is offered by several providers (OpenCode's "opencode", "opencode-go", "openrouter", …), so its
   * model picker offers a provider filter before the name search. Off by default: the other harnesses list one
   * provider's models, and a filter with nothing to filter would only take room.
   */
  readonly multipleProvider?: boolean;

  /** Optional pluggable model catalog adapter */
  readonly catalog?: ModelCatalogAdapter;
  /** Drop the in-memory model list so the next listModels fetches again (the UI's "Refresh models"). */
  invalidateModels?(): void;

  /** Probe local environment for CLI binary availability and version */
  detect(env?: NodeJS.ProcessEnv): Promise<HarnessDetection>;

  /** Query or return models supported by this harness */
  listModels(env?: NodeJS.ProcessEnv): Promise<HarnessModel[]>;

  /** Compile arguments, mode flags, and dynamic permissions for a stage run */
  compileStageArgs(opts: StageCompileOptions): HarnessInvocation;

  /** Compile arguments for read-only audit stages */
  compileAuditArgs(opts: { prompt: string; model?: string; effort?: string; cwd?: string }): HarnessInvocation;

  /** Turn the agent's raw stdout file into the single JSON result the pipeline reads, when the harness prints another format. */
  normalizeOutput?(file: string): void;

  /** Parse JSON/text stdout and stderr into a normalized result */
  parseOutput(stdoutText: string, stderrText: string, cwd?: string): HarnessResult;

  /** Resolve stage model/effort without making the pipeline know provider semantics. */
  selectStageModel?(opts: {
    defaultModel: string;
    defaultEffort: string;
    hasEffort: boolean;
    configuredModel?: string;
    configuredEffort?: string;
  }): { model: string; effort?: string };
  /**
   * Why the last model list is not the CLI's own (discovery failed and a built-in list stands in); null or absent when
   * it is. A model is not refused on the word of a stand-in list.
   */
  catalogProblem?(): string | null;
  catalogWarnings?(): string[];
  cachedModel?(id: string): HarnessModel | undefined;
  /** True when the model's id alone says it takes no effort. */
  takesNoEffort?(model: string): boolean;
}

/** Metadata for pluggable external harnesses loaded as extensions. */
export interface HarnessPluginMeta {
  version: string;
  author?: string;
  homepage?: string;
  description?: string;
  /** Declarative config schema or options required by this plugin */
  optionsSchema?: Record<string, unknown>;
}

/** A pluggable agent harness packaged as an extension module. */
export interface AgentHarnessPlugin extends AgentHarness {
  readonly meta: HarnessPluginMeta;
  /** Optional initialization hook called when plugin is loaded into the registry */
  initialize?(context: { configDir: string; env: NodeJS.ProcessEnv }): Promise<void> | void;
}

/** Declarative JSON manifest schema for zero-code CLI wrapper plugins. */
export interface DeclarativeHarnessManifest {
  schemaVersion: '1';
  id: string;
  name: string;
  binary: string;
  detection: {
    versionArgs?: string[];
    versionRegex?: string;
  };
  models: Array<{
    id: string;
    name: string;
    supportsEffort?: boolean;
    defaultEffort?: string;
  }> | {
    command: string;
    jsonKey?: string;
  };
  flags: {
    prompt: string; // e.g. "-p" or "--message"
    modelFlag?: string; // e.g. "--model" or "-m"
    effortFlag?: string; // e.g. "--effort"
    acceptEditsFlag?: string; // e.g. "--mode accept-edits" or "-s workspace-write --approve-for-me"
    bypassPermissionsFlag?: string; // e.g. "--dangerously-skip-permissions"
    outputFormat?: 'json' | 'jsonl' | 'file';
    outputFormatFlag?: string; // e.g. "--output-format json"
    outputFileFlag?: string; // e.g. "-o"
  };
  outputMapping: {
    responseField?: string; // e.g. "result" or "response"
    statusField?: string;
    deniedActionsField?: string;
  };
}

/** Registry interface managing both built-in harnesses and dynamic plugins. */
export interface HarnessRegistry {
  register(plugin: AgentHarness | AgentHarnessPlugin): void;
  unregister(id: HarnessId): boolean;
  get(id: HarnessId): (AgentHarness | AgentHarnessPlugin) | undefined;
  list(): Array<AgentHarness | AgentHarnessPlugin>;
  /** The harness whose CLI understands <model> ("opencode/gemini-4-carbon" is OpenCode's), when one claims it. */
  ownerOf(model: string): HarnessId | undefined;
  detectAll(env?: NodeJS.ProcessEnv): Promise<Array<{ harness: AgentHarness; detection: HarnessDetection }>>;
  listAllModels(env?: NodeJS.ProcessEnv): Promise<HarnessModel[]>;
  loadPluginsFromDir(dir: string, env?: NodeJS.ProcessEnv): Promise<void>;
}

/** MCP servers named by Claude-style rules (`mcp__graft`, `mcp__graft__graft_find_code`): the code indexer's tools. */
export function mcpServers(rules: string[]): string[] {
  return [...new Set(rules.map(r => /^mcp__([^_(][^(]*?)(?:__.*)?$/.exec(r)?.[1]).filter((s): s is string => !!s))];
}
