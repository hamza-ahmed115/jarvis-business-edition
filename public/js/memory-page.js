// The Memory page (AC-19, AC-21; docs/wireframes/memory.html): everything Jarvis remembers, in
// plain sentences, plus past conversations. Search, edit and delete anything; changes apply from
// the very next reply. Opened from "Memory" in the controls bar; Esc or Close goes back.
// Wording comes from docs/design-notes.md (Memory) and the wireframe.

import { dayLabel, BLOCKED_MEMORY_TEXT, FILE_ACCEPT, MAX_FILE_MB, fileProblemText, fileMetaText, fileWarningText } from './memory-notes.js';
import { forThisComputer } from './windows-words.js';

const GROUPS = ['About you', 'Preferences', 'Projects', 'People', 'Other'];
const UNDO_MS = 10000;
const WEEK_MS = 7 * 24 * 3600 * 1000;

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}
function button(label, cls, onClick) {
  const b = el('button', cls, label);
  b.type = 'button';
  b.addEventListener('click', onClick);
  return b;
}
/** Text with every match of `q` wrapped in <mark> (built from text nodes, never HTML). */
function highlighted(text, q) {
  const span = el('span');
  if (!q) { span.textContent = text; return span; }
  const lower = text.toLowerCase(), needle = q.toLowerCase();
  let i = 0;
  for (;;) {
    const j = lower.indexOf(needle, i);
    if (j < 0) { span.append(text.slice(i)); break; }
    span.append(text.slice(i, j));
    span.appendChild(el('mark', '', text.slice(j, j + q.length)));
    i = j + q.length;
  }
  return span;
}
const shortDay = (iso) => new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
const clock = (iso) => new Date(iso).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
function isToday(iso) { const d = new Date(iso), n = new Date(); return d.toDateString() === n.toDateString(); }
function whenLearned(f) {
  const day = isToday(f.updatedAt) ? 'today' : shortDay(f.updatedAt);
  return f.was ? `Updated ${day}` : `Learned ${day}`;
}
function conversationMeta(c) {
  const day = isToday(c.startedAt) ? 'Today' : dayLabel(c.startedAt);
  return `${day} · ${clock(c.startedAt)} · ${c.count} message${c.count === 1 ? '' : 's'}`;
}

/**
 * @param root   the overlay element (#memory)
 * @param api    memoryApi from api.js
 * @param onClose() called after the page closes
 */
