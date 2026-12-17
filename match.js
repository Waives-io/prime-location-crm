// Matches between a lead (מתעניין) and an owner property (בעלים): one score 0–100 from weighted criteria.
// Pure functions, no DOM: the app and the QA tests (qa/match.test.mjs) use the same code.
// Weights and must-conditions come from app_settings.match_settings (הגדרות → התאמות), see supabase/011_matches.sql.
(function () {
  const DEFAULTS = Object.freeze({
    version: 1,
    weights: { category: 25, area: 25, purpose: 20, size: 15, budget: 15, height: 0, yield: 0 },
    must: { deal_type: true, category: false, area: false, purpose: false },
    colors: { green: 75, yellow: 50 },   // ≥ green → ירוק, ≥ yellow → צהוב, below → not a match (027)
    dismiss_days: 60,                    // a rejected pair stays in "נדחו" this many days, then leaves the list (027)
  });
  const CRITERIA = [
    ['category', 'קטגוריה'], ['area', 'אזור'], ['purpose', 'ייעוד'], ['size', 'גודל'], ['budget', 'תקציב'], ['height', 'גובה'],
    ['yield', 'מושכר / תשואה (למשקיעים)'],
  ];
  const LABEL = Object.fromEntries(CRITERIA);
  const MUSTS = [['deal_type', 'סוג עסקה (שכירות / קנייה)'], ['category', 'קטגוריה'], ['area', 'אזור'], ['purpose', 'ייעוד']];

  // lead need text → owner deal kind
  const NEED_KIND = { 'לשכור': 'rent', 'לקנות': 'sale', 'להשקעה': 'sale' };
  const num = (v) => (v === null || v === undefined || v === '' || !isFinite(+v) ? null : +v);
  const ids = (a, single) => (Array.isArray(a) && a.length ? a : single ? [single] : []);
  const words = (t) => String(t || '').replace(/[״"'׳]/g, '').split(/[\s/,\-–]+/).filter(w => w.length >= 3);
  const km = (a, b) => {
    const R = 6371, rad = Math.PI / 180, dLat = (b.lat - a.lat) * rad, dLng = (b.lng - a.lng) * rad;
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(h));
  };
  const oneDec = (x) => (Math.round(x * 10) / 10).toLocaleString('he-IL');
  const pct = (x) => (Math.round(x * 1000 + 1e-9) / 10).toLocaleString('he-IL');   // 0.075 → "7.5", 0.15 → "15"

  // settings from the database, completed with defaults (an older or partial value never breaks the screen)
  function settingsOf(v) {
    const s = v && typeof v === 'object' ? v : {};
    const weights = {}, must = {};
    for (const [k] of CRITERIA) weights[k] = Number.isInteger(s.weights?.[k]) ? s.weights[k] : DEFAULTS.weights[k];
    for (const [k] of MUSTS) must[k] = typeof s.must?.[k] === 'boolean' ? s.must[k] : DEFAULTS.must[k];
    const c = s.colors || {}, okC = (x) => Number.isInteger(x) && x >= 0 && x <= 100;
    const colors = okC(c.green) && okC(c.yellow) && c.green > c.yellow ? { green: c.green, yellow: c.yellow } : { ...DEFAULTS.colors };
    const d = s.dismiss_days, dismiss_days = Number.isInteger(d) && d >= 1 && d <= 365 ? d : DEFAULTS.dismiss_days;
    if (Object.values(weights).reduce((a, b) => a + b, 0) !== 100) return { version: 1, weights: { ...DEFAULTS.weights }, must, colors, dismiss_days };
    return { version: 1, weights, must, colors, dismiss_days };
  }
  // colour band of a score: 'green' | 'yellow' | 'orange' (null score → null)
  function band(score, settings) {
    if (score === null || score === undefined) return null;
    const { colors } = settingsOf(settings);
    return score >= colors.green ? 'green' : score >= colors.yellow ? 'yellow' : 'orange';
  }
  // what this deal itself lacks for matching (shown in its card when it has no matches)
  function ownMissing(deal, side, text) {
    const out = [], n = (v) => v !== null && v !== undefined && v !== '' && isFinite(+v);
    if (!ids(deal.category_ids).length) out.push('קטגוריה');
    if (!n(deal.lat) || !n(deal.lng) || (side === 'lead' && !(+deal.radius_m > 0))) out.push('מיקום');
    if (side === 'lead') {
      if (!ids(deal.purpose_ids, deal.purpose_id).length) out.push('ייעוד');
      if (!n(deal.size_min) && !n(deal.size_max) && !n(deal.size_value)) out.push('גודל');
      if (!ids(deal.need_ids, deal.need_id).some(id => NEED_KIND[text(id)])) out.push('צורך (לשכור / לקנות)');
    } else {
      if (!ids(deal.purpose_ids, deal.purpose_id).length) out.push('ייעוד');
      if (!(+deal.built_sqm > 0) && !(+deal.plot_sqm > 0)) out.push('גודל');
      if (!deal.deal_kind) out.push('סוג עסקה');
    }
    return out;
  }

  function dealType(lead, owner, text) {
    const want = new Set(ids(lead.need_ids, lead.need_id).map(id => NEED_KIND[text(id)]).filter(Boolean));
    if (!want.size || !owner.deal_kind) return null;
    // a property for sale AND rent (028) suits a lead who wants either
    return owner.deal_kind === 'both' ? want.has('sale') || want.has('rent') : want.has(owner.deal_kind);
  }
  // a "both" property is a sale for the budget / yield, unless the lead only wants to rent
  const asSale = (lead, owner, text) => owner.deal_kind === 'sale' || (owner.deal_kind === 'both'
    && ids(lead.need_ids, lead.need_id).some(id => NEED_KIND[text(id)] === 'sale'));

  // each criterion: { value: 0..1 | null (unknown), why }
  const crit = {
    category(lead, owner, text) {
      const lc = ids(lead.category_ids), oc = new Set(ids(owner.category_ids));
      if (!lc.length || !oc.size) return { value: null, why: 'קטגוריה לא מולאה' };
      const both = lc.filter(c => oc.has(c));
      return both.length
        ? { value: both.length / lc.length, why: `קטגוריה: ${both.map(text).join(', ')}` }
        : { value: 0, why: 'קטגוריה שונה' };
    },
    purpose(lead, owner, text) {
      // a property can have several purposes (018): one in common is enough
      const lp = ids(lead.purpose_ids, lead.purpose_id).map(text).filter(Boolean), ops = ids(owner.purpose_ids, owner.purpose_id).map(text).filter(Boolean);
      if (!lp.length || !ops.length) return { value: null, why: 'ייעוד לא מולא' };
      const hit = ops.find(op => { const ow = new Set(words(op)); return lp.some(t => t === op || words(t).some(w => ow.has(w))); });
      return hit ? { value: 1, why: `ייעוד: ${hit}` } : { value: 0, why: `ייעוד שונה (${ops.join(', ')})` };
    },
    area(lead, owner) {
      const r = num(lead.radius_m), a = { lat: num(lead.lat), lng: num(lead.lng) }, b = { lat: num(owner.lat), lng: num(owner.lng) };
      if (a.lat === null || a.lng === null || b.lat === null || b.lng === null || !(r > 0)) return { value: null, why: 'מיקום לא מולא' };
      const d = km(a, b), rk = r / 1000;
      const value = d <= rk ? 1 : d >= 2 * rk ? 0 : 1 - (d - rk) / rk;
      return { value, why: d <= rk ? `${oneDec(d)} ק״מ, בתוך האזור` : `${oneDec(d)} ק״מ, מחוץ לאזור (${oneDec(rk)} ק״מ)` };
    },
    size(lead, owner) {
      const dunam = lead.size_unit === 'dunam', f = dunam ? 1000 : 1;
      const min = num(lead.size_min ?? lead.size_value), max = num(lead.size_max ?? lead.size_value);
      const have = num(dunam ? owner.plot_sqm : owner.built_sqm);
      if ((min === null && max === null) || !(have > 0)) return { value: null, why: dunam ? 'שטח מגרש לא מולא' : 'גודל לא מולא' };
      const lo = min !== null ? min * f : null, hi = max !== null ? max * f : null;
      // more than twice the size asked for, or less than half: no match at all (Leah, 2026-12-07)
      if ((hi !== null && have > 2 * hi) || (lo !== null && have < lo / 2)) return { value: 0, block: true, why: `${Math.round(have).toLocaleString('he-IL')} מ״ר${dunam ? ' מגרש' : ''}, רחוק מהגודל המבוקש` };
      const dev = lo !== null && have < lo ? (lo - have) / lo : hi !== null && have > hi ? (have - hi) / hi : 0;
      const value = dev <= 0.2 ? 1 - dev * 2.5 : Math.max(0, 0.5 - (dev - 0.2) * 2.5);   // 20% off → 0.5, 40% off → 0
      const shown = `${Math.round(have).toLocaleString('he-IL')} מ״ר${dunam ? ' מגרש' : ''}`;
      return { value, why: dev ? `${shown}, ${have < lo ? 'קטן' : 'גדול'} ב־${pct(dev)}%` : `${shown}, בטווח` };
    },
    budget(lead, owner, text) {
      const b = num(lead.budget_value), price = num(owner.asking_price);
      if (owner.deal_kind === 'rent' || (owner.deal_kind === 'both' && !asSale(lead, owner, text))) return { value: null, why: 'השכרה: יושווה אחרי שנדייק' };
      if (!(b > 0) || !(price > 0) || !asSale(lead, owner, text)) return { value: null, why: 'תקציב או מחיר לא מולאו' };
      if (lead.budget_currency && lead.budget_currency !== 'ILS') return { value: null, why: 'תקציב בדולרים' };
      let cost = price;
      if (lead.budget_kind === 'per_sqm') {
        const built = num(owner.built_sqm); if (!(built > 0)) return { value: null, why: 'אין שטח בנוי לחישוב מחיר למ״ר' };
        cost = price / built;
      }
      const over = cost / b - 1;
      return over <= 0 ? { value: 1, why: 'בתוך התקציב' } : { value: Math.max(0, 1 - over / 0.3), why: `מעל התקציב ב־${pct(over)}%` };
    },
    height() { return { value: null, why: 'אין שדה גובה בנכסים' }; },
    // only for a lead who wants to invest: a property that is already rented scores
    yield(lead, owner, text) {
      const invest = ids(lead.need_ids, lead.need_id).some(id => text(id) === 'להשקעה');
      if (!invest) return { value: null, why: 'לא רלוונטי (לא מחפש להשקעה)' };
      if ((owner.deal_kind !== 'sale' && owner.deal_kind !== 'both') || owner.is_rented === null || owner.is_rented === undefined) return { value: null, why: 'לא ידוע אם הנכס מושכר' };
      if (!owner.is_rented) return { value: 0, why: 'הנכס לא מושכר' };
      const y = num(owner.yield_pct);
      return { value: 1, why: y ? `מושכר, תשואה ${(Math.round(y * 10) / 10).toLocaleString('he-IL')}%` : 'מושכר' };
    },
  };

  // → { status: 'ok' | 'blocked' | 'missing', score, parts, partial, missing: [labels], reasons: [3 short lines] }
  function score(lead, owner, settings, text) {
    const s = settingsOf(settings), missing = [];
    const dt = dealType(lead, owner, text);
    if (s.must.deal_type) {
      if (dt === false) return { status: 'blocked', reason: 'סוג עסקה' };
      if (dt === null) missing.push('סוג עסקה');
    }
    let blocked = null;
    const parts = CRITERIA.map(([key, label]) => { const c = crit[key](lead, owner, text);
      if (c.block) blocked = label;
      return { key, label, weight: s.weights[key], why: c.why, value: c.value === null ? null : Math.round(c.value * 1000) / 1000 }; });
    if (blocked) return { status: 'blocked', reason: blocked };
    for (const k of ['category', 'area', 'purpose']) {
      if (!s.must[k]) continue;
      const p = parts.find(x => x.key === k);
      if (p.value === 0) return { status: 'blocked', reason: p.label };
      if (p.value === null) missing.push(p.label);
    }
    const weighted = parts.filter(p => p.weight > 0), known = weighted.filter(p => p.value !== null);
    const total = weighted.reduce((a, p) => a + p.weight, 0), W = known.reduce((a, p) => a + p.weight, 0);
    if (!missing.length && (!total || W / total < 0.5)) missing.push(...weighted.filter(p => p.value === null).map(p => p.label));
    if (missing.length) return { status: 'missing', parts, missing };
    const value = Math.round(100 * known.reduce((a, p) => a + p.weight * p.value, 0) / W);
    const good = known.filter(p => p.value >= 0.5).sort((a, b) => b.weight * b.value - a.weight * a.value);
    const bad = known.filter(p => p.value < 0.5).sort((a, b) => b.weight - a.weight);
    const reasons = [...good.slice(0, bad.length ? 2 : 3), ...bad.slice(0, 1)].map(p => (p.value >= 0.5 ? '✓ ' : '✗ ') + p.why);
    return { status: 'ok', score: value, parts, partial: W < total, reasons };
  }

  // all pairs that pass, best first. dismissed: Set of "leadId|ownerId"; progress: Map "leadId|ownerId" → since ("במו״מ").
  // Dismissed wins everywhere. Without showDismissed: not dismissed; a pair "במו״מ" is always kept (even if it no longer
  // passes) and comes first. With showDismissed: only dismissed pairs that still pass (one that fails a must-have is no match
  // at all, so it is not listed as "rejected"); a "במו״מ" mark stays and returns on restore.
  function all(leads, owners, settings, text, { dismissed = new Set(), showDismissed = false, progress = new Map() } = {}) {
    const out = [], floor = settingsOf(settings).colors.yellow;
    for (const l of leads) for (const o of owners) {
      const key = `${l.id}|${o.id}`;
      if (dismissed.has(key) !== showDismissed) continue;
      const since = progress.get(key) || null, inProgress = !!since && !showDismissed;
      const r = score(l, o, settings, text);
      // below the yellow line (default 50) is not a match (027); a pair "במו״מ" stays
      if (r.status === 'ok' && (r.score >= floor || inProgress)) out.push({ key, lead: l, owner: o, ...r, inProgress, since });
      else if (inProgress) out.push({ key, lead: l, owner: o, ...r, score: null, inProgress, since,
        reasons: r.missing ? ['חסרים פרטים: ' + r.missing.join(', ')] : ['לא עומד בתנאי חובה: ' + r.reason] });
    }
    return out.sort((a, b) => Number(b.inProgress) - Number(a.inProgress) || (a.inProgress && b.inProgress ? String(b.since).localeCompare(String(a.since)) : 0)
      || (b.score ?? -1) - (a.score ?? -1) || Number(!!a.partial) - Number(!!b.partial));
  }

  const Match = { DEFAULTS, CRITERIA, LABEL, MUSTS, settingsOf, band, ownMissing, score, all, km };
  if (typeof module !== 'undefined' && module.exports) module.exports = Match; else window.Match = Match;
})();
