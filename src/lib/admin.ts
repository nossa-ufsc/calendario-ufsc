// Escrita no Supabase via Edge Function `events-admin` (ação `calendar-upsert`,
// autorizada pelo PIPELINE_TOKEN). A service role NUNCA fica neste repo.

import { SemesterCalendar } from './types';

export interface AdminConfig {
  url: string; // https://<ref>.supabase.co/functions/v1/events-admin
  token: string;
}

function assertHttpsUrl(rawUrl: string, envName: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`${envName} inválida: ${rawUrl}`);
  }
  if (parsed.protocol !== 'https:') {
    throw new Error(`${envName} deve usar HTTPS (recebido: ${parsed.protocol})`);
  }
  return parsed.toString();
}

export function adminConfigDoAmbiente(): AdminConfig | null {
  const url = process.env.EVENTS_ADMIN_URL;
  const token = process.env.EVENTS_ADMIN_TOKEN;
  if (!url || !token) return null;
  return { url: assertHttpsUrl(url, 'EVENTS_ADMIN_URL'), token };
}

export async function upsertCalendarios(cfg: AdminConfig, calendars: SemesterCalendar[]) {
  const url = assertHttpsUrl(cfg.url, 'EVENTS_ADMIN_URL');
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-admin-token': cfg.token },
    // `enrollmentResultDate` só existe no Convex (a tabela do Supabase não tem a coluna
    // e o calendar-upsert valida estritamente).
    body: JSON.stringify({
      action: 'calendar-upsert',
      calendars: calendars.map(({ enrollmentResultDate: _, ...rest }) => rest),
    }),
    redirect: 'error',
    signal: AbortSignal.timeout(60_000),
  });
  const body = await res.text();
  if (!res.ok) throw new Error(`calendar-upsert falhou: HTTP ${res.status} ${body.slice(0, 500)}`);
  const parsed = JSON.parse(body) as { ok: boolean; output?: string; error?: string };
  if (!parsed.ok) throw new Error(`calendar-upsert falhou: ${parsed.error ?? body.slice(0, 500)}`);
  return { ok: true, upserted: calendars.length, output: parsed.output ?? '' };
}
