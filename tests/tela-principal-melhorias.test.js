// Melhorias da tela principal (index.html): fechar consultas em lote, alertas agrupados, painel de faltas,
// correção do card "aguardando pagamento" e abertura em paralelo.
const test = require('node:test');
const assert = require('node:assert');
const { ler, scriptsInline, montarDeCodigo } = require('./helpers');

const html = ler('index.html');
const codigo = scriptsInline(html).join('\n');

// ── bug do card "atendimentos aguardando confirmação de pagamento" ──
test('plano_itens: a consulta não embute pacientes(...) (não há chave estrangeira → dava erro 400 e o card sumia)', () => {
  const trecho = codigo.slice(codigo.indexOf('async function renderAtendPendentes'), codigo.indexOf('async function renderAnamnesesOnline'));
  assert.ok(trecho.includes("db.from('plano_itens')"));
  const sel = trecho.match(/\.select\('([^']*)'\)/)[1];
  assert.ok(!/pacientes\s*\(/.test(sel), 'ainda embute pacientes(...): ' + sel);
  assert.match(trecho, /if\(error\)/, 'não trata o erro');
  assert.match(trecho, /pacs\|\|\[\]\)\.find\(p=>p\.id===i\.paciente_id\)/, 'não busca o nome em pacs');
});

test('alertas: filtro "Com Instagram" não usa mais a variável inexistente "lista"', () => {
  const f = codigo.slice(codigo.indexOf('function renderAlertas()'), codigo.indexOf('// RENDER PACIENTES'));
  assert.ok(!/instagram'\)\s*lista=/.test(f));
  assert.match(f, /filtroAtivo==='instagram'\)\s*filtrados=todos\.filter\(p=>p\.instagram\)/);
});

// ── alertas agrupados ──
function gruposAlerta() {
  const ini = codigo.indexOf('const GRUPOS_ALERTA=');
  const fim = codigo.indexOf('];', ini) + 2;
  return new Function(codigo.slice(ini, fim) + '\nreturn GRUPOS_ALERTA;')();
}
test('alertas: cada alerta cai em exatamente um grupo, atrasados primeiro', () => {
  const g = gruposAlerta();
  assert.deepStrictEqual(g.map(x => x.id), ['atrasado', 'semana', 'proximos']);
  for (const d of [-40, -1, 0, 1, 7, 8, 15, 30]) {
    const quais = g.filter(x => x.pega({ _d: d })).map(x => x.id);
    assert.strictEqual(quais.length, 1, 'dia ' + d);
    assert.strictEqual(quais[0], d < 0 ? 'atrasado' : d <= 7 ? 'semana' : 'proximos');
  }
});

test('alertas: lista longa mostra só uma parte e oferece "mostrar mais"', () => {
  const m = montarDeCodigo(codigo, ['htmlAlertasAgrupados'], {
    cardAlerta: (p) => `<i>${p.n}</i>`, _alertasMax: {}, ALERTAS_POR_GRUPO: 25, _alertaGrupoAberto: {},
    GRUPOS_ALERTA: gruposAlerta(),
  });
  const lista = Array.from({ length: 60 }, (_, i) => ({ n: i, _d: -5, _t: { nome: 'x' } }))
    .concat([{ n: 'a', _d: 3, _t: { nome: 'x' } }, { n: 'b', _d: 20, _t: { nome: 'x' } }]);
  const out = m.htmlAlertasAgrupados(lista);
  assert.strictEqual((out.match(/<i>/g) || []).length, 25 + 1 + 1);
  assert.match(out, /Atrasados · 60/);
  assert.match(out, /Mostrar mais 25 \(faltam 35\)/);
  assert.ok(out.indexOf('Atrasados') < out.indexOf('Esta semana') && out.indexOf('Esta semana') < out.indexOf('Próximos'));
});

// ── painel de faltas ──
function painel() {
  return montarDeCodigo(codigo, ['calcularPainelFaltas', 'retornosVencidosPorProcedimento'], {
    _dataLocalISO: d => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().split('T')[0],
    dias: (dr) => { if (!dr) return null; const h = new Date('2026-12-09T00:00:00'); const r = new Date(dr + 'T12:00:00'); return Math.ceil((r - h) / 86400000); },
    getStatusRetorno: (p, n) => (p.retornos_status || {})[n] || 'pendente',
  });
}
test('painel de faltas: taxa só conta consultas fechadas (compareceu/faltou), no período, sem cancelada nem futuras', () => {
  const { calcularPainelFaltas } = painel();
  const c = (data, status, proc = 'Botox', nome = 'Ana', pid = 'p1') => ({ data, status, procedimento: proc, nome, paciente_id: pid });
  const cons = [
    c('2026-12-01', 'realizado'), c('2026-12-02', 'realizado'), c('2026-12-03', 'faltou'), c('2026-12-04', 'faltou', 'Botox', 'Ana', 'p1'),
    c('2026-12-05', 'cancelado'), c('2026-12-09', 'faltou'), c('2026-12-20', 'agendado'), c('2026-01-01', 'faltou'),
  ];
  const r = calcularPainelFaltas(cons, 30, '2026-12-09', new Date('2026-12-09T12:00:00'));
  assert.strictEqual(r.total, 4);
  assert.strictEqual(r.faltou, 2);
  assert.strictEqual(r.taxa, 0.5);
  assert.deepStrictEqual(r.porProc.Botox, { total: 4, faltas: 2 });
  assert.deepStrictEqual(r.reincidentes.map(x => [x.id, x.faltas]), [['p1', 2]]);
  const vazio = calcularPainelFaltas([], 30, '2026-12-09', new Date('2026-12-09T12:00:00'));
  assert.strictEqual(vazio.taxa, 0);
});

