// Edge Function "lead-intake" (deployed with --no-verify-jwt: Make has no login; it sends the secret in x-intake-secret).
// Secret (Supabase → Edge Functions → Secrets): LEAD_INTAKE_SECRET, 32 characters or more. Never in the repo.
import { createClient } from 'npm:@supabase/supabase-js@2.58.0';
import { handle } from './handler.js';

const sb = createClient(Deno.env.get('SUPABASE_URL') ?? '', Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '', { auth: { persistSession: false, autoRefreshToken: false } });
const deps = {
  secret: Deno.env.get('LEAD_INTAKE_SECRET') ?? '',
  async rpc(name: string, args: Record<string, unknown>) { const { data, error } = await sb.rpc(name, args); if (error) throw error; return data; },
  log(m: string) { console.error(m); },
};
Deno.serve((req) => handle(req, deps));