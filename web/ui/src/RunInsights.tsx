// What a run did, drawn: the stage rail with each stage's steps and the test lock on Red tests, the cost per stage,
// and what the run's records show about its worktree and pull request. The wording and the decisions are in insights.ts.
import { memo } from 'preact/compat';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import { stepText } from 'ai-sdlc-helper/steps';
import { StepSync, StepText } from './StepText';
import type { AttemptRound, LockOpen, LockView, RunView, StageRound, StepSpan, Timeline, UsageTotals } from './api';
import { cacheShare, costCell, costModeShown, costNotes, durationText, hasUsage, lockSentence, openSentence, readCostMode, saveCostMode, tileCostText, tileLine, tokensText, usageText, type CostMode, type TileState, totalCells } from './insights';
import { attemptGroups, attemptGroupsLabel, attemptRowDetails, doneFoldLabel, edgeScrollTarget, fixLoopBadge, foldDone, hiddenCounts, mayAutoScroll, paneTone, prBadge, roundLabel, roundMarks, roundMarksLabel, scrollTarget, shownGroups, stepPills, type AttemptGroup, type AttemptMark, type NumberedAttempt } from './stagePane';
import { popoverPosition } from './stageAgent';
import { CopyButton, Dropdown, GearIcon, Panel, Spinner } from './ui';

/** The time now, refreshed every second while `on` (a running stage shows its elapsed time). */
function useNow(on: boolean): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!on) return undefined;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [on]);
  return now;
}

/** A padlock: closed, or with its shackle swung up and out so open and closed differ at a glance (the emoji pair do not). */
export function LockIcon({ open }: { open?: boolean }) {
  return (
    <svg class="lock-svg" width={open ? 17 : 12} height="14" viewBox={open ? '0 0 17 14' : '0 0 12 14'} fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true">
      {/* Open: the shackle hangs off the body's right edge, swung up and out, its free end well clear of the body. */}
      {open ? <path d="M9.5 7.5V4a3 3 0 0 1 6 0v1.5" /> : <path d="M3 7.5V4.5a3 3 0 0 1 6 0v3" />}
      <rect x="1" y="7.5" width="10" height="6" rx="1.5" fill={open ? 'none' : 'currentColor'} />
    </svg>
  );
}

const ICON: Record<TileState, string> = { done: '✓', active: '', paused: '⏸', failed: '✕', pending: '', skipped: '–' };
const MARK_GLYPH: Record<'done' | 'stop' | 'run' | 'idle', string> = { done: '✓', stop: '■', run: '●', idle: '○' };
const ATTEMPT_GLYPH: Record<AttemptMark['tone'], string> = { done: '✓', stop: '✕', run: '●', idle: '○' };

/** A small row of recorded round marks on a tile; the accessible name carries the whole story. */
function RoundMarks({ rounds, label }: { rounds: readonly StageRound[]; label: string }) {
  return (
    <span class="tile-marks" role="img" aria-label={label} title={label}>
      {roundMarks(rounds).map(m => <span class={`tile-mark mark-${m.tone}`} aria-hidden="true">{MARK_GLYPH[m.tone]}</span>)}
    </span>
  );
}

/** Implement attempts and the recorded end of each round share a group. */
function AttemptMarks({ groups, label }: { groups: AttemptGroup[]; label: string }) {
  const mark = (m: AttemptMark) => <span class={`tile-mark mark-${m.tone}`} aria-hidden="true">{ATTEMPT_GLYPH[m.tone]}</span>;
  const { folded, shown } = shownGroups(groups);
  return (
    <span class="tile-marks" role="img" aria-label={label} title={label}>
      {folded > 0 && <span class="tile-mark-group tile-marks-folded" aria-hidden="true">+{folded}</span>}
      {shown.map(group => <span class="tile-mark-group">
        {group.marks.filter(m => m.tone !== 'idle').map(mark)}
        {group.end && <span class={`tile-mark tile-mark-end mark-${group.end}`} aria-hidden="true">{MARK_GLYPH[group.end]}</span>}
        {group.marks.filter(m => m.tone === 'idle').map(mark)}
      </span>)}
    </span>
  );
}

const firstLine = (text: string): string => text.split('\n').map(l => l.trim()).find(Boolean) || '';

