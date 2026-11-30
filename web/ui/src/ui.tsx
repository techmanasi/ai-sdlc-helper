// Small pieces every screen uses: the CLI strip, state and Future tags, a Markdown preview, and the shared app context.
import { createContext } from 'preact';
import { useContext, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import { cliLine, type ViewState } from './api';
import { parseMarkdown, type Inline } from './markdown';
import { loadDismissed, saveDismissed, visibleNotices, type NoticeItem } from './notices';
import type { Theme } from './theme';

export interface AppContext {
  project: string;
  go(route: string): void;
  toast(text: string): void;
  theme: Theme;
  setTheme(t: Theme): void;
}
export const Ctx = createContext<AppContext>({ project: '', go: () => {}, toast: () => {}, theme: 'system', setTheme: () => {} });
export const useApp = () => useContext(Ctx);

export const GLYPH: Record<ViewState, string> = {
  'not started': '○', running: '●', paused: '⏸', done: '✔', failed: '✘', interrupted: '■', stopped: '✘', refused: '✘', ready: '↺',
};
/** The pull-request mark (git-pull-request), shown for a finished run whose PR is not merged yet. */
export const PrIcon = ({ title = 'Pull request open' }: { title?: string }) => (
  <svg class="pr-icon" viewBox="0 0 16 16" width="1em" height="1em" fill="currentColor" role="img" aria-label={title}>
    <title>{title}</title>
    <path d="M1.5 3.25a2.25 2.25 0 1 1 3 2.122v5.256a2.251 2.251 0 1 1-1.5 0V5.372A2.25 2.25 0 0 1 1.5 3.25Zm5.677-.177L9.573.677A.25.25 0 0 1 10 .854V2.5h1A2.5 2.5 0 0 1 13.5 5v5.628a2.251 2.251 0 1 1-1.5 0V5a1 1 0 0 0-1-1h-1v1.646a.25.25 0 0 1-.427.177L7.177 3.427a.25.25 0 0 1 0-.354ZM3.75 2.5a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Zm0 9.5a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Zm8.25.75a.75.75 0 1 0 1.5 0 .75.75 0 0 0-1.5 0Z" />
  </svg>
);

export const stateClass = (s: ViewState) => `s-${s.replace(' ', '-')}`;

export const Spinner = ({ class: cls = '' }: { class?: string }) => <span class={`spinner ${cls}`.trim()} aria-hidden="true" />;

export function StateTag({ state }: { state: ViewState }) {
  return <span class={`tag ${stateClass(state)}`} style={{ borderColor: 'currentColor' }}>{state === 'running' ? <Spinner /> : GLYPH[state]} {state}</span>;
}

/** A control the engine cannot back yet: the request it waits on, from docs/web-ui.md. */
export const Future = ({ id }: { id: string }) => <span class="tag fut" title={`Not built yet (engine request ${id}, docs/web-ui.md)`}>Soon</span>;

export async function copy(text: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(text); return true; } catch { return false; }
}

/** The command (or commands, run one after the other) that does the same as the screen, with Copy. */
export function Cli({ args, commands, line: given }: { args?: string[]; commands?: string[][]; line?: string }) {
  const [done, setDone] = useState(false);
  const line = given ?? `$ ${(commands || [args || []]).map(cliLine).join(' && ')}`;
  return (
    <div class="cli mono">
      <span style={{ overflowWrap: 'anywhere' }}>{line}</span>
      <button class="btn btn-s" type="button" onClick={async () => { setDone(await copy(line.slice(2))); setTimeout(() => setDone(false), 1500); }}>{done ? 'Copied' : 'Copy'}</button>
    </div>
  );
}

export function CopyButton({ text, label = 'Copy', disabled = false }: { text: string; label?: string; disabled?: boolean }) {
  const [done, setDone] = useState(false);
  return <button class="btn btn-s" type="button" disabled={disabled} onClick={async () => { setDone(await copy(text)); setTimeout(() => setDone(false), 1500); }}>{done ? 'Copied' : label}</button>;
}

export function Panel({ title, extra, children }: { title: ComponentChildren; extra?: ComponentChildren; children: ComponentChildren }) {
  return (
    <section class="pn">
      <div class="ph"><h2>{title}</h2>{extra}</div>
      {children}
    </section>
  );
}

