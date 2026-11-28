(() => {
  'use strict';

  /* ---------- Constants ---------- */
  // Two option columns (left / right) and an optional neutral column in the middle.
  // Earlier versions used the ids "neg" / "neu" / "pos": they are migrated on load.
  const IDS = ['left', 'neutral', 'right'];
  const LEGACY_IDS = { neg: 'left', neu: 'neutral', pos: 'right' };
  const DEFAULT_NAMES = { left: 'Option A', neutral: 'Neutral', right: 'Option B' };
  const LEGACY_NAMES = { left: 'Negative', neutral: 'Neutral', right: 'Positive' };
  const MAX_NAME = 40;

  const STORE_KEY = 'pour-contre-ia.v1';
  const OLD_KEY = 'pour-contre.v1'; // version without AI: data is picked up on first launch
  const LLM_KEY = 'pour-contre-ia.llm.v1';

  // Free model names change quickly: the field is editable and "List models" queries the API.
  const PROVIDERS = {
    gemini: {
      label: 'Google Gemini (free)', name: 'Gemini', kind: 'gemini',
      base: 'https://generativelanguage.googleapis.com/v1beta', model: 'gemini-3.8-flash',
      keyUrl: 'https://aistudio.google.com/apikey',
    },
    groq: {
      label: 'Groq (free)', name: 'Groq', kind: 'openai',
      base: 'https://api.groq.com/openai/v1', model: 'llama-3.3-70b-versatile',
      keyUrl: 'https://console.groq.com/keys',
    },
    openrouter: {
      label: 'OpenRouter (free models)', name: 'OpenRouter', kind: 'openai',
      base: 'https://openrouter.ai/api/v1', model: 'openrouter/free',
      keyUrl: 'https://openrouter.ai/settings/keys',
    },
    custom: {
      label: 'Other (OpenAI-compatible: OpenAI, Mistral, Ollama…)', name: 'your server', kind: 'openai',
      base: '', model: '', keyUrl: '',
    },
  };

  const $ = (sel) => document.querySelector(sel);
  const uid = () => Math.random().toString(36).slice(2, 9) + Date.now().toString(36).slice(-4);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function h(tag, attrs = {}, ...children) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v === false || v == null) continue;
      if (k === 'class') el.className = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (const c of children.flat()) {
      if (c == null || c === false) continue;
      el.append(c.nodeType ? c : document.createTextNode(c));
    }
    return el;
  }

  /* ---------- Project state ---------- */
  let state = load() || blank();

  function blank() {
    return {
      title: 'My project', description: '', context: '',
      columns: { ...DEFAULT_NAMES, showNeutral: false },
      items: [], analysis: null,
    };
  }

  function load() {
    try {
      const raw = localStorage.getItem(STORE_KEY) || localStorage.getItem(OLD_KEY);
      return raw ? normalise(JSON.parse(raw)) : null;
    } catch (e) { return null; }
  }
  function save() {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(state)); } catch (e) { /* storage unavailable */ }
  }

  const toColId = (v) => (IDS.includes(v) ? v : LEGACY_IDS[v] || null);

  function normalise(d) {
    if (!d || typeof d !== 'object' || !Array.isArray(d.items)) {
      throw new Error('Invalid format: the "items" list is missing.');
    }
    const seen = new Set();
    const items = d.items.map((it, i) => {
      if (!it || typeof it.text !== 'string') throw new Error('Point #' + (i + 1) + ' is invalid.');
      const column = toColId(it.column) || 'neutral';
      let reply = null;
      if (it.reply && typeof it.reply === 'object') {
        const text = typeof it.reply.text === 'string' ? it.reply.text : '';
        const dest = toColId(it.reply.to);
        const to = dest && dest !== column ? dest : null;
        if (text || to) reply = { text, to };
      }
      let id = typeof it.id === 'string' && it.id ? it.id : uid();
      if (seen.has(id)) id = uid();
      seen.add(id);
      return { id, text: it.text, column, reply };
    });

    // Files from earlier versions have no "columns": keep their "Negative / Neutral / Positive" names.
    const rc = d.columns && typeof d.columns === 'object' ? d.columns : null;
    const base = rc ? DEFAULT_NAMES : LEGACY_NAMES;
    const name = (k) => (rc && typeof rc[k] === 'string' && rc[k].trim() ? rc[k].trim().slice(0, MAX_NAME) : base[k]);
    const usesNeutral = items.some((it) => it.column === 'neutral' || (it.reply && it.reply.to === 'neutral'));

    return {
      title: typeof d.title === 'string' ? d.title : 'My project',
      description: typeof d.description === 'string' ? d.description : '',
      context: typeof d.context === 'string' ? d.context : '',
      columns: {
        left: name('left'), neutral: name('neutral'), right: name('right'),
        showNeutral: rc ? !!rc.showNeutral || usesNeutral : true,
      },
      items,
      analysis: sanitizeAnalysis(d.analysis, items),
    };
  }

  const findItem = (id) => state.items.find((it) => it.id === id);
  const destOf = (it) => (it.reply && it.reply.to && it.reply.to !== it.column ? it.reply.to : null);
  const finalCol = (it) => destOf(it) || it.column;

  const colName = (id) => String(state.columns[id] || '').trim() || DEFAULT_NAMES[id];
  const neutralUsed = () => state.items.some((it) => it.column === 'neutral' || (it.reply && it.reply.to === 'neutral'));
  const neutralVisible = () => state.columns.showNeutral || neutralUsed();
  const visibleCols = () => (neutralVisible() ? IDS : ['left', 'right']);

  /* ---------- Board rendering ---------- */
  const board = $('#board');

  function flagged() {
    const m = new Map();
    if (state.analysis) state.analysis.items_to_detail.forEach((p) => m.set(p.id, p.advice));
    return m;
  }

  function headFor(id, counts) {
    return h('div', { class: 'head', 'data-col': id },
      h('input', {
        class: 'label-input', type: 'text', value: colName(id), maxlength: String(MAX_NAME),
        spellcheck: 'false', autocomplete: 'off',
        'aria-label': 'Column name', title: 'Click to rename this column',
        oninput: (e) => { state.columns[id] = e.target.value; save(); renderSummary(); },
        onchange: (e) => {
          state.columns[id] = e.target.value.trim() || DEFAULT_NAMES[id];
          e.target.value = state.columns[id];
          save(); renderSummary();
        },
        onkeydown: (e) => { if (e.key === 'Enter') e.target.blur(); },
      }),
      h('span', { class: 'count' }, String(counts[id])),
      id === 'neutral' && !neutralUsed() && h('button', {
        class: 'hide', type: 'button', 'aria-label': 'Hide the neutral column', title: 'Hide the neutral column',
        onclick: () => { state.columns.showNeutral = false; save(); render(); },
      }, '–'),
      h('button', {
        class: 'add', type: 'button',
        'aria-label': 'Add a point to “' + colName(id) + '”',
        onclick: () => openEditor(null, id),
      }, '+'));
  }

  function render() {
    $('#appTitle').textContent = state.title || 'Pros / Cons';
    document.title = (state.title ? state.title + ' – ' : '') + 'Pros / Cons AI';

    const cols = visibleCols();
    board.style.setProperty('--n', String(cols.length));

    const counts = { left: 0, neutral: 0, right: 0 };
    state.items.forEach((it) => counts[it.column]++);
    const flags = flagged();

    const heads = h('div', { class: 'heads' }, cols.map((id) => headFor(id, counts)));

    const toggle = neutralVisible() ? null : h('button', {
      class: 'neutral-toggle', type: 'button',
      onclick: () => { state.columns.showNeutral = true; save(); render(); },
    }, '+ Neutral column');

    const body = state.items.length
      ? state.items.map((it, i) => rowFor(it, i, flags.has(it.id), cols))
      : [h('div', { class: 'empty' },
          h('p', {}, 'No points yet. Name the two columns after your two options (click their titles), then add points with the + buttons: each point goes under the option it argues for.'),
          h('button', { class: 'btn', type: 'button', onclick: loadSample }, 'Load an example'))];

    board.replaceChildren(...[heads, toggle, ...body].filter(Boolean));
    renderSummary();
  }

  function rowFor(it, index, isFlagged, cols) {
    const row = h('div', { class: 'row', 'data-index': index });
    const cells = cols.map((id) => h('div', { class: 'cell', 'data-col': id }));

    cells[cols.indexOf(it.column)].append(mainCard(it, isFlagged));

    const to = destOf(it);
    if (to) {
      cells[cols.indexOf(to)].append(replyCard(it, to));
      const a = cols.indexOf(it.column), b = cols.indexOf(to);
      const lo = Math.min(a, b), hi = Math.max(a, b);
      const arrow = h('div', { class: 'arrow ' + (b > a ? 'right' : 'left'), 'data-col': to, 'aria-hidden': 'true' });
      arrow.style.left = 'calc(' + lo + ' * (var(--w) + var(--g)) + var(--w))';
      arrow.style.width = 'calc(' + (hi - lo) + ' * (var(--w) + var(--g)) - var(--w))';
      row.append(...cells, arrow);
    } else {
      row.append(...cells);
    }
    return row;
  }

  function cardProps(it, cls, col) {
    return {
      class: 'card ' + cls,
      'data-col': col,
      'data-id': it.id,
      role: 'button',
      tabindex: '0',
      onclick: () => openEditor(it.id),
      onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openEditor(it.id); } },
    };
  }

  function mainCard(it, isFlagged) {
    const card = h('div', cardProps(it, 'main', it.column),
      isFlagged && h('span', { class: 'flag' }, 'Needs detail'),
      h('p', {}, it.text));
    card.draggable = true;
    card.addEventListener('dragstart', (e) => {
      dragId = it.id;
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', it.id);
      requestAnimationFrame(() => card.classList.add('dragging'));
    });
    card.addEventListener('dragend', () => { dragId = null; card.classList.remove('dragging'); clearDrop(); });

    if (it.reply && it.reply.text && !destOf(it)) {
      card.append(h('div', { class: 'card-reply' }, h('span', { class: 'tag' }, 'Reply'), h('p', {}, it.reply.text)));
    }
    return card;
  }

  function replyCard(it, to) {
    const txt = it.reply.text;
    return h('div', cardProps(it, 'reply', to),
      h('span', { class: 'tag' }, 'Reply'),
      h('p', { class: txt ? '' : 'muted' }, txt || '—'));
  }

  function renderSummary() {
    const start = { left: 0, neutral: 0, right: 0 }, end = { left: 0, neutral: 0, right: 0 };
    state.items.forEach((it) => { start[it.column]++; end[finalCol(it)]++; });
    $('#summary').replaceChildren(...visibleCols().map((id) =>
      h('div', { class: 'line', 'data-col': id },
        h('span', { class: 'grow' }, colName(id)),
        h('b', {}, start[id] === end[id] ? String(start[id]) : start[id] + ' → ' + end[id]))));
  }

  /* ---------- Drag and drop (mouse) ---------- */
  let dragId = null;

  function clearDrop() { board.querySelectorAll('.drop').forEach((el) => el.classList.remove('drop')); }
  board.addEventListener('dragover', (e) => {
    if (!dragId) return;
    const t = e.target.closest('.cell, .head');
    if (!t) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    if (!t.classList.contains('drop')) { clearDrop(); t.classList.add('drop'); }
  });
  board.addEventListener('dragleave', (e) => { if (!board.contains(e.relatedTarget)) clearDrop(); });
  board.addEventListener('drop', (e) => {
    const t = e.target.closest('.cell, .head');
    if (!t || !dragId) return;
    e.preventDefault();
    const row = t.closest('.row');
    moveItem(dragId, t.dataset.col, row ? Number(row.dataset.index) : null);
    dragId = null;
    clearDrop();
  });

  function moveItem(id, col, index) {
    const from = state.items.findIndex((it) => it.id === id);
    if (from < 0) return;
    const [it] = state.items.splice(from, 1);
    it.column = col;
    if (it.reply && it.reply.to === col) it.reply.to = null;
    state.items.splice(index == null ? from : index, 0, it);
    save();
    render();
  }

  /* ---------- Point editor ---------- */
  const editor = $('#editor');
  let ed = null; // draft: { id, text, column, replyText, to, index }
  let edProgress = null;

  function openEditor(id, col) {
    const it = id ? findItem(id) : null;
    ed = it
      ? { id, text: it.text, column: it.column, replyText: it.reply ? it.reply.text : '', to: it.reply ? it.reply.to : null, index: state.items.indexOf(it) }
      : { id: null, text: '', column: col || 'left', replyText: '', to: null, index: state.items.length };
    $('#editorTitle').textContent = it ? 'Edit point' : 'New point';
    $('#edText').value = ed.text;
    $('#edReply').value = ed.replyText;
    $('#edDelete').hidden = !it;

    const hint = it ? flagged().get(id) : null;
    const hintBox = $('#edHint');
    hintBox.hidden = !hint;
    hintBox.replaceChildren(...(hint ? [h('b', {}, 'Analysis tip'), hint] : []));

    if (edProgress) { edProgress.cancel(); edProgress = null; }
    $('#edAi').disabled = false;
    $('#edAi').textContent = '✨ AI feedback on this point';
    $('#edAiOut').hidden = true;
    $('#edAiOut').replaceChildren();
    renderEditorControls();
    editor.showModal();
    if (!it) $('#edText').focus();
  }

  function segButtons(container, options, value, onPick) {
    container.replaceChildren(...options.map((o) =>
      h('button', {
        type: 'button',
        role: 'radio',
        title: o.label,
        'aria-checked': String(o.id === value),
        class: o.id === value ? 'active' : '',
        'data-col': o.col || false,
        onclick: () => onPick(o.id),
      }, o.label)));
  }

  function renderEditorControls() {
    segButtons($('#edCol'),
      IDS.map((id) => ({ id, col: id, label: colName(id) })),
      ed.column,
      (id) => {
        syncDraft();
        ed.column = id;
        if (ed.to === id) ed.to = null;
        renderEditorControls();
      });

    segButtons($('#edTo'),
      [{ id: null, label: 'Stays here' }, ...IDS.filter((id) => id !== ed.column).map((id) => ({ id, col: id, label: colName(id) }))],
      ed.to,
      (id) => { syncDraft(); ed.to = id; renderEditorControls(); });

    const max = ed.id ? state.items.length : state.items.length + 1;
    $('#edPos').textContent = (ed.index + 1) + '/' + max;
    $('#edUp').disabled = ed.index <= 0;
    $('#edDown').disabled = ed.index >= max - 1;
  }

  function syncDraft() {
    ed.text = $('#edText').value.trim();
    ed.replyText = $('#edReply').value.trim();
  }

  $('#edUp').addEventListener('click', () => { ed.index--; renderEditorControls(); });
  $('#edDown').addEventListener('click', () => { ed.index++; renderEditorControls(); });
  $('#edClose').addEventListener('click', () => editor.close());
  editor.addEventListener('click', (e) => { if (e.target === editor) editor.close(); });

  $('#edDelete').addEventListener('click', () => {
    if (!ed || !ed.id) return;
    state.items = state.items.filter((it) => it.id !== ed.id);
    if (state.analysis) state.analysis.items_to_detail = state.analysis.items_to_detail.filter((p) => p.id !== ed.id);
    save(); render(); renderAnalysis(); editor.close();
    toast('Point deleted');
  });

  $('#editorForm').addEventListener('submit', (e) => {
    e.preventDefault();
    syncDraft();
    const text = ed.text, replyText = ed.replyText;
    if (!text) { toast('Write the point first.'); $('#edText').focus(); return; }

    const to = ed.to && ed.to !== ed.column ? ed.to : null;
    const item = { id: ed.id || uid(), text, column: ed.column, reply: replyText || to ? { text: replyText, to } : null };
    if (ed.column === 'neutral' || to === 'neutral') state.columns.showNeutral = true;

    if (ed.id) {
      const old = findItem(ed.id);
      // A point that has been reworked no longer needs detail
      if (old && state.analysis && (old.text !== text || ((old.reply && old.reply.text) || '') !== replyText)) {
        state.analysis.items_to_detail = state.analysis.items_to_detail.filter((p) => p.id !== ed.id);
      }
      state.items = state.items.filter((it) => it.id !== ed.id);
    }
    state.items.splice(Math.min(ed.index, state.items.length), 0, item);
    save(); render(); renderAnalysis(); editor.close();
  });

  /* ---------- Side panels ---------- */
  const overlay = $('#overlay'), menuBtn = $('#menuBtn'), aiBtn = $('#aiBtn');
  const panels = { menu: $('#drawer'), ai: $('#aiPanel') };

  const currentPanel = () => Object.keys(panels).find((k) => panels[k].classList.contains('open')) || null;

  function showPanel(name) {
    for (const [k, el] of Object.entries(panels)) {
      const open = k === name;
      if (open && !el.classList.contains('open')) el.scrollTop = 0;
      el.classList.toggle('open', open);
      el.setAttribute('aria-hidden', String(!open));
    }
    overlay.hidden = !name;
    menuBtn.setAttribute('aria-expanded', String(name === 'menu'));
    aiBtn.setAttribute('aria-expanded', String(name === 'ai'));
    if (name === 'menu') syncMenu();
    if (name === 'ai') renderAnalysis();
  }

  menuBtn.addEventListener('click', () => showPanel(currentPanel() === 'menu' ? null : 'menu'));
  aiBtn.addEventListener('click', () => showPanel(currentPanel() === 'ai' ? null : 'ai'));
  $('#drawerClose').addEventListener('click', () => showPanel(null));
  $('#aiPanelClose').addEventListener('click', () => showPanel(null));
  overlay.addEventListener('click', () => showPanel(null));
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && currentPanel() && !editor.open) showPanel(null);
  });

  function syncMenu() {
    $('#titleInput').value = state.title;
    $('#descInput').value = state.description;
    $('#contextInput').value = state.context;
    syncAiForm();
  }

  $('#titleInput').addEventListener('input', (e) => {
    state.title = e.target.value;
    save();
    $('#appTitle').textContent = state.title || 'Pros / Cons';
  });
  $('#descInput').addEventListener('input', (e) => { state.description = e.target.value; save(); });
  $('#contextInput').addEventListener('input', (e) => { state.context = e.target.value; save(); });

  /* ---------- JSON export / import ---------- */
  function slug(s) {
    return (s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
      .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'pros-cons';
  }

  $('#exportBtn').addEventListener('click', () => {
    const data = {
      app: 'pour-contre', version: 4, title: state.title, description: state.description, context: state.context,
      columns: state.columns, exportedAt: new Date().toISOString(), items: state.items, analysis: state.analysis,
    };
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = h('a', { href: url, download: slug(state.title) + '.json' });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast('File exported');
  });

  const fileInput = $('#fileInput');
  $('#importBtn').addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', async () => {
    const file = fileInput.files[0];
    fileInput.value = '';
    if (!file) return;
    try {
      const next = normalise(JSON.parse(await file.text()));
      if (state.items.length && !confirm('Replace the current content with “' + (next.title || file.name) + '”?')) return;
      state = next;
      save(); render(); showPanel(null);
      toast(next.items.length + ' point(s) imported');
    } catch (err) {
      toast('Import failed: ' + err.message);
    }
  });

  /* ---------- Example / clear ---------- */
  function loadSample() {
    if (state.items.length && !confirm('Replace the current content with the example?')) return;
    const mk = (text, column, reply) => ({ id: uid(), text, column, reply: reply || null });
    state = {
      title: 'Leave the US or stay?',
      description: 'We have lived in the US for eight years, with a stable job and a good network. A move to Europe is tempting for family and quality-of-life reasons, but it would mean starting over professionally.',
      context: 'Should we relocate to Europe within two years, or stay in the US? Each point is placed under the option it argues for.',
      columns: { left: 'Leave', neutral: 'Neutral', right: 'Stay', showNeutral: true },
      items: [
        mk('Closer to family', 'left', { text: 'Flights are affordable; long regular visits are possible from the US too.', to: 'neutral' }),
        mk('More vacation days and a better work-life balance', 'left'),
        mk('Lower healthcare risk', 'left', { text: 'Only true if the new employer’s coverage is comparable.', to: 'neutral' }),
        mk('Stable job and salary', 'right', { text: 'Could be negotiated as remote work from Europe.', to: 'left' }),
        mk('Strong professional network in the US', 'right'),
        mk('Language barrier', 'right', { text: 'Language classes can start now: two years is enough.', to: 'left' }),
        mk('Housing market uncertainty on both sides', 'neutral'),
      ],
      analysis: null,
    };
    save(); render(); showPanel(null);
  }
  $('#sampleBtn').addEventListener('click', loadSample);

  $('#clearBtn').addEventListener('click', () => {
    if (!state.items.length) { toast('Nothing to clear'); return; }
    if (!confirm('Clear all points and the analysis? Consider exporting first.')) return;
    state.items = [];
    state.analysis = null;
    save(); render(); showPanel(null);
  });

  /* =====================================================================
     AI assistant
     ===================================================================== */

  /* ---------- Provider settings ---------- */
  let llm = loadLLM();

  function loadLLM() {
    try {
      const r = JSON.parse(localStorage.getItem(LLM_KEY));
      if (r && r.by && PROVIDERS[r.provider]) return r;
    } catch (e) { /* ignore */ }
    return { provider: 'gemini', remember: true, by: {} };
  }
  function saveLLM() {
    try {
      const copy = { provider: llm.provider, remember: llm.remember, by: {} };
      for (const [k, v] of Object.entries(llm.by)) {
        copy.by[k] = { model: v.model || '', base: v.base || '', key: llm.remember ? (v.key || '') : '' };
      }
      localStorage.setItem(LLM_KEY, JSON.stringify(copy));
    } catch (e) { /* ignore */ }
  }
  function currentCfg() {
    const p = PROVIDERS[llm.provider];
    const v = llm.by[llm.provider] || {};
    return {
      provider: llm.provider,
      kind: p.kind,
      name: p.name,
      key: (v.key || '').trim(),
      model: (v.model || p.model).trim(),
      base: ((llm.provider === 'custom' ? v.base : p.base) || '').trim().replace(/\/+$/, ''),
    };
  }
  function aiReady() {
    const c = currentCfg();
    if (!c.model) return false;
    if (c.provider === 'custom') return !!c.base;
    return !!c.key;
  }
  const slot = () => (llm.by[llm.provider] = llm.by[llm.provider] || {});

  function syncAiForm() {
    const sel = $('#aiProvider');
    if (!sel.options.length) {
      sel.replaceChildren(...Object.entries(PROVIDERS).map(([id, p]) => h('option', { value: id }, p.label)));
    }
    sel.value = llm.provider;
    const p = PROVIDERS[llm.provider], v = llm.by[llm.provider] || {};
    $('#aiKey').value = v.key || '';
    $('#aiModel').value = v.model || p.model;
    $('#aiBase').value = v.base || '';
    $('#aiBaseField').hidden = llm.provider !== 'custom';
    $('#aiRemember').checked = llm.remember;
    $('#aiModels').replaceChildren();
    $('#aiKeyHint').replaceChildren(...(p.keyUrl
      ? ['Free key: ', h('a', { href: p.keyUrl, target: '_blank', rel: 'noopener noreferrer' }, p.keyUrl.replace('https://', ''))]
      : ['The key is optional for a local server (e.g. Ollama). The server must allow calls from a browser (CORS).']));
  }

  $('#aiProvider').addEventListener('change', (e) => { llm.provider = e.target.value; saveLLM(); syncAiForm(); });
  $('#aiKey').addEventListener('input', (e) => { slot().key = e.target.value; saveLLM(); });
  $('#aiModel').addEventListener('input', (e) => { slot().model = e.target.value; saveLLM(); });
  $('#aiBase').addEventListener('input', (e) => { slot().base = e.target.value; saveLLM(); });
  $('#aiRemember').addEventListener('change', (e) => { llm.remember = e.target.checked; saveLLM(); });

  /* ---------- Progress of an AI call ---------- */
  // Stages: 0 prepare, 1 send, 2 wait for the model, 3 receive, 4 check the result
  const WAIT_STAGE = 2;

  function createProgress(finalLabel) {
    const c = currentCfg();
    const labels = [
      'Preparing the request',
      'Sending it to ' + c.name,
      'Waiting for ' + c.model + ' to answer',
      'Receiving the response',
      finalLabel,
    ];
    const fill = h('div', { class: 'fill' });
    const items = labels.map((label) => h('li', { class: 'todo' }, h('span', { class: 'dot' }), label));
    const elapsed = h('span', { class: 'elapsed' }, '0 s');
    const el = h('div', { class: 'progress', role: 'status', 'aria-live': 'polite' },
      h('div', { class: 'bar' }, fill), h('ol', { class: 'steps' }, items), elapsed);

    const t0 = Date.now();
    let active = 0, stageStart = t0, phase = 'running';

    function paint() {
      items.forEach((li, i) => {
        if (phase === 'done') li.className = 'done';
        else if (i < active) li.className = 'done';
        else if (i === active) li.className = phase === 'failed' ? 'failed' : 'active';
        else li.className = 'todo';
      });
      let pct;
      if (phase === 'done') pct = 100;
      else {
        // While waiting for the model the bar creeps forward so that it never looks frozen.
        const frac = active === WAIT_STAGE ? 1 - Math.exp(-((Date.now() - stageStart) / 1000) / 20) : 0.4;
        pct = Math.min(96, ((active + frac) / labels.length) * 100);
      }
      fill.style.width = pct + '%';
      elapsed.textContent = Math.floor((Date.now() - t0) / 1000) + ' s';
    }

    const timer = setInterval(paint, 250);
    el.classList.add('running');
    paint();

    return {
      el,
      set(i) { if (phase === 'running' && i > active) { active = i; stageStart = Date.now(); paint(); } },
      done() { phase = 'done'; clearInterval(timer); el.classList.remove('running'); paint(); },
      fail() { phase = 'failed'; clearInterval(timer); el.classList.add('failed'); paint(); },
      cancel() { clearInterval(timer); },
    };
  }

  /* ---------- API calls ---------- */
  function apiError(status, data, raw) {
    let msg = '';
    if (data && data.error) msg = typeof data.error === 'string' ? data.error : (data.error.message || '');
    if (!msg && raw) msg = String(raw).replace(/\s+/g, ' ').slice(0, 160);
    msg = msg.slice(0, 220);
    let lead;
    if (status === 401 || status === 403) lead = 'Key rejected or missing permissions';
    else if (status === 404) lead = 'Model or URL not found (try “List models”)';
    else if (status === 429) lead = 'Free quota reached or too many requests, try again in a moment';
    else if (status === 400) lead = 'Request rejected by the provider';
    else lead = 'Provider error';
    return new Error(lead + ' (HTTP ' + status + ')' + (msg ? ': ' + msg : ''));
  }

  async function http(url, options, timeoutMs, onStage) {
    // No AbortSignal: some previews relay fetch through postMessage and cannot transmit it.
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('Timed out: the model did not answer in time.')), timeoutMs || 75000);
    });
    const request = (async () => {
      const pending = fetch(url, options);
      if (onStage) onStage(2);
      const res = await pending;
      if (onStage) onStage(3);
      const raw = await res.text();
      let data = null;
      try { data = JSON.parse(raw); } catch (e) { /* not JSON */ }
      if (!res.ok) throw apiError(res.status, data, raw);
      return data;
    })();
    request.catch(() => {}); // avoids an unhandled rejection if the timeout wins
    try {
      return await Promise.race([request, timeout]);
    } catch (e) {
      if (e instanceof TypeError) {
        throw new Error('Could not reach the API (network issue, ad blocker, a service that refuses browser calls, or a sandboxed preview that blocks external requests: try opening the file directly in your browser).');
      }
      throw e;
    } finally {
      clearTimeout(timer);
    }
  }

  async function callLLM({ system, user, onStage }) {
    const c = currentCfg();
    if (!aiReady()) throw new Error('Assistant not configured: set the provider, key and model in the menu.');
    if (onStage) onStage(1);
    await sleep(250);
    if (c.kind === 'gemini') {
      const url = c.base + '/models/' + encodeURIComponent(c.model) + ':generateContent?key=' + encodeURIComponent(c.key);
      const data = await http(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: system }] },
          contents: [{ role: 'user', parts: [{ text: user }] }],
          generationConfig: { temperature: 0.4, responseMimeType: 'application/json' },
        }),
      }, 75000, onStage);
      const parts = (data && data.candidates && data.candidates[0] && data.candidates[0].content && data.candidates[0].content.parts) || [];
      const text = parts.filter((p) => !p.thought && typeof p.text === 'string').map((p) => p.text).join('');
      if (!text) {
        const block = data && data.promptFeedback && data.promptFeedback.blockReason;
        throw new Error(block ? 'Response blocked by the provider (' + block + ').' : 'Empty response from the model.');
      }
      return text;
    }
    const headers = { 'Content-Type': 'application/json' };
    if (c.key) headers.Authorization = 'Bearer ' + c.key;
    const data = await http(c.base + '/chat/completions', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: c.model,
        temperature: 0.4,
        messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
      }),
    }, 75000, onStage);
    let text = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
    if (Array.isArray(text)) text = text.map((p) => (p && p.text) || '').join('');
    if (typeof text !== 'string' || !text.trim()) throw new Error('Empty response from the model.');
    return text;
  }

  function parseJSON(text) {
    let s = String(text).replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
    s = s.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
    const a = s.indexOf('{'), b = s.lastIndexOf('}');
    if (a < 0 || b <= a) throw new Error('The model did not return usable JSON. Try again, or pick another model.');
    try { return JSON.parse(s.slice(a, b + 1)); } catch (e) {
      throw new Error('The model returned invalid JSON. Try again, or pick another model.');
    }
  }

  $('#aiList').addEventListener('click', async () => {
    const c = currentCfg();
    const btn = $('#aiList');
    if (c.provider !== 'custom' && !c.key) { toast('Enter the API key first.'); return; }
    if (c.provider === 'custom' && !c.base) { toast('Enter the API URL first.'); return; }
    btn.disabled = true;
    try {
      let ids;
      if (c.kind === 'gemini') {
        const data = await http(c.base + '/models?pageSize=200&key=' + encodeURIComponent(c.key), { method: 'GET' }, 30000);
        ids = (data.models || [])
          .filter((m) => (m.supportedGenerationMethods || []).includes('generateContent'))
          .map((m) => String(m.name).replace(/^models\//, ''));
      } else {
        const data = await http(c.base + '/models', { method: 'GET', headers: c.key ? { Authorization: 'Bearer ' + c.key } : {} }, 30000);
        ids = (data.data || []).map((m) => m.id);
        if (c.provider === 'openrouter') ids = ids.filter((id) => id === 'openrouter/free' || id.endsWith(':free'));
      }
      ids = ids.filter(Boolean).sort();
      $('#aiModels').replaceChildren(...ids.map((id) => h('option', { value: id })));
      toast(ids.length + ' model(s) found: click the Model field to choose');
    } catch (e) {
      toast(e.message);
    } finally {
      btn.disabled = false;
    }
  });

  $('#aiTest').addEventListener('click', async () => {
    const btn = $('#aiTest');
    btn.disabled = true;
    btn.textContent = 'Testing…';
    try {
      const txt = await callLLM({ system: 'Reply only with a JSON object.', user: 'Return {"ok": true}.' });
      parseJSON(txt);
      toast('Connection OK (' + currentCfg().model + ')');
    } catch (e) {
      toast(e.message);
    } finally {
      btn.disabled = false;
      btn.textContent = 'Test';
    }
  });

  /* ---------- Global analysis ---------- */
  function signature() {
    const s = JSON.stringify([state.description, state.context, IDS.map(colName),
      state.items.map((i) => [i.text, i.column, i.reply && [i.reply.text, i.reply.to]])]);
    let hsh = 5381;
    for (let i = 0; i < s.length; i++) hsh = ((hsh << 5) + hsh + s.charCodeAt(i)) | 0;
    return String(hsh);
  }

  // Also reads the keys of previous versions, so that older exports still load.
  function sanitizeAnalysis(a, items) {
    if (!a || typeof a !== 'object') return null;
    const str = (v) => (typeof v === 'string' ? v.trim() : '');
    const pick = (...keys) => { for (const k of keys) if (a[k] !== undefined) return a[k]; return undefined; };
    const list = (v, n) => (Array.isArray(v) ? v.map(str).filter(Boolean).slice(0, n) : []);
    const ids = new Set(items.map((i) => i.id));

    const rawPts = pick('items_to_detail', 'points_a_detailler');
    const pts = Array.isArray(rawPts)
      ? rawPts.filter((p) => p && ids.has(p.id) && str(p.advice || p.conseil))
          .slice(0, 5).map((p) => ({ id: p.id, advice: str(p.advice || p.conseil) }))
      : [];

    const l = str(a.leaning).toLowerCase();
    const out = {
      leaning: ['left', 'right', 'balanced', 'insufficient'].includes(l) ? l : '', // '' = analysis from an older version
      summary: str(pick('summary', 'synthese')),
      recommendation: str(pick('recommendation', 'recommandation')),
      items_to_detail: pts,
      blind_spots: list(pick('blind_spots', 'angles_morts'), 4),
      questions: list(a.questions, 3),
      model: str(a.model), at: str(a.at), sig: str(a.sig),
    };
    return out.summary || out.recommendation ? out : null;
  }

  const clip = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

  // Accepts "left"/"neutral"/"right" as well as the column names the user chose.
  function colFromAnswer(v) {
    if (typeof v !== 'string') return null;
    const s = v.trim().toLowerCase();
    if (IDS.includes(s)) return s;
    return IDS.find((id) => colName(id).toLowerCase() === s) || null;
  }

  function describeItems(items, focusId) {
    return items.slice(0, 60).map((it, i) => {
      const to = destOf(it);
      const col = '[' + colName(it.column) + (to ? ' → ' + colName(to) : '') + ']';
      const rep = it.reply && it.reply.text ? ' | Reply: ' + clip(it.reply.text, 400) : '';
      const mark = focusId && it.id === focusId ? ' (POINT TO EVALUATE)' : '';
      return 'P' + (i + 1) + ' ' + col + mark + ' ' + clip(it.text, 400) + rep;
    }).join('\n');
  }

  function projectHeader() {
    const neutral = neutralVisible() ? '; neutral column = "' + colName('neutral') + '"' : '; no neutral column is used';
    return 'Title: ' + (state.title || '(untitled)') + '\n' +
      'Project description: ' + (state.description.trim() || '(not provided)') + '\n' +
      'Decision to make: ' + (state.context.trim() || '(not provided)') + '\n' +
      'Options compared: LEFT = "' + colName('left') + '"; RIGHT = "' + colName('right') + '"' + neutral;
  }

  const BOARD_EXPLANATION =
    'The user is comparing two options on a board with two main columns, one per option (LEFT and RIGHT, named in the input), ' +
    'plus an optional neutral column. Each point is an argument placed in the column of the option it supports; ' +
    'the neutral column holds points that favor neither option or are mere facts. ' +
    'A point may have a reply that weakens, reinforces or reframes it and moves it to another column ' +
    '(written "[initial column → column after reply]"): the column after the reply is its effective placement. ';

  const SYSTEM_GLOBAL =
    'You are a decision-support advisor: concise, honest and concrete. ' + BOARD_EXPLANATION +
    'Use the project description and the decision to make to judge what matters. ' +
    'Analyze the whole board with judgment: weigh the points instead of just counting them or restating the list. ' +
    'Spot points that are too vague to be usable (for example no figure, no deadline, no precise cause) and say how to detail them. ' +
    'Point out blind spots (important dimensions missing from the board). ' +
    'Say which option looks best given these elements, and under which conditions; if the input is balanced or insufficient, say so clearly. ' +
    'Refer to the options by their names. ' +
    'Answer in English, ONLY with a valid JSON object and no surrounding text, with exactly these keys: ' +
    '"leaning" ("left" | "right" | "balanced" | "insufficient": the option that looks best), ' +
    '"summary" (2 to 4 sentences), ' +
    '"recommendation" (2 to 4 sentences: which option looks best and its conditions), ' +
    '"items_to_detail" (array of at most 5 objects {"ref": "P3", "advice": "what should be made more precise"}), ' +
    '"blind_spots" (array of at most 4 strings), ' +
    '"questions" (array of at most 3 strings to refine the decision). ' +
    'Each "ref" must be copied exactly from the list (P1, P2…).';

  let aiBusy = false, aiError = '', aiProgress = null;

  async function runAnalysis() {
    if (aiBusy) return;
    if (!aiReady()) { aiError = 'Set the provider, key and model in the menu first.'; renderAnalysis(); return; }
    if (!state.items.length) { aiError = 'Add a few points to the board first.'; renderAnalysis(); return; }

    aiBusy = true; aiError = '';
    aiBtn.classList.add('busy');
    aiProgress = createProgress('Checking and saving the analysis');
    renderAnalysis();
    const progress = aiProgress;
    try {
      await sleep(250);
      const user = projectHeader() + '\n\nPoints:\n' + describeItems(state.items);
      const data = parseJSON(await callLLM({ system: SYSTEM_GLOBAL, user, onStage: (i) => progress.set(i) }));
      progress.set(4);
      await sleep(250);

      const refs = new Map(state.items.map((it, i) => ['P' + (i + 1), it.id]));
      const pts = Array.isArray(data.items_to_detail) ? data.items_to_detail : [];
      data.items_to_detail = pts.map((p) => ({
        id: refs.get(String(p && (p.ref || p.id)).trim().toUpperCase()) || null,
        advice: p && p.advice,
      })).filter((p) => p.id);
      const lean = String(data.leaning || '').trim().toLowerCase();
      data.leaning = ['balanced', 'insufficient'].includes(lean) ? lean : (colFromAnswer(data.leaning) === 'neutral' ? 'balanced' : colFromAnswer(data.leaning)) || 'insufficient';

      const analysis = sanitizeAnalysis({ ...data, model: currentCfg().model, at: new Date().toISOString(), sig: signature() }, state.items);
      if (!analysis) throw new Error('Unexpected response from the model (no summary). Try again, or pick another model.');
      state.analysis = analysis;
      save();
      progress.done();
      await sleep(450);
    } catch (e) {
      aiError = e.message;
      progress.fail();
      await sleep(400);
    } finally {
      aiBusy = false;
      aiProgress = null;
      aiBtn.classList.remove('busy');
      render();
      renderAnalysis();
    }
  }

  function renderAnalysis() {
    const body = $('#aiBody');
    const a = state.analysis;
    const nodes = [];

    const runBtn = h('button', { class: 'btn' + (a ? '' : ' primary'), type: 'button', disabled: aiBusy, onclick: runAnalysis },
      aiBusy ? 'Analysis in progress…' : (a ? 'Re-run the analysis' : 'Analyze the project'));

    if (!aiReady()) {
      nodes.push(h('p', { class: 'hint' }, 'To use the assistant, pick a provider and paste your free API key.'),
        h('button', { class: 'btn', type: 'button', onclick: () => showPanel('menu') }, 'Set up the assistant'));
    }
    if (aiProgress) nodes.push(aiProgress.el);
    if (aiError) nodes.push(h('p', { class: 'error' }, aiError));

    if (!a) {
      if (aiReady()) {
        nodes.push(h('p', { class: 'hint' }, 'The AI reads the whole board and weighs your two options: which one looks best, points that need more detail, and blind spots.'), runBtn);
      }
      body.replaceChildren(...nodes);
      return;
    }

    const LABEL = {
      left: 'Leaning toward “' + colName('left') + '”',
      right: 'Leaning toward “' + colName('right') + '”',
      balanced: 'Balanced',
      insufficient: 'Not enough input',
    };
    if (a.leaning) nodes.push(h('div', { class: 'verdict' }, h('span', { class: 'chip ' + a.leaning }, LABEL[a.leaning])));

    if (!a.sig || a.sig !== signature()) {
      nodes.push(h('div', { class: 'note stale' }, 'The board has changed since this analysis: re-run it to update.'));
    }
    if (a.summary) nodes.push(h('h3', {}, 'Summary'), h('p', {}, a.summary));
    if (a.recommendation) nodes.push(h('h3', {}, 'Option that looks best'), h('p', {}, a.recommendation));

    if (a.items_to_detail.length) {
      nodes.push(h('h3', {}, 'Points needing more detail'));
      a.items_to_detail.forEach((p) => {
        const it = findItem(p.id);
        if (!it) return;
        nodes.push(h('button', { class: 'pt', type: 'button', onclick: () => openEditor(p.id) },
          h('strong', {}, clip(it.text, 90)), p.advice));
      });
    }
    if (a.blind_spots.length) nodes.push(h('h3', {}, 'Blind spots'), h('ul', {}, a.blind_spots.map((t) => h('li', {}, t))));
    if (a.questions.length) nodes.push(h('h3', {}, 'Questions to refine the decision'), h('ul', {}, a.questions.map((t) => h('li', {}, t))));

    nodes.push(runBtn);
    if (a.model || a.at) {
      const when = a.at ? new Date(a.at).toLocaleString('en-US', { dateStyle: 'short', timeStyle: 'short' }) : '';
      nodes.push(h('p', { class: 'meta' }, [a.model, when].filter(Boolean).join(' · ')));
    }
    body.replaceChildren(...nodes);
  }

  /* ---------- Feedback on one point ---------- */
  const SYSTEM_ITEM =
    'You are a decision-support advisor: concise and demanding. ' + BOARD_EXPLANATION +
    'Evaluate ONLY the point marked (POINT TO EVALUATE), taking into account the project description, the decision to make, the option names and the other points: ' +
    'is it precise, factual and usable for the analysis? Is it placed under the right option? Is the reply (if any) convincing, and is the column change justified? ' +
    'Refer to the options by their names. ' +
    'Answer in English, ONLY with a valid JSON object with exactly these keys: ' +
    '"clarity" ("clear" | "needs work"), ' +
    '"feedback" (2 to 3 concrete sentences), ' +
    '"rewording" (a more precise version of the point, or null if unnecessary), ' +
    '"suggested_reply" (a way to reply to or qualify the point, or null if unnecessary), ' +
    '"suggested_column" ("left" | "neutral" | "right": the most accurate final column once the reply is taken into account, or null if the current choice is consistent).';

  $('#edAi').addEventListener('click', async () => {
    const btn = $('#edAi');
    if (!aiReady()) { toast('Set up the AI assistant in the menu first.'); return; }
    syncDraft();
    if (!ed.text) { toast('Write the point first.'); $('#edText').focus(); return; }

    const draft = { id: ed.id || '__draft__', text: ed.text, column: ed.column, reply: ed.replyText || ed.to ? { text: ed.replyText, to: ed.to } : null };
    const items = ed.id ? state.items.map((it) => (it.id === ed.id ? draft : it)) : [...state.items, draft];

    btn.disabled = true;
    btn.textContent = 'Analysis in progress…';
    if (edProgress) edProgress.cancel();
    const progress = edProgress = createProgress('Checking the result');
    const out = $('#edAiOut');
    out.hidden = false;
    out.replaceChildren(progress.el);
    const thisEditor = ed;
    try {
      await sleep(250);
      const user = projectHeader() + '\n\nPoints:\n' + describeItems(items, draft.id);
      const data = parseJSON(await callLLM({ system: SYSTEM_ITEM, user, onStage: (i) => progress.set(i) }));
      progress.set(4);
      await sleep(250);
      progress.done();
      await sleep(350);
      if (ed === thisEditor && edProgress === progress) renderItemAdvice(data);
    } catch (e) {
      progress.fail();
      await sleep(300);
      if (ed === thisEditor && edProgress === progress) renderItemAdvice(null, e.message);
    } finally {
      if (edProgress === progress) edProgress = null;
      btn.disabled = false;
      btn.textContent = '✨ AI feedback on this point';
    }
  });

  function renderItemAdvice(d, err) {
    const out = $('#edAiOut');
    out.hidden = false;
    if (!d) { out.replaceChildren(h('p', { class: 'error' }, err || 'Unexpected response.')); return; }

    const str = (v) => (typeof v === 'string' && v.trim() && v.trim().toLowerCase() !== 'null' ? v.trim() : '');
    const nodes = [];
    const clear = String(d.clarity || '').toLowerCase().startsWith('clear');
    nodes.push(h('span', { class: 'chip ' + (clear ? 'clear' : 'work') }, clear ? 'Clear point' : 'Needs work'));
    if (str(d.feedback)) nodes.push(h('p', {}, str(d.feedback)));

    if (str(d.rewording)) {
      nodes.push(h('div', { class: 'sugg' }, h('b', {}, 'Suggested rewording'), h('p', {}, str(d.rewording)),
        h('button', { class: 'btn tiny', type: 'button', onclick: () => { $('#edText').value = str(d.rewording); toast('Point text replaced'); } }, 'Use it')));
    }
    if (str(d.suggested_reply)) {
      nodes.push(h('div', { class: 'sugg' }, h('b', {}, 'Suggested reply'), h('p', {}, str(d.suggested_reply)),
        h('button', { class: 'btn tiny', type: 'button', onclick: () => { $('#edReply').value = str(d.suggested_reply); toast('Reply filled in'); } }, 'Use it')));
    }
    const sc = colFromAnswer(d.suggested_column);
    if (sc && sc !== (ed.to || ed.column)) {
      nodes.push(h('div', { class: 'sugg' }, h('b', {}, 'Suggested final column: ' + colName(sc)),
        h('button', {
          class: 'btn tiny', type: 'button',
          onclick: () => { syncDraft(); ed.to = sc === ed.column ? null : sc; renderEditorControls(); },
        }, sc === ed.column ? 'No move needed' : 'Move to “' + colName(sc) + '” after the reply')));
    }
    out.replaceChildren(...nodes);
  }

  /* ---------- Toast ---------- */
  let toastTimer;
  function toast(msg) {
    const t = $('#toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), 3200);
  }

  /*PWA:START*/
  /* ---------- Install (PWA) ---------- */
  let deferredPrompt = null;
  const installBtn = $('#installBtn');
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredPrompt = e;
    installBtn.hidden = false;
  });
  installBtn.addEventListener('click', async () => {
    if (!deferredPrompt) return;
    deferredPrompt.prompt();
    await deferredPrompt.userChoice;
    deferredPrompt = null;
    installBtn.hidden = true;
  });
  window.addEventListener('appinstalled', () => { installBtn.hidden = true; });
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    navigator.serviceWorker.register('service-worker.js').catch(() => {});
  }
  /*PWA:END*/

  render();
})();