/**
 * One row per recorded Implement attempt: what its record says about the agent and exit code, why it went back, and
 * its recorded error behind Show error. No row claims an error the run did not write.
 */
export function AttemptRows({ items, max, onOpenLog, label = 'Implement attempts', perAttempt, state, end, plan = [], mode }: {
  items: readonly NumberedAttempt[]; max?: number; label?: string; perAttempt?: StepSpan[][]; state: TileState;
  end?: string | null; plan?: readonly string[]; mode: CostMode; onOpenLog(path: string): void;
}) {
  const [expanded, setExpanded] = useState<number | null>(null);
  const now = useNow(state === 'active');
  return (
    <ol class="attempt-list" aria-label={label}>
      {items.map((item, index) => {
        const { attempt: a, n } = item;
        const open = expanded === n;
        const last = index === items.length - 1;
        const boundary = last ? end : perAttempt?.[index + 1]?.[0]?.started;
        const { title, duration, pills, tone, money, back } = attemptRowDetails(item, perAttempt?.[index] ?? [], last, state, boundary, now, plan, mode, max);
        const errId = `attempt-error-${n}`;
        const log = a.log;
        return (
          <li class={`attempt-row attempt-${tone}`} key={`${n}-${a.at}`} data-attempt-number={n}>
            <div class="attempt-head">
              <div class="attempt-id">
                <strong title={a.at.slice(11, 16)}>{title}</strong>
                {duration && <span class="small muted" title={a.at.slice(11, 16)}>{duration}</span>}
              </div>
              <div class="attempt-meta">
                {pills.length > 0 && <ol class="steps attempt-steps">
                  {pills.map((pill, i) => <li key={`${i}-${pill.label}`} class={`step step-${pill.state}`} data-attempt-state={pill.state}>
                    <span class="step-dot" aria-hidden="true">{pill.state === 'live' ? <Spinner /> : { ok: '✓', bad: '✗', todo: '○', cut: '⏸' }[pill.state]}</span>
                    <span class="step-label"><StepText id={pill.id} text={pill.label} /></span>
                    <StepSync id={pill.id} state={pill.state} />
                    {pill.time && <span class="step-time mono">· {pill.time}</span>}
                    {mode !== 'off' && pill.tokens != null && <span class="mono">· {pill.tokens === 0 ? '0' : tokensText(pill.tokens)}</span>}
                  </li>)}
                </ol>}
                {back && <span class="attempt-back small">{back}</span>}
              </div>
              {money && <span class="attempt-money small mono">{money}</span>}
              {a.error && (
                <button type="button" class="btn btn-s attempt-toggle" title={tone === 'failed' && !pills.length ? `exit ${a.exitCode}` : undefined} aria-expanded={open} aria-controls={errId}
                  onClick={() => setExpanded(open ? null : n)}>
                  {open ? 'Hide error' : 'Show error'}
                  <svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style={open ? { transform: 'rotate(180deg)' } : undefined}><path d="M4 6l4 4 4-4" /></svg>
                </button>
              )}
            </div>
            {a.error && open && (
              <div class="attempt-error" id={errId}>
                <div class="attempt-error-head">
                  <span class="small s-failed"><strong>{firstLine(a.error)}</strong>{log && <> · <span class="mono">{log}</span></>}</span>
                  <span class="row">
                    <CopyButton text={a.error} />
                    {log && <button type="button" class="btn btn-s" onClick={() => onOpenLog(log)}>Open full log</button>}
                  </span>
                </div>
                <pre class="attempt-error-text mono">{a.error}</pre>
              </div>
            )}
          </li>
        );
      })}
    </ol>
  );
}

export interface RailStage { name: string; key: string; state: TileState; /** "<agent> · <model>" (tileAgentText). */ model: string; files: number; afterPr?: boolean }

/** The tiles inside the scrollable rail (not the pane that a phone inserts between them). */
function railTiles(el: HTMLElement): Array<{ left: number; width: number }> {
  return Array.from(el.children).filter(c => !!(c as HTMLElement).dataset.key).map(c => ({
    left: (c as HTMLElement).offsetLeft,
    width: (c as HTMLElement).offsetWidth,
  }));
}

