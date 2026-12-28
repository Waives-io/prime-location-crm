// "היום": who to contact on a given day and why. Pure functions, no DOM: the app and qa/today.test.mjs use the same code.
// Rows are not stored: they are derived from the data. A mark (today_marks, supabase/019_today.sql) only remembers
// what Leah did with a row: ✓ (done) or "אחר כך" (snoozed until a date). Every date here is a local 'YYYY-MM-DD'.
(function () {
  const DEFAULTS = Object.freeze({ lead: 30, owner: 14, deadline: [14, 7, 3], excl: [14, 7, 3], go_live: null });
  const DAY = 864e5;
  const toDate = (iso) => new Date(iso + 'T00:00:00Z');
  const addDays = (iso, n) => new Date(toDate(iso).getTime() + n * DAY).toISOString().slice(0, 10);
  const diff = (a, b) => Math.round((toDate(a) - toDate(b)) / DAY);   // a − b in days
  const localISO = (ts) => { if (!ts) return null; const d = new Date(ts); if (isNaN(d)) return null;
    d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 10); };
  const pad = (n) => String(n).padStart(2, '0');
  const leap = (y) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
  // signed + 3 months; 30.11 + 3 months = 28.2 (or 29.2), like Postgres
  function addMonths(iso, n) {
    const [y, m, d] = iso.split('-').map(Number), t = (m - 1) + n, ny = y + Math.floor(t / 12), nm = ((t % 12) + 12) % 12 + 1;
    const last = new Date(Date.UTC(ny, nm, 0)).getUTCDate();
    return `${ny}-${pad(nm)}-${pad(Math.min(d, last))}`;
  }
  const birthday = (y, m, d) => `${y}-${pad(m)}-${pad(m === 2 && d === 29 && !leap(y) ? 28 : d)}`;
  // stable spread of the clients that had no contact before go-live: 1 … cadence days after it, not all on one day
  // Leah does not work on Friday and Saturday (Galli, 2026-12-01): a row that would show on one of them moves to the next Sunday
  const weekend = (iso) => { const w = toDate(iso).getUTCDay(); return w === 5 || w === 6; };
  const workday = (iso) => { const w = toDate(iso).getUTCDay(); return w === 5 ? addDays(iso, 2) : w === 6 ? addDays(iso, 1) : iso; };
  const spread = (id, n) => { let h = 2166136261; for (const ch of String(id)) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619); } return 1 + ((h >>> 0) % n); };

  function settingsOf(v) {
    const s = { ...DEFAULTS, ...(v || {}) };
    const lv = (a, def) => Array.isArray(a) && a.length === 3 && a.every(x => Number.isInteger(x) && x > 0) ? [...a].sort((x, y) => y - x) : [...def];
    s.deadline = lv(s.deadline, DEFAULTS.deadline); s.excl = lv(s.excl, DEFAULTS.excl);
    for (const k of ['lead', 'owner']) if (!(Number.isInteger(s[k]) && s[k] >= 1 && s[k] <= 365)) s[k] = DEFAULTS[k];
    return s;
  }
  // a mark hides its row: ✓ for good, "אחר כך" until its day
  const isActiveMark = (m, day) => !!m && (m.status === 'done' || (m.status === 'snoozed' && !!m.until && day < m.until));
  // colour by days left: first level green, second yellow, last red
  function tone(daysLeft, levels) { const [, mid, low] = levels; return daysLeft <= low ? 'r' : daysLeft <= mid ? 'y' : 'g'; }
  // sort: new campaign leads first, then late, then follow-ups, red, birthdays, yellow, signings, matches, shares, no contact, green
  const PRI = { fu: 1, bday: 3, sign: 5, match: 6, share: 6, nocontact: 7 };
  const pri = (r) => r.kind === 'newlead' ? -1 : r.late ? 0 : r.tone ? { r: 2, y: 4, g: 8 }[r.tone] : PRI[r.kind];

  /**
   * in = { lead, owner (deals with .contact), calls, marks, signing, shares, matches (Match.all, not dismissed), settings, greenAt, now }
   * day = the day on screen, today = the real today. Past days have no rows (see doneOn).
   */
  function rows(input, day, today) {
    if (day < today || weekend(day)) return [];   // nothing shows on a weekend day: it waits for Sunday
    const s = settingsOf(input.settings), goLive = s.go_live || today, now = input.now || new Date();
    const marks = new Map((input.marks || []).map(m => [m.key, m]));
    const out = [];
    const contacts = new Map();
    const active = { lead: [], owner: [] };
    for (const module of ['lead', 'owner']) for (const d of input[module] || []) {
      if (d.contact) contacts.set(d.contact_id || d.contact.id, d.contact);
      if (d.status === 'active') active[module].push(d);
    }
    const dealOf = (module, id) => (input[module] || []).find(d => d.id === id);
    // visible on this day? today: due by now and not past its last day; a future day: exactly its due day
    const add = (r) => {
      const m = marks.get(r.key);
      if (isActiveMark(m, day)) return;
      if (r.due < goLive) r.due = goLive;   // nothing was late before "היום" existed
      if (m && m.status === 'snoozed' && m.until > r.due) r.due = m.until;   // "אחר כך" moves the row, it is not late
      r.due = workday(r.due); if (r.until && r.until < r.due) r.until = r.due;   // Friday / Saturday → Sunday, not late on it
      if (day === today ? r.due > today || (r.until && today > r.until) : r.due !== day) return;
      r.late = day === today && r.due < today;
      r.pri = pri(r);
      out.push(r);
    };
    const calls = input.calls || [];
    const lastCall = new Map(), openFu = new Map();
    for (const c of calls) {
      if (!lastCall.has(c.contact_id) || c.at > lastCall.get(c.contact_id)) lastCall.set(c.contact_id, c.at);
      if (c.fu_date && !c.fu_closed_at) openFu.set(c.contact_id, c);
    }
    const firstDeal = (cid) => { for (const module of ['lead', 'owner']) { const d = active[module].find(x => x.contact_id === cid); if (d) return { module, deal: d }; } return {}; };

    // a lead from a Meta form (032): stays at the top until ✓
    for (const x of input.campaigns || []) {
      const d = active.lead.find(l => l.id === x.lead_deal_id); if (!d) continue;   // archived, moved or deleted
      const came = localISO(x.received_at);
      add({ kind: 'newlead', key: `newlead:${x.id}`, contactId: d.contact_id, contact: d.contact, module: 'lead', deal: d, camp: x, due: came, date: came });
    }
    // follow-up ("פולואפ") from the call log
    for (const c of openFu.values()) {
      const contact = contacts.get(c.contact_id); if (!contact) continue;
      const own = c.deal_module && c.deal_id && dealOf(c.deal_module, c.deal_id);
      add({ kind: 'fu', key: `fu:${c.id}:${c.fu_date}`, contactId: c.contact_id, contact, call: c, due: c.fu_date, date: c.fu_date,
        ...(own ? { module: c.deal_module, deal: own } : firstDeal(c.contact_id)) });
    }
    // birthday: shows on the day, stays (red) for a week if not done
    const bdays = new Set();
    for (const module of ['lead', 'owner']) for (const d of active[module]) {
      const c = d.contact; if (!c?.birth_day || !c?.birth_month || bdays.has(d.contact_id)) continue;
      bdays.add(d.contact_id);
      const y = +day.slice(0, 4); let occ = birthday(y, c.birth_month, c.birth_day);
      if (occ > day) occ = birthday(y - 1, c.birth_month, c.birth_day);
      add({ kind: 'bday', key: `bday:${d.contact_id}:${occ.slice(0, 4)}`, contactId: d.contact_id, contact: c, module, deal: d, due: occ, until: addDays(occ, 7), date: occ });
    }
    // deadline / end of exclusivity: one row per source; it appears at the first level and takes the colour of the level reached.
    // ✓ closes every level reached so far; the next level brings it back. A changed date is a new reminder (the date is in the key).
    const levelled = (kind, levels, end, base, extra) => {
      const left = diff(end, day); if (left > levels[0] || left < -7) return;
      let reached = 0; while (reached < 2 && left <= levels[reached + 1]) reached++;
      const keyAt = (i) => `${base}:${levels[i]}`;
      // today: late since the first level that was not ✓; a future day shows the level that starts on it
      let first = reached; while (day === today && first > 0 && marks.get(keyAt(first - 1))?.status !== 'done') first--;
      add({ kind, key: keyAt(reached), level: levels[reached], due: addDays(end, -levels[first]), until: addDays(end, 7), date: end, daysLeft: left, tone: tone(left, levels), ...extra });
    };
    for (const d of active.lead) if (!d.is_draft && d.needed_by) {
      levelled('deadline', s.deadline, d.needed_by, `deadline:${d.id}:${d.needed_by}`, { contactId: d.contact_id, contact: d.contact, module: 'lead', deal: d });
    }
    const signing = input.signing || [];
    const lastOwnerOrder = new Map();
    // only agreements with exclusivity (020: excl_months 0 = brokerage only; null = older ones, 3 months from signing)
    for (const r of signing) if (r.kind === 'owner_order' && r.status === 'signed' && r.signed_at && r.excl_months !== 0) {
      const p = lastOwnerOrder.get(r.owner_deal_id); if (!p || r.signed_at > p.signed_at) lastOwnerOrder.set(r.owner_deal_id, r);
    }
    for (const r of lastOwnerOrder.values()) {
      const d = active.owner.find(x => x.id === r.owner_deal_id); if (!d) continue;
      const signed = localISO(r.signed_at), end = addMonths(r.excl_start || signed, r.excl_months || 3);
      levelled('excl', s.excl, end, `excl:${r.id}:${signed}`, { contactId: d.contact_id, contact: d.contact, module: 'owner', deal: d, req: r });
    }
    // a signing link still waiting 2 days after it was sent (and not expired)
    for (const r of signing) if ((r.status === 'sent' || r.status === 'opened') && new Date(r.expires_at) > now && r.sent_at) {
      const o = dealOf('owner', r.owner_deal_id), l = r.lead_deal_id && dealOf('lead', r.lead_deal_id);
      const cid = r.contact_id || o?.contact_id, contact = contacts.get(cid) || r.contact; if (!contact) continue;
      const sent = localISO(r.sent_at);
      add({ kind: 'sign', key: `sign:${r.id}`, contactId: cid, contact, req: r, due: addDays(sent, 2), until: localISO(r.expires_at), date: sent,
        ...(l && l.status === 'active' ? { module: 'lead', deal: l } : o ? { module: 'owner', deal: o } : {}) });
    }
    // a new strong match (one of its deals came in after go-live), one row per lead: the best one + how many more
    const byLead = new Map();
    for (const m of input.matches || []) {
      if (m.inProgress || m.dismissed || (m.score ?? 0) < (input.greenAt ?? 75)) continue;
      const newer = [localISO(m.lead.created_at), localISO(m.owner.created_at)].sort()[1];
      if (!newer || newer < goLive) continue;   // deals from go-live day on
      const key = `match:${m.lead.id}:${m.owner.id}`; if (isActiveMark(marks.get(key), day)) continue;
      const g = byLead.get(m.lead.id) || { list: [], due: newer }; g.list.push({ m, key }); if (newer < g.due) g.due = newer; byLead.set(m.lead.id, g);
    }
    for (const [lid, g] of byLead) {
      g.list.sort((a, b) => b.m.score - a.m.score);
      const l = g.list[0].m.lead;
      add({ kind: 'match', key: g.list[0].key, keys: g.list.map(x => x.key), match: g.list[0].m, more: g.list.length - 1,
        contactId: l.contact_id, contact: l.contact, module: 'lead', deal: dealOf('lead', lid) || l, due: g.due, date: null });
    }
    // a property shared with a lead and not opened after 2 days, one row per lead (shares older than a week before go-live are ignored)
    const shareGroups = new Map();
    for (const x of input.shares || []) {
      if (x.first_opened_at) continue;
      const l = active.lead.find(d => d.id === x.lead_deal_id); if (!l) continue;
      const made = localISO(x.created_at); if (!made || made < addDays(goLive, -7)) continue;
      // only shares due on this day join the row: a share sent today is not closed with an old one
      const due = workday(addDays(made, 2)); if (day === today ? due > today || today > addDays(due, 30) : due !== day) continue;
      const key = `share:${x.id}`; if (isActiveMark(marks.get(key), day)) continue;
      const g = shareGroups.get(l.id) || { lead: l, list: [], due: addDays(made, 2) }; g.list.push({ x, key });
      if (addDays(made, 2) < g.due) g.due = addDays(made, 2); shareGroups.set(l.id, g);
    }
    for (const g of shareGroups.values()) {
      add({ kind: 'share', key: g.list[0].key, keys: g.list.map(x => x.key), shares: g.list.map(x => x.x), contactId: g.lead.contact_id, contact: g.lead.contact,
        module: 'lead', deal: g.lead, due: g.due, until: addDays(g.due, 30), date: addDays(g.due, -2) });
    }
    // no contact: one row per person, the shorter cadence wins; counts from the last call, or from go-live (spread) / when the person came in
    const people = new Map();
    for (const module of ['lead', 'owner']) for (const d of active[module]) {
      if (d.is_draft) continue;
      const p = people.get(d.contact_id) || { cadence: Infinity, start: localISO(d.contact?.created_at) || goLive };
      if (s[module] < p.cadence) Object.assign(p, { cadence: s[module], module, deal: d, contact: d.contact });
      const made = localISO(d.created_at); if (made && made > p.start) p.start = made;
      people.set(d.contact_id, p);
    }
    for (const [cid, p] of people) {
      if (openFu.has(cid)) continue;   // a follow-up is already planned
      const last = lastCall.get(cid);
      // loaded from a file (many at once): spread over the second half of the first cycle and a bit beyond, not all on one day
      const due = last ? addDays(last, p.cadence) : p.contact?.import_id ? addDays(p.start, Math.ceil(p.cadence / 2) + spread(cid, p.cadence))
        : p.start > goLive ? addDays(p.start, p.cadence) : addDays(goLive, spread(cid, p.cadence));
      add({ kind: 'nocontact', key: `nocontact:${cid}:${due}`, contactId: cid, contact: p.contact, module: p.module, deal: p.deal, due, date: null, last: last || null, cadence: p.cadence });
    }
    return out.sort((a, b) => a.pri - b.pri || String(a.date || '9').localeCompare(String(b.date || '9')) || String(a.contact?.name || '').localeCompare(String(b.contact?.name || ''), 'he'));
  }

  // what was done on a day: ✓ marks (with the label saved then) and calls logged that day, one line per person and thing
  function doneOn(input, day) {
    const out = [], seen = new Set();
    for (const m of input.marks || []) if (m.status === 'done' && localISO(m.done_at) === day) { out.push({ contactId: m.contact_id, label: m.label || '', at: m.done_at }); seen.add(m.contact_id); }
    for (const c of input.calls || []) if (c.at === day && !seen.has(c.contact_id)) out.push({ contactId: c.contact_id, label: c.type, at: c.created_at });
    return out.sort((a, b) => String(b.at).localeCompare(String(a.at)));
  }

  const Today = { DEFAULTS, settingsOf, rows, doneOn, isActiveMark, addDays, diff, addMonths, weekend, workday };
  if (typeof module !== 'undefined' && module.exports) module.exports = Today; else window.Today = Today;
})();
