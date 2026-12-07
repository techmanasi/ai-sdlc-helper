import { DEFAULT_REVIEW_LIMIT } from 'ai-sdlc-helper/review-limit';
import { editorName } from 'ai-sdlc-helper/editor';
import { reviewSettingsDraft, reviewSettingsPatch } from './env';
// The registered projects (and the folder ui started in), their doctor checks, and adding one.
import { useEffect, useRef, useState } from 'preact/hooks';
import { api, type Check, type EditorChoice, type EditorSettingView, type ModelInfo, type Project, type SettingsView, type Source } from './api';
import { dialogKey, firstFocusable, focusable } from './dialog';
import { wrappers } from './dialogDom';
import { CodeSearchModal } from './CodeSearchModal';
import { doctorSetupAction, configuredChecks } from './codeSearchSetup';
import { ModelSelect } from './ModelSelect';
import { builtInFor, unconfirmedSignIns } from './stageAgent';
import { configValue } from './modelFilter';
import { draftProblem, editorPatch, type EditorDraft } from './editorDialog';
import { Cli, CopyButton, ErrorBox, useApp } from './ui';

function Doctor({ name, onSetup, register }: {
  name: string;
  onSetup(project: string): void;
  register(refresh: (checks?: Check[]) => void): void;
}) {
  const [checks, setChecks] = useState<Check[] | null>(null);
  const [error, setError] = useState('');
  const load = () => { setError(''); api.doctor(name).then(r => setChecks(r.checks)).catch(e => setError((e as Error).message)); };
  const refresh = (next?: Check[]) => { if (next) setChecks(next); load(); };
  useEffect(() => { register(refresh); load(); }, [name]);
  if (error) return <ErrorBox error={error} />;
  if (!checks) return <p class="small muted">Checking…</p>;
  const failed = checks.filter(c => !c.ok && c.required).length;
  const signedOut = unconfirmedSignIns(checks);
  return (
    <div class="col" style={{ gap: '0' }}>
      <span class={`small ${failed ? 's-failed' : signedOut.length ? 's-paused' : 's-done'}`} style={{ paddingBottom: '6px' }}>{failed ? `✘ ${failed} required check${failed > 1 ? 's' : ''} failing` : signedOut.length ? `! sign-in not confirmed: ${signedOut.join(', ')}` : '✔ ready'}</span>
      {checks.map(c => (
        <div style={{ display: 'grid', gridTemplateColumns: '22px minmax(0,1fr)', gap: '2px 8px', padding: '7px 0', borderTop: '1px solid var(--ln)', fontSize: '13px' }}>
          <span class={c.ok ? 's-done' : c.required ? 's-failed' : 's-paused'}>{c.ok ? '✔' : c.required ? '✘' : '!'}</span>
          <span>
            <strong>{c.name}</strong> · {c.detail}{!c.ok && c.fix && <><br /><span class="muted">Fix: {c.fix}</span></>}
            {doctorSetupAction(c) && <><br /><button class="btn btn-s indexer-action" type="button" onClick={() => onSetup(name)}>Setup Code Indexer</button></>}
          </span>
        </div>
      ))}
      <div class="row" style={{ paddingTop: '10px' }}><button class="btn btn-s doctor-rerun" type="button" onClick={() => { setChecks(null); load(); }}>Run doctor again</button></div>
    </div>
  );
}

/** One agent / model / effort triple: '' in a field means "not set here" (the project's, or the stage default, applies). */
export interface Pick { harness: string; model: string; effort: string }
const NONE: Pick = { harness: '', model: '', effort: '' };
const unique = <T,>(values: T[]): T[] => [...new Set(values)];
type Scope = 'project' | 'personal';
type RowSources = { harness?: Source; model?: Source; effort?: Source };
const FIELD_NAMES = ['harness', 'model', 'effort'] as const;
const LABEL: Record<(typeof FIELD_NAMES)[number], string> = { harness: 'agent', model: 'model', effort: 'effort' };

const NAME_OF: Record<Source | 'built-in', string> = { personal: 'personal', project: 'project file', 'built-in': 'built-in default' };

