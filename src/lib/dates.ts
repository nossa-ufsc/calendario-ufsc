// Datas como strings YYYY-MM-DD, aritmética em UTC (sem fuso).

const MS_PER_DAY = 86_400_000;
const RE_ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
export const MAX_DAYS_RANGE = 450;

export function iso(y: number, m: number, d: number): string {
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

export function isValidIsoDate(s: string): boolean {
  const m = s.match(RE_ISO_DATE);
  if (!m) return false;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (mo < 1 || mo > 12) return false;
  if (d < 1 || d > diasNoMes(y, mo)) return false;
  return true;
}

export function toDate(s: string): Date {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

export function fromDate(d: Date): string {
  return iso(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
}

export function addDays(s: string, n: number): string {
  const d = toDate(s);
  d.setUTCDate(d.getUTCDate() + n);
  return fromDate(d);
}

/** 0=domingo … 6=sábado */
export function weekday(s: string): number {
  return toDate(s).getUTCDay();
}

export function diasNoMes(y: number, m: number): number {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/** Segunda-feira da semana (semana começando na segunda). */
export function segundaDaSemana(s: string): string {
  const wd = weekday(s);
  return addDays(s, wd === 0 ? -6 : 1 - wd);
}

/** Semanas de calendário cobertas de `start` a `end` (semana seg→dom). */
export function semanasCobertas(start: string, end: string): number {
  const seg = segundaDaSemana(start);
  const dias = (toDate(end).getTime() - toDate(seg).getTime()) / MS_PER_DAY;
  return Math.floor(dias / 7) + 1;
}

export function* cadaDia(start: string, end: string, maxDays = MAX_DAYS_RANGE): Generator<string> {
  if (!isValidIsoDate(start) || !isValidIsoDate(end)) {
    throw new Error(`Intervalo de datas inválido: ${start}..${end}`);
  }
  const startDay = Math.floor(toDate(start).getTime() / MS_PER_DAY);
  const endDay = Math.floor(toDate(end).getTime() / MS_PER_DAY);
  if (endDay < startDay) return;
  if (endDay - startDay + 1 > maxDays) {
    throw new Error(`Intervalo de datas excede o limite de ${maxDays} dias (${start}..${end})`);
  }
  for (let day = startDay; day <= endDay; day++) {
    yield fromDate(new Date(day * MS_PER_DAY));
  }
}
