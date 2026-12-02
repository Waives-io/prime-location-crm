// Edge Function "mail" (deployed with --no-verify-jwt: Google's redirect and the unsubscribe link come without a login;
// sending checks Leah's login itself). Logic in handler.js; here only the Supabase / Deno wiring.
// Secrets (Supabase → Edge Functions → Secrets): GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET (the Google Cloud OAuth client), APP_URL (optional).
import { createClient } from 'npm:@supabase/supabase-js@2.58.0';
import { handle } from './handler.js';

const URL_ = Deno.env.get('SUPABASE_URL') ?? '';
const sb = createClient(URL_, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '', { auth: { persistSession: false, autoRefreshToken: false } });
const must = <T>(r: { data: T; error: unknown }) => { if (r.error) throw r.error; return r.data; };

const deps = {
  selfUrl: `${URL_}/functions/v1/mail`,
  appUrl: Deno.env.get('APP_URL') ?? 'https://waives-io.github.io/prime-location-crm/',
  clientId: Deno.env.get('GOOGLE_CLIENT_ID') ?? '',
  clientSecret: Deno.env.get('GOOGLE_CLIENT_SECRET') ?? '',
  log: (...a: unknown[]) => console.warn(...a),
  async fetchJson(url: string, body: string | URLSearchParams, auth?: string) {
    const headers: Record<string, string> = { 'content-type': typeof body === 'string' ? 'application/json' : 'application/x-www-form-urlencoded' };
    if (auth) headers.authorization = auth;
    const r = await fetch(url, { method: 'POST', headers, body, signal: AbortSignal.timeout(20000) });
    let j: unknown = null; try { j = await r.json(); } catch { /* not json */ }
    return { ok: r.ok, status: r.status, body: j as Record<string, any> };
  },
  async isMember(authHeader: string) {
    const jwt = authHeader.match(/^Bearer\s+(\S+)$/)?.[1]; if (!jwt) return false;
    const u = await sb.auth.getUser(jwt); const uid = u.data?.user?.id; if (u.error || !uid) return false;
    const m = await sb.from('crm_members').select('user_id').eq('user_id', uid).maybeSingle();
    return !m.error && !!m.data;
  },
  async takeState(state: string) {
    if (!/^[0-9a-f]{64}$/.test(state)) return false;
    const rows = must(await sb.from('mail_oauth_states').delete().eq('state', state).gte('created_at', new Date(Date.now() - 15 * 60e3).toISOString()).select('state'));
    return (rows as unknown[]).length === 1;
  },
  async saveAccount(email: string, refresh_token: string, scopes: string) {
    must(await sb.from('mail_account').upsert({ id: 1, email, refresh_token, scopes, connected_at: new Date().toISOString() }));
  },
  async getAccount() { return must(await sb.from('mail_account').select('email, refresh_token, scopes').eq('id', 1).maybeSingle()); },
  // Google Calendar (024)
  async gapi(method: string, url: string, body: unknown, auth: string) {
    const r = await fetch(url, { method, headers: { authorization: auth, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(20000) });
    let j: unknown = null; try { j = await r.json(); } catch { /* empty (DELETE) */ }
    return { ok: r.ok, status: r.status, body: (j ?? {}) as Record<string, any> };
  },
  today: () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date()),
  async gDeletes(n: number) { return must(await sb.from('g_deletes').select('event_id').order('created_at').limit(n)) as { event_id: string }[]; },
  async gDeleteDone(id: string) { must(await sb.from('g_deletes').delete().eq('event_id', id)); },
  async gDirty(from: string, n: number) {
    return must(await sb.from('meetings').select('id, date, time, dur, place, note, g_event, g_rev, contacts(name, phone)')
      .eq('g_dirty', true).gte('date', from).order('date').order('time').limit(n)) as any[];
  },
  async gReset() { must(await sb.rpc('g_reset')); },
  async gMark(id: string, event: string, rev: number) { must(await sb.rpc('g_mark', { p_id: id, p_event: event, p_rev: rev })); },
  async dropAccount() { must(await sb.from('mail_account').delete().eq('id', 1)); },
  async getBroadcast(id: string) { return must(await sb.from('broadcasts').select('id, channel, subject, body').eq('id', id).maybeSingle()); },
  async claim(id: string, n: number) { return must(await sb.rpc('mail_claim', { p_broadcast: id, p_limit: n })) as any[]; },
  async finish(bid: string, cid: string, status: string, error: string | null) {   // only a row this run still holds
    must(await sb.from('broadcast_sends').update({ status, error, sent_at: status === 'sent' ? new Date().toISOString() : null })
      .eq('broadcast_id', bid).eq('contact_id', cid).eq('status', 'sending'));
  },
  async counts(bid: string) {
    const rows = must(await sb.from('broadcast_sends').select('status').eq('broadcast_id', bid)) as { status: string }[];
    const c: Record<string, number> = { sent: 0, failed: 0, skipped: 0, pending: 0, sending: 0 };
    for (const r of rows) c[r.status] = (c[r.status] || 0) + 1;
    return c;
  },
  async optOut(token: string) { must(await sb.rpc('mail_optout', { p_token: token })); },
};

Deno.serve((req) => handle(req, deps));
