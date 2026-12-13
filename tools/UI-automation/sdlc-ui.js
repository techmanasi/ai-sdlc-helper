// sdlc-ui: read and drive the ai-sdlc-helper web UI from inside the page, without reading the whole DOM each time.
//
// Load it into the page (browser console, a Chrome automation `javascript_tool` call, or a bookmarklet), then call
// `sdlcUI.snapshot()` for a short summary of the screen, or the functions below to read one thing or press one button.
// `sdlcUI.help()` lists them. Every selector is in SELECTORS: when the UI's markup changes, change it there
// (test/ui-automation.test.ts fails when a selector no longer appears in web/ui/src).
//
// Plain browser script, no imports, no build: it sets `globalThis.sdlcUI` and returns it.
(function sdlcUiTool(root) {
  'use strict';
  const VERSION = 3;

  /** Every hook into the UI's markup (web/ui/src). Class and id names only; buttons are found by their label. */
  const SELECTORS = {
    confirmDialog: '.confirm-overlay[role="dialog"]',
    confirmTitle: '#confirm-title',
    confirmWarning: '#confirm-warning',
    confirmWorktree: '.confirm-worktree',
    confirmBranch: '.confirm-branch',
    confirmSafe: '.confirm-safe',
    confirmGo: '.confirm-go',
    main: 'main.main',
    project: '#proj',
    version: '.brand .muted',
    counts: '.counts .chip',
    toast: '.toasts .toast',
    navItem: 'nav.nav a.navi',
    error: '.error',
    banner: '.banner',
    // board / completed
    completedTab: '.completed-tab',
    completedSearch: '#completed-search',
    completedBranch: '.completed-branch',
    completedStageBar: '.completed-stage-bar',
    completedStageNote: '.completed-stage-note',
    boardRow: '.blist .brow',
    rowSlug: '.brow-slug',
    rowSub: '.brow-sub',
    rowStrip: '.strip',
    rowSeg: '.bseg',
    rowSegItem: '.bseg-seg',
    rowChip: '.chip',
    rowPr: '.b-pr',
    rowUpdated: '.b-updated',
    rowActions: '.brow-acts',
    rowCheckbox: 'input[type="checkbox"]',
    boardFilter: '#flt',
    segGroup: '.segs',
    seg: '.seg',
    segOn: 'seg-on',
    // settings: run behaviour
    runAllowMerged: '#run-allow-merged',
    runAutoAccept: '#run-auto-accept',
    runRetryLimit: '#run-retry-limit',
    runMaxWait: '#run-max-wait',
    runVarName: 'input[aria-label="Variable name"]',
    runVarValue: 'input[aria-label="Variable value"]',
    runningTag: '.tag',
    drawerOutput: 'pre.code',
    projectReviewLimit: '#review-loop-limit',
    runReviewLimit: '#review-loop-override',
    runSyncRounds: '#review-sync-rounds',
    // run page
    hero: '.hero',
    heroTitle: '.hero h1',
    heroChip: '.hero .chip',
    heroTag: '.hero .tag',
    stopKind: '#stop-kind',
    stopCause: '#stop-cause',
    permissionPanel: '.permission-panel section.pn',
    permissionAsk: '.permission-ask',
    denyPermission: '[data-sdlc="deny-permission"]',
    allowAllAndResume: '[data-sdlc="allow-all-resume"]',
    resumeWithout: '[data-sdlc="resume-without"]',
    waitPanel: '.wait-panel section.pn',
    waitText: '#wait-text',
    waitSince: '#wait-since',
    stopWaiting: '[data-sdlc="stop-waiting"]',
    retryNow: '[data-sdlc="retry-now"]',
    wayOn: '#way-on',
    wayOnButton: '#way-on-button',
    stopCardKind: '#stop-card-kind',
    stopCardMore: '.stop-card-more',
    stopCardNote: '#stop-card-note',
    stopCardConfirm: '#stop-card-confirm',
    discardedStage: '#discarded-stage',
    panel: 'section.pn',
    panelHead: '.ph h2',
    tile: '.rail2 .tile:not(.rail2-fold)',
    foldDone: '.rail2-fold',
    scrollStagesLeft: 'button[aria-label="Scroll stages left"]',
    scrollStagesRight: 'button[aria-label="Scroll stages right"]',
    tileName: '.tile-name',
    tileModel: '.tile-model',
    tileLine: '.tile-line',
    tileCost: '.tile-cost',
    costModes: '.cost-modes',
    runOptions: '#run-options',
    runOptionsSummary: '.run-options-summary',
    runOptionsGear: '.run-options-gear .dropdown-btn',
    runDetails: '.run-details .dropdown-btn',
    runDetailsPanel: '.run-details .dropdown-panel',
    railGear: '.rail2-gear .dropdown-btn',
    statusTrail: '.stepbar-trail > span',
    statusPosition: '.stepbar-row .small',
    stepCiLink: '[data-sdlc="step-ci-link"]',
    stepPrLink: '[data-sdlc="step-pr-link"]',
    stepSync: '[data-sdlc="step-sync"]',
    costModeButton: '.cost-modes .seg',
    tileLock: '.tile-lock',
    tileRound: '.tile-round',
    tileBadge: '.tile-badge',
    tileMarkGroup: '.tile-mark-group',
    agentNote: '#agent-note',
    tileMarks: '.tile-marks',
    tileMarksFolded: '.tile-marks-folded',
    tileMark: '.tile-mark',
    tilePr: '.tile-pr',
    tileEdit: '.tile-edit',
    stagePopover: '.stage-pop[role="dialog"]',
    stagePopoverTitle: '.stage-pop-title',
    stagePopoverClose: '.stage-pop-close',
    modelSearch: '.pick-panel input[placeholder="Search models…"]',
    modelGroup: '.pick-group',
    refreshModels: '.pick-panel .pick-refresh',
    refreshModelsError: '.pick-panel .pick-refresh-error',
    paneBack: '.pane-back',
    paneFollowing: '.pane-following',
    openOutput: '.open-output',
    stageDetail: '#stage-detail',
    paneHeading: '.rail-controls .eyebrow',
    lockBadge: '.lock-badge',
    step: '.steps .step',
    stepLabel: '.step-label',
    stepTime: '.step-time',
    roundEntry: '.round-entry',
    roundSection: '.round-section',
    roundHeading: '.round-heading',
    roundMeta: '.round-meta',
    roundStart: '.round-start',
    roundEndCard: '.round-end-card',
    roundEnd: '.round-end-card .round-end',
    roundMoney: '.round-money',
    roundLost: '.round-lost',
    roundLive: '.round-node-live',
    roundFindings: '.round-findings',
    roundQaToggle: '.round-qa-toggle',
    roundQa: '.round-qa',
    roundErrorToggle: '.round-error-toggle',
    roundError: '.round-error',
    roundAnswered: '.round-answered',
    roundFold: '.round-fold',
    roundChip: '.rchip',
    roundFoldAll: '[data-sdlc="rounds-fold-all"]',
    roundBody: '.round-body',
    // implement attempts
    attemptRow: '.attempt-row',
    numberedAttempt: '[data-attempt-number]',
    attemptPill: '.attempt-steps .step',
    attemptMoney: '.attempt-money',
    attemptHead: '.attempt-head',
    attemptBack: '.attempt-back',
    attemptToggle: '.attempt-toggle',
    attemptError: '.attempt-error',
    attemptErrorText: '.attempt-error-text',
    output: '#run-output',
    usageTable: 'table.usage',
    resumePick: '#resume-pick',
    openPick: '#open-pick',
    modelList: '.pick-list',
    modelId: '.pick-id',
    providerFilter: '.pick-provider',
    handoffFinding: '#handoff-finding',
    resumeNote: '#resume-note',
    totals: '.totals .total',
    rowCost: '.b-cost',
    question: 'textarea[id^="q"]',
    dialog: '[role="dialog"]',
    fileBody: '.file-md, pre.code',
    // new item / edit
    slug: '#slug',
    type: '#type',
    priority: '#prio',
    title: '#title',
    brief: '#brief',
    newItemDefaults: '#use-defaults',
    newItemSummaryRow: '.stage-default-row',
    newItemStageRow: '.stage-pick-row',
    newItemWhen: 'input[name="when"]',
    newItemBranch: '.new-item-branch',
    newItemCommand: '.cli',
    // code search setup
    codeSearchDialog: '[role="dialog"][aria-label="Code Search Setup"]',
    indexerCard: '.indexer-card',
    indexerStatus: '.indexer-status',
    indexerAction: '.indexer-action',
    buildOutput: 'pre.build-output',
    // default editor (Projects page)
    editorDialog: '[role="dialog"][aria-label="Default editor"]',
    editorRow: '.ed-row',
    editorCmd: '.ed-cmd',
    editorCustom: '#editor-custom',
  };

  const $ = (sel, from) => (from || document).querySelector(sel);
  const $$ = (sel, from) => Array.from((from || document).querySelectorAll(sel));
  const text = el => (el ? (el.textContent || '').replace(/\s+/g, ' ').trim() : '');
  const main = () => $(SELECTORS.main) || document.body;
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const visible = el => !!el && el.getClientRects().length > 0;
  /** The state a class like tile-active or guar-ok carries; part names (guar-item, tile-on, ...) are skipped. */
  const PARTS = ['on', 'item', 'after', 'mark', 'text', 'bar', 'fill', 'head'];
  const stateOf = (el, prefix) => {
    const c = Array.from(el.classList).find(x => x.startsWith(prefix) && !PARTS.includes(x.slice(prefix.length)));
    return c ? c.slice(prefix.length) : '';
  };

  /** Waits until <test> (a selector or a function) gives something truthy; returns it. */
  async function waitFor(test, { timeout = 15000, every = 100 } = {}) {
    const check = typeof test === 'string' ? () => $(test) : test;
    const end = Date.now() + timeout;
    for (;;) {
      const v = check();
      if (v) return v;
      if (Date.now() > end) throw new Error(`sdlcUI.waitFor: timed out after ${timeout} ms waiting for ${typeof test === 'string' ? test : 'a condition'}`);
      await sleep(every);
    }
  }

  /** Sets an input, textarea or select so the app (Preact) sees the change. */
  function setValue(el, value) {
    if (!el) throw new Error('sdlcUI.setValue: no element');
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
    el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
    return el.value;
  }

  /** Ticks or unticks a checkbox through a click, so the app's own handler runs. */
  function setChecked(el, on) {
    if (!el) throw new Error('sdlcUI.setChecked: no checkbox');
    if (el.checked !== !!on) el.click();
    return el.checked;
  }

  /** The buttons and button links in <from> (default: the screen), with their labels. */
  function buttons(from) {
    return $$('button, a.btn', from || main()).filter(visible).map(b => ({
      label: text(b), disabled: !!b.disabled, tile: b.matches(SELECTORS.tile), inPanel: !!b.closest(SELECTORS.panel),
    }));
  }

  /** The button whose label is <label> (exact, then starting with it; case ignored), in <from> or the whole page. */
  function findButton(label, from) {
    const want = label.toLowerCase();
    const all = $$('button, a.btn', from || document).filter(visible);
    return all.find(b => text(b).toLowerCase() === want) || all.find(b => text(b).toLowerCase().startsWith(want)) || null;
  }

  /** Clicks the button labelled <label>; throws, naming the buttons there, when it is missing or disabled. */
  function click(label, from) {
    const b = findButton(label, from);
    if (!b) throw new Error(`sdlcUI.click: no button "${label}". Buttons here: ${buttons(from).map(x => x.label).join(' | ')}`);
    if (b.disabled) throw new Error(`sdlcUI.click: "${text(b)}" is disabled`);
    b.click();
    return text(b);
  }

  /** The section.pn panel whose heading starts with <title>. */
  function panel(title) {
    const want = title.toLowerCase();
    return $$(SELECTORS.panel, main()).find(p => text($(SELECTORS.panelHead, p)).toLowerCase().startsWith(want)) || null;
  }
  const panelTitles = () => $$(SELECTORS.panel, main()).map(p => text($(SELECTORS.panelHead, p))).filter(Boolean);

  // ---- frame ----
  const route = () => (location.hash.replace(/^#/, '') || '/board').split('?')[0];
  function go(path) { location.hash = path; return route(); }
  function top() {
    const chips = $$(SELECTORS.counts).map(text);
    const num = re => { const c = chips.find(x => re.test(x)); return c ? Number((c.match(/\d+/) || ['0'])[0]) : null; };
    const proj = $(SELECTORS.project);
    return { project: proj ? proj.value : '', version: text($(SELECTORS.version)), running: num(/running/), needYou: num(/need you/), failed: num(/failed/), title: document.title };
  }
  const toasts = () => $$(SELECTORS.toast).map(text);
  const errors = () => $$(SELECTORS.error, main()).map(text).filter(Boolean);

  // ---- board ----
  function board() {
    const rows = $$(SELECTORS.boardRow).map(row => {
      const box = $(SELECTORS.rowCheckbox, row);
      const subs = $$(SELECTORS.rowSub, row).map(text);
      const strip = $(SELECTORS.rowStrip, row);
      const seg = $(SELECTORS.rowSeg, row);
      const run = !box;
      const updated = $(SELECTORS.rowUpdated, row);
      let stageStates = [];
      let stagesLabel = '';
      if (seg) {
        stageStates = $$(SELECTORS.rowSegItem, seg).map(s => {
          const cls = Array.from(s.classList).find(c => c.startsWith('bseg-') && c !== 'bseg-seg' && c !== 'bseg-dash');
          return cls ? cls.slice(5) : 'not-reached';
        });
        stagesLabel = seg.getAttribute('aria-label') || '';
      } else if (strip) {
        stageStates = $$('i', strip).map(i => stateOf(i, 'st-') || 'pending');
        stagesLabel = strip.getAttribute('aria-label') || '';
      }
      return {
        slug: text($(SELECTORS.rowSlug, row)),
        kind: run ? 'run' : 'item',
        // a run: [branch · model, where it is]; an item: [type · priority · title, note]
        detail: subs[0] || '',
        where: subs[1] || '',
        status: text($(SELECTORS.rowChip, row)),
        stages: stagesLabel,
        stageStates,
        pr: text($(SELECTORS.rowPr, row)),
        updated: updated ? text(updated) : '',
        cost: text($(SELECTORS.rowCost, row)),
        selected: box ? box.checked : row.classList.contains('brow-on'),
        actions: buttons($(SELECTORS.rowActions, row)).map(b => b.label),
      };
    });
    const segs = $$(`${SELECTORS.segGroup}[aria-label="Show"] ${SELECTORS.seg}`).map(b => ({ label: text(b), on: b.classList.contains(SELECTORS.segOn) }));
    return { filter: ($(SELECTORS.boardFilter) || {}).value || '', show: segs, banner: text($(SELECTORS.banner, main())), rows };
  }
  const row = slug => $$(SELECTORS.boardRow).find(r => text($(SELECTORS.rowSlug, r)) === slug) || null;
  /** Shows All, Running, Needs you or Failed. */
  function boardShow(label) { return click(label, $(`${SELECTORS.segGroup}[aria-label="Show"]`)); }
  function boardFilter(value) { return setValue($(SELECTORS.boardFilter), value); }
  /** Ticks (or unticks) a backlog item for "Run selected". */
  function pick(slug, on = true) { return setChecked($(`input[aria-label="Select ${slug}"]`), on); }
  /** Clicks a button (Open, Answer, Sync PR, Edit, ...) on one row of the board. */
  function rowAction(slug, label) {
    const r = row(slug);
    if (!r) throw new Error(`sdlcUI.rowAction: no row ${slug} on the board`);
    return click(label, r);
  }

  // ---- run page ----
  /** model reads the displayed agent and model, including pending picks for idle stages. */
  function stages() {
    return $$(SELECTORS.tile).map(t => ({
      name: text($(SELECTORS.tileName, t)),
      state: stateOf(t, 'tile-'),
      model: text($(SELECTORS.tileModel, t)),
      line: text($(SELECTORS.tileLine, t)),
      cost: text($(SELECTORS.tileCost, t)),
      round: text($(SELECTORS.tileRound, t)),
      badge: text($(SELECTORS.tileBadge, t)),
      pr: text($(SELECTORS.tilePr, t)),
      lock: ($(SELECTORS.tileLock, t) || { getAttribute: () => '' }).getAttribute('aria-label') || '',
      selected: t.getAttribute('aria-selected') === 'true',
      pressed: t.getAttribute('aria-pressed') === 'true',
    }));
  }
  /** The leading done-stage fold, or null when every leading done tile is visible. */
  function doneFold() {
    const b = $(SELECTORS.foldDone);
    return b ? { text: text(b), label: b.getAttribute('aria-label') || '' } : null;
  }
  /** Unfolds the leading done stages; returns their fold label, or null when there was no fold. */
  function unfoldDone() {
    const b = $(SELECTORS.foldDone);
    if (!b) return null;
    const label = b.getAttribute('aria-label') || '';
    b.click();
    return label;
  }
  /** Scrolls to the nearest hidden tile on one side; false when that side has no scroll button. */
  function scrollStages(direction) {
    const sel = direction === 'left' ? SELECTORS.scrollStagesLeft : direction === 'right' ? SELECTORS.scrollStagesRight : '';
    if (!sel) throw new Error('sdlcUI.scrollStages: direction must be "left" or "right"');
    const b = $(sel);
    if (!b) return false;
    b.click();
    return true;
  }
  /** Focuses and scrolls to the Output panel through the follow line's button. */
  function openOutput() {
    const b = $(SELECTORS.openOutput);
    if (!b) throw new Error('sdlcUI.openOutput: no Open output button (the pane is not following the running stage)');
    b.click();
    return document.activeElement === $(SELECTORS.output);
  }
  /** Picks a stage on the rail (the pane under it always shows one) and returns its steps. */
  async function stage(name) {
    const find = () => $$(SELECTORS.tile).find(x => text($(SELECTORS.tileName, x)).toLowerCase() === name.toLowerCase());
    let t = find();
    if (!t && $(SELECTORS.foldDone)) {
      unfoldDone();
      await waitFor(() => !$(SELECTORS.foldDone));
      t = find();
    }
    if (!t) throw new Error(`sdlcUI.stage: no stage ${name}; stages: ${stages().map(s => s.name).join(', ')}`);
    if (t.getAttribute('aria-selected') !== 'true') t.click();
    const d = await waitFor(SELECTORS.stageDetail);
    return {
      name,
      heading: text($(SELECTORS.paneHeading, d)),
      lock: text($(SELECTORS.lockBadge, d)),
      following: !$(SELECTORS.paneBack, d),
      steps: $$(SELECTORS.step, d).map(s => ({ label: text($(SELECTORS.stepLabel, s)), time: text($(SELECTORS.stepTime, s)), state: stateOf(s, 'step-') })),
      text: text(d).slice(0, 600),
    };
  }
  /** Opens the agent popover of a stage tile; folds leading done stages open first when the tile is hidden. */
  async function openStagePopover(stage) {
    if ($(SELECTORS.stagePopover)) await closeStagePopover();
    const want = String(stage).toLowerCase();
    const find = () => $$(SELECTORS.tile).find(x => text($(SELECTORS.tileName, x)).toLowerCase() === want);
    let tile = find();
    if (!tile && $(SELECTORS.foldDone)) {
      unfoldDone();
      await waitFor(() => !$(SELECTORS.foldDone));
      tile = find();
    }
    if (!tile) throw new Error(`sdlcUI.openStagePopover: no stage ${stage}; stages: ${stages().map(s => s.name).join(', ')}`);
    const button = $(SELECTORS.tileEdit, tile.parentElement || tile);
    if (!button) throw new Error(`sdlcUI.openStagePopover: stage ${stage} has no agent edit button (done or no agent)`);
    button.click();
    const dialog = await waitFor(SELECTORS.stagePopover);
    return {
      name: text($(SELECTORS.stagePopoverTitle, dialog)),
      controls: $$('select, button[aria-haspopup="listbox"]', dialog).map(el => el.getAttribute('aria-label') || text(el)).filter(Boolean),
    };
  }
  /** Closes the stage agent popover; true when one was open. Focus goes back to the tile's edit button. */
  async function closeStagePopover() {
    if (!$(SELECTORS.stagePopover)) return false;
    const close = $(SELECTORS.stagePopoverClose);
    if (!close) return false;
    close.click();
    await waitFor(() => !$(SELECTORS.stagePopover), { timeout: 2000 });
    return true;
  }
  /** Filters the open model listbox and returns the visible option labels, in their grouped order. */
  async function searchModels(q) {
    const input = $(SELECTORS.modelSearch);
    if (!input) throw new Error('sdlcUI.searchModels: no open model search; open a model picker first');
    setValue(input, String(q));
    await sleep(0);
    const list = $(SELECTORS.modelList, input.closest('.pick-panel') || document);
    return list ? $$(SELECTORS.modelId, list).filter(visible).map(text) : [];
  }
  /** Presses "Refresh models" in the open model picker, waits for the refetch and returns the visible option labels. */
  async function refreshModels() {
    const button = $(SELECTORS.refreshModels);
    if (!button) throw new Error('sdlcUI.refreshModels: no open model picker with a Refresh models button');
    button.click();
    await waitFor(() => { const b = $(SELECTORS.refreshModels); return !b || !b.disabled; });
    const error = $(SELECTORS.refreshModelsError);
    if (error) throw new Error(`sdlcUI.refreshModels: ${text(error)}`);
    const list = $(SELECTORS.modelList);
    return list ? $$(SELECTORS.modelId, list).filter(visible).map(text) : [];
  }
  /** The accessible label of a stage's recorded round marks, or '' when the tile shows none. */
  async function roundMarks(name) {
    const find = () => $$(SELECTORS.tile).find(x => text($(SELECTORS.tileName, x)).toLowerCase() === name.toLowerCase());
    let t = find();
    if (!t && $(SELECTORS.foldDone)) {
      unfoldDone();
      await waitFor(() => !$(SELECTORS.foldDone));
      t = find();
    }
    if (!t) throw new Error(`sdlcUI.roundMarks: no stage ${name}; stages: ${stages().map(s => s.name).join(', ')}`);
    const marks = $(SELECTORS.tileMarks, t);
    return marks ? marks.getAttribute('aria-label') || '' : '';
  }
  function agentNoteText() { return text($(SELECTORS.agentNote)); }
  /** The rounds in the shown pane: each heading, start and end line, and the answer hand-off before it. */
  function rounds() {
    const d = $(SELECTORS.stageDetail);
    if (!d) return [];
    return $$(SELECTORS.roundEntry, d).map(e => ({
      heading: $(SELECTORS.roundSection, e)?.getAttribute('aria-label') || '',
      meta: text($(SELECTORS.roundMeta, e)),
      start: text($(SELECTORS.roundStart, e)),
      end: text($(SELECTORS.roundEnd, e)),
      running: !!$(SELECTORS.roundLive, e),
      money: text($(SELECTORS.roundMoney, e)),
      lost: text($(SELECTORS.roundLost, e)),
      findings: !!$(SELECTORS.roundFindings, e),
      answered: text($(SELECTORS.roundAnswered, e)),
      folded: $(SELECTORS.roundFold, e)?.getAttribute('aria-expanded') === 'false',
      qaExpanded: $(SELECTORS.roundQaToggle, e)?.getAttribute('aria-expanded') === 'true',
      qaItems: Array.from($(SELECTORS.roundQa, e)?.children || [], li => Array.from(li.children, text)),
      attempts: $$(SELECTORS.attemptRow, e).map(readAttempt),
      error: $(SELECTORS.roundError, e)?.textContent || '',
    }));
  }
  function showFindings(n) {
    const pane = $(SELECTORS.stageDetail);
    const entry = pane && $$(SELECTORS.roundEntry, pane)[n - 1];
    if (!entry) throw new Error(`sdlcUI.showFindings: no round ${n}`);
    const button = $(SELECTORS.roundFindings, entry);
    if (!button) throw new Error(`sdlcUI.showFindings: round ${n} has no findings button`);
    button.click();
  }
  async function toggleRoundError(n) {
    const pane = $(SELECTORS.stageDetail);
    const entry = pane && $$(SELECTORS.roundEntry, pane)[n - 1];
    if (!entry) throw new Error(`sdlcUI.toggleRoundError: no round ${n}`);
    const button = $(SELECTORS.roundErrorToggle, entry);
    if (!button) throw new Error(`sdlcUI.toggleRoundError: round ${n} has no error toggle`);
    button.click();
    await sleep(50);
    return rounds();
  }
  /** Hides round <n>'s steps, attempts and end card (the arrow beside its title), or shows them again. */
  async function toggleRound(n) {
    const pane = $(SELECTORS.stageDetail);
    const entry = pane && $$(SELECTORS.roundEntry, pane)[n - 1];
    if (!entry) throw new Error(`sdlcUI.toggleRound: no round ${n}`);
    const button = $(SELECTORS.roundFold, entry);
    if (!button) throw new Error(`sdlcUI.toggleRound: round ${n} has no fold arrow`);
    button.click();
    await sleep(50);
    return rounds();
  }
  /** Follows the Round <n> chip of the open stage (a hash link: no reload); returns the rounds once it has scrolled. */
  async function goToRound(n) {
    const chip = $$(SELECTORS.roundChip).find(a => text(a) === `Round ${n}`);
    if (!chip) throw new Error(`sdlcUI.goToRound: no Round ${n} chip`);
    chip.click();
    await sleep(400);
    return { hash: location.hash, rounds: rounds() };
  }
  /** Clicks Collapse all / Expand all beside round 1's arrow; returns the rounds. */
  async function foldAllRounds() {
    const button = $(SELECTORS.roundFoldAll);
    if (!button) throw new Error('sdlcUI.foldAllRounds: no Collapse all button (fewer than two rounds?)');
    button.click();
    await sleep(50);
    return rounds();
  }
  /** The accessible label of the Implement tile's attempt marks, or '' when the tile shows none. */
  async function attemptMarks() { return roundMarks('Implement'); }
  function readAttempt(row) {
    return {
      number: Number(row.dataset.attemptNumber),
      text: text(row),
      money: text($(SELECTORS.attemptMoney, row)),
      pills: $$(SELECTORS.attemptPill, row).map(pill => ({
        label: text($(SELECTORS.stepLabel, pill)), state: pill.dataset.attemptState,
      })),
    };
  }
  /** Each Implement attempt and its recorded or planned steps. */
  function attempts() {
    const d = $(SELECTORS.stageDetail);
    return d ? $$(SELECTORS.attemptRow, d).map(readAttempt) : [];
  }
  /** Opens or closes the recorded error of the <n>th attempt (1-based); fails loudly when that row has none. */
  async function toggleError(n) {
    const d = $(SELECTORS.stageDetail);
    const row = d ? $$(SELECTORS.numberedAttempt, d).find(e => e.dataset.attemptNumber === String(n)) : null;
    if (!row) throw new Error(`sdlcUI.toggleError: no attempt ${n}; ${attempts().length} attempt(s) shown`);
    const b = $(SELECTORS.attemptToggle, row);
    if (!b) throw new Error(`sdlcUI.toggleError: attempt ${n} has no recorded error`);
    b.click();
    await sleep(50);
    return attempts();
  }
  /** The last <n> lines of the run's output panel. */
  function output(n = 20) {
    const pre = $(SELECTORS.output);
    return pre ? (pre.textContent || '').split('\n').filter(l => l.trim()).slice(-n) : [];
  }
  /** The refused-action panel, its recorded asks and its actions; null when there is no permission record. */
  function permissions() {
    const p = $(SELECTORS.permissionPanel);
    if (!p) return null;
    return {
      title: text($(SELECTORS.panelHead, p)),
      asks: $$(SELECTORS.permissionAsk, p).map(text),
      actions: buttons($(SELECTORS.pb, p)).map(b => b.label),
    };
  }
  /** Denies one recorded ask (by its index in the panel), or the first when no index is given. */
  function denyPermission(index = 0) {
    const b = $$(SELECTORS.denyPermission)[index];
    if (!b) throw new Error(`sdlcUI.denyPermission: no Deny button ${index}. Buttons here: ${buttons().map(x => x.label).join(' | ')}`);
    if (b.disabled) throw new Error(`sdlcUI.denyPermission: "${text(b)}" is disabled`);
    b.click();
    return text(b);
  }
  function allowAllAndResume() { return click('Allow all and resume', $(SELECTORS.permissionPanel)); }
  function resumeWithout() { return click('Resume without them', $(SELECTORS.permissionPanel)); }
  /** The wait panel's own text (from status.json's wait record), or '' when there is no record. */
  function waitPanelText() { return text($(SELECTORS.waitText, $(SELECTORS.waitPanel))); }
  /** How long the run has waited so far (from status.json's wait.since), or '' when not shown. */
  function waitSinceText() { return text($(SELECTORS.waitSince, $(SELECTORS.waitPanel))); }
  function stopWaiting() { return click('Stop waiting', $(SELECTORS.waitPanel)); }
  /** Ends a usage-limit wait and runs the agent again now (the wait goes on if the limit has not reset). */
  function retryNow() { return click('Retry now', $(SELECTORS.waitPanel)); }
  function questions() {
    return $$(SELECTORS.question, main()).filter(t => /^q\d+$/.test(t.id)).map(t => {
      // <div class="col"><strong>Qn · title</strong><span>body</span><span>Suggested: …</span><div class="row">…textarea</div></div>
      const box = t.closest('.row');
      const q = box && box.parentElement ? box.parentElement : null;
      const parts = q ? Array.from(q.children).filter(c => c !== box).map(text) : [];
      return { n: Number(t.id.slice(1)), title: parts[0] || '', detail: parts.slice(1).join(' · ').slice(0, 500), answer: t.value, accepted: !!(box && box.querySelector('button[aria-pressed="true"]')) };
    });
  }
  /** Types <value> in question n's box (the additional input when its suggestion is accepted). */
  function answer(n, value) { return setValue($(`#q${n}`), value); }
  /** Toggles "Accept suggestion" on question n; returns whether the suggestion is now accepted. */
  function acceptSuggestion(n) {
    const t = $(`#q${n}`);
    const b = t && t.closest('.row') ? t.closest('.row').querySelector('button[aria-pressed]') : null;
    if (!b) throw new Error(`sdlcUI.acceptSuggestion: Q${n} has no suggestion to accept`);
    b.click();
    return b.getAttribute('aria-pressed') !== 'true';
  }
  /** The stop card under the stopped stage's last round: its kind, the cause, the main button, the other buttons, the note. */
  function recovery() {
    const r = $(SELECTORS.wayOn);
    if (!r) return null;
    return {
      kind: text($(SELECTORS.stopCardKind, r)),
      cause: text($(SELECTORS.stopCause, r)).slice(0, 800),
      button: text($(SELECTORS.wayOnButton, r)),
      more: $$(SELECTORS.stopCardMore, r).map(text),
      note: text($(SELECTORS.stopCardNote, r)),
    };
  }
  /** Presses a primary or secondary stop-card button by its label. */
  async function stopCardAction(label) {
    const all = $$(`${SELECTORS.wayOnButton}, ${SELECTORS.stopCardMore}`);
    const b = all.find(e => text(e) === label);
    if (!b) throw new Error(`sdlcUI.stopCardAction: no "${label}" on the stop card; it has: ${all.map(text).join(', ')}`);
    if (b.disabled) throw new Error('sdlcUI.stopCardAction: the button is disabled');
    b.click();
    await sleep(50);
    return label;
  }
  /** Presses the one way on (open the stopped stage first, so its last round is in view). */
  async function wayOn() {
    const b = $(SELECTORS.wayOnButton);
    if (!b) throw new Error('sdlcUI.wayOn: no way on in the stage on view; open the stopped stage first');
    if (b.disabled) throw new Error('sdlcUI.wayOn: the button is disabled');
    const label = text(b);
    b.click();
    await sleep(50);
    return label;
  }
  /** Why the run stopped: the kind's name and the cause the record gives; null while the run has not stopped. */
  function stopKind() {
    const k = $(SELECTORS.stopKind);
    if (!k) return null;
    const glyph = $('.stop-kind-glyph', k);
    return { label: text(k).replace(/^\S+\s*/, ''), glyph: glyph ? text(glyph) : '', cause: text($(SELECTORS.stopCause)) };
  }
  /** The "Environment for this run" rows as { NAME: value }. */
  function env() {
    const p = panel('Environment for this run');
    if (!p) return null;
    const names = $$('input[aria-label="Name"]', p);
    const values = $$('input[aria-label="Value"]', p);
    return Object.fromEntries(names.map((n, i) => [n.value, values[i] ? values[i].value : '']).filter(([k]) => k));
  }
  /** Sets one variable in "Environment for this run" (adds a row when it is not there). */
  async function setEnv(name, value) {
    const p = panel('Environment for this run');
    if (!p) throw new Error('sdlcUI.setEnv: no "Environment for this run" panel on this screen');
    const names = () => $$('input[aria-label="Name"]', p);
    let i = names().findIndex(n => n.value === name);
    if (i < 0) {
      // The quick button (SDLC_BASE, ...) adds a row named <name>; "Add variable" adds an empty one. Both render on the next tick.
      // A quick button with no default value (SDLC_BASE, ...) may add nothing; then "Add variable" is used.
      const before = names().length;
      const added = () => names().length > before;
      const quick = findButton(name, p);
      if (quick) { quick.click(); await waitFor(added, { timeout: 1000 }).catch(() => null); }
      if (!added()) { click('Add variable', p); await waitFor(added, { timeout: 3000 }); }
      i = names().findIndex(n => n.value === name);
      if (i < 0) { i = names().length - 1; setValue(names()[i], name); await sleep(50); }
    }
    setValue($$('input[aria-label="Value"]', p)[i], value);
    await sleep(50);
    return env();
  }
  function projectReviewLimit() { return $(SELECTORS.projectReviewLimit)?.value ?? null; }
  function setProjectReviewLimit(value) { return setValue($(SELECTORS.projectReviewLimit), value); }
  /** The "Run behaviour" panel's current values (the Settings screen). */
  function runBehaviour() {
    const p = panel('Run behaviour');
    if (!p) return null;
    const names = $$(SELECTORS.runVarName, p);
    const values = $$(SELECTORS.runVarValue, p);
    return {
      allowMerged: $(SELECTORS.runAllowMerged, p) ? $(SELECTORS.runAllowMerged, p).checked : null,
      autoAccept: $(SELECTORS.runAutoAccept, p) ? $(SELECTORS.runAutoAccept, p).checked : null,
      retryLimit: $(SELECTORS.runRetryLimit, p) ? $(SELECTORS.runRetryLimit, p).value : null,
      maxWait: $(SELECTORS.runMaxWait, p) ? $(SELECTORS.runMaxWait, p).value : null,
      vars: Object.fromEntries(names.map((n, i) => [n.value, values[i] ? values[i].value : '']).filter(([k]) => k)),
    };
  }
  function setRunReviewLimit(value) {
    const input = $(SELECTORS.runReviewLimit);
    if (!input || input.disabled) throw new Error('Review loop limit override is unavailable');
    for (let d = input.closest('details'); d; d = d.parentElement.closest('details')) d.open = true;
    return setValue(input, value);
  }
  /** Ticks or clears "Sync the branch with GitHub before each fix round" for this run; returns the env table. */
  async function setSyncRounds(on) {
    const input = $(SELECTORS.runSyncRounds);
    if (!input || input.disabled) throw new Error('Sync before each fix round is unavailable');
    for (let d = input.closest('details'); d; d = d.parentElement.closest('details')) d.open = true;
    if (input.checked !== Boolean(on)) input.click();
    await sleep(50);
    return env();
  }
  function modelOptions() {
    return $$(SELECTORS.modelId, $(SELECTORS.modelList) || main()).map(text);
  }
  /** The Run options panel, in the dropdown of the gear beside Edit; read while closed too (it stays in the page). */
  function runOptions() {
    const d = $(SELECTORS.runOptions, main());
    if (!d) return null;
    const auto = $$('label', d).find(l => text(l).startsWith('Auto-accept'));
    const limit = $(SELECTORS.runReviewLimit, d);
    const sync = $(SELECTORS.runSyncRounds, d);
    return { summary: text($(SELECTORS.runOptionsSummary, d)), autoAccept: auto ? $('input', auto).checked : null,
      reviewLoopLimit: limit?.value ?? null, reviewLoopLimitDisabled: limit?.disabled ?? null,
      syncEachRound: sync ? sync.checked : null };
  }
  function autoAccept(on) {
    const d = $(SELECTORS.runOptions, main());
    if (!d) throw new Error('sdlcUI.autoAccept: no "Run options" on this screen');
    const l = $$('label', d).find(x => text(x).startsWith('Auto-accept'));
    return setChecked($('input', l), on);
  }
  function run() {
    const cost = panel('Cost and tokens');
    return {
      slug: text($(SELECTORS.heroTitle)),
      state: text($(SELECTORS.heroChip)),
      tags: $$(SELECTORS.heroTag).map(text),
      message: text($('.error', main())),
      stages: stages(),
      attempts: attempts(),
      foldedDone: doneFold(),
      recovery: recovery(),
      stopKind: stopKind(),
      questions: questions().length,
      cost: cost ? text($('.chip', cost)) : '',
      costMode: costMode(),
      totals: $$(SELECTORS.totals).map(text),
      handoff: handoff(),
      // a run ready after a stage discard: which stage was discarded and how to retry it
      discarded: text($(SELECTORS.discardedStage)),
      panels: panelTitles(),
      // the run's own buttons; the stage tiles are in stages, a panel's buttons are read through panel(<title>)
      buttons: buttons($('.col', main())).filter(b => !b.tile && !b.inPanel).map(b => b.label + (b.disabled ? ' (disabled)' : '')),
      output: output(8),
    };
  }
  /** The resume panel's pipeline finding and instruction box; null while the panel is closed. */
  function handoff() {
    const box = $(SELECTORS.resumeNote);
    if (!box) return null;
    return { finding: text($(SELECTORS.handoffFinding)), note: box.value };
  }
  /** Open "Resume at...", pick a stage by its label, type an instruction, press Go and confirm if asked. */
  async function resumeWithNote(stage, note) {
    if (!$(SELECTORS.resumePick)) click('Resume at', main());
    await waitFor(SELECTORS.resumePick);
    const l = $$('label', $(SELECTORS.resumePick)).find(x => text(x).toLowerCase().startsWith(stage.toLowerCase()));
    if (!l) throw new Error('sdlcUI.resumeWithNote: no stage "' + stage + '"');
    $('input', l).click();
    if (note !== undefined) setValue($(SELECTORS.resumeNote), note);
    click('Go', $(SELECTORS.resumePick));
    await sleep(300);
    const d = $(SELECTORS.dialog);
    if (d) click('Resume', d);
    return handoff();
  }
  /** The "Cost and tokens" table as rows of cells. */
  function costTable() {
    const t = $(SELECTORS.usageTable);
    return t ? $$('tr', t).map(r => $$('th, td', r).map(text)) : [];
  }
  /** The stage rail's Cost / Tokens / Off choice: pass a mode to pick it, leave it out to read the pressed one. */
  function costMode(m) {
    const group = $(SELECTORS.costModes);
    if (!group) return '';
    const modes = $$(SELECTORS.costModeButton, group);
    if (m !== undefined) {
      const want = String(m).toLowerCase();
      const b = modes.find(x => text(x).toLowerCase() === want);
      if (!b) throw new Error(`sdlcUI.costMode: no mode "${m}". Choices: ${modes.map(text).join(', ')}`);
      b.click();
      return want;
    }
    const on = modes.find(b => b.getAttribute('aria-pressed') === 'true');
    return on ? text(on).toLowerCase() : '';
  }
  /** The run's Details dropdown (beside Copy path): the start command, env, branch, moved-from and discarded lines. */
  function runDetails() {
    const p = $(SELECTORS.runDetailsPanel, main());
    return p ? $$(':scope > *', p).map(text).filter(Boolean) : null;
  }
  /** Opens (or closes) one of the run screen's dropdowns: 'options' (the gear beside Edit), 'details', 'stages' (the stage rail's gear). */
  function openMenu(which, open = true) {
    const sel = { options: SELECTORS.runOptionsGear, details: SELECTORS.runDetails, stages: SELECTORS.railGear }[which];
    if (!sel) throw new Error(`sdlcUI.openMenu: no menu "${which}". Choices: options, details, stages`);
    const b = $(sel, main());
    if (!b) throw new Error(`sdlcUI.openMenu: no "${which}" menu on this screen`);
    if ((b.getAttribute('aria-expanded') === 'true') !== open) b.click();
    return open;
  }
  /** The live status line above the stage tiles: its parts (stage, step, agent, model) and "step i of n · time"; null when not running. */
  function statusTrail() {
    const parts = $$(SELECTORS.statusTrail).map(text);
    return parts.length ? { parts, position: text($(SELECTORS.statusPosition)) } : null;
  }
  /** The links in step words (the status line and the step pills): [{ to: 'ci' | 'pr', where, text, href }]. */
  function stepLinks() {
    const read = to => a => ({ to, where: a.closest('.stepbar') ? 'status' : 'pill', text: text(a), href: a.getAttribute('href') || '' });
    return [...$$(SELECTORS.stepCiLink).map(read('ci')), ...$$(SELECTORS.stepPrLink).map(read('pr'))];
  }
  /** Presses Sync inside the CI step's pill; '' when no step shows it. */
  function syncStep() { const b = $(SELECTORS.stepSync); if (!b) return ''; b.click(); return text(b); }
  /** Opens a file from the Documents panel (or any button "Open <file>") and returns its text once shown. */
  async function openDoc(name) {
    click(name, panel('Documents') || main());
    const d = await waitFor(() => $$(SELECTORS.dialog).find(x => x.querySelector(SELECTORS.fileBody)));
    return text(d).slice(0, 4000);
  }
  function closeDialog() { const d = $(SELECTORS.dialog); return d ? click('Close', d) : ''; }

  // ---- new item ----
  /** The "Use project defaults" checkbox: set it with true/false, or leave <on> out to just read it. */
  function newItemDefaults(on) {
    const box = $(SELECTORS.newItemDefaults);
    if (!box) throw new Error('sdlcUI.newItemDefaults: no Use project defaults checkbox');
    if (on !== undefined) setChecked(box, on);
    return box.checked;
  }

  /** Picks a When choice ('now' or 'later') and returns the checked value. */
  function newItemWhen(choice) {
    const radio = $$(SELECTORS.newItemWhen).find(r => r.value === choice);
    if (!radio) throw new Error(`sdlcUI.newItemWhen: no When choice ${choice}`);
    if (!radio.checked) radio.click();
    return $$(SELECTORS.newItemWhen).find(r => r.checked)?.value || '';
  }

  /** The stage rows currently on screen: summaries when using defaults, rows of pickers when not. */
  function newItemStages() {
    const summary = $$(SELECTORS.newItemSummaryRow).map(text);
    const rows = $$(SELECTORS.newItemStageRow).map(row => ({
      stage: row.getAttribute('data-stage'),
      picks: $$('select', row).map(s => ({ label: s.getAttribute('aria-label'), value: s.value })),
    }));
    return summary.length ? { usingDefaults: true, summary } : { usingDefaults: false, rows };
  }

  function newItemBranch() { return text($(SELECTORS.newItemBranch)); }
  function newItemCommandText() { return text($(SELECTORS.newItemCommand)); }

  /** Fills the New item form (open it first with go('/new')). Leaves saving to click('Save and start') / click('Add to board'). */
  async function newItem({ slug, type, priority, title, brief, when, useDefaults }) {
    if (route() !== '/new') { go('/new'); }
    await waitFor(SELECTORS.slug);
    if (slug !== undefined) setValue($(SELECTORS.slug), slug);
    if (type !== undefined) setValue($(SELECTORS.type), type);
    if (priority !== undefined) {
      const sel = $(SELECTORS.priority);
      const opt = Array.from(sel.options).find(o => o.value.startsWith(priority));
      if (!opt) throw new Error(`sdlcUI.newItem: no priority ${priority}; choices: ${Array.from(sel.options).map(o => o.value).join(', ')}`);
      setValue(sel, opt.value);
    }
    if (title !== undefined) setValue($(SELECTORS.title), title);
    if (brief !== undefined) {
      if (!$(SELECTORS.brief)) click('Split');
      setValue(await waitFor(SELECTORS.brief), brief);
    }
    if (useDefaults !== undefined) newItemDefaults(useDefaults);
    if (when !== undefined) newItemWhen(when);
    await sleep(50);
    return {
      slug: $(SELECTORS.slug).value, title: $(SELECTORS.title).value,
      briefChars: ($(SELECTORS.brief) || { value: '' }).value.length,
      branch: newItemBranch(), when: newItemWhen(), command: newItemCommandText(),
      buttons: buttons().filter(b => /^save|add to board/i.test(b.label)),
    };
  }

  function completedTabs() {
    return $$(SELECTORS.completedTab).map(t => {
      const bar = $(SELECTORS.completedStageBar, t);
      return {
        slug: text($('strong', t)), branch: text($(SELECTORS.completedBranch, t)), selected: t.getAttribute('aria-selected') === 'true',
        stages: bar ? bar.getAttribute('aria-label') || '' : '',
        stageStates: bar ? $$('i', bar).map(i => stateOf(i, 'st-')) : [],
        note: text($(SELECTORS.completedStageNote, t)),
      };
    });
  }
  function completedFilter(value) { setValue($(SELECTORS.completedSearch), value); }
  function selectCompleted(slug) {
    const tab = $$(SELECTORS.completedTab).find(t => text($('strong', t)) === slug);
    if (!tab) throw new Error(`No completed task named ${slug}`);
    tab.click();
  }

  /** The open Code Search Setup dialog: title and busy state. */
  function codeSearchDialog() {
    const d = $(SELECTORS.codeSearchDialog);
    return d ? { title: text($('h2', d)), busy: !!$('.cs-busy', d), errors: $$(SELECTORS.error, d).map(text) } : null;
  }

  /** One row per indexer card: name, badges, action labels and any captured build output. */
  function codeSearchIndexers() {
    return $$(SELECTORS.indexerCard).map(card => ({
      name: text($('h3', card)),
      badges: $$('.tag', $(SELECTORS.indexerStatus, card) || card).map(text),
      actions: $$(SELECTORS.indexerAction, card).map(b => ({ label: text(b), disabled: !!b.disabled })),
      output: text($(SELECTORS.buildOutput, card)),
    }));
  }

  /** The preformatted process output of a failed build, if one is showing. */
  function codeSearchOutput() { return text($(SELECTORS.buildOutput)); }

  // ---- default editor ----
  /** The Projects page's editor button label ("Editor <name> ▾"); '' when it is not on this screen. */
  function editorButton() {
    const b = findButton('Editor');
    return b ? text(b) : '';
  }

  /** The open Default editor dialog: the picked choice, the six rows, the custom command and any error; null when closed. */
  function editorDialog() {
    const d = $(SELECTORS.editorDialog);
    if (!d) return null;
    const rows = $$(SELECTORS.editorRow, d).map(r => {
      const input = $('input[type="radio"]', r);
      return { id: input ? input.value : '', name: text($('.grow', r)), cmd: text($(SELECTORS.editorCmd, r)), checked: input ? input.checked : false };
    });
    const field = $(SELECTORS.editorCustom, d);
    return {
      title: text($('h2', d)),
      choice: (rows.find(r => r.checked) || {}).id || '',
      rows,
      custom: field ? field.value : null,
      errors: $$(SELECTORS.error, d).map(text).filter(Boolean),
      buttons: buttons(d).map(b => b.label),
    };
  }

  /**
   * Picks the default editor: opens the dialog when it is closed, clicks the row named by <choice> (its id or label),
   * types <custom> into the command field when given, presses Save and reports the dialog once it settled (null once
   * the save closed it; the dialog state when Save was refused).
   */
  async function setEditor(choice, custom) {
    if (!$(SELECTORS.editorDialog)) click('Editor');
    const d = await waitFor(SELECTORS.editorDialog);
    await waitFor(() => $$(SELECTORS.editorRow, d).length >= 6, { timeout: 5000 }); // the rows render once loaded
    const row = $$(SELECTORS.editorRow, d).find(r => {
      const input = $('input[type="radio"]', r);
      return input && (input.value === choice || text(r).toLowerCase().includes(String(choice).toLowerCase()));
    });
    if (!row) throw new Error(`sdlcUI.setEditor: no editor "${choice}"; choices: ${$$(SELECTORS.editorRow, d).map(r => $('input', r).value).join(', ')}`);
    const input = $('input[type="radio"]', row);
    if (!input.checked) input.click();
    if (custom !== undefined) {
      const field = String(choice).toLowerCase() === 'custom' ? await waitFor(SELECTORS.editorCustom, { timeout: 2000 }) : $(SELECTORS.editorCustom, d);
      if (field) setValue(field, custom);
    }
    await sleep(50);
    click('Save', d);
    await sleep(300);
    return editorDialog();
  }

  function confirmDialog() {
    const dialog = $(SELECTORS.confirmDialog);
    if (!dialog) return null;
    const safe = $(SELECTORS.confirmSafe, dialog), go = $(SELECTORS.confirmGo, dialog);
    return { title: text($(SELECTORS.confirmTitle, dialog)), warning: text($(SELECTORS.confirmWarning, dialog)), worktree: text($(SELECTORS.confirmWorktree, dialog)), branch: text($(SELECTORS.confirmBranch, dialog)), safe: text(safe), confirm: text(go), busy: go?.getAttribute('aria-disabled') === 'true', errors: $$(SELECTORS.error, dialog).map(text) };
  }
  function confirmClick(selector) {
    const dialog = $(SELECTORS.confirmDialog);
    if (!dialog) throw new Error('No confirmation dialog');
    const button = $(selector, dialog);
    if (!button || button.getAttribute('aria-disabled') === 'true') throw new Error('Confirmation is busy');
    button.click();
  }
  function confirmAccept() { confirmClick(SELECTORS.confirmGo); }
  function confirmCancel() { confirmClick(SELECTORS.confirmSafe); }

  /** A short summary of the current screen: start here. */
  function snapshot() {
    const r = route();
    const base = { route: r, top: top(), toasts: toasts(), errors: errors() };
    const confirm = confirmDialog();
    if (confirm) base.confirm = confirm;
    if (r.startsWith('/run/') && base.errors.length && !$(SELECTORS.heroTitle)) return base;
    if (r.startsWith('/run/')) return { ...base, run: run() };
    if (r === '/completed') return { ...base, tasks: completedTabs(), panels: panelTitles() };
    if (r === '/board') {
      const b = board();
      return { ...base, board: { ...b, rows: b.rows.map(x => `${x.kind === 'run' ? '▶' : '·'} ${x.slug} | ${x.status} | ${x.where} | ${x.stages} | ${x.pr}`) } };
    }
    const dialog = codeSearchDialog();
    const editor = editorDialog();
    return {
      ...base, heading: text($('h1', main())), panels: panelTitles(), buttons: buttons().map(b => b.label),
      ...(dialog ? { codeSearch: { dialog, indexers: codeSearchIndexers(), output: codeSearchOutput() } } : {}),
      ...(editor ? { editor } : {}),
    };
  }

  const api = {
    VERSION, SELECTORS,
    // frame
    route, go, top, toasts, errors, snapshot, waitFor, sleep, confirmDialog, confirmAccept, confirmCancel,
    // generic
    click, buttons, findButton, panel, panelTitles, setValue, setChecked, text,
    // board
    board, boardShow, boardFilter, pick, rowAction,
    completedTabs, completedFilter, selectCompleted, handoff, resumeWithNote, projectReviewLimit, setProjectReviewLimit, setRunReviewLimit, setSyncRounds, runBehaviour,
    // run page
    run, stages, stage, openStagePopover, closeStagePopover, searchModels, refreshModels, roundMarks, agentNoteText, rounds, showFindings, toggleRoundError, toggleRound, goToRound, foldAllRounds, attemptMarks, attempts, toggleError, doneFold, unfoldDone, scrollStages, openOutput, output, questions, answer, acceptSuggestion, recovery, wayOn, stopCardAction, stopKind, env, setEnv, modelOptions, runOptions, autoAccept, costTable, costMode, statusTrail, stepLinks, syncStep, runDetails, openMenu, openDoc, closeDialog,
    permissions, denyPermission, allowAllAndResume, resumeWithout, waitPanelText, waitSinceText, stopWaiting, retryNow,
    // new item
    newItem, newItemDefaults, newItemWhen, newItemStages, newItemBranch, newItemCommandText,
    // code search setup
    codeSearchDialog, codeSearchIndexers, codeSearchOutput,
    // default editor
    editorButton, editorDialog, setEditor,
  };
  api.help = () => Object.keys(api).filter(k => typeof api[k] === 'function').join(', ');
  root.sdlcUI = api;
  // Kept in this origin's storage, so after a page reload `eval(localStorage.getItem('sdlc-ui-tool'))` loads it again.
  try { root.localStorage.setItem('sdlc-ui-tool', `(${sdlcUiTool.toString()})(globalThis)`); } catch { /* private window */ }
  return `sdlcUI v${VERSION} loaded: ${api.help()}`;
})(globalThis);
