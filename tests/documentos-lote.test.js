// Impressão em lote da tela de Documentos: marcar vários cards e imprimir tudo de uma vez.
const test = require('node:test');
const assert = require('node:assert');
const { ler, scriptsInline, montarDeCodigo } = require('./helpers');

const html = ler('documentos.html');
const codigo = scriptsInline(html).join('\n');

// Ordem em que os cards aparecem na grade (é a ordem em que os documentos saem no papel)
const cards = [...html.matchAll(/<div class="doc-card" onclick="abrirDoc\('([a-z-]+)'\)">/g)].map(m => m[1]);
// Ordem dos painéis no HTML (a tela empilha os painéis nessa ordem)
const paineis = [...html.matchAll(/<div id="panel-([a-z-]+)" class="panel">/g)].map(m => m[1]);

test('lote: todo card tem um quadradinho de marcar com o mesmo tipo do card', () => {
  assert.ok(cards.length >= 14);
  cards.forEach(tipo => {
    const re = new RegExp(`abrirDoc\\('${tipo}'\\)"><label class="doc-sel"[^>]*><input type="checkbox" value="${tipo}"`);
    assert.match(html, re, 'sem checkbox no card ' + tipo);
  });
  assert.strictEqual((html.match(/class="doc-sel"/g) || []).length, cards.length);
});

test('lote: a ordem dos painéis no HTML é a ordem dos cards (senão "sai na ordem" falha)', () => {
  assert.deepStrictEqual(paineis, cards);
});

