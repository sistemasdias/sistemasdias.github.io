// Pergunta de comparecimento pelo WhatsApp: regras puras, uma rodada com banco/envio falsos,
// interpretação da resposta e as garantias de segurança (nasce desligada, não responde fora de contexto).
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { ler } = require('./helpers');

const imp = (rel) => import(pathToFileURL(path.join(__dirname, '..', rel)).href);

// Banco falso mínimo: tabelas em memória, filtros eq/is/in/gte, select/update encadeáveis.
function bancoFalso(tabelas) {
  function consulta(nome) {
    const f = [];
    let upd = null;
    const q = {
      select() { return q; },
      update(v) { upd = v; return q; },
      eq(c, v) { f.push((r) => r[c] === v); return q; },
      is(c, v) { f.push((r) => (r[c] ?? null) === v); return q; },
      in(c, vs) { f.push((r) => vs.includes(r[c])); return q; },
      gte(c, v) { f.push((r) => r[c] >= v); return q; },
      order() { return q; }, limit() { return q; },
      maybeSingle() { return q.then((x) => ({ data: (x.data || [])[0] || null, error: null })); },
      then(ok, err) {
        const alvo = tabelas[nome].filter((r) => f.every((fn) => fn(r)));
        if (upd) alvo.forEach((r) => Object.assign(r, upd));
        return Promise.resolve({ data: alvo.map((r) => ({ ...r })), error: null }).then(ok, err);
      },
    };
    return q;
  }
  return { from: consulta };
}

const HOJE = '2026-12-10';
const as19h = new Date('2026-12-10T22:00:00Z'); // 19:00 em Brasília

test('janela: só entre 19h e 22h de Brasília', async () => {
  const { dentroDaJanela, agoraBrasilia } = await imp('supabase/functions/comparecimento-processar/selecao.mjs');
  assert.strictEqual(dentroDaJanela(new Date('2026-12-10T21:59:00Z')), false); // 18:59
  assert.strictEqual(dentroDaJanela(new Date('2026-12-10T22:00:00Z')), true);  // 19:00
  assert.strictEqual(dentroDaJanela(new Date('2026-12-11T00:59:00Z')), true);  // 21:59
  assert.strictEqual(dentroDaJanela(new Date('2026-12-11T01:00:00Z')), false); // 22:00
  assert.strictEqual(agoraBrasilia(new Date('2026-12-11T01:30:00Z')).data, '2026-12-10'); // ainda é "hoje" em Brasília
});

test('seleção: só hoje, em aberto, sem pergunta, com telefone; uma por número', async () => {
  const { escolherParaPerguntar } = await imp('supabase/functions/comparecimento-processar/selecao.mjs');
  const c = (o) => ({ id: 'x', data: HOJE, hora: '10:00', status: 'agendado', telefone: '17999990000', paciente_id: 'p', comparecimento_perguntado_em: null, ...o });
  const lista = [
    c({ id: 'ok1' }),
    c({ id: 'amanha', data: '2026-12-11', telefone: '17911112222' }),
    c({ id: 'cancelada', status: 'cancelado', telefone: '17922223333' }),
    c({ id: 'bloqueio', status: 'bloqueado', telefone: '17933334444' }),
    c({ id: 'jaPerguntada', telefone: '17944445555', comparecimento_perguntado_em: '2026-12-10T22:00:00Z' }),
    c({ id: 'semTel', telefone: '', }),
    c({ id: 'semPaciente', telefone: '17955556666', paciente_id: null }),
    c({ id: 'mesmoNumero', hora: '15:00' }),
    c({ id: 'outra', telefone: '17966667777', hora: '09:00' }),
  ];
  const ids = escolherParaPerguntar(lista, HOJE).map((x) => x.id);
  assert.deepStrictEqual(ids, ['outra', 'ok1']); // ordenadas por hora; "mesmoNumero" cai fora
  assert.strictEqual(escolherParaPerguntar(lista, HOJE, 1).length, 1);
});