export function createMemoryPage({ root, api, files = null, onClose = () => {} }) {
  let data = { facts: [], conversations: [] };
  let fileList = [];
  let adding = [];           // files being read right now: [{ name }]
  let tab = 'facts';
  let query = '';
  let searchTimer = null;
  let viewing = null;        // an open past conversation
  let editing = null;        // fact id being edited
  let dialog = null;         // { close } while a confirm dialog is up
  let opener = null;
  let requestNo = 0;

  // ---------------------------------------------------------------- frame
  const sheet = el('div', 'sheet ticks');
  sheet.setAttribute('role', 'dialog');
  sheet.setAttribute('aria-labelledby', 'memTitle');
  const head = el('div', 'mhead');
  const title = el('h1', '', 'Memory'); title.id = 'memTitle';
  head.append(title, el('span', 'spacer'), button('Close', 'iconbtn', () => close()));
  const lead = el('p', 'lead', forThisComputer('What Jarvis remembers about you. Stored only on this Mac.'));
  const search = el('input', 'msearch');
  search.type = 'search'; search.placeholder = 'Search memory…'; search.setAttribute('aria-label', 'Search memory');
  search.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => { query = search.value.trim(); viewing = null; refresh(); }, 150);
  });
  const tabs = el('div', 'mtabs'); tabs.setAttribute('role', 'tablist');
  const tabFacts = button('', 'mtab', () => { tab = 'facts'; viewing = null; render(); });
  const tabConvs = button('', 'mtab', () => { tab = 'conversations'; viewing = null; render(); });
  const tabFiles = button('', 'mtab', () => { tab = 'files'; viewing = null; render(); });
  tabs.append(tabFacts, tabConvs);
  if (files) tabs.append(tabFiles);
  // Adding files: a hidden file picker behind the "Add files…" button, or drag and drop.
  const picker = el('input');
  picker.type = 'file'; picker.multiple = true; picker.accept = FILE_ACCEPT; picker.hidden = true;
  picker.addEventListener('change', () => { addFiles([...picker.files]); picker.value = ''; });
  sheet.appendChild(picker);
  sheet.addEventListener('dragover', (e) => { if (tab !== 'files' || !e.dataTransfer?.types?.includes('Files')) return; e.preventDefault(); sheet.classList.add('dropping'); });
  sheet.addEventListener('dragleave', (e) => { if (e.target === sheet || !sheet.contains(e.relatedTarget)) sheet.classList.remove('dropping'); });
  sheet.addEventListener('drop', (e) => {
    sheet.classList.remove('dropping');
    if (tab !== 'files' || !e.dataTransfer?.files?.length) return;
    e.preventDefault();
    addFiles([...e.dataTransfer.files]);
  });
  const content = el('div', 'mcontent');
  content.setAttribute('aria-live', 'polite');
  const danger = el('div', 'danger-zone');
  const dz = el('div');
  dz.append(el('b', '', 'Delete all memory'), el('div', 'small dim', forThisComputer('Removes everything above and every past conversation from this Mac.')));
  danger.append(dz, button('Delete all memory…', 'btn dangerq', () => confirmDeleteAll()));
  const toasts = el('div', 'mtoasts'); toasts.setAttribute('role', 'status');
  sheet.append(head, lead, search, tabs, content, danger, toasts);
  root.appendChild(sheet);

  // Esc steps back one level. Listened for on the whole page (focus can be on the page itself
  // after a list redraws); the main window's shortcuts are off while this page is open.
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || root.hidden) return;
    e.stopPropagation();
    if (dialog) dialog.close();
    else if (editing) { editing = null; render(); }
    else if (viewing) { viewing = null; render(); search.focus(); }
    else close();
  }, true);

  // ---------------------------------------------------------------- data
  async function refresh() {
    // Grey bars only if loading takes over a quarter of a second (memory.html 2).
    const slow = setTimeout(() => showLoading(), 250);
    const asked = ++requestNo;
    const out = query ? await api.search(query) : await api.list();
    clearTimeout(slow);
    if (asked !== requestNo) return;          // a newer search has started: only the latest shows
    if (out.error) { content.textContent = ''; content.appendChild(el('p', 'err', 'I couldn’t open my memory just now. Try again in a moment.')); return; }
    data = { facts: out.facts || [], conversations: out.conversations || [] };
    if (files) { const f = await files.list(); if (!f.error) fileList = f.files || []; }
    showNotice(out.notice);
    render();
  }
  /** A damaged facts file was put aside (BUG-39): say so plainly at the top of the page. */
  const noticeBox = el('div', 'mnotice');
  noticeBox.setAttribute('role', 'status');
  noticeBox.hidden = true;
  lead.after(noticeBox);
  function showNotice(n) {
    noticeBox.hidden = !(n && n.kind === 'unreadable');
    if (!noticeBox.hidden) noticeBox.textContent = n.blocked
      ? BLOCKED_MEMORY_TEXT
      : `I couldn’t read my memory file, so I’ve started a fresh one. Nothing was deleted: the old file is in the jarvis folder, under data → memory → ${n.file}.`;
  }
  /**
   * Keyboard focus after a change (BUG-42): on that fact's Edit button if it is still listed,
   * otherwise on the search box, so a keyboard user carries on from where they were.
   */
  function focusFact(id) {
    const b = id && content.querySelector(`[data-fact="${CSS.escape(id)}"] .medit`);
    (b || search).focus();
  }
  function showLoading() {
    content.textContent = '';
    const list = el('div', 'mlist');
    for (const w of [70, 55, 80]) { const r = el('div', 'mrow'); const b = el('div', 'skel'); b.style.width = `${w}%`; r.appendChild(b); list.appendChild(r); }
    content.appendChild(list);
  }

  // ---------------------------------------------------------------- render
  function render() {
    tabFacts.textContent = `Things I remember (${data.facts.length})`;
    tabConvs.textContent = `Past conversations (${data.conversations.length})`;
    tabFiles.textContent = `Files (${fileList.length})`;
    for (const [b, name] of [[tabFacts, 'facts'], [tabConvs, 'conversations'], [tabFiles, 'files']]) {
      b.setAttribute('role', 'tab');
      b.setAttribute('aria-selected', String(tab === name && !query));
    }
    tabs.hidden = !!query;
    // The memory search and "Delete all memory" are about facts and conversations, not files.
    search.hidden = tab === 'files' && !query;
    danger.hidden = !!query || !!viewing || tab === 'files';
    content.textContent = '';
    if (viewing) { renderConversation(viewing); return; }
    if (query) { renderSearch(); return; }
    if (tab === 'facts') renderFacts(); else if (tab === 'files') renderFiles(); else renderConversations();
  }

  function renderFacts() {
    if (!data.facts.length) {
      const e = el('div', 'mempty');
      e.append(el('h3', '', 'Nothing remembered yet'), el('div', '', 'As we talk, I’ll save useful things here, like your projects, people and preferences. You can also say “remember that…”.'));
      content.appendChild(e);
      return;
    }
    for (const g of GROUPS) {
      const items = data.facts.filter((f) => (GROUPS.includes(f.group) ? f.group : 'Other') === g);
      if (!items.length) continue;                  // groups with nothing in them are hidden
      content.appendChild(el('div', 'mgroup mono', g));
      const list = el('div', 'mlist');
      for (const f of items) list.appendChild(factRow(f));
      content.appendChild(list);
    }
  }

  function factRow(f, { q = '', where = null } = {}) {
    const row = el('div', 'mrow');
    row.dataset.fact = f.id;
    if (editing === f.id) { row.appendChild(editor(f)); return row; }
    const grow = el('div', 'grow');
    grow.appendChild(highlighted(f.text, q));
    const meta = el('div', 'meta');
    if (where) meta.textContent = where;
    else {
      meta.append(whenLearned(f));
      if (f.was) meta.append(` · was “${f.was}”`);
      const convId = f.source?.conversationId;
      if (convId && data.conversations.some((c) => c.id === convId)) {
        meta.append(' · ');
        meta.appendChild(button('from a conversation', 'linkbtn', () => openConversation(convId)));
      } else meta.append(' · from a conversation');
    }
    grow.appendChild(meta);
    row.append(grow, button('Edit', 'btn xs medit', () => { editing = f.id; render(); }), button('Delete', 'btn xs', () => deleteFact(f)));
    return row;
  }

  /** Editing in place (memory.html 5): Enter saves, Esc cancels; an empty box offers to delete. */
  function editor(f) {
    const wrap = el('div', 'grow');
    const input = el('input', 'mfield');
    input.value = f.text; input.maxLength = 400; input.setAttribute('aria-label', 'Edit memory item');
    const row = el('div', 'btns');
    const save = async () => {
      const text = input.value.trim();
      if (!text) { askDeleteInstead(); return; }
      const out = await api.edit(f.id, text);
      if (out.error) { failed(out.error); return; }
      editing = null;
      toast('Updated. I’ll use this from my next reply.');
      await refresh();
      focusFact(f.id);
    };
    const askDeleteInstead = () => {
      row.textContent = '';
      row.append(el('span', 'small', 'Delete this item instead?'),
        button('Delete', 'btn xs danger', () => { editing = null; deleteFact(f); }),
        button('Keep editing', 'btn xs', () => { render(); }));
    };
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); save(); }
    });
    row.append(button('Save', 'btn xs primary', save), button('Cancel', 'btn xs', () => { editing = null; render(); }), el('span', 'meta', 'Enter saves · Esc cancels'));
    wrap.append(input, row);
    setTimeout(() => { input.focus(); input.select(); }, 0);
    return wrap;
  }

  // ---------------------------------------------------------------- files
  function renderFiles() {
    const drop = el('div', 'mdrop');
    const words = el('div', 'grow');
    words.append(el('b', '', 'Add files for Jarvis to look things up in'),
      el('div', 'small dim', forThisComputer('PDF, Word, PowerPoint, Excel, CSV or text, up to 30 MB each. Drag them here, or click Add files. They stay on this Mac; Jarvis looks inside only when a question needs them, and reads just the parts it needs.')));
    const addBtn = button('Add files…', 'btn primary', () => picker.click());
    drop.append(words, addBtn);
    content.appendChild(drop);
    if (!fileList.length && !adding.length) {
      const e = el('div', 'mempty');
      e.append(el('h3', '', 'No files yet'), el('div', '', 'Add a price list, a contract or a slide deck, then ask me about it, like “what’s the notice period in my supplier contract?”.'));
      content.appendChild(e);
      return;
    }
    const list = el('div', 'mlist');
    for (const a of adding) {
      const row = el('div', 'mrow');
      const g = el('div', 'grow');
      g.append(el('span', '', a.name), el('div', 'meta', 'Reading…'));
      row.appendChild(g);
      list.appendChild(row);
    }
    for (const f of fileList) {
      const row = el('div', 'mrow');
      row.dataset.file = f.id;
      const g = el('div', 'grow');
      g.append(el('span', '', f.name), el('div', 'meta', fileMetaText(f)));
      const warn = fileWarningText(f);
      if (warn) g.appendChild(el('div', 'meta warn', warn));
      row.append(g, button('Remove', 'btn xs', () => confirmRemoveFile(f)));
      list.appendChild(row);
    }
    content.appendChild(list);
  }

  /** One at a time, so a big file doesn't hold up the page; each shows "Reading…" until done. */
  async function addFiles(list) {
    if (!files || !list.length) return;
    const fresh = list.filter((f) => !adding.some((a) => a.name === f.name));
    adding.push(...fresh.map((f) => ({ name: f.name })));
    render();
    const added = []; const problems = [];
    for (const f of fresh) {
      const out = f.size > MAX_FILE_MB * 1048576 ? { ok: false, kind: 'too-big' } : await files.add(f);
      adding = adding.filter((a) => a.name !== f.name);
      if (out.ok) added.push(out.file?.name || f.name);
      else problems.push(fileProblemText(f.name, out.kind, out.advice));
      const l = await files.list();
      if (!l.error) fileList = l.files || [];
      if (tab === 'files' && !root.hidden) render();
    }
    if (problems.length) toast(problems.join(' '), { ms: 12000 });
    else if (added.length) toast(added.length === 1 ? `Added “${added[0]}”. Ask me about it any time.` : `Added ${added.length} files. Ask me about them any time.`);
  }

  function confirmRemoveFile(f) {
    const body = el('div', 'dim', `Jarvis’s copy of “${f.name}” and everything it read from it are deleted from ${forThisComputer('this Mac')}, and Jarvis won’t use it again. Your own copy of the file isn’t touched.`);
    showDialog('Remove this file?', [body], 'Remove file', async () => {
      const out = await files.remove(f.id);
      if (out.error && out.error !== 'missing') { toast('I couldn’t remove that file just now. Try again in a moment.'); return; }
      const l = await files.list();
      if (!l.error) fileList = l.files || [];
      render();
      toast(`Removed “${f.name}”.`);
      (content.querySelector('.mrow button') || content.querySelector('.mdrop button'))?.focus();
    });
  }

  /** Deleted at once, with Undo for 10 seconds (memory.html 6). */
  async function deleteFact(f) {
    const out = await api.remove(f.id);
    if (out.error) { failed(out.error); return; }
    await refresh();
    const t = toast(`Deleted “${f.text}”`, { label: 'Undo', ms: UNDO_MS, action: async () => {
      const u = await api.undo(out.changeId);
      if (u.error) failed(u.error);
      await refresh();
      focusFact(f.id);
    } });
    t.querySelector('button')?.focus();     // Undo is the likely next step
  }

  function renderConversations() {
    if (!data.conversations.length) {
      const e = el('div', 'mempty');
      e.append(el('h3', '', 'No past conversations yet'), el('div', '', forThisComputer('Conversations are kept here on this Mac until you delete them.')));
      content.appendChild(e);
      return;
    }
    const now = Date.now();
    const week = data.conversations.filter((c) => now - new Date(c.startedAt).getTime() < WEEK_MS);
    const earlier = data.conversations.filter((c) => !week.includes(c));
    for (const [label, items] of [['This week', week], ['Earlier', earlier]]) {
      if (!items.length) continue;
      content.appendChild(el('div', 'mgroup mono', label));
      const list = el('div', 'mlist');
      for (const c of items) list.appendChild(conversationRow(c));
      content.appendChild(list);
    }
  }

  function conversationRow(c, { q = '', where = null } = {}) {
    const row = el('div', 'mrow');
    const grow = el('div', 'grow');
    grow.append(highlighted(c.title, q), el('div', 'meta', where || conversationMeta(c)));
    row.append(grow, button('Open', 'btn xs', () => openConversation(c.id)));
    if (!where) row.appendChild(button('Delete…', 'btn xs', () => confirmDeleteConversation(c)));
    return row;
  }

  function renderSearch() {
    const n = data.facts.length + data.conversations.length;
    if (!n) {
      const e = el('div', 'mempty');
      const clear = button('clear the search', 'linkbtn', () => { search.value = ''; query = ''; refresh(); search.focus(); });
      const line = el('div');
      line.append('Try a different word, or ', clear, '.');
      e.append(el('h3', '', `Nothing matches “${query}”`), line);
      content.appendChild(e);
      return;
    }
    content.appendChild(el('div', 'small dim', `${n} result${n === 1 ? '' : 's'} for “${query}”`));
    const list = el('div', 'mlist');
    for (const f of data.facts) list.appendChild(factRow(f, { q: query, where: 'Things I remember' }));
    for (const c of data.conversations) list.appendChild(conversationRow(c, { q: query, where: `Past conversation · ${dayLabel(c.startedAt)}` }));
    content.appendChild(list);
  }

  // ---------------------------------------------------------------- past conversations (AC-17, AC-21)
  async function openConversation(id) {
    const c = await api.conversation(id);
    if (c.error) { failed(c.error === 'missing' ? 'missing' : c.error); return; }
    viewing = c;
    render();
    content.querySelector('.mconvhead button')?.focus();   // Back, so Esc and Tab start here
  }

  function renderConversation(c) {
    const head2 = el('div', 'mconvhead');
    head2.append(button('Back', 'iconbtn', () => { viewing = null; render(); }), el('h2', '', c.title), el('span', 'spacer'),
      button('Delete…', 'btn xs', () => confirmDeleteConversation(c)));
    content.append(head2, el('div', 'meta', conversationMeta(c)));
    const tx = el('div', 'tx mtx');
    for (const t of c.turns) {
      if (t.role === 'user') { const y = el('div', 'you'); y.appendChild(el('span', 't', t.text)); tx.appendChild(y); }
      else {
        const j = el('div', 'jv');
        j.append(el('div', 'who mono', 'Jarvis'), el('span', 't', t.text));
        if (t.interrupted) j.appendChild(el('span', 'tag', 'Interrupted'));
        tx.appendChild(j);
      }
    }
    content.appendChild(tx);
  }

  async function confirmDeleteConversation(c) {
    const full = c.turns ? c : await api.conversation(c.id);
    const learned = full.learned || 0;
    const body = el('div', 'dim', `“${c.title}” from ${dayLabel(c.startedAt)} will be removed from ${forThisComputer('this Mac')} and Jarvis won’t use it again. Things Jarvis learned from it stay in memory unless you delete them too.`);
    let box = null;
    const extra = [];
    if (learned) {
      const lab = el('label', 'small mcheck');
      box = el('input'); box.type = 'checkbox';
      lab.append(box, ` Also delete the ${learned} thing${learned === 1 ? '' : 's'} I learned from it`);
      extra.push(lab);
    }
    showDialog('Delete this conversation?', [body, ...extra], 'Delete conversation', async () => {
      const out = await api.deleteConversation(c.id, !!box?.checked);
      if (out.error) { failed(out.error); return; }
      viewing = null;
      await refresh();
      (content.querySelector('.mrow button') || search).focus();   // the next conversation, or search
    });
  }

  /** Delete all memory (memory.html 9): the red button waits until "delete" is typed. */
  function confirmDeleteAll() {
    const body = el('div', 'dim', `This removes ${data.facts.length} memory item${data.facts.length === 1 ? '' : 's'} and ${data.conversations.length} past conversation${data.conversations.length === 1 ? '' : 's'} from ${forThisComputer('this Mac')}. Reminders, settings and the Activity page stay. This can’t be undone.`);
    const label = el('div', 'small');
    label.append('Type ', el('b', '', 'delete'), ' to confirm');
    const input = el('input', 'mfield');
    input.setAttribute('aria-label', 'Type delete to confirm');
    const d = showDialog('Delete everything Jarvis remembers?', [body, label, input], 'Delete everything', async () => {
      const out = await api.deleteAll();
      if (out.error) { failed(out.error); return; }
      search.value = ''; query = ''; viewing = null; tab = 'facts';
      await refresh();
      toast('All memory deleted. Jarvis is starting fresh.');
      search.focus();
    });
    d.confirm.disabled = true;
    input.addEventListener('input', () => { d.confirm.disabled = input.value.trim().toLowerCase() !== 'delete'; });
  }

  /** A confirm dialog. Focus starts on Cancel, not on the red button; Esc closes it. */
  function showDialog(heading, parts, confirmLabel, onConfirm) {
    const scrim = el('div', 'mscrim');
    const box = el('div', 'mdialog');
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-label', heading);
    const cancel = button('Cancel', 'btn', () => closeIt());
    const confirm = button(confirmLabel, 'btn danger', async () => { confirm.disabled = true; closeIt(); await onConfirm(); });
    const row = el('div', 'btns end');
    row.append(cancel, confirm);
    box.append(el('h3', '', heading), ...parts, row);
    scrim.appendChild(box);
    sheet.appendChild(scrim);
    const before = document.activeElement;
    function closeIt() { scrim.remove(); dialog = null; before?.focus?.(); }
    dialog = { close: closeIt };
    setTimeout(() => cancel.focus(), 0);
    return { confirm, close: closeIt };
  }

  // ---------------------------------------------------------------- toasts and problems
  function toast(text, { label = null, action = null, ms = 4000 } = {}) {
    toasts.textContent = '';
    const t = el('div', 'mtoast', text);
    if (label) t.appendChild(button(label, 'btn xs', () => { t.remove(); action(); }));
    toasts.appendChild(t);
    setTimeout(() => {
      const hadFocus = t.contains(document.activeElement);
      t.remove();
      if (hadFocus && !root.hidden) search.focus();   // never leave focus on nothing
    }, ms);
    return t;
  }
  function failed(kind) {
    toast(kind === 'save' ? forThisComputer('I couldn’t save that to memory. Your Mac may be low on space.')
      : kind === 'missing' ? 'That’s already gone.'
      : 'I couldn’t change my memory just now. Try again in a moment.');
    refresh();
  }

  // ---------------------------------------------------------------- open / close
  async function open({ conversationId = null } = {}) {
    opener = document.activeElement;
    root.hidden = false;
    editing = null; viewing = null; dialog = null;
    search.value = ''; query = '';
    await refresh();
    if (conversationId) await openConversation(conversationId);
    else search.focus();
  }
  function close() {
    if (dialog) dialog.close();
    root.hidden = true;
    opener?.focus?.();
    onClose();
  }

  return {
    open,
    close,
    get visible() { return !root.hidden; },
  };
}