/**
 * Where each of a row's settings is loaded from, grouped: "agent, model: project file · effort: built-in default". A stage's own
 * setting wins; otherwise it uses the project default's (the model and effort only when it runs the same agent); otherwise the built-in.
 */
function Origin({ own, def, same, files }: { own: RowSources; def?: RowSources; same?: boolean; files: SettingsView['files'] }) {
  const origin = (f: (typeof FIELD_NAMES)[number]): Source | 'built-in' => own[f] || (def && (f === 'harness' || same) ? def[f] : undefined) || 'built-in';
  const groups = new Map<Source | 'built-in', string[]>();
  for (const f of FIELD_NAMES) groups.set(origin(f), [...(groups.get(origin(f)) || []), LABEL[f]]);
  const text = [...groups].map(([o, names]) => `${names.join(', ')}: ${NAME_OF[o]}`).join(' · ');
  const title = [...groups.keys()].map(o => (o === 'personal' ? `personal = ${files.personal}` : o === 'project' ? `project file = ${files.project}` : 'built-in default: nothing set')).join('\n');
  return <span class="small muted" style={{ lineHeight: 1.3 }} title={title}>{text}</span>;
}

function selectedInfo(models: ModelInfo[], value: string) {
  return models.find(m => m.id === value || configValue(m, models) === value);
}

function compatibleEffort(info: ModelInfo | undefined, effort: string): string {
  if (info?.supportsEffort === false || (info?.supportedEfforts && !info.supportedEfforts.includes(effort))) return '';
  return effort;
}

/** The three pickers of one row. The model list follows the agent; the effort shows only for models that take one. */
export function Pickers({ id, pick, set, data, harness, inherit, onRefresh }: {
  id: string; pick: Pick; set(p: Pick): void; data: SettingsView; harness: string; inherit: { agent: string; model: string; effort: string };
  onRefresh?: () => Promise<void>;
}) {
  const models = data.models[harness] || [];
  const shownModel = pick.model || inherit.model;
  const info = selectedInfo(models, shownModel);
  const takesEffort = !info || info.supportsEffort;
  const change = (patch: Partial<Pick>) => set({ ...pick, ...patch });
  return (
    <>
      <select id={`${id}-h`} class="inp mono" aria-label="agent" value={pick.harness} onChange={e => {
        const h = (e.target as HTMLSelectElement).value || inherit.agent;
        // a model picked for the old agent may not exist on the new one
        const keep = (data.models[h] || []).some(m => m.id === pick.model);
        change({ harness: (e.target as HTMLSelectElement).value, ...(keep ? {} : { model: '', effort: '' }) });
      }}>
        <option value="">{inherit.agent ? `default (${inherit.agent})` : 'choose'}</option>
        {unique(data.harnesses).map(h => <option value={h}>{h}</option>)}
      </select>
      <ModelSelect name={id} models={models} value={pick.model} harness={harness} onRefresh={onRefresh} problem={data.modelProblems?.[harness]}
        defaultLabel={inherit.model ? `default (${inherit.model})` : 'default'}
        onChange={model => {
          const next = selectedInfo(models, model || inherit.model);
          change({ model, effort: compatibleEffort(next, pick.effort) });
        }} />
      {takesEffort
        ? (
          <select id={`${id}-e`} class="inp mono" aria-label="effort" value={pick.effort} onChange={e => change({ effort: (e.target as HTMLSelectElement).value })}>
            <option value="">{inherit.effort ? `default (${inherit.effort})` : 'default'}</option>
            {unique(info?.supportedEfforts ?? data.efforts).map(x => <option value={x}>{x}</option>)}
          </select>
        )
        : <span class="small muted">no effort</span>}
    </>
  );
}

/**
 * Edit a project's setup after it was added: the default agent, model and effort, the same per stage, and the personal
 * overrides. Agent settings are saved either as global settings (sdlc.config.json, to be committed) or only for this user (the registry).
 */