test('rodada: pergunta só na clínica ligada, só na janela, e não repete', async () => {
  const { processarComparecimento } = await imp('supabase/functions/comparecimento-processar/processar.mjs');
  const mk = () => bancoFalso({
    config_clinica: [{ clinica_id: 'A', whatsapp_comparecimento: true }, { clinica_id: 'B', whatsapp_comparecimento: false }],
    whatsapp_instancias: [{ clinica_id: 'A', instancia_nome: 'iA', ativo: true, criado_em: '1' }, { clinica_id: 'B', instancia_nome: 'iB', ativo: true, criado_em: '1' }],
    pacientes: [{ id: 'p1', sem_divulgacao: false }, { id: 'p2', sem_divulgacao: true }, { id: 'p3', sem_divulgacao: false }],
    agenda: [
      { id: 'a1', clinica_id: 'A', nome: 'Maria Souza', data: HOJE, hora: '10:00:00', status: 'agendado', telefone: '17999990001', paciente_id: 'p1', comparecimento_perguntado_em: null },
      { id: 'a2', clinica_id: 'A', nome: 'Pedido Sair', data: HOJE, hora: '11:00:00', status: 'agendado', telefone: '17999990002', paciente_id: 'p2', comparecimento_perguntado_em: null },
      { id: 'b1', clinica_id: 'B', nome: 'Outra Clinica', data: HOJE, hora: '10:00:00', status: 'agendado', telefone: '17999990003', paciente_id: 'p3', comparecimento_perguntado_em: null },
    ],
  });

  const db = mk(); const enviados = [];
  const enviar = async (m) => { enviados.push(m); return { ok: true }; };
  const r = await processarComparecimento(db, enviar, as19h);
  assert.strictEqual(r.perguntas, 1);
  assert.strictEqual(enviados.length, 1);
  assert.strictEqual(enviados[0].instancia, 'iA');
  assert.strictEqual(enviados[0].numero, '17999990001');
  assert.match(enviados[0].texto, /Maria/);
  assert.match(enviados[0].texto, /Responda \*SIM\* ou \*NÃO\*/);
  // segunda rodada: não repete
  assert.strictEqual((await processarComparecimento(db, enviar, as19h)).perguntas, 0);
  assert.strictEqual(enviados.length, 1);
  // fora da janela: nada
  const db2 = mk(); const env2 = [];
  const r2 = await processarComparecimento(db2, async (m) => { env2.push(m); return { ok: true }; }, new Date('2026-12-10T20:00:00Z'));
  assert.strictEqual(r2.foraDaJanela, true); assert.strictEqual(env2.length, 0);
  // falha de envio: libera para tentar de novo
  const db3 = mk();
  const r3 = await processarComparecimento(db3, async () => ({ ok: false, erro: 'x' }), as19h);
  assert.strictEqual(r3.erros, 1);
  const r3b = await processarComparecimento(db3, async () => ({ ok: true }), as19h);
  assert.strictEqual(r3b.perguntas, 1);
});

test('resposta: só "1"/"2" e variações curtas e inequívocas', async () => {
  const { classificarComparecimento, classificarResposta } = await imp('supabase/functions/whatsapp-webhook/resposta.mjs');
  for (const t of ['1', ' 1 ', 'Sim', 'SIM!', 'Compareci', 'eu compareci', 'sim fui']) assert.strictEqual(classificarComparecimento(t), 'compareceu', t);
  for (const t of ['2', 'Não', 'NÃO!', 'Não compareci', 'nao fui', 'Faltei', 'não consegui ir']) assert.strictEqual(classificarComparecimento(t), 'faltou', t);
  for (const t of ['ok', 'talvez', '3', '12', 'sim, mas queria remarcar', 'nao sei', 'vou remarcar', 'compareci mas gostaria de falar com a doutora, pode ser?', '', null]) {
    assert.strictEqual(classificarComparecimento(t), null, String(t));
  }
  // "1" continua sendo "confirmou" na confirmação de consulta: quem decide é haver pergunta aberta
  assert.strictEqual(classificarResposta('1'), 'confirmou');
});

test('pergunta aberta: recente, sem resposta, consulta em aberto; senão null (cai no fluxo normal)', async () => {
  const { escolherPerguntaAberta } = await imp('supabase/functions/whatsapp-webhook/resposta.mjs');
  const agora = new Date('2026-12-10T23:00:00Z');
  const c = (o) => ({ status: 'agendado', comparecimento_perguntado_em: '2026-12-10T22:00:00Z', comparecimento_resposta: null, ...o });
  assert.strictEqual(escolherPerguntaAberta([c({ id: 'a' })], agora).id, 'a');
  assert.strictEqual(escolherPerguntaAberta([c({ id: 'velha', comparecimento_perguntado_em: '2026-12-09T20:00:00Z' })], agora), null); // > 24 h
  assert.strictEqual(escolherPerguntaAberta([c({ id: 'resp', comparecimento_resposta: 'faltou' })], agora), null);
  assert.strictEqual(escolherPerguntaAberta([c({ id: 'nunca', comparecimento_perguntado_em: null })], agora), null);
  assert.strictEqual(escolherPerguntaAberta([c({ id: 'cancel', status: 'cancelado' })], agora), null);
  assert.strictEqual(escolherPerguntaAberta([c({ id: 'antiga', comparecimento_perguntado_em: '2026-12-10T21:00:00Z' }), c({ id: 'nova' })], agora).id, 'nova');
});

test('segurança: nasce desligado, cron separado e protegido, webhook só age com pergunta aberta', () => {
  const mig = ler('supabase/migrations/20261210_comparecimento_whatsapp.sql');
  assert.match(mig, /whatsapp_comparecimento boolean not null default false/);
  assert.match(mig, /comparecimento_resposta in \('compareceu', 'faltou'\)/);
  const cron = ler('supabase/migrations/20261210_comparecimento_cron_LIGAR.sql');
  assert.match(cron, /cron\.schedule\('comparecimento-processar'/);
  assert.match(cron, /x-cron-secret/);
  const fn = ler('supabase/functions/comparecimento-processar/index.ts');
  assert.match(fn, /divulgacao_cron_confere/);
  assert.match(fn, /Não autorizado/);
  const wh = ler('supabase/functions/whatsapp-webhook/index.ts');
  assert.match(wh, /classificarComparecimento\(texto\)\s*\n\s*&& !\(await estaAutorizado/);
  assert.match(wh, /\.is\('comparecimento_resposta', null\)/);
  assert.ok(wh.indexOf('processarRespostaComparecimento(adminClient, instancia.clinica_id') < wh.indexOf('processarRespostaPaciente(adminClient, instancia.clinica_id'), 'o comparecimento é tratado antes da confirmação');
});
