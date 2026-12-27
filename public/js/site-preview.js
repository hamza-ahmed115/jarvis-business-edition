// A website job's before and after (server/sites/jobs.js): pictures of the site on a laptop and on a
// phone, and what the job has cost so far, shown while Jarvis asks "Keep these changes. Okay?". The owner
// answers aloud or by typing, as for screen tasks; this panel only shows the pictures (Hide puts it away
// without answering). It goes when the job or its reply ends.
// Also "check my site"'s numbered list (server/sites/check.js), which stays until Hide or the next job.
// previewGroups, costText and findingsView are pure, so they are tested in Node.

const WHEN = [['before', 'Before'], ['after', 'After']];

/** [{ title: 'Before' | 'After', desktop: src | null, phone: src | null }] for the columns that have a picture. */
export function previewGroups(images = []) {
  const ok = (src) => typeof src === 'string' && src.startsWith('data:image/') ? src : null;
  return WHEN.map(([when, title]) => ({
    title,
    desktop: ok(images.find((i) => i.when === when && i.size === 'desktop')?.src),
    phone: ok(images.find((i) => i.when === when && i.size === 'phone')?.src),
  })).filter((g) => g.desktop || g.phone);
}

/** "42 cents" or "$1.37". */
function centsText(d) {
  if (d < 0.005) return 'less than a cent';
  const c = Math.round(d * 100);
  return c < 100 ? `${c} cent${c === 1 ? '' : 's'}` : `$${(c / 100).toFixed(2)}`;
}

/** "So far this job cost 42 cents (lead 30 cents, team 8 cents)." or '' when there is no cost. */
export function costText(cost) {
  const total = Number(cost?.total);
  if (!Number.isFinite(total) || total <= 0) return '';
  const parts = [['planning', cost.plan], ['lead', cost.lead], ['team', cost.team]].filter(([, d]) => Number(d) >= 0.005).map(([k, d]) => `${k} ${centsText(Number(d))}`);
  return `So far this job cost ${centsText(total)}${parts.length ? ` (${parts.join(', ')})` : ''}.`;
}

/** The check's list as shown: { title, items: [{ n, text }], notes, cost } (items are plain text, at most 8). */
export function findingsView(ev = {}) {
  const items = (Array.isArray(ev.items) ? ev.items : []).filter((t) => typeof t === 'string' && t.trim()).slice(0, 8).map((text, i) => ({ n: i + 1, text: text.slice(0, 200) }));
  const total = Number(ev.cost?.total) || 0;
  return {
    title: `Website check${ev.site ? ` · ${ev.site}` : ''}${Number.isInteger(ev.pages) ? ` · ${ev.pages} page${ev.pages === 1 ? '' : 's'}` : ''}`,
    items,
    notes: (Array.isArray(ev.notes) ? ev.notes : []).filter((t) => typeof t === 'string').slice(0, 3),
    cost: total > 0 ? `This check cost ${centsText(total)}.` : '',
    howTo: items.length ? 'Say or type “fix 1 and 3” (or “fix all”) to send the team to fix them.' : 'Nothing to fix.',
  };
}

export function createSitePreview({ doc }) {
  const box = doc.getElementById('sitePreview');
  const el = (tag, cls, text) => { const e = doc.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

  // What the panel shows now: a job's before/after ('preview'), a site check's list ('findings') or nothing.
  let showing = null;
  function clear() { box.hidden = true; box.textContent = ''; showing = null; }

  function show(ev) {
    showing = 'preview';
    const groups = previewGroups(ev.images);
    box.textContent = '';
    const head = el('div', 'sphead');
    head.append(el('b', '', `Before and after${ev.site ? ` · ${ev.site}` : ''}`), el('span', 'spacer'));
    const hide = el('button', 'btn xs', 'Hide');
    hide.type = 'button';
    hide.addEventListener('click', clear);
    head.append(hide);
    box.append(head);
    if (!groups.length) box.append(el('p', 'small dim', 'The pictures couldn’t be made. The new version is open in Jarvis’s browser.'));
    const row = el('div', 'sprow');
    for (const g of groups) {
      const col = el('figure', 'spcol');
      col.append(el('figcaption', '', g.title));
      const pics = el('div', 'sppics');
      for (const [src, cls, alt] of [[g.desktop, 'spdesk', `${g.title}, on a laptop`], [g.phone, 'spphone', `${g.title}, on a phone`]]) {
        if (!src) continue;
        const img = el('img', cls);
        img.src = src;
        img.alt = alt;
        pics.append(img);
      }
      col.append(pics);
      row.append(col);
    }
    box.append(row);
    const cost = costText(ev.cost);
    if (cost) box.append(el('p', 'small dim', cost));
    box.append(el('p', 'small dim', 'The new version is also open in Jarvis’s browser. Say or type okay to keep it, or no.'));
    box.hidden = false;
  }

  function showFindings(ev) {
    showing = 'findings';
    const v = findingsView(ev);
    box.textContent = '';
    const head = el('div', 'sphead');
    head.append(el('b', '', v.title), el('span', 'spacer'));
    const hide = el('button', 'btn xs', 'Hide');
    hide.type = 'button';
    hide.addEventListener('click', clear);
    head.append(hide);
    box.append(head);
    if (v.items.length) {
      const ol = el('ol', 'spfind');
      for (const it of v.items) ol.append(el('li', '', it.text));
      box.append(ol);
    }
    box.append(el('p', 'small', v.howTo));
    for (const n of v.notes) box.append(el('p', 'small dim', n));
    if (v.cost) box.append(el('p', 'small dim', v.cost));
    box.hidden = false;
  }

  return {
    /** A `site` event from the reply stream: kind 'preview' or 'clear'. */
    // When a reply ends, a job's preview goes away, but a site check's list stays until Hide (or the
    // next preview or check): the owner reads it and then says "fix 1 and 3".
    handle(ev) {
      if (ev.kind === 'preview') show(ev);
      else if (ev.kind === 'findings') showFindings(ev);
      else if (ev.reason === 'reply-ended' && showing === 'findings') return;
      else clear();
    },
  };
}