function EditSetup({ name, onSaved }: { name: string; onSaved(): void }) {
  const { toast } = useApp();
  const [data, setData] = useState<SettingsView | null>(null);
  const [scope, setScope] = useState<Scope>('project');
  const [def, setDef] = useState<Pick>({ harness: 'claude', model: '', effort: '' });
  const [stages, setStages] = useState<Record<string, Pick>>({});
  const [base, setBase] = useState('');
  const [parallel, setParallel] = useState('');
  const [silence, setSilence] = useState('');
  const [reviewLimit, setReviewLimit] = useState('');
  const [preliminary, setPreliminary] = useState<'scoped' | 'full'>('scoped');
  const [errors, setErrors] = useState<string[]>([]);
  const [warn, setWarn] = useState('');
  const [busy, setBusy] = useState(false);

  /** The form values of a scope: the file's own for everyone, what applies to this user (file plus personal) for only me. */
  const fill = (d: SettingsView, sc: Scope) => {
    const agent = sc === 'project' ? d.fileAgent : (d.config?.agent || d.fileAgent);
    setDef({ harness: agent.harness || 'claude', model: agent.model || '', effort: agent.effort || '' });
    setStages(Object.fromEntries(d.stages.map(st => [st, { ...NONE, ...(agent.stages?.[st] || {}) }])));
    setPreliminary(d.config?.tests?.preliminary === 'full' ? 'full' : 'scoped');
    setReviewLimit(reviewSettingsDraft(d.config));
  };
  /** Refetches the settings with the harnesses' model lists reloaded; only the models change, so no edit is lost. */
  const refreshModels = () => api.settings(name, { refresh: true }).then(d => { setData(d); });
  const load = (sc: Scope) => api.settings(name).then(d => {
    setData(d);
    fill(d, sc);
    setBase(d.overrides.worktreeBase || '');
    setParallel(d.overrides.maxParallel ? String(d.overrides.maxParallel) : '');
    setSilence(d.overrides.boardSilenceSeconds ? String(d.overrides.boardSilenceSeconds) : '');
  }).catch(e => setErrors([(e as Error).message]));
  useEffect(() => { setData(null); load(scope); }, [name]);

  if (!data) return errors.length ? <ErrorBox error={errors.join('\n')} /> : <p class="small muted">Loading…</p>;

  const switchTo = (sc: Scope) => { setScope(sc); setErrors([]); setWarn(''); fill(data, sc); };
  const personalKeys = Object.keys(data.personalAgent);

  const save = async () => {
    setBusy(true); setErrors([]); setWarn('');
    const s = silence.trim();
    const secs = s ? Number(s) : null;
    if (data.registered && data.boardSilenceEnvSeconds == null && s) {
      if (!(Number.isInteger(secs) && (secs as number) >= 1)) {
        setErrors(['Board quiet time must be a whole number of seconds, at least 1']);
        setBusy(false);
        return;
      }
    }
    try {
      let activeRuns: string[] = [];
      if (scope === 'project') {
        // null removes a key, so a field set back to "default" leaves nothing in sdlc.config.json.
        const stagePatch: Record<string, Record<string, string | null>> = {};
        for (const st of data.stages) {
          const p = stages[st] || NONE;
          stagePatch[st] = { harness: p.harness || null, model: p.model || null, effort: p.effort || null };
        }
        const agent = { harness: def.harness, model: def.model || null, effort: def.effort || null, stages: stagePatch };
        const patch: Record<string, any> = { agent };
        const { error: limitErr, patch: limitPatch } = reviewSettingsPatch(data.config, reviewLimit);
        if (limitErr) throw new Error(limitErr);
        Object.assign(patch, limitPatch);
        if (preliminary !== (data.config?.tests?.preliminary || 'scoped')) {
          patch.tests = { preliminary };
        }
        const r = await api.editSettings(name, patch, data.hash);
        if (!r.ok) { setErrors(r.errors); setBusy(false); return; }
        activeRuns = r.activeRuns;
      } else {
        // Only what differs from the project file is personal; a field equal to the file's is not an override.
        const file = data.fileAgent;
        const diff = (v: string, f?: string) => (v && v !== (f || '') ? v : null);
        const stagePatch: Record<string, Record<string, string | null>> = {};
        for (const st of data.stages) {
          const p = stages[st] || NONE; const f = file.stages?.[st] || {};
          stagePatch[st] = { harness: diff(p.harness, f.harness), model: diff(p.model, f.model), effort: diff(p.effort, f.effort) };
        }
        const agent = { harness: diff(def.harness, file.harness || 'claude'), model: diff(def.model, file.model), effort: diff(def.effort, file.effort), stages: stagePatch };
        const o = await api.editOverrides(name, { agent });
        if (!o.ok) { setErrors(o.errors); setBusy(false); return; }
        activeRuns = data.activeRuns;
      }
      if (data.registered) {
        const patch: Record<string, any> = {
          worktreeBase: base.trim() || null,
          maxParallel: parallel.trim() ? Number(parallel) : null,
        };
        if (data.boardSilenceEnvSeconds == null) patch.boardSilenceSeconds = secs;
        const o = await api.editOverrides(name, patch);
        if (!o.ok) { setErrors(o.errors); setBusy(false); return; }
      }
      if (activeRuns.length) setWarn(`Saved. ${activeRuns.join(', ')} ${activeRuns.length > 1 ? 'are' : 'is'} running or paused and keep${activeRuns.length > 1 ? '' : 's'} the old setup until restarted.`);
      else toast(scope === 'personal' ? 'Personal config saved' : 'Global settings saved. Commit sdlc.config.json to share them');
      await load(scope); onSaved();
    } catch (e) { setErrors([(e as Error).message]); }
    setBusy(false);
  };

  const grid = { display: 'grid', gridTemplateColumns: 'auto repeat(3, minmax(0, 1fr)) minmax(120px, 170px)', gap: '4px 8px', alignItems: 'center' } as const;
  const defFile = data.fileAgent;
  const defModels = data.models[def.harness] || [];
  const inheritedModel = scope === 'personal' && def.harness === (defFile.harness || 'claude') ? defFile.model || '' : '';
  const defInfo = selectedInfo(defModels, def.model || inheritedModel);
  // The file's view of itself: every setting it holds comes from the file. (The personal ones are named in the notice above.)
  const own = (a: { harness?: string; model?: string; effort?: string }): RowSources => Object.fromEntries(FIELD_NAMES.filter(f => a[f]).map(f => [f, 'project'])) as RowSources;
  const shown = scope === 'project'
    ? { top: own(defFile), stages: Object.fromEntries(data.stages.map(st => [st, own(defFile.stages?.[st] || {})])) }
    : { top: data.sources as RowSources, stages: data.sources.stages as Record<string, RowSources> };
  return (
    <form class="col" style={{ gap: '8px' }} onSubmit={e => { e.preventDefault(); save(); }}>
      <span class="lbl">Agent, model and effort</span>
      <div class="row" style={{ gap: '14px', flexWrap: 'wrap' }}>
        <label class="row small" style={{ gap: '6px', cursor: 'pointer' }}>
          <input type="radio" name={`scope-${name}`} checked={scope === 'project'} onChange={() => switchTo('project')} />
          <span>Global settings <span class="mono muted">sdlc.config.json</span></span>
        </label>
        <label class="row small" style={{ gap: '6px', cursor: 'pointer' }}>
          <input type="radio" name={`scope-${name}`} checked={scope === 'personal'} disabled={!data.registered} onChange={() => switchTo('personal')} />
          <span>Only for me <span class="muted">(this machine, overrides the project file)</span></span>
        </label>
      </div>
      {scope === 'project' && (
        <div class="banner">
          Global settings are written to <span class="mono">sdlc.config.json</span> in this project's checkout, and runs started from it use them. Commit that file and merge it into your main branch so teammates and CI get them too: <span class="mono">git add sdlc.config.json &amp;&amp; git commit</span>
        </div>
      )}
      {scope === 'project' && personalKeys.length > 0 && (
        <div class="banner">Your personal settings for this project ({personalKeys.join(', ')}) still win on this machine over what you save here. Switch to "Only for me" to change them.</div>
      )}
      <div style={grid}>
        <span class="small muted" />
        <span class="small muted">agent</span><span class="small muted">model</span><span class="small muted">effort</span><span class="small muted">from</span>
        <label class="mono small" for="def-h">project default</label>
        <select id="def-h" class="inp mono" aria-label="agent" value={def.harness} onChange={e => {
          const h = (e.target as HTMLSelectElement).value;
          const keep = (data.models[h] || []).some(m => m.id === def.model);
          setDef({ harness: h, model: keep ? def.model : '', effort: keep ? def.effort : '' });
        }}>
          {unique(data.harnesses).map(h => <option value={h}>{h}</option>)}
        </select>
        <ModelSelect name="project default" models={defModels} value={def.model} harness={def.harness} onRefresh={refreshModels} problem={data.modelProblems?.[def.harness]}
          defaultLabel={scope === 'personal' && defFile.model && def.harness === (defFile.harness || 'claude') ? `project file (${defFile.model})` : 'per-stage default'}
          onChange={model => setDef({ ...def, model, effort: compatibleEffort(selectedInfo(defModels, model || inheritedModel), def.effort) })} />
        {defInfo?.supportsEffort === false
          ? <span class="small muted">no effort</span>
          : (
            <select id="def-e" class="inp mono" aria-label="effort" value={def.effort} onChange={e => setDef({ ...def, effort: (e.target as HTMLSelectElement).value })}>
              <option value="">{scope === 'personal' && defFile.effort && def.harness === (defFile.harness || 'claude') ? `project file (${defFile.effort})` : 'per-stage default'}</option>
              {unique(defInfo?.supportedEfforts ?? data.efforts).map(x => <option value={x}>{x}</option>)}
            </select>
          )}
        <Origin own={shown.top} files={data.files} />
        {data.stages.map(st => {
          const pick = stages[st] || NONE;
          const harness = pick.harness || def.harness;
          const same = harness === def.harness;
          const dflt = builtInFor(harness, data.stageDefaults[st]);
          return (
            <>
              <label class="mono small" for={`s-${st}-h`}>{st}</label>
              <Pickers id={`s-${st}`} pick={pick} data={data} harness={harness} onRefresh={refreshModels}
                set={p => setStages({ ...stages, [st]: p })}
                inherit={{ agent: def.harness, model: (same && def.model) || dflt.model, effort: (same && def.effort) || dflt.effort }} />
              <Origin own={shown.stages[st] || {}} def={shown.top} same={same} files={data.files} />
            </>
          );
        })}
      </div>
      {scope === 'project' && (
        <div class="col" style={{ gap: '6px', marginTop: '12px', padding: '10px 12px', background: 'var(--bg-subtle, #f6f8fa)', borderRadius: '6px' }}>
          <label class="lbl" for="review-loop-limit">Review loop limit</label>
          <input id="review-loop-limit" class="inp" inputMode="numeric" value={reviewLimit} aria-describedby="review-limit-help"
            onInput={e => setReviewLimit(e.currentTarget.value)} />
          <p id="review-limit-help" class="small muted">Each fix loop sends Review findings back to Red tests and Implement. The default is {DEFAULT_REVIEW_LIMIT}. With 0, open findings stop the run immediately.</p>
          <label class="lbl" for={`prelim-${name}`} style={{ fontWeight: 600 }}>Preliminary / Diagnostic Tests</label>
          <select id={`prelim-${name}`} class="inp" value={preliminary} onChange={e => setPreliminary((e.target as HTMLSelectElement).value as 'scoped' | 'full')}>
            <option value="scoped">Scoped: run task's red tests only (Fast, recommended)</option>
            <option value="full">Full: run entire test suite before implementation</option>
          </select>
          <p class="small muted" style={{ margin: 0 }}>
            Preliminary tests run on resume to generate diagnostic failure logs for the Implement agent. Full test suite always runs after implementation completes.
          </p>
        </div>
      )}
      <p class="small muted mono" style={{ margin: 0, overflowWrap: 'anywhere' }}>
        project = {data.files.project} (committed) · personal = {data.files.personal} (this machine only)
      </p>
      {data.registered && (
        <>
          <label class="lbl" for={`wb-${name}`}>Worktree folder (personal, this machine only)</label>
          <input id={`wb-${name}`} class="inp mono" value={base} placeholder="../{repo}-sdlc" onInput={e => setBase((e.target as HTMLInputElement).value)} />
          <label class="lbl" for={`mp-${name}`}>Runs in parallel (personal)</label>
          <input id={`mp-${name}`} class="inp mono" type="number" min="1" value={parallel} onInput={e => setParallel((e.target as HTMLInputElement).value)} />
          <label class="lbl" for={`bs-${name}`}>Board quiet time in seconds (personal)</label>
          <input
            id={`bs-${name}`}
            class="inp mono"
            type="number"
            min="1"
            step="1"
            placeholder="30"
            value={data.boardSilenceEnvSeconds != null ? String(data.boardSilenceEnvSeconds) : silence}
            disabled={data.boardSilenceEnvSeconds != null}
            onInput={e => setSilence((e.target as HTMLInputElement).value)}
          />
          {data.boardSilenceEnvSeconds != null && (
            <p class="small muted" style={{ margin: 0 }}>
              Set by SDLC_BOARD_SILENCE_MS in server environment (overrides config)
            </p>
          )}
        </>
      )}
      <p class="small muted" style={{ margin: 0 }}>
        Used by runs started after saving. A run's own <span class="mono">--agent</span>, <span class="mono">--model</span> and <span class="mono">--effort</span> win over all of it.
        Out of quota on one agent? Switch it only for you, or for one stage, here.
      </p>
      {warn && <div class="banner">{warn}</div>}
      <ErrorBox error={errors.join('\n')} />
      <div class="row"><button class="btn btn-p" type="submit" disabled={busy}>{busy ? 'Saving…' : scope === 'personal' ? 'Save for me' : 'Save global settings'}</button></div>
    </form>
  );
}

