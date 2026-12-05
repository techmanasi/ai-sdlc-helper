import { execFile } from 'node:child_process';
import { EFFORT_LEVELS } from '../../../config/settings.js';
import { which } from '../../../shell.js';
import type { HarnessModel, ModelCatalogAdapter } from '../types.js';

const MODEL_LIST_PATH = '/api/model';
const DEFAULT_MODEL_PATH = '/api/model/default';

interface OpencodeModelItem {
  modelID?: string;
  providerID?: string;
  providerName?: string;
  name?: string;
  family?: string;
  capabilities?: { tools?: boolean };
  variants?: Array<{
    id?: string;
    name?: string;
    settings?: { reasoning?: { enabled?: boolean; effort?: string } };
  }>;
}

/** Query an OpenCode API endpoint. Injectable at the catalog seam for tests and fake binaries. */
export type OpencodeListFn = (env: NodeJS.ProcessEnv, endpoint?: string) => Promise<unknown>;

/** Run `opencode api get <endpoint>` and parse its JSON response. */
export function queryOpencodeApi(
  env: NodeJS.ProcessEnv = process.env,
  endpoint = MODEL_LIST_PATH,
): Promise<unknown> {
  const binary = env.OPENCODE || which('opencode', { env }) || 'opencode';
  return new Promise((resolve, reject) => {
    execFile(binary, ['api', 'get', endpoint], {
      env,
      encoding: 'utf8',
      timeout: 4000,
      maxBuffer: 32 * 1024 * 1024,
    }, (error, stdout, stderr) => {
      if (error) {
        reject(new Error(stderr.trim() || error.message));
        return;
      }
      try {
        resolve(JSON.parse(stdout));
      } catch (e) {
        reject(new Error(`OpenCode returned invalid JSON: ${e instanceof Error ? e.message : String(e)}`));
      }
    });
  });
}

function responseData(payload: unknown): unknown {
  if (Array.isArray(payload)) return payload;
  if (payload && typeof payload === 'object' && 'data' in payload) {
    return (payload as { data: unknown }).data;
  }
  throw new Error('OpenCode model response did not contain data');
}

/**
 * The id OpenCode's CLI routes "<provider>/<model>" by. A provider that namespaces its own ids (OpenRouter lists
 * "openai/gpt-6.2-sol-pro") keeps that name as the display name; routing it without the provider prefix would send the
 * model to a provider named after the namespace ("openai"), which no route serves. A namespace may be the provider's
 * own name (NVIDIA lists "nvidia/nemotron-…", routed "nvidia/nvidia/nemotron-…"); only OpenCode's own providers are
 * taken to give an id that is already routed.
 */
function canonicalModelId(item: OpencodeModelItem): string | undefined {
  if (!item.modelID || !item.providerID) return undefined;
  const routed = /^opencode(-|$)/.test(item.providerID) && item.modelID.startsWith(`${item.providerID}/`);
  return routed ? item.modelID : `${item.providerID}/${item.modelID}`;
}

function supportedEfforts(item: OpencodeModelItem): string[] {
  if (!Array.isArray(item.variants)) return [];
  return item.variants
    .flatMap(variant => {
      const explicit = variant?.settings?.reasoning?.effort;
      if (typeof explicit === 'string' && (EFFORT_LEVELS as readonly string[]).includes(explicit)) return [explicit];
      const id = variant?.id || variant?.name;
      if (id === 'none' || variant?.settings?.reasoning?.enabled === false) return [];
      return typeof id === 'string' && id ? [id] : [];
    });
}

/** Map the `/api/model` envelope to the dynamic OpenCode Console model catalog. */
export function opencodeModelsFromPayload(payload: unknown): HarnessModel[] {
  const data = responseData(payload);
  if (!Array.isArray(data)) throw new Error('OpenCode model response data was not an array');
  const models: HarnessModel[] = [];
  for (const value of data) {
    if (!value || typeof value !== 'object') continue;
    const item = value as OpencodeModelItem;
    if (!item.providerID) continue;
    const id = canonicalModelId(item);
    if (!id) continue;
    const efforts = supportedEfforts(item);
    models.push({
      id,
      name: item.name || id,
      displayName: item.modelID,
      harness: 'opencode',
      providerId: item.providerID,
      providerName: item.providerName || item.providerID,
      supportedEfforts: item.variants ? efforts : undefined,
      supportsEffort: item.variants ? efforts.length > 0 : undefined,
      defaultEffort: efforts[0],
      description: item.family || (item.capabilities?.tools ? 'Tool-capable OpenCode model' : undefined),
    });
  }
  return models;
}

interface CatalogCache {
  models: HarnessModel[];
  expiresAt: number;
  source: 'api' | 'fallback';
}

export class OpencodeModelCatalogAdapter implements ModelCatalogAdapter {
  readonly harnessId = 'opencode' as const;

  private cache: CatalogCache | null = null;
  private readonly defaultTtlMs = 24 * 60 * 60 * 1000;
  private readonly fallbackTtlMs = 10 * 1000;
  lastError: string | null = null;

  constructor(
    private readonly listFn: OpencodeListFn = queryOpencodeApi,
    private readonly fallback: HarnessModel[] = [],
  ) {}

  async listModels(env: NodeJS.ProcessEnv = process.env): Promise<HarnessModel[]> {
    const now = Date.now();
    if (this.cache && this.cache.expiresAt > now) return this.cache.models;

    try {
      const models = opencodeModelsFromPayload(await this.listFn(env));
      this.lastError = null;
      this.cache = {
        models,
        expiresAt: now + (models.length > 0 ? this.defaultTtlMs : this.fallbackTtlMs),
        source: 'api',
      };
      return models;
    } catch (e) {
      this.lastError = e instanceof Error ? e.message : String(e);
      this.cache = {
        models: this.fallback,
        expiresAt: now + this.fallbackTtlMs,
        source: 'fallback',
      };
      return this.fallback;
    }
  }

  async getDefaultModel(env: NodeJS.ProcessEnv = process.env): Promise<string | undefined> {
    try {
      const payload = await this.listFn(env, DEFAULT_MODEL_PATH);
      const value = responseData(payload);
      if (typeof value === 'string') return value;
      if (value && typeof value === 'object') {
        const id = canonicalModelId(value as OpencodeModelItem);
        if (id) return id;
      }
    } catch {
      // An older OpenCode may not expose the default endpoint; use the first catalog entry.
    }
    const models = await this.listModels(env);
    return models[0]?.id;
  }

  async validateModel(modelId: string, env: NodeJS.ProcessEnv = process.env): Promise<boolean> {
    if (!modelId) return false;
    const models = await this.listModels(env);
    return models.some(model => model.id === modelId || model.displayName === modelId);
  }

  invalidateCache(): void {
    this.cache = null;
  }

  getCacheSource(): 'api' | 'fallback' | null {
    return this.cache?.source || null;
  }

  /** The last discovered model with exactly this provider-routed id, so another harness's model is never claimed. */
  modelById(id: string): HarnessModel | undefined {
    return this.cache?.models.find(model => model.id === id);
  }

  /**
   * The last discovered model, for synchronous argument compilation after catalog discovery. A config names a model by
   * its provider-routed id or, as before, by its display name; a display name several providers share resolves to none.
   */
  getCachedModel(modelId: string): HarnessModel | undefined {
    const routed = this.modelById(modelId);
    if (routed) return routed;
    const named = (this.cache?.models || []).filter(model => model.displayName === modelId);
    return named.length === 1 ? named[0] : undefined;
  }
}

export const defaultOpencodeCatalog = new OpencodeModelCatalogAdapter();
