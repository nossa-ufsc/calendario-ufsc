// Monta os registros finais (semestre × campus) a partir do parse bruto.

import { addDays, diasNoMes, iso, isValidIsoDate, semanasCobertas, weekday } from './dates';
import { limparCaracteresControle } from './parse';
import { chaveMes, simularDiasLetivos } from './simulate';
import {
  CAMPI,
  Campus,
  DatedLabel,
  MonthTable,
  ParsedCalendar,
  SIGLA_CAMPUS,
  SemesterCalendar,
  SourceInfo,
} from './types';

export interface SemesterShape {
  semester: string;
  ordinal: 1 | 2;
  months: MonthTable[]; // meses com Total de dias letivos = este semestre
  startMonth: MonthTable;
  endMonth: MonthTable;
}

function isoValido(year: number, month: number, day: number, contexto: string): string {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) {
    throw new Error(`${contexto}: data inválida (${year}-${month}-${day})`);
  }
  if (month < 1 || month > 12 || day < 1 || day > diasNoMes(year, month)) {
    throw new Error(`${contexto}: data inexistente (${year}-${month}-${day})`);
  }
  const value = iso(year, month, day);
  if (!isValidIsoDate(value)) {
    throw new Error(`${contexto}: data inválida (${value})`);
  }
  return value;
}

export function semestresDoParse(parsed: ParsedCalendar): SemesterShape[] {
  for (const m of parsed.months) {
    if (m.year < parsed.year - 1 || m.year > parsed.year + 1) {
      throw new Error(`Ano fora do intervalo permitido para ${parsed.year}: ${m.month}/${m.year}`);
    }
    if (m.month < 1 || m.month > 12) {
      throw new Error(`Mês inválido na tabela: ${m.month}/${m.year}`);
    }
  }
  const out: SemesterShape[] = [];
  for (const ordinal of [1, 2] as const) {
    const semester = `${parsed.year}.${ordinal}`;
    const months = parsed.months.filter((m) => m.semesters.includes(semester));
    if (months.length === 0) continue;
    const comAulas = months.filter((m) => Object.values(m.campi).some((v) => v.some((n) => n > 0)));
    if (comAulas.length === 0) throw new Error(`${semester}: nenhum mês com dias letivos`);
    out.push({
      semester,
      ordinal,
      months,
      startMonth: comAulas[0],
      endMonth: comAulas[comAulas.length - 1],
    });
  }
  return out;
}

function anchorFor(parsed: ParsedCalendar, ordinal: 1 | 2, kind: 'start' | 'end', campus: Campus) {
  const cands = parsed.anchors.filter(
    (a) => a.ordinal === ordinal && a.kind === kind && a.year === parsed.year
  );
  // 1) linha específica do campus vence
  const only = cands.find((a) => a.onlyCampus === campus);
  if (only) return only;
  // 2) linha geral que não exclui este campus
  const geral = cands.find((a) => a.onlyCampus === null && !a.exceptCampi.includes(campus));
  if (geral) return geral;
  return null;
}

/**
 * Data a partir da qual a grade do semestre já está no CAGR: o último resultado de
 * ajustes de matrícula até o início das aulas (há a 2ª etapa e, às vezes, uma rodada
 * on-line depois dela). Sem nenhum antes do início, o primeiro logo depois.
 */
export function dataResultadoMatricula(parsed: ParsedCalendar, startDate: string): string | null {
  const datas = parsed.enrollmentResults
    .map((r) => {
      // Resultado sai depois do fim do período de ajustes: dia menor → mês seguinte.
      const mes = r.day >= r.adjustmentLastDay ? r.adjustmentMonth : r.adjustmentMonth + 1;
      const year = mes > 12 ? parsed.year + 1 : parsed.year;
      const month = mes > 12 ? mes - 12 : mes;
      return iso(year, month, r.day);
    })
    .filter((d) => isValidIsoDate(d));
  const antes = datas.filter((d) => d >= addDays(startDate, -60) && d <= startDate).sort();
  if (antes.length > 0) return antes[antes.length - 1];
  const depois = datas.filter((d) => d > startDate && d <= addDays(startDate, 14)).sort();
  return depois[0] ?? null;
}

export interface BuildOptions {
  /**
   * Trata os dias do vestibular (COPERVE) como dias não letivos. O PDF não os lista
   * na caixinha, mas em alguns anos (2026) o sábado do vestibular NÃO conta como dia
   * letivo na tabela; em outros (2025) conta. O pipeline tenta sem e, se a simulação
   * não bater, tenta com — a tabela é quem manda.
   */
  vestibularNaoLetivo?: boolean;
}

