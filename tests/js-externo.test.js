// JavaScript movido do HTML para js/: o código tem de ser exatamente o de antes, carregado na mesma ordem,
// e a versão (?v=) na página tem de acompanhar o conteúdo do arquivo (senão o navegador serviria JS velho).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { ler, paginasHtml, RAIZ } = require('./helpers');
const { versaoDe } = require('./atualizar-versao-js');

const referencias = [];
for (const pagina of paginasHtml()) {
  for (const m of ler(pagina).matchAll(/<script[^>]*\bsrc="(js\/[^"?]+)(\?v=([0-9a-f]+))?"[^>]*><\/script>/g)) {
    referencias.push({ pagina, arquivo: m[1], versao: m[3] });
  }
}

test('js externo: todo script local referenciado existe e tem ?v= igual à versão do conteúdo', () => {
  assert.ok(referencias.length > 0, 'esperava ao menos js/index-principal.js');
  for (const r of referencias) {
    assert.ok(fs.existsSync(path.join(RAIZ, r.arquivo)), `${r.pagina}: ${r.arquivo} não existe`);
    assert.strictEqual(r.versao, versaoDe(r.arquivo),
      `${r.pagina}: versão de ${r.arquivo} desatualizada. Rode: node tests/atualizar-versao-js.js`);
  }
});

test('js externo: a tela principal carrega o script principal depois do config.js e do supabase, sem defer/async', () => {
  const html = ler('index.html');
  const i = html.indexOf('src="js/index-principal.js');
  assert.ok(i > html.indexOf('src="config.js"') && i > html.indexOf('supabase.js'));
  const tag = html.slice(html.lastIndexOf('<script', i), html.indexOf('</script>', i));
  assert.ok(!/\b(defer|async|type=)/.test(tag), 'o script precisa ser clássico e síncrono, como era inline: ' + tag);
});

test('js externo: o service worker pré-guarda o arquivo (funciona sem internet)', () => {
  assert.ok(ler('sw.js').includes("'./js/index-principal.js'"));
  for (const r of referencias) if (ler('sw.js').includes("'./" + r.pagina + "'")) assert.ok(ler('sw.js').includes("'./" + r.arquivo + "'"), r.pagina + ': falta ' + r.arquivo + ' no sw.js');
});

test('js externo: o arquivo não contém a sequência que fecharia um <script> (seguro mesmo se voltar inline)', () => {
  assert.ok(!/<\/script/i.test(ler('js/index-principal.js')));
});

test('configurações: chave do comparecimento e botão de QR do WhatsApp estão ligados ao código', () => {
  const html = ler('configuracoes.html');
  const js = ler('js/configuracoes.js');
  assert.ok(html.includes('id="cfg-whatsapp-comparecimento"') && html.includes('salvarComparecimentoWhatsapp()'));
  assert.ok(js.includes("update({whatsapp_comparecimento: ligado})"));
  assert.ok(js.includes("c.whatsapp_comparecimento ? 'on' : 'off'"));
  assert.ok(html.includes('conectarWhatsapp()') && js.includes('/functions/v1/whatsapp-conectar'));
});

test('whatsapp-conectar: exige login e administrador, só mexe na instância da própria clínica, CORS restrito', () => {
  const ts = ler('supabase/functions/whatsapp-conectar/index.ts');
  assert.ok(ts.includes("auth.getUser()") && ts.includes('eh_admin'));
  assert.ok(ts.includes(".eq('clinica_id', chamador.clinica_id)"));
  assert.ok(!ts.includes("'Access-Control-Allow-Origin': '*'"));
  assert.ok(ts.includes('sistemasdias\\.com\\.br'));
});