/**
 * The Default editor dialog: which editor "Open in editor" opens, for this user on this machine (every project at
 * once — it is saved in the registry, not in any project's settings). The six choices come from the server, which
 * also says which one is saved; the custom command is checked here and again by the server when it is saved.
 */
function EditorDialog({ onClose, onSaved }: { onClose(): void; onSaved(editor: EditorSettingView): void }) {
  const { toast } = useApp();
  const dialog = useRef<HTMLDivElement>(null);
  const [data, setData] = useState<{ editor: EditorSettingView; editors: EditorChoice[] } | null>(null);
  const [draft, setDraft] = useState<EditorDraft>({ choice: 'vscode', custom: '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api.editor()
      .then(r => { setData(r); setDraft({ choice: r.editor.choice, custom: r.editor.custom || '' }); })
      .catch(e => setError((e as Error).message));
  }, []);
  useEffect(() => { firstFocusable(wrappers(dialog.current))?.el.focus(); }, []);
  const problem = draftProblem(draft);
  const save = async () => {
    if (problem) return; // the inline error is already showing
    setBusy(true); setError('');
    try {
      const r = await api.saveEditor(editorPatch(draft));
      toast('Default editor saved');
      onSaved(r.editor);
      onClose();
    } catch (e) { setError((e as Error).message); }
    setBusy(false);
  };
  return (
    <div
      class="overlay" role="dialog" aria-modal="true" aria-label="Default editor" ref={dialog} tabIndex={-1}
      onClick={e => { if (e.target === e.currentTarget) onClose(); }}
      onKeyDown={e => {
        const items = focusable(wrappers(dialog.current)).map(w => w.el);
        const a = dialogKey(e, items, document.activeElement as HTMLElement | null);
        if (a.kind === 'close') onClose();
        else if (a.kind === 'focus') { e.preventDefault(); a.target.focus(); }
        else if (a.kind === 'prevent') e.preventDefault();
      }}
    >
      <section class="pn dialog dialog-s">
        <div class="ph"><h2>Default editor</h2><button class="btn btn-s" type="button" onClick={onClose}>Close</button></div>
        <div class="pb col" style={{ gap: '10px' }}>
          <span class="small muted">Used by Open in editor on every page.</span>
          {error && <ErrorBox error={error} />}
          {!data && !error && <p class="small muted" style={{ margin: 0 }}>Loading…</p>}
          {data && (
            <form class="col" style={{ gap: '8px' }} onSubmit={e => { e.preventDefault(); save(); }}>
              <fieldset class="col" style={{ gap: '4px', margin: 0, padding: 0, border: 0 }}>
                <legend class="sr">Editor</legend>
                {data.editors.map(o => (
                  <label key={o.id} class={`ed-row ${draft.choice === o.id ? 'ed-on' : ''}`}>
                    <input type="radio" name="editor" value={o.id} checked={draft.choice === o.id} onChange={() => setDraft({ ...draft, choice: o.id })} />
                    <span class="grow">{o.name}</span>
                    {o.cmd && <span class="mono small muted ed-cmd">{o.cmd}</span>}
                  </label>
                ))}
              </fieldset>
              {draft.choice === 'custom' && (
                <label class="col" style={{ gap: '4px' }}>
                  <span class="lbl">Command · {'{path}'} is the project folder</span>
                  <input id="editor-custom" class="inp mono" placeholder="e.g. subl {path}" value={draft.custom}
                    onInput={e => setDraft({ ...draft, custom: (e.target as HTMLInputElement).value })} />
                </label>
              )}
              <ErrorBox error={problem} />
              <div class="row">
                <button class="btn btn-p" type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
                <button class="btn" type="button" onClick={onClose}>Cancel</button>
              </div>
            </form>
          )}
        </div>
      </section>
    </div>
  );
}