export function montarCalendarios(
  parsed: ParsedCalendar,
  source: SourceInfo,
  opts: BuildOptions = {}
): SemesterCalendar[] {
  const out: SemesterCalendar[] = [];
  const shapes = semestresDoParse(parsed);

  shapes.forEach((shape, idx) => {
    for (const campus of CAMPI) {
      const sigla = Object.keys(SIGLA_CAMPUS).find((k) => SIGLA_CAMPUS[k] === campus)!;
      const start = anchorFor(parsed, shape.ordinal, 'start', campus);
      const end = anchorFor(parsed, shape.ordinal, 'end', campus);
      if (!start) throw new Error(`${shape.semester}/${campus}: início do período letivo não encontrado`);
      if (!end) throw new Error(`${shape.semester}/${campus}: término do período letivo não encontrado`);

      const where = `${shape.semester}/${campus}`;
      const startDate = isoValido(shape.startMonth.year, shape.startMonth.month, start.day, `${where} início`);
      const endDate = isoValido(shape.endMonth.year, shape.endMonth.month, end.day, `${where} término`);

      const holidays: DatedLabel[] = [];
      const nonClassDays: DatedLabel[] = [];
      for (const m of shape.months) {
        for (const h of m.holidays) {
          if (h.campus && h.campus !== campus) continue;
          const date = isoValido(m.year, m.month, h.day, `${where} feriado`);
          const label = limparCaracteresControle(h.label).trim();
          if (date >= startDate && date <= endDate) holidays.push({ date, label });
        }
        for (const d of m.nonClassDays) {
          const date = isoValido(m.year, m.month, d.day, `${where} dia não letivo`);
          const label = limparCaracteresControle(d.label).trim();
          if (date >= startDate && date <= endDate) nonClassDays.push({ date, label });
        }
      }
      if (opts.vestibularNaoLetivo && shape.ordinal === 2) {
        // O vestibular cai no último mês do 2º semestre (dezembro).
        for (const dias of parsed.vestibular) {
          for (const day of dias) {
            const date = isoValido(shape.endMonth.year, shape.endMonth.month, day, `${where} vestibular`);
            if (date >= startDate && date <= endDate) nonClassDays.push({ date, label: 'Vestibular UFSC' });
          }
        }
      }
      // Um mesmo dia pode aparecer duas vezes (feriado nacional + municipal) — dedup por data.
      // Domingos ficam de fora (nunca há aula; "Páscoa" e o domingo do vestibular só poluem).
      const dedup = (xs: DatedLabel[]) => {
        const seen = new Map<string, DatedLabel>();
        for (const x of xs) if (weekday(x.date) !== 0 && !seen.has(x.date)) seen.set(x.date, x);
        return [...seen.values()].sort((a, b) => a.date.localeCompare(b.date));
      };
      const feriados = dedup(holidays);
      const naoLetivos = dedup(nonClassDays);

      // Dias letivos por dia da semana: a tabela do PDF é a fonte quando o mês é só deste
      // semestre; num mês compartilhado (agosto/2024 pós-greve) a tabela soma os dois
      // semestres e a parte deste é obtida por simulação (validada depois em validate.ts).
      const skip = new Set([...feriados, ...naoLetivos].map((x) => x.date));
      const sim = simularDiasLetivos(startDate, endDate, skip);
      const classDaysByWeekday = [0, 0, 0, 0, 0, 0];
      for (const m of shape.months) {
        const row = m.campi[sigla];
        if (!row) throw new Error(`${shape.semester}/${campus}: sem linha ${sigla} em ${m.month}/${m.year}`);
        const fonte = m.semesters.length === 1 ? row : (sim[chaveMes(m.year, m.month)] ?? [0, 0, 0, 0, 0, 0]);
        fonte.forEach((n, i) => (classDaysByWeekday[i] += n));
      }

      const rec = parsed.recoveries[idx];
      const recoveryStart = rec
        ? isoValido(shape.endMonth.year, shape.endMonth.month, rec.day1, `${where} início recuperação`)
        : null;
      const recoveryEnd = rec
        ? isoValido(shape.endMonth.year, shape.endMonth.month, rec.day2, `${where} fim recuperação`)
        : null;
      // Recesso: normalmente o dia seguinte ao término. Se o dia declarado não couber
      // logo após o término deste campus (ex.: Blumenau/2025.2 terminou depois dos
      // demais e o recesso declarado "exceto Blumenau" não vale para ele), usa término+1.
      const recessoDia = parsed.recesses[idx];
      let recessStart: string = addDays(endDate, 1);
      if (recessoDia !== undefined) {
        const candidatos: string[] = [];
        if (recessoDia >= 1 && recessoDia <= diasNoMes(shape.endMonth.year, shape.endMonth.month)) {
          candidatos.push(iso(shape.endMonth.year, shape.endMonth.month, recessoDia));
        }
        {
          const y = shape.endMonth.month === 12 ? shape.endMonth.year + 1 : shape.endMonth.year;
          const m = shape.endMonth.month === 12 ? 1 : shape.endMonth.month + 1;
          if (recessoDia >= 1 && recessoDia <= diasNoMes(y, m)) {
            candidatos.push(iso(y, m, recessoDia));
          }
        }
        const ok = candidatos.find((c) => c >= endDate && c <= addDays(endDate, 3));
        if (ok) recessStart = ok;
      }

      out.push({
        semester: shape.semester,
        campus,
        startDate,
        endDate,
        weeks: semanasCobertas(startDate, endDate),
        recoveryStart,
        recoveryEnd,
        recessStart,
        classDaysByWeekday,
        totalClassDays: classDaysByWeekday.reduce((a, b) => a + b, 0),
        holidays: feriados,
        nonClassDays: naoLetivos,
        enrollmentResultDate: dataResultadoMatricula(parsed, startDate),
        source,
      });
    }
  });

  return out;
}
