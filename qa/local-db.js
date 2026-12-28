// QA only: in-memory stand-in for the Supabase data layer, injected by Playwright (window.PL_TEST_DB).
// Mirrors the RPC semantics in supabase/schema.sql (phone upsert, atomic save, idempotent id, yield).
(() => {
  const TEST_USER = { email: 'qa@prime.test', password: 'qa-pass-1234' };
  const now = () => new Date().toISOString();
  const id = () => crypto.randomUUID();
  const clone = (x) => JSON.parse(JSON.stringify(x));
  const norm = (raw) => {
    let d = String(raw || '').replace(/[\s\-().]/g, '').replace(/^\+/, '');
    if (d.startsWith('00972')) d = '0' + d.slice(5); else if (d.startsWith('972')) d = '0' + d.slice(3);
    if (!/^05\d{8}$/.test(d)) throw new Error('מספר נייד צריך להכיל 10 ספרות ולהתחיל ב-05');
    return d.slice(0, 3) + '-' + d.slice(3);
  };
  const seedOpts = { lead_need: ['לקנות', 'לשכור', 'להשכיר', 'להשקעה'],
    lead_purpose: ['תעשייה קלה', 'תעשייה כבדה', 'משרדים', 'מסחר / חנות', 'פרטי', 'מרלוג', 'מחסן'],
    owner_purpose: ['מחסן', 'תעשייה', 'מסחר', 'חנות'],
    category: ['רכב', 'לוגיסטיקה / אחסנה', 'אופנה', 'בנקים', 'בתי קפה', 'קוסמטיקה', 'הנעלה', 'חברים', 'חד״כ', 'חניונים', 'חשמל', 'יזמים - בניה', 'סטוקים'],
    lead_source: ['פייסבוק', 'חבר המליץ', 'גוגל', 'יד 2', 'מדלן', 'מניבים', 'ChatGPT'] };
  const db = { options: [], fields: [], contacts: [], lead: [], owner: [], signing: [], notifications: [], dismissals: [], shares: [], progress: [], docs: [],
    matchSettings: { version: 1, weights: { category: 25, area: 25, purpose: 20, size: 15, budget: 15, height: 0, yield: 0 }, must: { deal_type: true, category: false, area: false, purpose: false } } };
  const todayLocal = () => { const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 10); };
  // "היום" went live 40 days ago, so every seeded client is already due for "no contact"
  Object.assign(db, { contactCalls: [], marks: [], todaySettings: { lead: 30, owner: 14, deadline: [14, 7, 3], excl: [14, 7, 3],
    go_live: new Date(Date.now() - 40 * 864e5).toISOString().slice(0, 10) } });
  let agreementNo = 76773;
  for (const [k, vs] of Object.entries(seedOpts)) vs.forEach((v, i) => db.options.push({ id: id(), list_key: k, value: v, sort: (i + 1) * 10, created_at: now() }));
  const opt = (k, v) => db.options.find(o => o.list_key === k && o.value === v).id;
  const contact = (phone, name, entity_type, company_name = null) => { const c = { id: id(), phone, name, entity_type, company_name, created_at: now() }; db.contacts.push(c); return c.id; };
  const c1 = contact('054-1110001', 'יוסי אברהם', 'company', 'אברהם לוגיסטיקה בע"מ');
  const c2 = contact('052-1110002', 'מירב כהן', 'private');
  const c3 = contact('050-1110003', 'דוד לוי', 'company', 'לוי מתכות');
  db.lead.push(
    { id: id(), contact_id: c1, lead_date: '2026-09-14', need_id: opt('lead_need', 'לשכור'), purpose_id: opt('lead_purpose', 'מרלוג'), size_value: 150, size_unit: 'sqm', lat: 31.61, lng: 34.7642, radius_m: 5000, height_m: 9, notes: 'רמפת פריקה', budget_value: 45, budget_kind: 'per_sqm', needed_by: '2026-12-01', status: 'active', closed_at: null, custom: {}, created_at: '2026-09-14T08:00:00Z' },
    { id: id(), contact_id: c1, lead_date: '2026-10-02', need_id: opt('lead_need', 'להשקעה'), purpose_id: opt('lead_purpose', 'מסחר / חנות'), size_value: 450, size_unit: 'sqm', lat: 31.668, lng: 34.574, radius_m: 8000, height_m: 4, notes: null, budget_value: 4500000, budget_kind: 'total', needed_by: '2027-03-01', status: 'active', closed_at: null, custom: {}, created_at: '2026-10-02T08:00:00Z' },
    { id: id(), contact_id: c3, lead_date: '2026-07-12', need_id: opt('lead_need', 'לשכור'), purpose_id: opt('lead_purpose', 'משרדים'), size_value: 60, size_unit: 'sqm', lat: 31.665, lng: 34.578, radius_m: 3000, height_m: 3, notes: null, budget_value: 3500, budget_kind: 'total', needed_by: '2026-09-01', status: 'closed', closed_at: '2026-08-28T07:00:00Z', custom: {}, created_at: '2026-07-12T08:00:00Z' });
  db.owner.push(
    { id: id(), contact_id: c2, purpose_id: opt('owner_purpose', 'חנות'), built_sqm: 120, plot_sqm: 150, lat: 31.609, lng: 34.771, address: 'שדרות לכיש 40, קריית גת', description: 'חנות ברחוב ראשי', deal_kind: 'rent', asking_price: 2400000, is_rented: true, monthly_rent: 13000, yield_pct: 6.5, ai_price_per_sqm: null, status: 'active', closed_at: null, custom: {}, created_at: '2026-09-01T08:00:00Z' });

  let session = null;
  try { if (sessionStorage.getItem('pl-qa-session')) session = { user: { id: 'qa' } }; } catch {}
  const join = (rows) => rows.map(r => ({ ...clone(r), contact: clone({ ...(window.PL_TEST_NO_030 ? {} : { bc_optout_at: null }), ...db.contacts.find(c => c.id === r.contact_id) }) }));
  const upsertContact = (c) => {
    // 026: a contact without a mobile is saved by its id; it may get a mobile later (same contact)
    // 031: no mobile but a valid extra phone: a new client (c.id from the form), or the mobile is taken off an existing one
    let own = c.id && db.contacts.find(x => x.id === c.id && (!x.phone || (c.remove_mobile && c.phone2)));
    if (!own && c.no_mobile && c.phone2 && c.id && !db.contacts.some(x => x.id === c.id)) db.contacts.push(own = { id: c.id, created_at: now() });
    if (!String(c.phone || '').trim() && !own) norm('');
    if (own && c.no_mobile && c.phone2) own.phone = null;
    const phone = String(c.phone || '').trim() ? norm(c.phone) : null;
    if (!c.name?.trim()) throw new Error('name required');
    if (c.entity_type === 'company' && !c.company_name?.trim()) throw new Error('company required');
    let row = own && (!phone || !db.contacts.some(x => x.phone === phone)) ? Object.assign(own, phone ? { phone } : {}) : db.contacts.find(x => x.phone === phone);
    if (!row) { row = { id: id(), phone, created_at: now() }; db.contacts.push(row); }
    const t = c.entity_type || 'private';
    Object.assign(row, { name: c.name.trim(), entity_type: t, company_name: t === 'company' ? c.company_name.trim() : null,
      company_number: t === 'company' ? (('company_number' in c) ? c.company_number : row.company_number) || null : null,
      broker_license: t === 'broker' ? (('broker_license' in c) ? c.broker_license : row.broker_license) || null : null });
    if ('lead_source_id' in c) row.lead_source_id = c.lead_source_id || null;
    if ('email' in c) row.email = (c.email || '').trim().toLowerCase() || null;
    if ('phone2' in c) row.phone2 = c.phone2 || null;
    if ('address' in c) { const a = (c.address || '').trim() || null; const pt = a && c.address_lat != null && c.address_lng != null;
      Object.assign(row, { address: a, address_city: a ? c.address_city || null : null, address_lat: pt ? +c.address_lat : null, address_lng: pt ? +c.address_lng : null }); }
    if ('birth_month' in c) {   // same rule as contacts_birthday_check (018)
      const m = c.birth_month || null, d = m ? c.birth_day || null : null, y = m ? c.birth_year || null : null;
      if (m && (!d || d > new Date(y || 2000, m, 0).getDate())) throw new Error('violates check constraint "contacts_birthday_check"');
      Object.assign(row, { birth_month: m, birth_day: d, birth_year: y }); }
    return row.id;
  };
  const delay = () => new Promise(r => setTimeout(r, 60));
  window.PL_TEST_DB = {
    calls: [],
    async session() { return session; },
    onAuth() {},
    async signIn(email, password) { await delay();
      if (email !== TEST_USER.email || password !== TEST_USER.password) throw new Error('Invalid login credentials');
      session = { user: { id: 'qa' } }; try { sessionStorage.setItem('pl-qa-session', '1'); } catch {} },
    async changePassword(pw) { await delay(); if (pw === TEST_USER.password) throw new Error('New password should be different from the old password.'); TEST_USER.password = pw; },
    async signOut() { session = null; try { sessionStorage.removeItem('pl-qa-session'); } catch {} },
    async isMember() { return true; },
    async loadAll() { await delay(); return { options: clone(db.options), fields: clone(db.fields), lead: join(db.lead), owner: join(db.owner) }; },
    // signing (009_signing.sql semantics: address words rejected, bell notifications)
    async loadSigning() { await delay();
      return { signing: db.signing.map(r => ({ ...clone(r), contact: clone(db.contacts.find(c => c.id === r.contact_id)) })),
        notifications: clone([...db.notifications].sort((a, b) => b.created_at.localeCompare(a.created_at))) }; },
    async createSigning(p) { await delay(); this.calls.push({ signing: clone(p) });
      // 028: a lead's order on several properties (owner_deal_ids), a property for sale AND rent ('both': two fees)
      const ids = Array.isArray(p.owner_deal_ids) ? p.owner_deal_ids : null;
      if (ids && (!ids.length || ids.length > 20 || new Set(ids).size !== ids.length || !p.lead_id)) throw new Error('owner_deal_ids');
      const deal = db.owner.find(d => d.id === (ids ? ids[0] : p.owner_deal_id)); if (!deal) throw new Error('deal not found');
      const kind = p.kind || 'client_order', coop = kind === 'broker_coop', own = kind === 'owner_order';
      const both = (d) => d.deal_kind === 'both';
      const sale = (d) => d.deal_kind === 'sale' || both(d) ? d.asking_price : null, rent = (d) => d.deal_kind === 'rent' ? d.asking_price : both(d) ? d.asking_rent : null;
      if (own && both(deal)) { if (!(p.fee_sale > 0 && p.fee_sale <= 100 && p.fee_rent > 0 && p.fee_rent <= 12)) throw new Error('יש למלא דמי תיווך למכירה ולהשכרה'); p = { ...p, fee_value: p.fee_sale }; }
      const props = ids ? ids.map(x => db.owner.find(d => d.id === x)) : [deal];
      if (props.some(d => !d || (ids && ids.length > 1 && d.status !== 'active'))) throw new Error('אחד הנכסים כבר לא פעיל');
      const hasS = props.some(d => d.deal_kind !== 'rent'), hasR = props.some(d => d.deal_kind !== 'sale');
      if (ids && ((hasS && !(p.fee_sale > 0)) || (hasR && !(p.fee_rent > 0)))) throw new Error('יש למלא דמי תיווך');
      const optVal = (oid) => db.options.find(o => o.id === oid)?.value || null;
      const teaserOf = (d) => ({ purpose: optVal(d.purpose_id), built_sqm: d.built_sqm, plot_sqm: d.plot_sqm, deal_kind: d.deal_kind, sale_price: sale(d), monthly_rent: rent(d) });
      if (coop && !['shared', 'each_side', 'referral'].includes(p.coop_type)) throw new Error('coop_type required');
      if (own && !(p.fee_value > 0 && p.fee_value <= 100)) throw new Error('יש למלא דמי תיווך');
      if (own && deal.deal_kind === 'rent' && p.fee_value > 12) throw new Error('דמי תיווך בהשכרה: עד 12 חודשי שכירות');
      // 020: brokerage only (0) or exclusivity 3 / 6 / 9 months from a start today or later
      const em = own && p.excl_months != null ? p.excl_months : null;
      if (em != null && ![0, 3, 6, 9].includes(em)) throw new Error('תקופת בלעדיות: 3, 6 או 9 חודשים');
      if (em > 0 && !/^\d{4}-\d\d-\d\d$/.test(p.excl_start || '')) throw new Error('יש לבחור תאריך התחלה לבלעדיות');
      if (em > 0 && p.excl_start < new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date())) throw new Error('תאריך ההתחלה של הבלעדיות לא יכול להיות לפני היום');
      const purpose = db.options.find(o => o.id === deal.purpose_id)?.value || null;
      const words = String(deal.address || '').split(/[\s,]+/).filter(w => w.length >= 3 && !/\d/.test(w));
      if (!own && p.teaser_text && words.some(w => p.teaser_text.includes(w))) throw new Error('הטקסט מכיל את הכתובת');
      let c, lead = null, draft = false;
      if (own) c = db.contacts.find(x => x.id === deal.contact_id);
      else if (!coop && p.lead_id) {
        lead = db.lead.find(l => l.id === p.lead_id); if (!lead) throw new Error('lead not found');
        c = db.contacts.find(x => x.id === lead.contact_id);
      } else {
        const phone = norm(p.contact.phone);
        c = db.contacts.find(x => x.phone === phone);
        if (!c) { c = { id: id(), phone, name: p.contact.name.trim(), entity_type: coop ? 'broker' : 'private', company_name: null, created_at: now() }; db.contacts.push(c); }
        if (!coop) {
          lead = db.lead.find(l => l.contact_id === c.id && l.status === 'active');
          if (!lead) { draft = true;
            const need = db.options.find(o => o.list_key === 'lead_need' && o.value === (deal.deal_kind === 'rent' ? 'לשכור' : 'לקנות'));
            const purp = db.options.find(o => o.list_key === 'lead_purpose' && o.value === purpose);
            lead = { id: id(), contact_id: c.id, lead_date: now().slice(0, 10), need_id: need?.id || null, need_ids: need ? [need.id] : [],
              purpose_id: purp?.id || null, purpose_ids: purp ? [purp.id] : [], notes: `נוצר מהחתמה על נכס: ${deal.address}`,
              status: 'active', closed_at: null, custom: {}, is_draft: true, created_at: now() };
            db.lead.push(lead); }
        }
      }
      const r = { id: id(), token: 'tok' + Math.random().toString(36).slice(2), agreement_no: agreementNo++, kind, coop_type: coop ? p.coop_type : null,
        coop_notes: coop ? p.coop_notes || null : null, owner_deal_id: deal.id, contact_id: c.id, lead_deal_id: lead?.id || null,
        status: 'sent', sent_at: now(), first_opened_at: null, signed_at: null, expires_at: new Date(Date.now() + 14 * 864e5).toISOString(),
        signer_full_name: null, signer_id_number: null, signer_license: null, pdf_path: null, fee_value: own ? p.fee_value : null, address_snapshot: deal.address,
        excl_months: em, excl_start: em > 0 ? p.excl_start : null,
        teaser_snapshot: { ...teaserOf(deal), teaser_text: own ? null : p.teaser_text,
          ...(own ? { sale_price: ['sale', 'both'].includes(deal.deal_kind) ? p.price : null, monthly_rent: both(deal) ? p.rent_price || rent(deal) : deal.deal_kind === 'rent' ? p.price : null } : {}) },
        fee_sale: own ? (both(deal) ? p.fee_sale : null) : kind === 'client_order' && hasS ? p.fee_sale ?? null : null,
        fee_rent: own ? (both(deal) ? p.fee_rent : null) : kind === 'client_order' && hasR ? p.fee_rent ?? null : null,
        items: ids && ids.length > 1 ? props.map(d => ({ owner_deal_id: d.id, address: d.address, teaser: teaserOf(d) })) : null };
      db.signing.push(r);
      db.notifications.push({ id: id(), type: 'signing_sent', title: `נוצר קישור להחתמה עבור ${c.name}`, body: r.items ? `${r.items.length} נכסים` : null,
        link: r.items ? `#/m/lead/${lead.id}` : `#/m/owner/${deal.id}`, signing_request_id: r.id, read_at: null, created_at: now() });
      return { id: r.id, token: r.token, agreement_no: r.agreement_no, contact_id: c.id, lead_id: lead?.id || null, draft_created: draft }; },
    // shares (014_owner_share.sql semantics: photos must belong to the property; a new phone → a draft lead)
    async loadShares() { await delay(); return clone([...db.shares].sort((a, b) => b.created_at.localeCompare(a.created_at))); },
    async createShare(p) { await delay(); this.calls.push({ share: clone(p) });
      const deal = db.owner.find(d => d.id === p.owner_deal_id); if (!deal) throw new Error('deal not found');
      if (deal.status !== 'active') throw new Error('הנכס בארכיון');
      const paths = (deal.photos || []).map(x => x.path);
      if ((p.photos || []).some(x => !paths.includes(x))) throw new Error('תמונה לא שייכת לנכס');
      let lead = null, c, draft = false;
      if (p.lead_id) { lead = db.lead.find(l => l.id === p.lead_id); if (!lead) throw new Error('lead not found'); c = db.contacts.find(x => x.id === lead.contact_id); }
      else {
        const phone = norm(p.contact.phone); c = db.contacts.find(x => x.phone === phone);
        if (!c) { c = { id: id(), phone, name: p.contact.name.trim(), entity_type: 'private', company_name: null, created_at: now() }; db.contacts.push(c); }
        lead = db.lead.find(l => l.contact_id === c.id);
        if (!lead) { draft = true; lead = { id: id(), contact_id: c.id, lead_date: now().slice(0, 10), need_ids: [], purpose_ids: [], notes: `נוצר משיתוף נכס: ${deal.address}`,
          status: 'active', closed_at: null, custom: {}, is_draft: true, created_at: now() }; db.lead.push(lead); }
      }
      const r = { id: id(), token: 'shr' + Math.random().toString(36).slice(2), owner_deal_id: deal.id, lead_deal_id: lead.id, contact_id: c.id,
        photos: (p.photos || []).map(x => ({ path: x })), created_at: now(), first_opened_at: null };
      db.shares.push(r);
      return { id: r.id, token: r.token, lead_id: lead.id, contact_id: c.id, draft_created: draft }; },
    // "היום" (019_today.sql semantics); window.PL_TEST_NO_TODAY = true → as if 019 was not run yet
    async loadToday() { await delay(); if (window.PL_TEST_NO_TODAY) throw Object.assign(new Error('relation "contact_calls" does not exist'), { code: '42P01' });
      if (window.PL_TEST_TODAY_FAIL) throw new Error('Failed to fetch');
      return { calls: clone([...db.contactCalls].sort((a, b) => (b.at + b.created_at).localeCompare(a.at + a.created_at))), marks: clone(db.marks), todaySettings: clone(db.todaySettings) }; },
    async callSave(p) { await delay(); this.calls.push({ callSave: clone(p) });
      if (!db.contacts.some(c => c.id === p.contact_id)) throw new Error('איש הקשר לא נמצא');
      const open = (x) => x.contact_id === p.contact_id && x.fu_date && !x.fu_closed_at;
      const fu = p.fu_date || null, what = fu ? (p.fu_what || '').trim() || null : null, text = (p.text || '').trim() || null;
      if (!p.id) {
        if (fu || p.closes_fu !== false) db.contactCalls.filter(open).forEach(x => { x.fu_closed_at = now(); });
        const r = { id: id(), contact_id: p.contact_id, deal_module: p.deal_module || null, deal_id: p.deal_id || null, at: todayLocal(), type: p.type, text, fu_date: fu, fu_what: what, fu_closed_at: null, created_at: now() };
        db.contactCalls.push(r); return clone(r);
      }
      const r = db.contactCalls.find(x => x.id === p.id && x.contact_id === p.contact_id); if (!r) throw new Error('הסיכום לא נמצא');
      if (fu && (r.fu_date !== fu || !r.fu_closed_at)) db.contactCalls.filter(x => open(x) && x.id !== r.id).forEach(x => { x.fu_closed_at = now(); });
      Object.assign(r, { type: p.type, text, fu_closed_at: !fu ? null : r.fu_date !== fu ? null : r.fu_closed_at, fu_date: fu, fu_what: what }); return clone(r); },
    async callDelete(cid) { await delay(); const r = db.contactCalls.find(x => x.id === cid); db.contactCalls = db.contactCalls.filter(x => x.id !== cid); return clone(r || null); },
    async callRestore(row) { await delay(); if (db.contactCalls.some(x => x.id === row.id)) return null;
      const r = clone(row); if (r.fu_date && !r.fu_closed_at && db.contactCalls.some(x => x.contact_id === r.contact_id && x.fu_date && !x.fu_closed_at)) r.fu_closed_at = now();
      db.contactCalls.push(r); return clone(r); },
    async callCloseFu(cid, closed) { await delay(); const r = db.contactCalls.find(x => x.id === cid && x.fu_date);
      if (r && (closed || !db.contactCalls.some(x => x.contact_id === r.contact_id && x.id !== r.id && x.fu_date && !x.fu_closed_at))) r.fu_closed_at = closed ? now() : null; return clone(r || null); },
    async loadCampaigns() { await delay(); if (window.PL_TEST_NO_032) throw Object.assign(new Error('relation "campaign_leads" does not exist'), { code: 'PGRST205' }); return clone((db.campaigns || []).filter(x => x.lead_deal_id)); },
    async markSet(p) { await delay(); this.calls.push({ markSet: clone(p) });
      if (!/^(fu|bday|deadline|excl|sign|match|share|nocontact|newlead):[0-9a-f:|.-]{1,200}$/.test(p.key)) throw new Error('violates check constraint "today_marks_key_check"');
      if (p.status === 'snoozed' && !(p.until >= todayLocal())) throw new Error('תאריך לא תקין');
      db.marks = db.marks.filter(m => m.key !== p.key);
      const r = { key: p.key, status: p.status, until: p.status === 'snoozed' ? p.until : null, label: p.label || null, contact_id: p.contact_id || null, done_at: now() };
      db.marks.push(r); return clone(r); },
    async markClear(key) { await delay(); db.marks = db.marks.filter(m => m.key !== key); },
    async todayDone(p) { await delay(); this.calls.push({ todayDone: clone(p) });
      const snap = clone({ c: db.contactCalls, m: db.marks });   // all or nothing, like the SQL transaction
      try { const call = p.call ? await this.callSave(p.call) : null; for (const m of p.marks) await this.markSet(m); return call; }
      catch (e) { db.contactCalls = snap.c; db.marks = snap.m; throw e; } },
    async todayUndo(p) { await delay(); db.marks = db.marks.filter(m => !p.keys.includes(m.key));
      if (p.call_id) db.contactCalls = db.contactCalls.filter(x => x.id !== p.call_id);
      if (p.reopen_fu) await this.callCloseFu(p.reopen_fu, false); },
    async saveTodaySettings(p) { await delay(); this.calls.push({ todaySettings: clone(p) });
      db.todaySettings = { lead: p.lead, owner: p.owner, deadline: p.deadline, excl: p.excl, go_live: db.todaySettings.go_live }; return clone(db.todaySettings); },
    // the calendar (022_meetings.sql semantics); window.PL_TEST_NO_MEET = true → as if 022 was not run yet
    async loadMeetings() { await delay(); if (window.PL_TEST_NO_MEET) throw Object.assign(new Error('relation "meetings" does not exist'), { code: '42P01' });
      return clone([...(db.meetings || [])].sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time))); },
    async meetingSave(p) { await delay(); this.calls.push({ meetingSave: clone(p) }); db.meetings ||= [];
      if (!db.contacts.some(c => c.id === p.contact_id)) throw new Error('איש הקשר לא נמצא');
      if (!p.date || !p.time || !(p.dur >= 5 && p.dur <= 720)) throw new Error('מועד לא תקין');
      let r = db.meetings.find(x => x.id === p.id);
      if (!r) { r = { id: p.id, done_at: null, call_id: null, created_at: now() }; db.meetings.push(r); }
      Object.assign(r, { contact_id: p.contact_id, date: p.date, time: p.time + ':00', dur: p.dur, place: (p.place || '').trim() || null, note: (p.note || '').trim() || null });
      return clone(r); },
    async meetingDelete(mid) { await delay(); const r = (db.meetings || []).find(x => x.id === mid); db.meetings = (db.meetings || []).filter(x => x.id !== mid); return clone(r || null); },
    async meetingRestore(row) { await delay(); if (db.meetings.some(x => x.id === row.id)) return null; db.meetings.push(clone(row)); return clone(row); },
    async meetingDone(p) { await delay(); this.calls.push({ meetingDone: clone(p) });
      const m = (db.meetings || []).find(x => x.id === p.id); if (!m) throw new Error('הפגישה לא נמצאה');
      if (m.done_at) throw new Error('הפגישה כבר סומנה');
      if (p.call?.contact_id !== m.contact_id || p.call?.type !== 'פגישה' || p.call?.id) throw new Error('בקשה לא תקינה');
      const call = await this.callSave(p.call); Object.assign(m, { done_at: now(), call_id: call.id }); return { meeting: clone(m), call }; },
    async bulkDone(p) { await delay(); this.calls.push({ bulkDone: clone(p) });
      const snap = clone({ c: db.contactCalls, m: db.marks, g: db.meetings || [] });   // all or nothing
      try { const calls = []; for (const x of p.rows || []) calls.push(await this.todayDone(x)); const meetings = []; for (const x of p.meetings || []) meetings.push(await this.meetingDone(x)); return { calls, meetings }; }
      catch (e) { db.contactCalls = snap.c; db.marks = snap.m; db.meetings = snap.g; throw e; } },
    async bulkUndo(p) { await delay(); this.calls.push({ bulkUndo: clone(p) });
      for (const x of p.meetings || []) { const m = (db.meetings || []).find(y => y.id === x.id); if (!m) continue;
        if (m.call_id) db.contactCalls = db.contactCalls.filter(c => c.id !== m.call_id); Object.assign(m, { done_at: null, call_id: null });
        if (x.reopen_fu) await this.callCloseFu(x.reopen_fu, false); }
      for (const x of p.rows || []) await this.todayUndo(x); },
    _meet(m) { db.meetings ||= []; const r = { id: id(), dur: 60, place: null, note: null, done_at: null, call_id: null, created_at: now(), ...m }; r.time = r.time.length === 5 ? r.time + ':00' : r.time; db.meetings.push(r); return r.id; },
    async loadMatches() { await delay(); return { matchSettings: clone(db.matchSettings), priceEstimate: clone(db.priceEstimate ?? null), dismissals: clone(db.dismissals), progress: clone(db.progress) }; },
    async progressMatch(l, o, since = null) { await delay(); this.calls.push({ progress: [l, o, since] });
      let r = db.progress.find(x => x.lead_deal_id === l && x.owner_deal_id === o);
      if (!r) { r = { lead_deal_id: l, owner_deal_id: o, since: since || now() }; db.progress.push(r); } return r.since; },
    async unprogressMatch(l, o) { await delay(); this.calls.push({ unprogress: [l, o] }); db.progress = db.progress.filter(x => !(x.lead_deal_id === l && x.owner_deal_id === o)); },
    // documents (018): storage stand-in in this.files; doc_add needs the uploaded object, size from it
    docBlobs: new Map(),
    async loadDocs() { await delay(); return clone(db.docs); },
    async uploadDoc(path, file, type) { await delay(); this.calls.push({ uploadDoc: path, type }); if (window.PL_TEST_FAIL_NEXT_DOC) { window.PL_TEST_FAIL_NEXT_DOC = false; throw new Error('network'); } this.docBlobs.set(path, file.size); },
    async addDoc(p) { await delay();
      if (!this.docBlobs.has(p.path)) throw new Error('הקובץ לא הועלה');
      if (!new RegExp(`^${p.owner_deal_id}/[0-9a-f-]{36}\\.(pdf|ppt|pptx|doc|docx)$`).test(p.path)) throw new Error('סוג קובץ לא נתמך');
      const same = db.docs.find(x => x.path === p.path); if (same) { same.name = p.name; return clone(same); }
      if (db.docs.filter(x => x.owner_deal_id === p.owner_deal_id).length >= 10) throw new Error('אפשר לשמור עד 10 מסמכים לנכס');
      const r = { id: id(), owner_deal_id: p.owner_deal_id, path: p.path, name: p.name, size_bytes: this.docBlobs.get(p.path), created_at: now() };
      db.docs.push(r); return clone(r); },
    async removeDoc(did) { await delay(); const r = db.docs.find(x => x.id === did); db.docs = db.docs.filter(x => x.id !== did); return r?.path || null; },
    async deleteDocFile(path) { this.calls.push({ deleteDoc: path }); if (window.PL_TEST_FAIL_NEXT_DOCDEL) { window.PL_TEST_FAIL_NEXT_DOCDEL = false; throw new Error('network'); } if (db.docs.some(x => x.path === path)) throw new Error('in use'); this.docBlobs.delete(path); },
    async docUrl(path) { this.calls.push({ docUrl: path }); return 'about:blank#' + path; },
    async savePriceEstimate(v) { await delay(); this.calls.push({ priceEstimate: clone(v) });
      if (!(v.built_per_sqm >= 0 && v.plot_per_dunam >= 0)) throw new Error('יש להזין מספרים'); db.priceEstimate = clone(v); return clone(v); },
    async saveMatchSettings(v) { await delay(); this.calls.push({ matchSettings: clone(v) });
      const sum = Object.values(v.weights).reduce((a, b) => a + b, 0); if (sum !== 100) throw new Error('סכום המשקלים חייב להיות 100');
      if (v.colors && !(v.colors.green > v.colors.yellow)) throw new Error('ירוק חייב להיות מעל צהוב');
      if ('dismiss_days' in v && !(Number.isInteger(v.dismiss_days) && v.dismiss_days >= 1 && v.dismiss_days <= 365)) throw new Error('מספר ימים לא תקין (1–365)');
      db.matchSettings = { ...clone(v), dismiss_days: v.dismiss_days ?? db.matchSettings?.dismiss_days ?? 60 }; return clone(db.matchSettings); },
    async dismissMatch(l, o, reason) { await delay(); db.dismissals = db.dismissals.filter(x => !(x.lead_deal_id === l && x.owner_deal_id === o)); db.dismissals.push({ lead_deal_id: l, owner_deal_id: o, reason, created_at: now() }); },
    async restoreMatch(l, o) { await delay(); db.dismissals = db.dismissals.filter(x => !(x.lead_deal_id === l && x.owner_deal_id === o)); },
    async cancelSigning(rid) { await delay(); const r = db.signing.find(x => x.id === rid); if (r && r.status !== 'signed') r.status = 'cancelled'; },
    async markNotificationsRead() { await delay(); db.notifications.forEach(n => { n.read_at ||= now(); }); },
    async signedPdfUrl(path) { this.calls.push({ pdf: path }); return 'about:blank#' + path; },
    // QA hook: what the Edge Function does when the client signs
    _sign(rid, name = 'ישראל ישראלי', idn = '000000018', license = null) { const r = db.signing.find(x => x.id === rid);
      Object.assign(r, { status: 'signed', signed_at: now(), first_opened_at: r.first_opened_at || now(), signer_full_name: name, signer_id_number: idn,
        signer_license: r.kind === 'broker_coop' ? license : null, pdf_path: `${r.owner_deal_id}/${r.id}.pdf` });
      db.notifications.push({ id: id(), type: 'signing_signed', title: `${name} חתם/ה על ${r.kind === 'broker_coop' ? 'הסכם שת״פ' : r.kind === 'owner_order' ? 'הסכם הבעלים' : 'הזמנת התיווך'}`, body: `הסכם ${r.agreement_no}`,
        link: `#/m/owner/${r.owner_deal_id}`, signing_request_id: r.id, read_at: null, created_at: now() }); },
    _db: db,
    async findContact(phone) { return clone(db.contacts.find(c => c.phone === phone) || null); },
    async saveDeal(module, p) {
      await delay(); this.calls.push({ module, p: clone(p) });
      if (window.PL_TEST_FAIL_NEXT_SAVE) { window.PL_TEST_FAIL_NEXT_SAVE = false; throw new Error('network'); }
      const snapshot = clone(db.contacts);
      try {
        const contact_id = upsertContact(p.contact);
        const table = db[module];
        let row = table.find(r => r.id === p.id);
        const { contact, ...fields } = p;
        if (!row) { row = { id: p.id, status: 'active', closed_at: null, created_at: now() }; table.push(row); }
        Object.assign(row, fields, { contact_id });
        row.is_draft = false;   // saving from the form completes a draft (a lead: 010, an owner: 023)
        if (fields.size_min != null && fields.size_max != null && fields.size_min > fields.size_max) throw new Error('size range');
        if (module === 'owner') row.yield_pct = row.monthly_rent && row.asking_price ? Math.round(row.monthly_rent * 12 / row.asking_price * 10000) / 100 : null;
        return { id: p.id, contact_id };
      } catch (e) { db.contacts = snapshot; throw e; }
    },
    async addOption(list_key, value) {
      let o = db.options.find(x => x.list_key === list_key && x.value === value.trim());
      if (!o) { o = { id: id(), list_key, value: value.trim(), sort: 999, created_at: now() }; db.options.push(o); }
      o.hidden = false;
      return clone(o);
    },
    async updateOption(oid, patch) {
      const o = db.options.find(x => x.id === oid);
      if (patch.value && db.options.some(x => x.id !== oid && x.list_key === o.list_key && x.value === patch.value)) { const e = new Error('duplicate key'); e.code = '23505'; throw e; }
      Object.assign(o, patch); return clone(o);
    },
    async addField(f) { const row = { id: id(), key: 'f_' + Math.random().toString(16).slice(2, 12), created_at: now(), ...f }; db.fields.push(row); return clone(row); },
    async hideField(fid) { const f = db.fields.find(x => x.id === fid); f.hidden = true; return clone(f); },
    async setStatus(module, did, status) { const r = db[module].find(x => x.id === did); r.status = status; r.closed_at = status === 'active' ? null : now(); },
    files: new Map(), // storage stand-in: path → blob URL
    async uploadPhoto(path, blob) { await delay(); this.files.set(path, URL.createObjectURL(blob)); },
    async photoUrls(paths) { return Object.fromEntries(paths.filter(x => this.files.has(x)).map(x => [x, this.files.get(x)])); },
    async deletePhotos(paths) { paths.forEach(x => this.files.delete(x)); },
    async setPhotos(module, did, photos) {
      await delay();
      if (photos.length > 5) throw new Error('אפשר לשמור עד 5 תמונות');
      if (photos.some(x => !x.path.startsWith(did + '/') || !x.thumb.startsWith(did + '/'))) throw new Error('נתיב תמונה לא תקין');
      const r = db[module].find(x => x.id === did); const previous = r.photos || []; r.photos = clone(photos); return { id: did, previous };
    },
    // "שליחה לתפוצה" + loading clients (023): same rules as the RPCs and the Edge Function "mail"
    async loadBroadcasts() { await delay(); if (window.PL_TEST_NO_BC) throw Object.assign(new Error('relation "broadcasts" does not exist'), { code: '42P01' });
      db.broadcasts ||= []; db.bsends ||= [];
      return { broadcasts: clone([...db.broadcasts].sort((a, b) => b.created_at.localeCompare(a.created_at))), bsends: clone(db.bsends), mailAccount: clone(db.mailAccount || null) }; },
    async waLog(p) { await delay(); this.calls.push({ waLog: clone(p) }); db.broadcasts ||= []; db.bsends ||= [];
      if (db.broadcasts.some(b => b.id === p.id)) return null;
      db.broadcasts.push({ id: p.id, created_at: now(), channel: 'wa', subject: null, body: p.body, n_to: p.to.length });
      for (const cid of p.to) db.bsends.push({ broadcast_id: p.id, contact_id: cid, status: p.sent.includes(cid) ? 'sent' : 'skipped', error: null, sent_at: p.sent.includes(cid) ? now() : null });
      return null; },
    async mailCreate(p) { await delay(); this.calls.push({ mailCreate: clone(p) }); db.broadcasts ||= []; db.bsends ||= [];
      if (!db.mailAccount) throw new Error('המייל עוד לא מחובר');
      if (!db.broadcasts.some(b => b.id === p.id)) {
        db.broadcasts.push({ id: p.id, created_at: now(), channel: 'mail', subject: p.subject, body: p.body, n_to: p.to.length });
        for (const cid of p.to) { const c = db.contacts.find(x => x.id === cid); db.bsends.push({ broadcast_id: p.id, contact_id: cid, status: c?.email && !c.mail_optout_at ? 'pending' : 'skipped', error: null, sent_at: null }); }
      }
      return { id: p.id, pending: db.bsends.filter(s => s.broadcast_id === p.id && s.status === 'pending').length }; },
    async mailSendBatch(bid) { await delay(); this.calls.push({ mailSend: bid });
      if (!db.mailAccount) throw Object.assign(new Error('המייל לא מחובר'), { code: 'NO_MAIL' });
      const limit = window.PL_TEST_MAIL_LIMIT;   // a number: how many Google lets through before "daily limit"
      let stopped = null;
      for (const s of db.bsends.filter(x => x.broadcast_id === bid && x.status === 'pending').slice(0, 8)) {
        if (limit != null && db.bsends.filter(x => x.status === 'sent' && x.broadcast_id === bid).length >= limit) { stopped = 'limit'; break; }
        const c = db.contacts.find(x => x.id === s.contact_id), b = db.broadcasts.find(x => x.id === bid);
        (db.mailOut ||= []).push({ to: c.email, subject: b.subject.replace(/\{שם\}/g, c.name.split(' ')[0]), body: b.body.replace(/\{שם\}/g, c.name.split(' ')[0]) });
        Object.assign(s, { status: 'sent', sent_at: now() });
      }
      const cnt = { sent: 0, failed: 0, skipped: 0, pending: 0, sending: 0 }; for (const s of db.bsends) if (s.broadcast_id === bid) cnt[s.status]++;
      return { ...cnt, stopped }; },
    async mailAuthBegin() { this.calls.push({ mailAuth: true }); return 'a'.repeat(64); },
    async mailDisconnect() { db.mailAccount = null; },
    // Google Calendar (024): her own events (db.gevents, Israel wall time) and the app's meetings written to Google (db.gsync)
    async gcalEvents(from, to) { await delay(); this.calls.push({ gcalEvents: [from, to] });
      if (!db.mailAccount?.calendar) return { calendar: false };
      if (window.PL_TEST_GCAL_FAIL) throw new Error('היומן של גוגל לא נטען');
      return { calendar: true, events: clone((db.gevents || []).filter(e => e.s.slice(0, 10) <= to && e.e.slice(0, 10) >= from)) }; },
    async gcalSync() { await delay(); this.calls.push({ gcalSync: true });
      if (!db.mailAccount?.calendar) return { calendar: false };
      db.gsync ||= {}; let done = 0;
      for (const m of db.meetings || []) { const v = `${m.date} ${m.time} ${m.dur}`; if (db.gsync[m.id] !== v) { db.gsync[m.id] = v; done++; } }
      for (const id of Object.keys(db.gsync)) if (!(db.meetings || []).some(m => m.id === id)) { delete db.gsync[id]; done++; }
      return { calendar: true, done, failed: 0, more: false }; },
    mailStartUrl: (state) => `about:blank#gmail-${state.slice(0, 4)}`,
    async importContacts(p) { await delay(); this.calls.push({ import: clone(p) });
      if (db.contacts.some(c => c.import_id === p.id)) return { added: db.contacts.filter(c => c.import_id === p.id).length, skipped: 0 };
      let added = 0, skipped = 0;
      const optOf = (key, v) => db.options.find(o => o.list_key === key && o.value.trim().toLowerCase() === v.trim().toLowerCase())
        || (db.options.push({ id: id(), list_key: key, value: v.trim(), sort: 999, created_at: now() }), db.options[db.options.length - 1]);
      for (const x of p.rows) {
        // 026: every row loads; duplicates by mobile, else by the other phone, else by name + email
        const phone = x.phone ? norm(x.phone) : null, p2 = x.phone2 || null, mail = x.email || null, name = x.name || x.company || 'ללא שם';
        if (phone ? db.contacts.some(c => c.phone === phone) : p2 ? db.contacts.some(c => c.phone2 === p2)
          : db.contacts.some(c => !c.phone && !c.phone2 && c.name.toLowerCase() === name.toLowerCase() && (c.email || null) === mail)) { skipped++; continue; }
        const cat = x.cat ? optOf('category', x.cat) : null, src = x.src ? optOf('lead_source', x.src) : null;
        const c = { id: id(), phone, name, entity_type: x.company ? 'company' : 'private', company_name: x.company || null, email: x.email || null, phone2: x.phone2 || null,
          lead_source_id: src?.id || null, import_id: p.id, imported_at: now(), created_at: now() };
        db.contacts.push(c);
        // 027: a name (or company), a mobile and an email → a regular client, not a draft
        db[x.type || p.type].push({ id: id(), contact_id: c.id, is_draft: !(name !== 'ללא שם' && phone && mail), category_ids: cat ? [cat.id] : [], status: 'active', closed_at: null, custom: {}, created_at: now(), lead_date: todayLocal(),
          notes: x.notes || null });   // 029: the file's notes columns
        added++;
      }
      return { added, skipped }; },
    async importUndo(iid) { await delay(); const ids = db.contacts.filter(c => c.import_id === iid).map(c => c.id);
      db.lead = db.lead.filter(d => !ids.includes(d.contact_id)); db.owner = db.owner.filter(d => !ids.includes(d.contact_id));
      db.contacts = db.contacts.filter(c => !ids.includes(c.id)); return { removed: ids.length }; },
    // 030: move a card, delete drafts, no broadcasts
    async moveDeal(p) { await delay(); this.calls.push({ move: clone(p) }); const own = p.module === 'lead', d = db[p.module].find(x => x.id === p.deal_id);
      if (d.moved_to === p.new_id) return { id: p.new_id }; if (d.status !== 'active') throw new Error('הכרטיס כבר בארכיון');
      db[own ? 'owner' : 'lead'].push({ id: p.new_id, contact_id: d.contact_id, category_ids: clone(d.category_ids || []), status: 'active', closed_at: null, custom: {}, created_at: now(), lead_date: todayLocal(),
        is_draft: own ? !(p.kind && p.address) : !p.looking, notes: own ? d.notes || null : [p.looking, d.notes].filter(Boolean).join('\n') || null, ...(own ? { deal_kind: p.kind, address: p.address } : {}) });
      Object.assign(d, { status: 'irrelevant', closed_at: now(), moved_to: p.new_id });
      for (const c of db.contactCalls) if (c.deal_id === d.id) Object.assign(c, { deal_id: p.new_id, deal_module: own ? 'owner' : 'lead' });
      return { id: p.new_id }; },
    async moveUndo(p) { await delay(); this.calls.push({ moveUndo: clone(p) }); const o = p.module === 'lead' ? 'owner' : 'lead'; db[o] = db[o].filter(x => x.id !== p.new_id);
      Object.assign(db[p.module].find(x => x.id === p.deal_id), { status: 'active', closed_at: null, moved_to: null });
      for (const c of db.contactCalls) if (c.deal_id === p.new_id) Object.assign(c, { deal_id: p.deal_id, deal_module: p.module }); },
    async deleteDrafts(p) { await delay(); this.calls.push({ deleteDrafts: clone(p) }); let deleted = 0, locked = 0;
      for (const m of ['lead', 'owner']) for (const i of p[m] || []) { const d = db[m].find(x => x.id === i && x.is_draft && x.status === 'active'); if (!d) continue;
        if (db.signing.some(r => r.contact_id === d.contact_id || r.lead_deal_id === i || r.owner_deal_id === i)) { locked++; continue; }
        db.lead = db.lead.filter(x => x.id !== i && x.moved_to !== i); db.owner = db.owner.filter(x => x.id !== i && x.moved_to !== i); deleted++;
        if (![...db.lead, ...db.owner].some(x => x.contact_id === d.contact_id)) { db.contacts = db.contacts.filter(c => c.id !== d.contact_id); db.contactCalls = db.contactCalls.filter(c => c.contact_id !== d.contact_id); } }
      return { deleted, locked, files: [], docs: [] }; },
    async bcOptOut(cid, out) { await delay(); this.calls.push({ optOut: [cid, out] }); db.contacts.find(c => c.id === cid).bc_optout_at = out ? now() : null; },
    _db: db,
  };
})();