export function Projects({ projects, reload }: { projects: Project[]; reload(): void }) {
  const { project, go, toast } = useApp();
  const dialog = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const [path, setPath] = useState('');
  const [name, setName] = useState('');
  const [out, setOut] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [setupFor, setSetupFor] = useState<string | null>(null);
  const [rev, setRev] = useState(0);
  const [edOpen, setEdOpen] = useState(false);
  const [ed, setEd] = useState<EditorSettingView | null>(null);
  const [opening, setOpening] = useState('');
  const [openErr, setOpenErr] = useState<Record<string, string>>({});
  const edOpener = useRef<HTMLElement | null>(null);
  const doctorRefresh = useRef(new Map<string, (checks?: Check[]) => void>());
  const register = (project: string, fn: (checks?: Check[]) => void) => { doctorRefresh.current.set(project, fn); };
  const close = () => setEditing(null);

  useEffect(() => {
    if (editing) firstFocusable(wrappers(dialog.current))?.el.focus();
    else if (opener.current) {
      if (opener.current.isConnected) opener.current.focus();
      opener.current = null;
    }
  }, [editing]);

  // The saved choice names the "Editor" button and the cards' tooltips; a problem fetching it is said, not hidden.
  useEffect(() => {
    api.editor().then(r => setEd(r.editor)).catch(e => toast(`Default editor: ${(e as Error).message}`));
  }, []);

  useEffect(() => {
    if (!edOpen && edOpener.current) {
      if (edOpener.current.isConnected) edOpener.current.focus();
      edOpener.current = null;
    }
  }, [edOpen]);

  /** Opens a project's folder in the default editor: the server runs the command and reports its failure here. */
  const openInEditor = async (p: Project) => {
    setOpening(p.name); setOpenErr(err => ({ ...err, [p.name]: '' }));
    try { await api.openInEditor(p.path, p.name); } catch (e) { setOpenErr(err => ({ ...err, [p.name]: (e as Error).message })); }
    setOpening('');
  };

  const add = async (dir: string, n?: string) => {
    setBusy(true); setError(''); setOut('');
    try {
      const r = await api.addProject(dir, n || undefined);
      setOut([...r.out, ...r.err].join('\n'));
      if (r.ok) { toast(`Registered ${dir}`); reload(); }
    } catch (e) { setError((e as Error).message); }
    setBusy(false);
  };

  return (
    <div class="col">
      <div class="row" style={{ alignItems: 'center', gap: '10px' }}>
        <h1 class="grow">Projects</h1>
        <span class="mono small muted">~/.config/ai-sdlc-helper/projects.json</span>
        <button class="btn btn-s" type="button" aria-haspopup="dialog" aria-expanded={edOpen}
          onClick={e => { edOpener.current = e.currentTarget as HTMLElement; setEdOpen(true); }}>
          <span class="muted">Editor</span> {ed ? editorName(ed.choice) : ''} <span aria-hidden="true">▾</span>
        </button>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))', gap: '14px' }}>
        {projects.map(p => (
          <section class="pn" style={p.name === project ? { borderColor: 'var(--pri)' } : {}}>
            <div class="ph">
              <h2 class="mono">{p.name} {p.name === project && <span class="tag">current</span>} {!p.registered && <span class="tag s-paused">not registered</span>}</h2>
              <div class="row">
                <button class="btn btn-s" type="button" onClick={e => { opener.current = e.currentTarget as HTMLElement; setEditing(p.name); }}>Config</button>
                {p.name !== project && <button class="btn btn-s" type="button" onClick={() => go(`/board?project=${encodeURIComponent(p.name)}`)}>Open</button>}
                {!p.registered && <button class="btn btn-s btn-p" type="button" disabled={busy} onClick={() => add(p.path)}>Register</button>}
                <button class="btn btn-s" type="button" disabled={opening === p.name} title={ed ? `Opens with ${editorName(ed.choice)}` : undefined}
                  onClick={() => openInEditor(p)}>{opening === p.name ? 'Opening…' : 'Open in editor'}</button>
                <CopyButton text={p.path} label="Copy path" />
              </div>
            </div>
            <div class="pb col" style={{ gap: '8px' }}>
              <span class="mono small muted" style={{ overflowWrap: 'anywhere' }}>{p.path}</span>
              {openErr[p.name] && <ErrorBox error={openErr[p.name]} />}
              <Doctor key={`${p.name}-${rev}`} name={p.name} onSetup={setSetupFor} register={fn => register(p.name, fn)} />
            </div>
          </section>
        ))}
        <section class="pn" style={{ borderStyle: 'dashed' }}>
          <div class="ph"><h2>Add a project</h2></div>
          <form class="pb col" style={{ gap: '8px' }} onSubmit={e => { e.preventDefault(); add(path, name); }}>
            <label class="lbl" for="pp">Folder (any path inside a git repository)</label>
            <input id="pp" class="inp mono" value={path} placeholder="/home/me/code/storefront" onInput={e => setPath((e.target as HTMLInputElement).value)} />
            <label class="lbl" for="pnm">Name (optional)</label>
            <input id="pnm" class="inp mono" value={name} onInput={e => setName((e.target as HTMLInputElement).value)} />
            <p class="small muted" style={{ margin: 0 }}>Registers it and writes sdlc.config.json and a backlog index when they are missing, as <span class="mono">add --yes</span> does.</p>
            <div class="row"><button class="btn btn-p" type="submit" disabled={busy || !path.trim()}>{busy ? 'Adding…' : 'Add project'}</button></div>
            <Cli args={['add', path || '<folder>', '--yes', ...(name ? ['--name', name] : [])]} />
            <ErrorBox error={error} />
            {out && <pre class="code mono" style={{ borderRadius: '6px' }}>{out}</pre>}
          </form>
        </section>
      </div>
      {editing && (
        <div
          class="overlay" role="dialog" aria-modal="true" aria-label={`Config: ${editing}`} ref={dialog} tabIndex={-1}
          onClick={e => { if (e.target === e.currentTarget) close(); }}
          onKeyDown={e => {
            const items = focusable(wrappers(dialog.current)).map(w => w.el);
            const a = dialogKey(e, items, document.activeElement as HTMLElement | null);
            if (a.kind === 'close') close();
            else if (a.kind === 'focus') { e.preventDefault(); a.target.focus(); }
            else if (a.kind === 'prevent') e.preventDefault();
          }}
        >
          <section class="pn dialog dialog-wide">
            <div class="ph"><h2 class="mono">Config · {editing}</h2><button class="btn btn-s" type="button" onClick={close}>Close</button></div>
            <div class="pb"><EditSetup name={editing} onSaved={() => { setRev(rev + 1); reload(); }} /></div>
          </section>
        </div>
      )}
      {edOpen && <EditorDialog onClose={() => setEdOpen(false)} onSaved={setEd} />}
      <CodeSearchModal
        project={setupFor || project}
        open={setupFor !== null}
        onClose={() => setSetupFor(null)}
        onConfigured={result => {
          const target = setupFor;
          if (target) doctorRefresh.current.get(target)?.(configuredChecks(result));
        }}
        focusFallback={() => document.querySelector<HTMLElement>('.doctor-rerun')}
      />
    </div>
  );
}