/** True on a phone-width window; the rail is then a column and a stage's details open under it. */
export function usePhone(): boolean {
  const q = '(max-width: 640px)';
  const [on, setOn] = useState(() => typeof matchMedia === 'function' && matchMedia(q).matches);
  useEffect(() => {
    if (typeof matchMedia !== 'function') return undefined;
    const m = matchMedia(q);
    const f = () => setOn(m.matches);
    m.addEventListener('change', f);
    return () => m.removeEventListener('change', f);
  }, []);
  return on;
}

const COST_MODES: readonly CostMode[] = ['cost', 'tokens', 'off'];
const COST_MODE_LABELS: Record<CostMode, string> = { cost: 'Cost', tokens: 'Tokens', off: 'Off' };

/** The viewer's choice of what the tiles show. Only drawn when a round recorded a dollar cost. */
export function CostModeToggle({ mode, onPick }: { mode: CostMode; onPick(m: CostMode): void }) {
  return (
    <div class="rail2-setting">
      <span class="lbl">Show cost</span>
      <span class="segs cost-modes" role="group" aria-label="Show cost">
        {COST_MODES.map(m => (
          <button
            type="button" class={`seg ${mode === m ? 'seg-on' : ''}`}
            aria-pressed={mode === m ? 'true' : 'false'} onClick={() => onPick(m)}
          >{COST_MODE_LABELS[m]}</button>
        ))}
      </span>
    </div>
  );
}

/**
 * The stages in one row. Each tile shows a progress bar, the state, a Round pill, the model, and one line (the live step
 * and time, the files and time, or "Not started"). The shown tile is joined to the pane under the row like a tab. A row
 * wider than the window folds leading done stages and scrolls sideways, with an arrow at an edge that hides tiles;
 * on a phone it is a column and the pane opens under the tile.
 */
