import { afterEach, describe, expect, test } from 'bun:test';
import { adminConfigDoAmbiente, upsertCalendarios } from '../src/lib/admin';
import { montarCalendarios, semestresDoParse } from '../src/lib/build';
import { enviarCalendariosParaConvex } from '../src/lib/convex';
import { extrairListagem } from '../src/lib/dae';
import { cadaDia, isValidIsoDate } from '../src/lib/dates';
import { fetchBinary, fetchHtml, isUfscHost, readBodyWithLimit, validarUrlUfsc } from '../src/lib/http';
import { extrairTexto } from '../src/lib/pdf';
import { processarTexto } from '../src/lib/pipeline';
import { SourceInfo } from '../src/lib/types';
import { MAX_LABEL_LENGTH, MAX_RESOLUTION_LENGTH, validar } from '../src/lib/validate';

const originalFetch = globalThis.fetch;
const originalEnv = { ...process.env };

function mockFetch(fn: (input: string | URL | Request, init?: RequestInit) => Promise<Response>) {
  globalThis.fetch = fn as unknown as typeof fetch;
}

afterEach(() => {
  globalThis.fetch = originalFetch;
  for (const key of ['EVENTS_ADMIN_URL', 'EVENTS_ADMIN_TOKEN', 'CONVEX_SITE_URL', 'INGEST_API_KEY']) {
    if (originalEnv[key] === undefined) delete process.env[key];
    else process.env[key] = originalEnv[key];
  }
});

const validSrc = (year = 2026): SourceInfo => ({
  resolution: 'Resolução nº 214/2025/CUn',
  url: `https://dae.ufsc.br/files/calendario-${year}.pdf`,
  sha256: 'abc',
  year,
  fetchedAt: '2026-01-01T00:00:00.000Z',
});

describe('SSRF & validação de URLs UFSC', () => {
  test('isUfscHost aceita *.ufsc.br e rejeita IPs e domínios externos', () => {
    expect(isUfscHost('ufsc.br')).toBe(true);
    expect(isUfscHost('dae.ufsc.br')).toBe(true);
    expect(isUfscHost('dae.paginas.ufsc.br')).toBe(true);
    expect(isUfscHost('ufsc.br.evil.com')).toBe(false);
    expect(isUfscHost('notufsc.br')).toBe(false);
    expect(isUfscHost('127.0.0.1')).toBe(false);
    expect(isUfscHost('169.254.169.254')).toBe(false);
    expect(isUfscHost('[::1]')).toBe(false);
    expect(isUfscHost('::1')).toBe(false);
    expect(isUfscHost('.ufsc.br')).toBe(false);
  });

  test('validarUrlUfsc aplica https:, allowlist e upgrade opcional', () => {
    expect(validarUrlUfsc('https://dae.ufsc.br/a.pdf')).toBe('https://dae.ufsc.br/a.pdf');
    expect(validarUrlUfsc('http://dae.paginas.ufsc.br/a.pdf', { upgradeHttp: true })).toBe(
      'https://dae.paginas.ufsc.br/a.pdf'
    );
    expect(() => validarUrlUfsc('http://dae.paginas.ufsc.br/a.pdf', { upgradeHttp: false })).toThrow();
    expect(() => validarUrlUfsc('https://evil.com/a.pdf')).toThrow();
    expect(() => validarUrlUfsc('https://user:pass@dae.ufsc.br/a.pdf')).toThrow();
    expect(() => validarUrlUfsc('file:///etc/passwd')).toThrow();
  });

  test('extrairListagem ignora URLs maliciosas/inválidas e promove http://*.ufsc.br', () => {
    const html = `
      <ul>
        <li><a href="http://[invalid">Calendário Acadêmico de Graduação 2026</a></li>
        <li><a href="https://evil.com/cal-2026.pdf">Calendário Acadêmico de Graduação 2026</a></li>
        <li><a href="https://169.254.169.254/cal-2026.pdf">Calendário Acadêmico de Graduação 2026</a></li>
        <li><a href="http://dae.paginas.ufsc.br/files/cal-2026.pdf">Calendário Acadêmico de Graduação 2026</a></li>
        <li><a href="https://ufsc.br.evil.com/cal-2025.pdf">Calendário Acadêmico de Graduação 2025</a></li>
      </ul>
    `;
    const lista = extrairListagem(html);
    expect(lista).toHaveLength(1);
    expect(lista[0].year).toBe(2026);
    expect(lista[0].url).toBe('https://dae.paginas.ufsc.br/files/cal-2026.pdf');
  });

  test('fetchHtml segue redirects válidos em *.ufsc.br com redirect: manual e bloqueia host externo', async () => {
    let seenRedirectMode: RequestRedirect | undefined;
    let calls = 0;
    mockFetch(async (input, init) => {
      seenRedirectMode = init?.redirect;
      calls++;
      const url = String(input);
      if (url === 'https://dae.paginas.ufsc.br/start') {
        return new Response(null, { status: 301, headers: { location: 'https://dae.ufsc.br/final' } });
      }
      return new Response('<html>ok</html>', { status: 200 });
    });

    const html = await fetchHtml('http://dae.paginas.ufsc.br/start');
    expect(html).toBe('<html>ok</html>');
    expect(seenRedirectMode).toBe('manual');
    expect(calls).toBe(2);

    // Redirect para host fora da allowlist deve falhar imediatamente
    mockFetch(async () =>
      new Response(null, {
        status: 302,
        headers: { location: 'https://169.254.169.254/latest/meta-data/' },
      })
    );
    await expect(fetchBinary('https://dae.ufsc.br/file.pdf')).rejects.toThrow(/allowlist/);

    // Loop de redirects (> 5 hops) deve falhar
    let hop = 0;
    mockFetch(async () => {
      hop++;
      return new Response(null, { status: 302, headers: { location: `https://dae.ufsc.br/hop-${hop}` } });
    });
    await expect(fetchHtml('https://dae.ufsc.br/hop-0')).rejects.toThrow(/Muitos redirecionamentos/);
  });
});

