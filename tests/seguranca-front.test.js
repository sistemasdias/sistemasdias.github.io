// Reforços de segurança do site e das Edge Functions: CSP + SRI nas páginas, CORS restrito nas funções.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { stripTypeScriptTypes } = require('node:module');
const { ler, paginasHtml } = require('./helpers');

const RAIZ = path.join(__dirname, '..');
const SB = 'https://nathaeuqbeqlvkftbmes.supabase.co';

function cspDe(html) {
  const m = html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)"/);
  return m ? Object.fromEntries(m[1].split(';').map(d => d.trim()).filter(Boolean).map(d => { const [k, ...v] = d.split(/\s+/); return [k, v]; })) : null;
}

// ── CSP ──
test('CSP: toda página tem a política, sem eval, sem script de origem solta, sem objetos e sem <base> estranha', () => {
  paginasHtml().forEach(p => {
    const csp = cspDe(ler(p));
    assert.ok(csp, p + ': sem Content-Security-Policy');
    assert.deepStrictEqual(csp['object-src'], ["'none'"], p);
    assert.deepStrictEqual(csp['base-uri'], ["'self'"], p);
    assert.deepStrictEqual(csp['form-action'], ["'self'"], p);
    assert.ok(!csp['script-src'].includes("'unsafe-eval'") && !csp['script-src'].includes('*') && !csp['script-src'].includes('https:'), p + ': script-src frouxo');
    assert.deepStrictEqual(csp['script-src'].filter(x => x.startsWith('http')), ['https://cdn.jsdelivr.net'], p);
    assert.ok(csp['img-src'].every(x => x !== '*' && x !== 'https:'), p + ': img-src frouxo');
  });
});

test('CSP: connect-src só aceita https: genérico em configuracoes.html (a Evolution do usuário é um endereço digitado)', () => {
  paginasHtml().forEach(p => {
    const frouxo = cspDe(ler(p))['connect-src'].includes('https:');
    assert.strictEqual(frouxo, p === 'configuracoes.html', p);
  });
});

test('CSP: todo fetch/recurso externo do código aparece liberado na política da própria página (senão quebra em produção)', () => {
  paginasHtml().forEach(p => {
    const html = ler(p);
    const csp = cspDe(html);
    const libera = (diretiva, url) => {
      const o = new URL(url).origin;
      return csp[diretiva].some(x => x === o || x === 'https:');
    };
    // fetch('https://host/...') ou fetch(`https://host/...`) dentro da página e do config.js (carregado por todas)
    const codigo = html + (html.includes('src="config.js"') ? ler('config.js') : '');
    [...codigo.matchAll(/fetch\(\s*[`'"](https:\/\/[^/`'"$]+)/g)].forEach(m =>
      assert.ok(libera('connect-src', m[1]), `${p}: fetch para ${m[1]} não está no connect-src`));
    [...html.matchAll(/<script[^>]+src="(https:[^"]+)"/g)].forEach(m =>
      assert.ok(libera('script-src', m[1]), `${p}: script ${m[1]} fora do script-src`));
    [...html.matchAll(/<link[^>]+href="(https:[^"]+)"/g)].forEach(m =>
      assert.ok(libera('style-src', m[1]) || libera('font-src', m[1]), `${p}: link ${m[1]} fora do style/font-src`));
    // o endereço do Supabase usado pelas páginas
    assert.ok(csp['connect-src'].includes(SB), p + ': Supabase fora do connect-src');
  });
});

// ── SRI ──
test('SRI: todo script de CDN tem versão exata, integrity sha384 e crossorigin (nada de @2 solto)', () => {
  let total = 0;
  paginasHtml().forEach(p => {
    [...ler(p).matchAll(/<script\b[^>]*\bsrc="(https:[^"]+)"[^>]*>/g)].forEach(m => {
      total++;
      assert.match(m[0], /integrity="sha384-[A-Za-z0-9+/]{64}"/, `${p}: sem integrity em ${m[1]}`);
      assert.match(m[0], /crossorigin="anonymous"/, `${p}: sem crossorigin em ${m[1]}`);
      assert.match(m[1], /@\d+\.\d+\.\d+(\/|$)/, `${p}: versão não fixada em ${m[1]}`);
    });
  });
  assert.ok(total >= 18);
});

// ── CORS das Edge Functions ──
async function carregar(nome) {
  const fonte = stripTypeScriptTypes(fs.readFileSync(path.join(RAIZ, 'supabase/functions', nome, 'index.ts'), 'utf8'))
    .replace(/^import .*$/gm, '');
  let handler;
  const Deno = { env: { get: () => 'x' }, serve: h => { handler = h; } };
  new Function('createClient', 'classificarResposta', 'classificarSaida', 'escolherConsulta', 'ultimos8', 'ultimos9', 'Deno',
    fonte)(() => ({}), () => {}, () => {}, () => {}, () => {}, () => {}, Deno);
  return handler;
}
const preflight = (origin) => new Request('https://x.supabase.co/functions/v1/f', { method: 'OPTIONS', headers: origin ? { Origin: origin } : {} });

for (const fn of ['criar-cliente-completo', 'whatsapp-enviar']) {
  test(`CORS ${fn}: só o próprio sistema recebe Access-Control-Allow-Origin`, async () => {
    const h = await carregar(fn);
    const ok = ['https://sistemasdias.github.io', 'https://anna-carolina.sistemasdias.com.br', 'https://sistemasdias.com.br'];
    for (const o of ok) {
      const r = await h(preflight(o));
      assert.strictEqual(r.headers.get('Access-Control-Allow-Origin'), o, o);
      assert.match(r.headers.get('Vary') || '', /Origin/);
    }
    const ruins = ['https://evil.com', 'http://sistemasdias.github.io', 'https://sistemasdias.com.br.evil.com',
      'https://sistemasdias.github.io.evil.com', 'https://xsistemasdias.com.br', 'null', 'https://a.b.sistemasdias.com.br'];
    for (const o of ruins) assert.strictEqual((await h(preflight(o))).headers.get('Access-Control-Allow-Origin'), null, o);
    assert.strictEqual((await h(preflight(null))).headers.get('Access-Control-Allow-Origin'), null);
  });
}

test("CORS: nenhuma função devolve '*' e o webhook (só servidor→servidor) não tem Allow-Origin nenhum", async () => {
  fs.readdirSync(path.join(RAIZ, 'supabase/functions')).forEach(n => {
    const f = path.join(RAIZ, 'supabase/functions', n, 'index.ts');
    if (fs.existsSync(f)) assert.ok(!/Allow-Origin'?\s*:\s*'\*'/.test(fs.readFileSync(f, 'utf8')), n + " ainda tem Allow-Origin '*'");
  });
  const h = await carregar('whatsapp-webhook');
  assert.strictEqual((await h(preflight('https://sistemasdias.github.io'))).headers.get('Access-Control-Allow-Origin'), null);
});