/** The server's notices not dismissed yet, one dismissible line each; a dismissed one stays gone (kept in this browser). */
export function Notices({ project, notices }: { project: string; notices?: NoticeItem[] }) {
  const [dismissed, setDismissed] = useState<string[]>(() => loadDismissed(project));
  const shown = visibleNotices(notices, dismissed);
  if (!shown.length) return null;
  return (
    <div class="col" role="status" style={{ gap: '6px' }}>
      {shown.map(n => (
        <div class={n.level === 'warning' ? 'banner' : 'banner banner-ok'} style={{ flexDirection: 'row', alignItems: 'center', gap: '10px' }}>
          <span class="grow small"><span class="mono">{n.slug}</span>: {n.text.replace(/^WARNING:\s*/, '')}</span>
          <button class="btn btn-xs" type="button" onClick={() => setDismissed(saveDismissed(project, [n.id]))}>Dismiss</button>
        </div>
      ))}
    </div>
  );
}

export const ErrorBox = ({ error }: { error: string }) => (error ? <div class="error" role="alert">{error}</div> : null);

const renderInline = (items: Inline[]): ComponentChildren =>
  items.map(n => {
    switch (n.t) {
      case 'text': return n.text;
      case 'code': return <code>{n.text}</code>;
      case 'strong': return <strong>{renderInline(n.children)}</strong>;
      case 'em': return <em>{renderInline(n.children)}</em>;
      case 'link': return <a href={n.href} target="_blank" rel="noreferrer noopener">{renderInline(n.children)}</a>;
    }
  });

/** A Markdown preview built as elements from parsed data (nothing from the text runs as HTML). */
export function Markdown({ text }: { text: string }) {
  const parsed = useMemo(() => parseMarkdown(text), [text]);
  const blocks = parsed.map((b): ComponentChildren => {
    switch (b.t) {
      case 'heading': { const H = `h${Math.min(b.level, 6)}` as 'h1'; return <H>{renderInline(b.inline)}</H>; }
      case 'para': return <p>{renderInline(b.inline)}</p>;
      case 'code': return <pre class="code mono">{b.text}</pre>;
      case 'list': { const L = b.ordered ? 'ol' : 'ul'; return <L>{b.items.map(i => <li>{renderInline(i)}</li>)}</L>; }
      case 'quote': return <blockquote>{renderInline(b.inline)}</blockquote>;
      case 'table': return (
        <div class="md-table"><table>
          <thead><tr>{b.head.map(c => <th>{renderInline(c)}</th>)}</tr></thead>
          <tbody>{b.rows.map(r => <tr>{r.map(c => <td>{renderInline(c)}</td>)}</tr>)}</tbody>
        </table></div>
      );
      case 'hr': return <hr />;
    }
  });
  return <div class="md">{blocks}</div>;
}

/** A cog for the buttons that open settings. */
export const GearIcon = () => (
  <svg class="gear-icon" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
    <circle cx="12" cy="12" r="3" />
  </svg>
);

/**
 * A button that opens a panel under it; a click outside or Escape closes it. <label> names the button for screen readers
 * (and is its text unless <button> is given); <align> puts the panel under the button's right or left edge.
 */
export function Dropdown({ label, button, class: cls = '', align = 'right', open: openFirst = false, children }: {
  label: string; button?: ComponentChildren; class?: string; align?: 'left' | 'right'; open?: boolean; children: ComponentChildren;
}) {
  const [open, setOpen] = useState(openFirst);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (e: Event) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    const escape = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('keydown', escape);
    return () => { document.removeEventListener('pointerdown', outside, true); document.removeEventListener('keydown', escape); };
  }, [open]);
  return (
    <div class={`dropdown ${cls}`.trim()} ref={box}>
      <button
        type="button" class={`btn btn-s dropdown-btn ${button ? '' : 'dropdown-text'}`} aria-label={button ? label : undefined}
        title={button ? label : undefined} aria-expanded={open ? 'true' : 'false'} aria-haspopup="true" onClick={() => setOpen(!open)}
      >{button || label}</button>
      {/* kept in the page while closed, so its controls keep their state and stay readable */}
      <div class={`dropdown-panel dropdown-${align}`} role="group" aria-label={label} hidden={!open}>{children}</div>
    </div>
  );
}