describe('Limites de resposta HTTP e validação de PDF', () => {
  test('readBodyWithLimit bloqueia Content-Length acima do limite e stream acima do limite', async () => {
    const resCl = new Response('abcdef', { headers: { 'content-length': '100' } });
    await expect(readBodyWithLimit(resCl, 10)).rejects.toThrow(/Content-Length/);

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(6));
        controller.enqueue(new Uint8Array(6));
        controller.close();
      },
    });
    const resStream = new Response(stream);
    await expect(readBodyWithLimit(resStream, 10)).rejects.toThrow(/excede o limite/);

    const resOk = new Response(new Uint8Array([1, 2, 3, 4]));
    expect((await readBodyWithLimit(resOk, 10)).byteLength).toBe(4);
  });

  test('extrairTexto exige magic bytes %PDF- e respeita limites de páginas e texto', async () => {
    await expect(extrairTexto(new TextEncoder().encode('<html>not a pdf</html>'))).rejects.toThrow(/%PDF-/);

    const pdfBuf = new Uint8Array(await Bun.file(`${import.meta.dir}/fixtures/calendario-2026.pdf`).arrayBuffer());
    await expect(extrairTexto(pdfBuf, { maxPages: 1 })).rejects.toThrow(/limite de páginas/);
    await expect(extrairTexto(pdfBuf, { maxTextLength: 10 })).rejects.toThrow(/Texto extraído/);
  });
});

