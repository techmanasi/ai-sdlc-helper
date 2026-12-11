import { useEffect, useRef, useState } from 'preact/hooks';
import { confirmController, confirmText, returnTarget, suppressConfirmShortcut, type ConfirmRequest, type ConfirmState } from './confirmDialog.js';
import { focusable } from './dialog.js';
import { ErrorBox, Spinner } from './ui';

export function useConfirm<R extends ConfirmRequest = ConfirmRequest>() {
  const [state, setState] = useState<ConfirmState<R>>({ request: null, busy: false, error: '' });
  const [ctl] = useState(() => confirmController<R>(setState));
  const origin = useRef<{ opener: HTMLElement; actions: HTMLElement[]; hash: string } | null>(null);
  const ask = (request: R, opener: HTMLElement) => {
    if (ctl.state().busy) return;
    origin.current = { opener, actions: Array.from(document.querySelectorAll<HTMLElement>('main button, main a.btn')), hash: location.hash };
    ctl.open(request);
  };
  return { state, ctl, ask, origin };
}
export function ConfirmDialog<R extends ConfirmRequest>({ state, ctl, origin, onConfirm }: ReturnType<typeof useConfirm<R>> & { onConfirm: (request: R) => unknown }) {
  const root = useRef<HTMLDivElement>(null);
  const open = state.request !== null;
  useEffect(() => {
    if (!open) return;
    const suppress = (e: KeyboardEvent) => { suppressConfirmShortcut(e); };
    window.addEventListener('keydown', suppress, true);
    return () => window.removeEventListener('keydown', suppress, true);
  }, [open]);
  useEffect(() => {
    if (!open) return;
    root.current?.querySelector<HTMLElement>('.confirm-safe')?.focus();
    return () => { const saved = origin.current; setTimeout(() => {
      if (!saved) return;
      const heading = document.querySelector<HTMLElement>('main h1');
      const main = document.querySelector<HTMLElement>('main');
      const target = returnTarget({ navigated: location.hash !== saved.hash, opener: saved.opener, actions: saved.actions, usable: x => x.isConnected && !x.matches(':disabled') && x.getClientRects().length > 0, heading, main });
      if (target === heading || target === main) target?.setAttribute('tabindex', '-1');
      target?.focus();
    }, 0); };
  }, [open]);
  if (!state.request) return null;
  const t = confirmText(state.request);
  return <div class="overlay confirm-overlay" role="dialog" aria-modal="true" aria-labelledby="confirm-title" aria-describedby="confirm-warning" tabIndex={-1} ref={root} onClick={e => ctl.backdrop(e.target === e.currentTarget)} onKeyDown={e => {
    if (suppressConfirmShortcut(e)) return;
    const wrappers = Array.from(root.current?.querySelectorAll<HTMLElement>('button, a[href], input, select, textarea, [tabindex]') || []).map(el => ({ el, disabled: el.matches(':disabled'), visible: el.getClientRects().length > 0, tabIndex: el.tabIndex }));
    const items = focusable(wrappers).map(x => x.el);
    const action = ctl.key(e, items, document.activeElement as HTMLElement | null);
    if (action.kind !== 'none') e.preventDefault();
    if (action.kind === 'focus') action.target.focus();
  }}>
    <section class="pn dialog dialog-s"><div class="ph"><h2 id="confirm-title">{t.title}</h2></div><div class="pb col">
      <p class="small s-failed" id="confirm-warning">{t.warning}</p>
      {t.worktree && <p class="small muted confirm-path confirm-worktree">Worktree <span class="mono">{t.worktree}</span></p>}
      {t.branch && <p class="small muted confirm-path confirm-branch">Branch <span class="mono">{t.branch}</span></p>}
      <ErrorBox error={state.error} /><div class="row" style={{ justifyContent: 'flex-end' }}>
        <button type="button" class="btn confirm-safe" aria-disabled={state.busy} onClick={() => ctl.cancel()}>{t.safeLabel}</button>
        <button type="button" class="btn btn-d confirm-go" aria-disabled={state.busy} aria-busy={state.busy} onClick={() => ctl.confirm(onConfirm)}>{state.busy ? <><Spinner /> {t.busyLabel}</> : t.confirmLabel}</button>
      </div></div></section></div>;
}