export function StageRail({ status, stages, timeline, step, attempts, attemptMax, reviewRounds, locked, lockOpen, shown, followed, pr, phone, phoneOpen, onSelect, agentStages, stageEditor, renderPane }: {
  /** The live status line (what the run is doing now), drawn above the tiles; nothing while the run is not running. */
  status?: ComponentChildren;
  stages: RailStage[];
  timeline?: Timeline;
  step?: RunView['step'];
  /** Recorded Implement attempts; only the Implement tile draws their marks. */
  attempts?: readonly AttemptRound[];
  /** The iteration limit from the run's status, when it recorded one. */
  attemptMax?: number;
  reviewRounds?: RunView['reviewRounds'];
  /** The test lock is recorded and confirmed (see verifiedLock): only then does Red tests carry the lock mark. */
  locked: boolean;
  /** Tests that were locked are being changed on purpose: Red tests carries an open lock instead. */
  lockOpen?: LockOpen | null;
  shown: string;
  /** The stage the run is at; the rail scrolls it into view when it starts. */
  followed: string;
  pr?: ReturnType<typeof prBadge>;
  phone: boolean;
  phoneOpen: boolean;
  onSelect(key: string): void;
  /** Stage keys the pipeline runs with an agent, from the server's settings. Finalise is not one of them. */
  agentStages?: readonly string[];
  /** The run pane's own agent / model / effort pickers: the popover renders them, so there is one save path. */
  stageEditor?: (stage: RailStage) => ComponentChildren;
  /** Read-only doubt-reviewer line for Resolve conflicts, built from resolved settings. */
  /** The pane for the shown stage. */
  renderPane(mode: CostMode): ComponentChildren;
}) {
  const live = stages.some(s => s.state === 'active');
  const now = useNow(live);
  const costShown = costModeShown(timeline?.usage);
  const [costMode, setCostMode] = useState<CostMode>(() => readCostMode(timeline?.usage));
  // The timeline arrives after the first render: read the saved choice (or the cost default) once dollars appear.
  useEffect(() => { setCostMode(readCostMode(timeline?.usage)); }, [costShown]);
  const tileMode: CostMode = costShown ? costMode : 'tokens';
  const pickCostMode = (m: CostMode) => { saveCostMode(m); setCostMode(m); };
  const span = (name: string) => timeline?.stages.find(s => s.stage === name);
  const track = useRef<HTMLDivElement>(null);
  const lastHand = useRef(0);
  // Measure the un-folded rail once. Keeping that width prevents a fold that fits from immediately unfolding again.
  const fullWidth = useRef(0);
  const [widthFits, setWidthFits] = useState(true);
  const [showDone, setShowDone] = useState(false);
  const [hidden, setHidden] = useState({ left: 0, right: 0 });
  const fold = foldDone(stages, phone || widthFits || showDone, shown);
  const measure = () => {
    const el = track.current;
    if (!el) return;
    if (!fold.folded.length) fullWidth.current = el.scrollWidth;
    // Above the fixed-tile breakpoint the tiles flex to fit, so the saved narrow measurement no longer applies.
    const flexible = typeof matchMedia === 'function' && !matchMedia('(max-width: 1100px)').matches;
    const fits = flexible || (fullWidth.current || el.scrollWidth) <= el.clientWidth + 1;
    setWidthFits(o => (o === fits ? o : fits));
    const h = hiddenCounts(railTiles(el), el.scrollLeft, el.clientWidth);
    setHidden(o => (o.left === h.left && o.right === h.right ? o : h));
  };
  useEffect(() => {
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [stages.length, phone, fold.folded.length, showDone]);
  // The running stage is scrolled into view when it starts or the fold changes, unless the user just scrolled themselves.
  useEffect(() => {
    const el = track.current;
    if (!el || phone || !followed) return;
    const tile = Array.from(el.children).find(c => (c as HTMLElement).dataset.key === followed) as HTMLElement | undefined;
    if (!tile || !mayAutoScroll(lastHand.current, Date.now())) return;
    const to = scrollTarget({ left: tile.offsetLeft, width: tile.offsetWidth }, el.scrollLeft, el.clientWidth);
    if (to !== null) el.scrollTo({ left: to, behavior: 'smooth' });
  }, [followed, phone, fold.folded.length, showDone]);
  const hand = () => { lastHand.current = Date.now(); };
  const nudge = (direction: 'left' | 'right') => {
    hand();
    const el = track.current;
    if (!el) return;
    const to = edgeScrollTarget(railTiles(el), el.scrollLeft, el.clientWidth, direction);
    if (to !== null) el.scrollTo({ left: to, behavior: 'smooth' });
  };
  const unfold = () => {
    hand();
    setShowDone(true);
    requestAnimationFrame(() => track.current?.scrollTo({ left: 0, behavior: 'smooth' }));
  };
  const shownState = stages.find(s => s.key === shown)?.state;
  // The popover holds the run pane's own pickers, not another copy of the save logic: they write the same env rows.
  const [editorKey, setEditorKey] = useState('');
  const [editorPos, setEditorPos] = useState<{ left: number; top: number; width: number } | null>(null);
  const editorButton = useRef<HTMLButtonElement | null>(null);
  const popover = useRef<HTMLDivElement | null>(null);
  const editorStage = stages.find(s => s.key === editorKey);
  const editable = (s: RailStage) => !!stageEditor && s.state !== 'done' && !!agentStages?.includes(s.key);
  const closeEditor = (returnFocus = false) => {
    setEditorKey('');
    setEditorPos(null);
    if (returnFocus) editorButton.current?.focus();
  };
  const toggleEditor = (s: RailStage, button: HTMLButtonElement) => {
    if (editorKey === s.key) { closeEditor(false); return; }
    editorButton.current = button;
    setEditorPos(popoverPosition(button.getBoundingClientRect(), { width: window.innerWidth, height: window.innerHeight }));
    setEditorKey(s.key);
  };
  useEffect(() => {
    if (!editorKey) return undefined;
    const outside = (e: Event) => {
      const target = e.target as Node;
      if (popover.current?.contains(target) || editorButton.current?.contains(target)) return;
      closeEditor(false);
    };
    // A model listbox inside the popover owns Escape while it is open; its own listener closes it first.
    const escape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || popover.current?.querySelector('.pick-panel')) return;
      closeEditor(true);
    };
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('keydown', escape);
    };
  }, [editorKey]);
  return (
    <div class={`rail2-wrap ${phone ? 'rail2-phone' : ''}`}>
      {(status || costShown) && <div class="rail2-head">
        <div class="rail2-status">{status}</div>
        {costShown && <Dropdown label="Stage view settings" button={<GearIcon />} class="rail2-gear">
          <CostModeToggle mode={costMode} onPick={pickCostMode} />
        </Dropdown>}
      </div>}
      <div class="rail2-frame">
        <div class="rail2" role="tablist" aria-label="Stages" ref={track} onScroll={measure} onWheel={hand} onTouchStart={hand} onPointerDown={hand}>
          {fold.folded.length > 0 && (
            <button
              type="button" class="tile tile-done rail2-fold tone-done" data-key="done-fold"
              aria-label={doneFoldLabel(fold.folded)} onClick={unfold}
            >
              <span class="tile-bar" aria-hidden="true"><span class="tile-fill" style={{ width: '100%' }} /></span>
              <span class="tile-head"><span class="tile-icon" aria-hidden="true">✓</span><span class="tile-name">{fold.folded.length} done</span></span>
            </button>
          )}
          {fold.shown.flatMap(s => {
            const sp = span(s.name);
            const fill = s.state === 'active' && step && step.n > 0 ? Math.max(8, Math.round(((step.i - 0.5) / step.n) * 100)) : s.state === 'pending' ? 0 : 100;
            const cost = tileCostText(tileMode, sp?.usage);
            const on = shown === s.key;
            const round = roundLabel(sp?.passes);
            // Only recorded rounds: a stage with one pass and no recorded cause has nothing to mark on the tile.
            const recorded = sp?.rounds ?? [];
            const marks = recorded.length >= 2 || recorded.some(r => r.cause) ? roundMarksLabel(recorded) : '';
            const groups = s.key === 'implement' ? attemptGroups(recorded, attempts ?? [], attemptMax) : [];
            const attemptLabel = attemptGroupsLabel(groups, recorded.length);
            const badge = fixLoopBadge(recorded, reviewRounds);
            const tile = (
              <div class="tile-wrap" data-key={s.key}>
                <button
                  type="button" role="tab" aria-selected={on} aria-pressed={on} aria-controls="stage-detail" data-key={s.key}
                  class={`tile tile-${s.state} tone-${paneTone(s.state)} ${on ? 'tile-on' : ''} ${s.afterPr ? 'tile-after' : ''}`}
                  onClick={() => onSelect(s.key)}
                >
                  <span class="tile-bar" aria-hidden="true"><span class="tile-fill" style={{ width: `${fill}%` }} /></span>
                  <span class="tile-head">
                    <span class="tile-icon" aria-hidden="true">{s.state === 'active' ? <Spinner /> : ICON[s.state]}</span>
                    <span class="tile-name">{s.name}</span>
                    {round && <span class="tile-round">{round}</span>}
                    {badge && <span class="tile-badge">{badge}</span>}
                    {s.name === 'Red tests' && lockOpen && <span class="tile-lock tile-lock-open" role="img" aria-label="Test lock open" title={openSentence(lockOpen)}><LockIcon open /> unlocked</span>}
                    {s.name === 'Red tests' && locked && !lockOpen && <span class="tile-lock" role="img" aria-label="Tests locked" title="The tests are committed and locked: a later stage that changes them is stopped"><LockIcon /> locked</span>}
                    {s.key === 'finalise' && pr && <span class={`tile-pr tile-pr-${pr.tone}`} title={pr.title}>{pr.text}</span>}
                  </span>
                  <span class="tile-model mono" title={s.model}>{s.model}</span>
                  {attemptLabel ? <AttemptMarks groups={groups} label={attemptLabel} /> : marks && <RoundMarks rounds={recorded} label={marks} />}
                  <span class="tile-line">{tileLine(s.state, sp, s.files, s.state === 'active' && step ? stepText(step) : '', now)}</span>
                  {cost && <span class="tile-cost mono">{cost}</span>}
                  <span class="sr">{s.state}</span>
                </button>
                {editable(s) && (
                  <button type="button" class="tile-edit" aria-label={`Edit ${s.name} agent`} aria-haspopup="dialog"
                    aria-expanded={editorKey === s.key} title={`Edit ${s.name} agent`}
                    onClick={e => toggleEditor(s, e.currentTarget)}>✎</button>
                )}
              </div>
            );
            return phone && on && phoneOpen ? [tile, <div class="phone-pane" key={`${s.key}-pane`}>{renderPane(tileMode)}</div>] : [tile];
          })}
        </div>
        {!phone && hidden.left > 0 && <>
          <span class="rail2-fade rail2-fade-l" aria-hidden="true" />
          <button type="button" class="rail2-scroll rail2-scroll-l" onClick={() => nudge('left')} aria-label="Scroll stages left">‹</button>
        </>}
        {!phone && hidden.right > 0 && <>
          <span class="rail2-fade rail2-fade-r" aria-hidden="true" />
          <button type="button" class="rail2-scroll rail2-scroll-r" onClick={() => nudge('right')} aria-label="Scroll stages right">›</button>
        </>}
      </div>
      {!phone && shownState && <div class={`stage-pane tone-${paneTone(shownState)}`}>{renderPane(tileMode)}</div>}
      {editorKey && editorStage && editorPos && (
        <div ref={popover} class="stage-pop" role="dialog" aria-label={`Edit ${editorStage.name} agent`}
          style={{ left: `${editorPos.left}px`, top: `${editorPos.top}px`, width: `${editorPos.width}px` }}>
          <div class="stage-pop-head">
            <strong class="stage-pop-title">{editorStage.name}</strong>
            <button type="button" class="stage-pop-close" aria-label="Close" title="Close" onClick={() => closeEditor(true)}>✕</button>
          </div>
          <div class="stage-pop-body">
            {stageEditor?.(editorStage)}
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * The steps of one round of a stage, oldest first, each with how long it took; the open one spins, one cut off by a
 * stop is red. Steps the stage has yet to run (<plan>) follow as dashed pills with no time.
 */
export function StepList({ round, state, plan = [], updated }: { round?: StageRound; state: TileState; plan?: readonly string[]; updated: string }) {
  const now = useNow(state === 'active');
  const pills = stepPills(round, state, plan, updated, now);
  if (!pills.length) return <p class="small muted" style={{ margin: 0 }}>No steps were recorded for this stage.</p>;
  return (
    <ol class="steps">
      {pills.map(pill => (
        <li class={`step step-${pill.state}`}>
          <span class="step-dot" aria-hidden="true">{pill.state === 'open' ? <Spinner /> : pill.state === 'cut' ? <span class="step-stop" /> : pill.state === 'done' ? '✓' : pill.state === 'bad' ? '✗' : null}</span>
          <span class="step-label"><StepText id={pill.id} text={pill.label} /></span>
          <StepSync id={pill.id} state={pill.state} />
          {pill.time && <span class="step-time mono">{pill.time}</span>}
        </li>
      ))}
    </ol>
  );
}

/** The pane's back bar: shown when the user picked a stage other than the followed one. */
export function BackBar({ text, back, onBack }: { text: string; back: string; onBack(): void }) {
  return (
    <div class="pane-back" role="status">
      <span>{text}</span>
      <button type="button" class="btn btn-s" onClick={onBack}>{back}</button>
    </div>
  );
}

/** Round chips: "Round 1" to "Round N" for a stage that ran more than once, the picked one inverted. */
/** The round chips: each links to its round in the list below (a hash link, so the page does not reload). */
export function RoundChips({ count, picked, href, onPick }: { count: number; picked: number; href(n: number): string; onPick(n: number): void }) {
  if (count < 2) return null;
  return (
    <div class="rchips" role="group" aria-label="Rounds">
      {Array.from({ length: count }, (_, i) => i + 1).map(n => (
        <a class={`rchip ${n === picked ? 'rchip-on' : ''}`} href={href(n)} aria-current={n === picked ? 'true' : undefined} onClick={() => onPick(n)}>Round {n}</a>
      ))}
    </div>
  );
}

/**
 * The test lock, inside the Red tests stage. It is drawn only from a recorded and confirmed lock, or as open while the
 * engine records that locked tests are being changed; without either it says when the lock is set and claims nothing.
 */
export function LockDetail({ lock, open }: { lock: LockView | null; open?: LockOpen | null }) {
  if (open) return <p class="lock-detail" style={{ margin: 0 }}><span class="lock-badge lock-badge-open"><LockIcon open /> OPEN</span><span class="s-paused">{openSentence(open)}</span></p>;
  if (!lock) return <p class="small muted" style={{ margin: 0 }}>No test lock is recorded for this run. It is set when Red tests commits the tests, and removed if a stage at or before Red tests is run again.</p>;
  return (
    <div class="col" style={{ gap: '8px' }}>
      <p class="lock-detail" style={{ margin: 0 }}><span class="lock-badge lock-badge-closed"><LockIcon /> CLOSED</span><span>{lockSentence(lock)}</span></p>
      {(lock.guards.length > 0 || lock.relocks > 0) && (
        <ol class="locklog">
          {lock.guards.map(g => (
            <li>
              <span class="locklog-dot dot-wait" />
              <span><strong>{g.stage}</strong> changed {g.restored.length || 'some'} locked test file{g.restored.length === 1 ? '' : 's'}; the run stopped there
                {g.restored.length > 0 && <span class="mono small muted" style={{ display: 'block' }}>{g.restored.slice(0, 4).join(', ')}{g.restored.length > 4 ? ` +${g.restored.length - 4} more` : ''}</span>}
              </span>
            </li>
          ))}
          {lock.relocks > 0 && <li><span class="locklog-dot dot-run" /><span><strong>Test repair</strong> changed claimed tests {lock.relocks} time{lock.relocks > 1 ? 's' : ''}; the lock was set again each time</span></li>}
        </ol>
      )}
    </div>
  );
}

const UsageRow = ({ name, u, total }: { name: string; u: UsageTotals; total?: boolean }) => (
  <tr class={total ? 'usage-total' : ''}>
    <th scope="row">{name}</th>
    <td>{durationText(u.durationSec) || '—'}</td>
    <td>{u.turns || '—'}</td>
    <td title={`${u.input.toLocaleString()} in · ${u.output.toLocaleString()} out · ${u.cacheRead.toLocaleString()} cache read · ${u.cacheWrite.toLocaleString()} cache write`}>{tokensText(u.tokens || u.input + u.output)}</td>
    <td>{cacheShare(u) === null ? '—' : `${cacheShare(u)}%`}</td>
    <td>{costCell(u)}</td>
  </tr>
);

/** Time, turns, tokens and cost per stage, with the run's totals. A cost with no figure and no known price shows a dash. */
export const UsagePanel = memo(function UsagePanel({ timeline }: { timeline?: Timeline }) {
  if (!timeline || !hasUsage(timeline.usage)) return null;
  const rows = timeline.stages.filter(s => hasUsage(s.usage));
  const max = Math.max(1, ...rows.map(s => s.usage.tokens));
  return (
    <Panel title="Cost and tokens" extra={<span class="chip">{usageText(timeline.usage)}</span>}>
      <div class="pb col" style={{ gap: '10px' }}>
        <dl class="totals" aria-label="Whole run">
          {totalCells(timeline.usage).map(c => <div class="total" title={c.title}><dt>{c.label}</dt><dd>{c.value}</dd></div>)}
        </dl>
        <div class="usage-bars" aria-hidden="true">
          {rows.map(s => <span class="usage-bar" style={{ flexGrow: Math.max(0.04, s.usage.tokens / max) }} title={`${s.stage}: ${tokensText(s.usage.tokens)} tokens`}><span>{s.stage}</span></span>)}
        </div>
        <div class="usage-scroll">
          <table class="usage">
            <thead><tr><th scope="col">Stage</th><th scope="col">Agent time</th><th scope="col">Turns</th><th scope="col">Tokens</th><th scope="col">Cached</th><th scope="col">Cost</th></tr></thead>
            <tbody>
              {rows.map(s => <UsageRow name={s.passes > 1 ? `${s.stage} ×${s.passes}` : s.stage} u={s.usage} />)}
              <UsageRow name="Whole run" u={timeline.usage} total />
            </tbody>
          </table>
        </div>
        {costNotes(timeline.usage).map(n => <p class="small muted" style={{ margin: 0 }}>{n}</p>)}
      </div>
    </Panel>
  );
});

/**
 * The end of run.out. It is its own component so a new line redraws only this panel, and it follows the output down
 * unless the reader has scrolled up.
 */
export const OutputPanel = memo(function OutputPanel({ tail, extra }: { tail: string[]; extra?: ComponentChildren }) {
  const pre = useRef<HTMLPreElement>(null);
  const stick = useRef(true);
  const text = tail.join('\n');
  useEffect(() => { const el = pre.current; if (el && stick.current) el.scrollTop = el.scrollHeight; }, [text]);
  return (
    <Panel title="Output" extra={extra}>
      <pre
        ref={pre} id="run-output" class="code mono out" tabIndex={0} aria-label="Run output"
        onScroll={e => { const el = e.currentTarget as HTMLPreElement; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24; }}
      >{text || 'No output yet.'}</pre>
    </Panel>
  );
}, (a, b) => a.tail === b.tail || a.tail.join('\n') === b.tail.join('\n'));
