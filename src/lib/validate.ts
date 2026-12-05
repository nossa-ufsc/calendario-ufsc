// Validação ANTES de publicar: um parse ruim falha o job, nunca sobrescreve o banco.
//
// A prova forte é a SIMULAÇÃO: para cada semestre × campus, percorremos startDate→endDate
// contando seg..sáb, pulando feriados (nacionais + do campus) e dias não letivos, e
// exigimos que a contagem por mês × dia da semana reproduza EXATAMENTE a tabela
// "DIAS LETIVOS" do PDF (num mês compartilhado por dois semestres, a soma dos dois).
// Se bater, início, término, feriados e dias não letivos foram lidos corretamente.
// Além disso conferimos os totais declarados por mês e por semestre.

import { isValidIsoDate, weekday } from './dates';
import { semestresDoParse } from './build';
import { validarUrlUfsc } from './http';
import { limparCaracteresControle } from './parse';
import { chaveMes, simularDiasLetivos } from './simulate';
import { ParsedCalendar, SIGLA_CAMPUS, SemesterCalendar } from './types';

export const MAX_LABEL_LENGTH = 160;
export const MAX_RESOLUTION_LENGTH = 120;

export interface Problema {
  where: string;
  message: string;
}

export function validar(parsed: ParsedCalendar, cals: SemesterCalendar[]): Problema[] {
  const problemas: Problema[] = [];
  const shapes = semestresDoParse(parsed);
  if (shapes.length === 0) problemas.push({ where: 'geral', message: 'nenhum semestre encontrado' });

  parsed.resolution = limparCaracteresControle(parsed.resolution).trim();
  if (!parsed.resolution) {
    problemas.push({ where: 'geral', message: 'resolução não identificada' });
  } else if (parsed.resolution.length > MAX_RESOLUTION_LENGTH) {
    problemas.push({
      where: 'geral',
      message: `resolução excede o limite de ${MAX_RESOLUTION_LENGTH} caracteres (${parsed.resolution.length})`,
    });
  }

  const simDe = new Map<SemesterCalendar, Record<string, number[]> | null>();
  for (const cal of cals) {
    const datasValidas = isValidIsoDate(cal.startDate) && isValidIsoDate(cal.endDate) && cal.startDate <= cal.endDate;
    if (!datasValidas) {
      simDe.set(cal, null);
      continue;
    }
    try {
      const skip = new Set([...cal.holidays, ...cal.nonClassDays].map((x) => x.date));
      simDe.set(cal, simularDiasLetivos(cal.startDate, cal.endDate, skip));
    } catch (e) {
      simDe.set(cal, null);
      problemas.push({ where: `${cal.semester}/${cal.campus}`, message: (e as Error).message });
    }
  }

  for (const cal of cals) {
    const where = `${cal.semester}/${cal.campus}`;
    const shape = shapes.find((s) => s.semester === cal.semester);
    const sigla = Object.keys(SIGLA_CAMPUS).find((k) => SIGLA_CAMPUS[k] === cal.campus)!;
    const sim = simDe.get(cal);

    // Sanitização e limites de texto
    cal.source.resolution = limparCaracteresControle(cal.source.resolution).trim();
    if (cal.source.resolution.length > MAX_RESOLUTION_LENGTH) {
      problemas.push({
        where,
        message: `resolução em source excede o limite de ${MAX_RESOLUTION_LENGTH} caracteres (${cal.source.resolution.length})`,
      });
    }
    try {
      validarUrlUfsc(cal.source.url, { upgradeHttp: false });
    } catch (e) {
      problemas.push({ where, message: `source.url inválido: ${(e as Error).message}` });
    }

    for (const h of cal.holidays) {
      h.label = limparCaracteresControle(h.label).trim();
      if (!isValidIsoDate(h.date)) {
        problemas.push({ where, message: `data de feriado inválida: ${h.date}` });
      }
      if (!h.label) {
        problemas.push({ where, message: `rótulo de feriado vazio em ${h.date}` });
      } else if (h.label.length > MAX_LABEL_LENGTH) {
        problemas.push({
          where,
          message: `rótulo de feriado excede ${MAX_LABEL_LENGTH} caracteres em ${h.date} (${h.label.length})`,
        });
      }
    }
    for (const d of cal.nonClassDays) {
      d.label = limparCaracteresControle(d.label).trim();
      if (!isValidIsoDate(d.date)) {
        problemas.push({ where, message: `data de dia não letivo inválida: ${d.date}` });
      }
      if (!d.label) {
        problemas.push({ where, message: `rótulo de dia não letivo vazio em ${d.date}` });
      } else if (d.label.length > MAX_LABEL_LENGTH) {
        problemas.push({
          where,
          message: `rótulo de dia não letivo excede ${MAX_LABEL_LENGTH} caracteres em ${d.date} (${d.label.length})`,
        });
      }
    }

    // Validação de datas reais e ordenação
    const startOk = isValidIsoDate(cal.startDate);
    const endOk = isValidIsoDate(cal.endDate);
    const recessOk = isValidIsoDate(cal.recessStart);
    if (!startOk) problemas.push({ where, message: `startDate inválida: ${cal.startDate}` });
    if (!endOk) problemas.push({ where, message: `endDate inválida: ${cal.endDate}` });
    if (!recessOk) problemas.push({ where, message: `recessStart inválida: ${cal.recessStart}` });

    if (cal.enrollmentResultDate !== null && !isValidIsoDate(cal.enrollmentResultDate)) {
      problemas.push({ where, message: `enrollmentResultDate inválida: ${cal.enrollmentResultDate}` });
    }

    const hasRecStart = cal.recoveryStart !== null;
    const hasRecEnd = cal.recoveryEnd !== null;
    if (hasRecStart !== hasRecEnd) {
      problemas.push({
        where,
        message: `recuperação incompleta: ${cal.recoveryStart ?? 'null'}–${cal.recoveryEnd ?? 'null'}`,
      });
    } else if (cal.recoveryStart !== null && cal.recoveryEnd !== null) {
      const recStartOk = isValidIsoDate(cal.recoveryStart);
      const recEndOk = isValidIsoDate(cal.recoveryEnd);
      if (!recStartOk) problemas.push({ where, message: `recoveryStart inválida: ${cal.recoveryStart}` });
      if (!recEndOk) problemas.push({ where, message: `recoveryEnd inválida: ${cal.recoveryEnd}` });
      if (recStartOk && recEndOk) {
        if (cal.recoveryStart > cal.recoveryEnd) {
          problemas.push({ where, message: `recuperação invertida: ${cal.recoveryStart} > ${cal.recoveryEnd}` });
        }
        if (startOk && cal.recoveryStart < cal.startDate) {
          problemas.push({ where, message: `início da recuperação ${cal.recoveryStart} antes do início ${cal.startDate}` });
        }
        if (endOk && cal.recoveryEnd > cal.endDate) {
          problemas.push({ where, message: `fim da recuperação ${cal.recoveryEnd} depois do término ${cal.endDate}` });
        }
        if (startOk && cal.recoveryEnd < cal.startDate) {
          problemas.push({ where, message: `recuperação ${cal.recoveryStart}–${cal.recoveryEnd} fora do semestre` });
        }
      }
    }

    if (startOk && endOk) {
      if (cal.startDate >= cal.endDate) problemas.push({ where, message: `início ${cal.startDate} ≥ término ${cal.endDate}` });
      if (weekday(cal.startDate) === 0) problemas.push({ where, message: `início ${cal.startDate} cai num domingo` });
      if (weekday(cal.endDate) === 0) problemas.push({ where, message: `término ${cal.endDate} cai num domingo` });
    }
    if (cal.weeks < 14 || cal.weeks > 26) problemas.push({ where, message: `semanas fora do esperado: ${cal.weeks}` });
    if (cal.totalClassDays < 85 || cal.totalClassDays > 140) problemas.push({ where, message: `total de dias letivos fora do esperado: ${cal.totalClassDays}` });
    if (recessOk && endOk && cal.recessStart < cal.endDate) {
      problemas.push({ where, message: `recesso ${cal.recessStart} antes do término ${cal.endDate}` });
    }

    // Total declarado no PDF ("TOTAL DE DIAS LETIVOS NO … SEMESTRE")
    const declarado = parsed.declaredTotals[cal.semester]?.[cal.campus];
    if (declarado === undefined) problemas.push({ where, message: 'total declarado do semestre não encontrado' });
    else if (declarado !== cal.totalClassDays) problemas.push({ where, message: `soma das tabelas (${cal.totalClassDays}) ≠ total declarado (${declarado})` });

    if (!shape || !sim) continue;

    // Simulação × tabela, mês a mês
    for (const m of shape.months) {
      const key = chaveMes(m.year, m.month);
      const esperado = m.campi[sigla] ?? [];
      // Mês compartilhado: soma as simulações de todos os semestres deste campus que o incluem.
      const irmaos = cals.filter((c) => c.campus === cal.campus && m.semesters.includes(c.semester));
      const obtido = [0, 0, 0, 0, 0, 0];
      for (const c of irmaos) (simDe.get(c)?.[key] ?? []).forEach((n, i) => (obtido[i] += n));
      if (esperado.join(',') !== obtido.join(',')) {
        problemas.push({
          where,
          message: `simulação de ${key} não bate: PDF [${esperado.join(' ')}] vs simulado [${obtido.join(' ')}]`,
        });
      }
      // Total do mês declarado para o semestre/campus
      const totMes = m.monthTotals[cal.semester]?.[cal.campus];
      const simMes = (sim[key] ?? []).reduce((a, b) => a + b, 0);
      if (totMes === undefined) problemas.push({ where, message: `total de dias letivos de ${key} não declarado para o campus` });
      else if (totMes !== simMes) problemas.push({ where, message: `total do mês ${key}: declarado ${totMes} vs simulado ${simMes}` });
    }
    for (const key of Object.keys(sim)) {
      if (!shape.months.some((m) => chaveMes(m.year, m.month) === key)) {
        problemas.push({ where, message: `simulação gerou aulas em ${key}, mês fora do semestre` });
      }
    }
  }
  return problemas;
}
