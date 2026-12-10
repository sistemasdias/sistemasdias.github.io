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
  const ini = codigo.indexOf('const DIAS_MUITO_ATRASADO');
  const fim = codigo.indexOf('];', ini) + 2;
  return new Function(codigo.slice(ini, fim) + '\nreturn GRUPOS_ALERTA;')();
}
test('alertas: cada alerta cai em exatamente um grupo, atrasados primeiro', () => {
  const g = gruposAlerta();
  assert.deepStrictEqual(g.map(x => x.id), ['atrasado', 'semana', 'proximos', 'antigos']);
  for (const d of [-1900, -181, -180, -40, -1, 0, 1, 7, 8, 15, 30]) {
    const quais = g.filter(x => x.pega({ _d: d })).map(x => x.id);
    assert.strictEqual(quais.length, 1, 'dia ' + d);
    assert.strictEqual(quais[0], d < -180 ? 'antigos' : d < 0 ? 'atrasado' : d <= 7 ? 'semana' : 'proximos');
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

// ── adiar e dispensar alertas de retorno ──
function alvo({ pacs, valor = {} }) {
  const gravacoes = [], auditoria = [], toasts = [];
  const campos = { 'adiar-data': { value: '' }, 'adiar-motivo': { value: '' }, 'adiar-titulo': {}, 'modal-adiar': { style: {} } };
  const db = { from: () => ({ update: (d) => ({ eq: async (c, id) => { gravacoes.push({ d, id }); return { error: null }; } }) }) };
  const ctx = {
    pacs, db, HOJE_STR: '2026-12-09', J: JSON.stringify,
    _dataLocalISO: d => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().split('T')[0],
    document: { getElementById: (id) => campos[id] },
    logAuditoria: async (a, d) => auditoria.push([a, d]), toast: (m, t) => toasts.push([m, t]),
    stats() {}, renderAlertas() {}, renderPainelFaltas() {}, fDt: (d) => d,
    MOTIVOS_DISPENSA: ['Paciente não quer mais', 'Outro'], _adiarAlvo: null, _valoresProc: valor,
  };
  const m = montarDeCodigo(codigo, ['normProc', 'calcularValoresProc', 'valorMedioProc', 'retornoAdiadoAte', 'gravarRetornoExtra',
    'adiarAlerta', 'dispensarAlerta', 'voltarAlertaAdiado', 'abrirAdiarAlerta', 'fecharAdiarAlerta', 'contarMotivosDispensa'], ctx);
  return { ...m, campos, gravacoes, auditoria, toasts };
}

test('adiar: o alerta some até a data e volta sozinho quando ela chega', () => {
  const p = { id: 'p1', nome: 'Ana', retornos_status: { 'p1_Botox__ate': '2026-12-20' } };
  const t = alvo({ pacs: [p] });
  assert.strictEqual(t.retornoAdiadoAte(p, 'Botox'), '2026-12-20');
  p.retornos_status['p1_Botox__ate'] = '2026-12-09'; // hoje: já volta
  assert.strictEqual(t.retornoAdiadoAte(p, 'Botox'), null);
  assert.strictEqual(t.retornoAdiadoAte({ id: 'p2', retornos_status: null }, 'Botox'), null);
});

test('adiar: 30 dias grava a data certa sem mexer em outras chaves e registra auditoria', async () => {
  const p = { id: 'p1', nome: 'Ana', retornos_status: { 'p1_Fios': 'aguardando', __reativacao: '2026-01-01' } };
  const t = alvo({ pacs: [p] });
  t.abrirAdiarAlerta('p1', 'Botox');
  await t.adiarAlerta(30);
  assert.strictEqual(t.gravacoes.length, 1);
  const rs = t.gravacoes[0].d.retornos_status;
  assert.match(rs['p1_Botox__ate'], /^\d{4}-\d{2}-\d{2}$/);
  assert.ok(rs['p1_Botox__ate'] > '2026-12-09');
  assert.strictEqual(rs['p1_Fios'], 'aguardando');
  assert.strictEqual(rs.__reativacao, '2026-01-01');
  assert.strictEqual(t.auditoria[0][0], 'Retorno adiado');
});

test('adiar: data escolhida tem de ser futura', async () => {
  const p = { id: 'p1', nome: 'Ana', retornos_status: {} };
  const t = alvo({ pacs: [p] });
  t.abrirAdiarAlerta('p1', 'Botox');
  t.campos['adiar-data'].value = '2026-12-09';
  await t.adiarAlerta(0);
  t.campos['adiar-data'].value = '';
  await t.adiarAlerta(0);
  assert.strictEqual(t.gravacoes.length, 0);
  t.campos['adiar-data'].value = '2027-01-15';
  await t.adiarAlerta(0);
  assert.strictEqual(t.gravacoes[0].d.retornos_status['p1_Botox__ate'], '2027-01-15');
});

test('dispensar: exige motivo, arquiva e guarda motivo e data; limpa um adiamento antigo', async () => {
  const p = { id: 'p1', nome: 'Ana', retornos_status: { 'p1_Botox__ate': '2026-12-20' } };
  const t = alvo({ pacs: [p] });
  t.abrirAdiarAlerta('p1', 'Botox');
  await t.dispensarAlerta();
  assert.strictEqual(t.gravacoes.length, 0, 'sem motivo não grava');
  t.campos['adiar-motivo'].value = 'Paciente não quer mais';
  await t.dispensarAlerta();
  const rs = t.gravacoes[0].d.retornos_status;
  assert.strictEqual(rs['p1_Botox'], 'arquivado');
  assert.strictEqual(rs['p1_Botox__motivo'], 'Paciente não quer mais');
  assert.strictEqual(rs['p1_Botox__motivo_em'], '2026-12-09');
  assert.ok(!('p1_Botox__ate' in rs));
});

test('adiar: "voltar agora" só tira o adiamento', async () => {
  const p = { id: 'p1', nome: 'Ana', retornos_status: { 'p1_Botox__ate': '2026-12-20', 'p1_Botox__adiado_em': '2026-12-01' } };
  const t = alvo({ pacs: [p] });
  await t.voltarAlertaAdiado('p1', 'Botox');
  assert.deepStrictEqual(t.gravacoes[0].d.retornos_status, { 'p1_Botox__adiado_em': '2026-12-01' });
});

test('prioridade: valor médio por procedimento junta variações do nome', () => {
  const t = alvo({ pacs: [] });
  assert.strictEqual(t.normProc('Botox (toxina botulínica)'), 'botox');
  assert.strictEqual(t.normProc(' BOTOX '), 'botox');
  assert.strictEqual(t.normProc('Preenchimento labial'), 'preenchimento');
  const v = t.calcularValoresProc([
    { procedimento: 'Botox (toxina)', valor: 1000 }, { procedimento: 'botox ', valor: 1400 },
    { procedimento: 'Profilaxia', valor: 300 }, { procedimento: 'Botox', valor: 0 }, { procedimento: null, valor: 50 },
  ]);
  assert.deepStrictEqual(v, { botox: 1200, profilaxia: 300 });
});

test('motivos de dispensa: conta só os dos últimos 12 meses', () => {
  const t = alvo({ pacs: [] });
  const ps = [
    { retornos_status: { 'a_Botox__motivo': 'Mudou de cidade', 'a_Botox__motivo_em': '2026-10-01' } },
    { retornos_status: { 'b_Botox__motivo': 'Mudou de cidade', 'b_Botox__motivo_em': '2026-11-01', 'b_Fios__motivo': 'Outro', 'b_Fios__motivo_em': '2024-01-01' } },
    { retornos_status: null },
  ];
  assert.deepStrictEqual(t.contarMotivosDispensa(ps, '2026-12-09'), { 'Mudou de cidade': 2 });
});

test('alertas: o botão do cartão abre o painel de adiar/dispensar e existe o filtro "Adiados"', () => {
  assert.match(codigo, /onclick='abrirAdiarAlerta\(\$\{J\(p\.id\)\},\$\{J\(nomeTrat\)\}\)'/);
  assert.match(html, /setFiltro\('adiado',this\)/);
  assert.match(html, /id="modal-adiar"/);
});

// ── celular ──
test('celular: checkbox e radio não herdam width:100% do campo de texto (ficavam gigantes)', () => {
  assert.match(html, /input\[type=checkbox\],input\[type=radio\]\{[^}]*width:auto[^}]*padding:0/);
});

test('celular: regras de tela pequena para cartões da agenda, botões da lista de pacientes e janelas', () => {
  const mq = html.slice(html.indexOf('@media(max-width:600px){'), html.indexOf('@media print'));
  assert.match(mq, /\.ag-stats-grid\{grid-template-columns:repeat\(2,minmax\(0,1fr\)\)!important\}/);
  assert.match(mq, /\.pa\{display:grid;grid-template-columns:repeat\(4,1fr\)/);
  assert.match(mq, /\.pa \.btn\{[^}]*min-height:40px/);
  assert.match(html + codigo, /class="ag-stats-grid"/);
});

test('celular: a página declara viewport e nenhum modal novo passa de 100% da largura', () => {
  assert.match(html, /<meta name="viewport" content="width=device-width, initial-scale=1.0">/);
  ['modal-ag-aberta', 'modal-adiar'].forEach(id => {
    const m = html.slice(html.indexOf(`id="${id}"`), html.indexOf(`id="${id}"`) + 700);
    assert.match(m, /width:100%;max-width:\d+px/, id);
    assert.match(m, /padding:1rem/, id);
  });
});

test('alertas: retornos com mais de 6 meses de atraso vão para um grupo recolhido, depois dos recuperáveis', () => {
  const m = montarDeCodigo(codigo, ['htmlAlertasAgrupados'], {
    cardAlerta: (p) => `<i>${p.n}</i>`, _alertasMax: {}, ALERTAS_POR_GRUPO: 25, _alertaGrupoAberto: {}, GRUPOS_ALERTA: gruposAlerta(),
  });
  const mk = (n, _d) => ({ n, _d, _t: { nome: 'x' } });
  const out = m.htmlAlertasAgrupados([mk('implante2021', -1909), mk('botox', -10), mk('semana', 2)]);
  assert.ok(out.indexOf('<i>botox</i>') < out.indexOf('<i>semana</i>'));
  assert.ok(out.indexOf('<i>semana</i>') < out.indexOf('<i>implante2021</i>'), 'o muito antigo vem por último');
  const antigos = out.slice(out.indexOf('Muito atrasados'));
  assert.ok(out.slice(0, out.indexOf('Muito atrasados')).lastIndexOf('<details') > -1);
  const tag = out.slice(out.lastIndexOf('<details'), out.indexOf('>', out.lastIndexOf('<details')) + 1);
  assert.ok(!/class="alerta-grupo"\s+open\b/.test(tag), 'o grupo de muito atrasados começa recolhido: ' + tag);
  assert.ok(/class="alerta-grupo"\s+open\b/.test(out.slice(out.indexOf('<details'), out.indexOf('>', out.indexOf('<details')) + 1)), 'o primeiro grupo começa aberto');
  assert.ok(antigos.includes('Muito atrasados (mais de 6 meses) · 1'));
});

test('agenda: procedimento é obrigatório ao criar consulta nova (e só ao criar)', () => {
  const f = codigo.slice(codigo.indexOf('async function salvarConsulta()'), codigo.indexOf('// Verificar conflito de horário'));
  assert.ok(f.includes("if(!aid && !document.getElementById('ag-proc').value){ toast("));
  assert.match(html, /<label>Procedimento \*<\/label>\s*<select id="ag-proc">/);
  assert.ok(html.includes('<option>Outro</option>'), 'precisa existir "Outro" como saída');
});

test('ficha do paciente no celular: os 3 cartões de resumo cabem na largura (3 colunas, empilhados)', () => {
  const ficha = ler('paciente.html');
  const celular = ficha.slice(ficha.indexOf('@media(max-width:600px){'));
  assert.ok(celular.includes('.resumo-grid{grid-template-columns:repeat(3,minmax(0,1fr))'));
  assert.ok(celular.includes('.rc{flex-direction:column'));
});

test('agenda online: procedimento é obrigatório no passo 1 (e o campo avisa com asterisco)', () => {
  const h = ler('agenda-online.html');
  assert.ok(h.includes('<label>Procedimento desejado *</label>'));
  assert.ok(h.includes("if(!document.getElementById('p-proc').value.trim()){ alert("));
});

test('guia de instalação do app: página existe, cobre Android e iPhone e é linkada da ajuda', () => {
  const g = ler('instalar-app.html');
  assert.ok(g.includes('Celular Android (Chrome)') && g.includes('iPhone (Safari)') && g.includes('Adicionar à Tela de Início'));
  assert.ok(ler('ajuda.html').includes('href="instalar-app.html"'));
});