test('lote: o CSS de impressão quebra página entre documentos e neutraliza o que atrapalharia', () => {
  assert.match(html, /\.panel\.multi-quebra\s*\{\s*break-before:\s*page/);
  assert.match(html, /body\.multi-print\s*\{\s*page:\s*auto\s*!important/);
  assert.match(html, /body\.multi-print \.main,/);
  // a regra do receituário simples (body:has(#panel-receituario-simples.active) .main) é mais específica:
  // sem este seletor igualmente específico, os termos somem do papel
  assert.match(html, /body\.multi-print:has\(#panel-receituario-simples\.active\) \.main\s*\{\s*display:\s*block\s*!important/);
});

// ── comportamento de imprimirSelecionados ──
function ambiente({ marcados, paciente = { nome: 'Paciente Teste' }, falhaEm = null }) {
  const todos = {};
  const abertos = [];
  const bodyCl = new Set();
  const els = {};
  const el = id => (els[id] = els[id] || { style: {}, textContent: '', disabled: false });
  const document = {
    body: { classList: { add: c => bodyCl.add(c), remove: c => bodyCl.delete(c) } },
    getElementById: id => el(id),
    querySelectorAll: sel => (sel === '#sec-docs .doc-sel input:checked' ? marcados.map(value => ({ value })) : []),
  };
  const toasts = [];
  const prepararDoc = async tipo => {
    if (tipo === falhaEm) throw new Error('falha simulada');
    const p = { tipo, cl: new Set(), classList: { toggle(c, on) { on ? p.cl.add(c) : p.cl.delete(c); } } };
    todos[tipo] = p; abertos.push(tipo);
    return p;
  };
  const abrirDoc = async tipo => { abertos.push('single:' + tipo); };
  const ctx = { document, pacSelecionada: paciente, prepararDoc, abrirDoc, toast: (m, t) => toasts.push([m, t]), window: { scrollTo() {} } };
  const { imprimirSelecionados } = montarDeCodigo(codigo, ['imprimirSelecionados', 'tiposSelecionados'], ctx);
  return { imprimirSelecionados, todos, abertos, bodyCl, toasts, el };
}

test('imprimirSelecionados: 2+ documentos → todos preparados na ordem, quebra de página a partir do 2º, barra visível', async () => {
  const a = ambiente({ marcados: ['autorizacao-imagem', 'termo-botox', 'atestado'] });
  await a.imprimirSelecionados();
  assert.deepStrictEqual(a.abertos, ['autorizacao-imagem', 'termo-botox', 'atestado']);
  assert.ok(a.bodyCl.has('multi-print'));
  assert.strictEqual(a.todos['autorizacao-imagem'].cl.has('multi-quebra'), false);
  assert.strictEqual(a.todos['termo-botox'].cl.has('multi-quebra'), true);
  assert.strictEqual(a.todos['atestado'].cl.has('multi-quebra'), true);
  assert.strictEqual(a.el('multi-bar').style.display, 'flex');
  assert.match(a.el('multi-bar-txt').textContent, /^3 documentos prontos/);
});

test('imprimirSelecionados: nenhum marcado avisa e não abre nada; sem paciente também', async () => {
  const a = ambiente({ marcados: [] });
  await a.imprimirSelecionados();
  assert.deepStrictEqual(a.abertos, []);
  assert.strictEqual(a.toasts[0][1], 'vermelho');
  const b = ambiente({ marcados: ['atestado', 'termo-botox'], paciente: null });
  await b.imprimirSelecionados();
  assert.deepStrictEqual(b.abertos, []);
});

test('imprimirSelecionados: um só marcado abre o documento normalmente (sem modo lote)', async () => {
  const a = ambiente({ marcados: ['atestado'] });
  await a.imprimirSelecionados();
  assert.deepStrictEqual(a.abertos, ['single:atestado']);
  assert.strictEqual(a.bodyCl.has('multi-print'), false);
});

test('imprimirSelecionados: se um documento falhar, os outros continuam e o usuário é avisado', async () => {
  const a = ambiente({ marcados: ['anamnese', 'orcamento', 'atestado'], falhaEm: 'orcamento' });
  const erro = console.error; console.error = () => {};
  try { await a.imprimirSelecionados(); } finally { console.error = erro; }
  assert.deepStrictEqual(a.abertos, ['anamnese', 'atestado']);
  assert.ok(a.toasts.some(([m, t]) => t === 'vermelho' && /orcamento/.test(m)));
  assert.match(a.el('multi-bar-txt').textContent, /^2 documentos prontos/);
});

// ── atalhos (combos) ──
test('combos: só usam documentos que existem como card, sem repetir, e todo botão aponta para um combo', () => {
  // COMBOS_DOCS é um objeto de várias linhas: extrai e avalia o literal
  const m = codigo.match(/const COMBOS_DOCS=(\{[\s\S]*?\n\});/);
  assert.ok(m, 'COMBOS_DOCS não encontrado');
  const combos = new Function('return ' + m[1])();
  Object.entries(combos).forEach(([id, tipos]) => {
    assert.ok(tipos.length >= 2, id);
    assert.strictEqual(new Set(tipos).size, tipos.length, 'repetido em ' + id);
    tipos.forEach(t => assert.ok(cards.includes(t), `${id}: "${t}" não é um card`));
  });
  [...html.matchAll(/marcarCombo\('([a-z]+)'\)/g)].forEach(b => assert.ok(combos[b[1]], 'botão sem combo: ' + b[1]));
});

test('marcarCombo: marca só os documentos do combo e troca a marcação anterior', () => {
  const caixas = ['anamnese', 'termo-botox', 'termo-preenchimento', 'autorizacao-imagem', 'atestado'].map(value => ({ value, checked: value === 'atestado' }));
  let atualizou = 0;
  const document = { querySelectorAll: () => caixas };
  const m = codigo.match(/const COMBOS_DOCS=(\{[\s\S]*?\n\});/);
  const { marcarCombo } = montarDeCodigo(codigo, ['marcarCombo'], { document, atualizarSelecaoDocs: () => { atualizou++; }, COMBOS_DOCS: new Function('return ' + m[1])() });
  marcarCombo('toxina');
  assert.deepStrictEqual(caixas.filter(c => c.checked).map(c => c.value), ['anamnese', 'termo-botox', 'autorizacao-imagem']);
  assert.strictEqual(atualizou, 1);
  marcarCombo('inexistente');
  assert.strictEqual(caixas.filter(c => c.checked).length, 0);
});