test('painel de faltas: retornos vencidos por procedimento ignoram arquivados e os ainda no prazo', () => {
  const { retornosVencidosPorProcedimento } = painel();
  const pacs = [
    { tratamentos_adicionais: [{ nome: 'Botox', dataRetorno: '2026-11-01' }, { nome: 'Preenchimento', dataRetorno: '2027-01-01' }] },
    { tratamentos_adicionais: [{ nome: 'Botox', dataRetorno: '2026-10-01' }, { nome: 'Fios', dataRetorno: '2026-10-01' }], retornos_status: { Fios: 'arquivado' } },
  ];
  assert.deepStrictEqual(retornosVencidosPorProcedimento(pacs), { Botox: 2 });
});

// ── fechamento em lote ──
function lote({ consultas, falhaNoLote = false }) {
  const chamadas = [], auditoria = [], toasts = [], confirmacoes = [];
  const db = {
    from: () => ({
      update: (d) => ({
        in: (col, ids) => ({
          select: async () => {
            chamadas.push({ d, ids });
            if (falhaNoLote) return { error: { message: 'x' } };
            ids.forEach(id => { const c = consultas.find(x => x.id === id); if (c) c.status = d.status; });
            return { data: ids.map(id => ({ id })) };
          },
        }),
      }),
    }),
  };
  const ctx = {
    consultas, db, HOJE_STR: '2026-12-09',
    logAuditoria: async (a, d) => auditoria.push([a, d]),
    toast: (m, t) => toasts.push([m, t]),
    confirm: (m) => { confirmacoes.push(m); return true; },
    renderAgendaAberta() {}, renderListaAgendaAberta() {}, renderHoje() {}, renderCal() {}, renderConsDia() {}, renderConsMes() {}, renderAgendaStats() {},
    agDia: null, _ROTULO_DESFECHO: { realizado: 'compareceu', faltou: 'faltou', cancelado: 'cancelada' },
    _agAbertaSel: new Set(consultas.map(c => c.id)), _agAbertaUndo: null,
  };
  const m = montarDeCodigo(codigo, ['consultasSemDesfecho', 'resolverAgendaAbertaLote', 'desfazerLoteAgendaAberta'], ctx);
  return { ...m, chamadas, auditoria, toasts, confirmacoes };
}

test('lote: marca todas as selecionadas em poucas gravações (blocos de 50) e registra uma só auditoria', async () => {
  const consultas = Array.from({ length: 120 }, (_, i) => ({ id: 'c' + i, data: '2026-11-01', hora: '10:00', status: 'agendado', nome: 'X' }));
  const t = lote({ consultas });
  await t.resolverAgendaAbertaLote('realizado');
  assert.deepStrictEqual(t.chamadas.map(c => c.ids.length), [50, 50, 20]);
  assert.ok(consultas.every(c => c.status === 'realizado'));
  assert.strictEqual(t.auditoria.length, 1);
  assert.match(t.confirmacoes[0], /120 consultas/);
});

test('lote: só mexe em consulta passada e sem desfecho (futura e já realizada ficam como estão)', async () => {
  const consultas = [
    { id: 'a', data: '2026-11-01', status: 'agendado' }, { id: 'b', data: '2026-12-20', status: 'agendado' },
    { id: 'c', data: '2026-11-02', status: 'realizado' }, { id: 'd', data: '2026-11-03', status: 'confirmado' },
  ];
  const t = lote({ consultas });
  await t.resolverAgendaAbertaLote('faltou');
  assert.deepStrictEqual(consultas.map(c => c.status), ['faltou', 'agendado', 'realizado', 'faltou']);
});

test('lote: se o banco falhar, nada muda na tela e avisa', async () => {
  const consultas = [{ id: 'a', data: '2026-11-01', status: 'agendado' }];
  const t = lote({ consultas, falhaNoLote: true });
  await t.resolverAgendaAbertaLote('realizado');
  assert.strictEqual(consultas[0].status, 'agendado');
  assert.strictEqual(t.toasts.at(-1)[1], 'vermelho');
});

test('lote: a tela tem seleção, "mais de 30 dias" e desfazer', () => {
  ['agAbertaSelecionar', 'agAbertaMarcar', 'desfazerLoteAgendaAberta', 'resolverAgendaAbertaLote'].forEach(f =>
    assert.ok(codigo.includes('function ' + f), f));
  assert.match(codigo, /Só as com mais de 30 dias/);
  assert.match(codigo, /Desfazer o último lote/);
});

// ── abertura mais rápida ──
test('abertura: pacientes são pedidos junto com a configuração e o resto é desenhado depois', () => {
  const c = codigo.slice(codigo.indexOf('async function carregar()'), codigo.indexOf('async function carregarAgenda()'));
  assert.ok(c.indexOf("db.from('pacientes')") < c.indexOf('await window.CLINICA_CONFIG_PRONTO'), 'pacientes deve ser pedido antes de esperar a config');
  assert.match(c, /requestIdleCallback\(_resto/);
  assert.ok(c.indexOf('renderHoje()') < c.indexOf('_resto'), 'a tela de hoje desenha primeiro');
});