describe('Validação de campos, datas reais e proteção contra loop em cadaDia', () => {
  test('isValidIsoDate rejeita datas inexistentes como 2026-02-99 e 2026-02-29', () => {
    expect(isValidIsoDate('2026-02-28')).toBe(true);
    expect(isValidIsoDate('2024-02-29')).toBe(true);
    expect(isValidIsoDate('2026-02-29')).toBe(false);
    expect(isValidIsoDate('2026-02-99')).toBe(false);
    expect(isValidIsoDate('2026-13-01')).toBe(false);
    expect(isValidIsoDate('2026-04-31')).toBe(false);
  });

  test('cadaDia termina corretamente no ano 9999 e impõe teto de dias', () => {
    expect([...cadaDia('9999-12-30', '9999-12-31')]).toEqual(['9999-12-30', '9999-12-31']);
    expect(() => [...cadaDia('2026-01-01', '2028-01-01')]).toThrow(/excede o limite/);
    expect(() => [...cadaDia('2026-02-99', '2026-03-01')]).toThrow(/inválido/);
  });

  test('semestresDoParse rejeita MonthTable.year fora de [year-1, year+1]', () => {
    expect(() =>
      semestresDoParse({
        year: 2026,
        resolution: 'Resolução nº 1/2026/CUn',
        months: [
          {
            year: 9999,
            month: 12,
            semesters: ['2026.1'],
            monthTotals: {},
            campi: { FLN: [1, 1, 1, 1, 1, 1] },
            holidays: [],
            nonClassDays: [],
          },
        ],
        anchors: [],
        recoveries: [],
        recesses: [],
        enrollmentResults: [],
        vestibular: [],
        declaredTotals: {},
      })
    ).toThrow(/Ano fora do intervalo/);
  });

  test('montarCalendarios rejeita dia inexistente antes da simulação', () => {
    expect(() =>
      montarCalendarios(
        {
          year: 2026,
          resolution: 'Resolução nº 1/2026/CUn',
          months: [
            {
              year: 2026,
              month: 2,
              semesters: ['2026.1'],
              monthTotals: {},
              campi: {
                ARA: [1, 1, 1, 1, 1, 1],
                BLU: [1, 1, 1, 1, 1, 1],
                CBN: [1, 1, 1, 1, 1, 1],
                FLN: [1, 1, 1, 1, 1, 1],
                JOI: [1, 1, 1, 1, 1, 1],
              },
              holidays: [],
              nonClassDays: [],
            },
          ],
          anchors: [
            { ordinal: 1, year: 2026, kind: 'start', day: 30, onlyCampus: null, exceptCampi: [] },
            { ordinal: 1, year: 2026, kind: 'end', day: 28, onlyCampus: null, exceptCampi: [] },
          ],
          recoveries: [],
          recesses: [],
          enrollmentResults: [],
          vestibular: [],
          declaredTotals: {},
        },
        validSrc(2026)
      )
    ).toThrow(/data inexistente/);
  });

  test('validar() sanitiza caracteres de controle e rejeita campos malformados', async () => {
    const t = await Bun.file(`${import.meta.dir}/fixtures/calendario-2026.txt`).text();
    const r = processarTexto(t, validSrc(2026));
    expect(r.problemas).toEqual([]);

    const cal = r.calendars[0];
    cal.holidays[0].label = 'Feriado\u0000\u0007\u001B[31m Teste';
    cal.nonClassDays[0].label = 'A'.repeat(MAX_LABEL_LENGTH + 1);
    cal.source.url = 'https://evil.com/fake.pdf';
    cal.recoveryStart = '2026-07-15';
    cal.recoveryEnd = '2026-07-09';
    cal.enrollmentResultDate = '2026-02-99';
    r.parsed.resolution = `Resolução\u0000 ${'X'.repeat(MAX_RESOLUTION_LENGTH + 5)}`;

    const probs = validar(r.parsed, r.calendars);
    expect(cal.holidays[0].label).toBe('Feriado[31m Teste');
    expect(probs.some((p) => /resolução excede/.test(p.message))).toBe(true);
    expect(probs.some((p) => /source\.url inválido/.test(p.message))).toBe(true);
    expect(probs.some((p) => /rótulo de dia não letivo excede/.test(p.message))).toBe(true);
    expect(probs.some((p) => /recuperação invertida/.test(p.message))).toBe(true);
    expect(probs.some((p) => /enrollmentResultDate inválida/.test(p.message))).toBe(true);
  });
});

describe('Requisições com segredos (admin.ts e convex.ts)', () => {
  test('admin exige HTTPS e usa redirect: error', async () => {
    process.env.EVENTS_ADMIN_URL = 'http://example.supabase.co/functions/v1/events-admin';
    process.env.EVENTS_ADMIN_TOKEN = 'secret';
    expect(() => adminConfigDoAmbiente()).toThrow(/HTTPS/);

    await expect(
      upsertCalendarios({ url: 'http://example.supabase.co/functions/v1/events-admin', token: 'secret' }, [])
    ).rejects.toThrow(/HTTPS/);

    let seenRedirect: RequestRedirect | undefined;
    mockFetch(async (_input, init) => {
      seenRedirect = init?.redirect;
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });

    const res = await upsertCalendarios(
      { url: 'https://example.supabase.co/functions/v1/events-admin', token: 'secret' },
      []
    );
    expect(res.ok).toBe(true);
    expect(seenRedirect).toBe('error');
  });

  test('convex exige HTTPS e usa redirect: error', async () => {
    process.env.CONVEX_SITE_URL = 'http://my-app.convex.site';
    process.env.INGEST_API_KEY = 'secret';
    await expect(enviarCalendariosParaConvex([])).rejects.toThrow(/HTTPS/);

    process.env.CONVEX_SITE_URL = 'https://my-app.convex.site';
    const t = await Bun.file(`${import.meta.dir}/fixtures/calendario-2026.txt`).text();
    const r = processarTexto(t, validSrc(2026));

    let seenRedirect: RequestRedirect | undefined;
    mockFetch(async (_input, init) => {
      seenRedirect = init?.redirect;
      return new Response('ok', { status: 200 });
    });

    const count = await enviarCalendariosParaConvex([r.calendars[0]]);
    expect(count).toBe(1);
    expect(seenRedirect).toBe('error');
  });
});
