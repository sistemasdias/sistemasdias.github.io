// Edge Function: whatsapp-webhook
// Recebe os eventos MESSAGES_UPSERT que a Evolution API dispara a cada
// mensagem (enviada ou recebida) de uma instância conectada.
// Não usa verify_jwt — a Evolution não manda um JWT do Supabase, então a
// própria Evolution deve ser configurada com o header/segredo abaixo.
// Só grava com a service_role key, que ignora RLS por natureza.

import { createClient } from 'jsr:@supabase/supabase-js@2';
import { classificarComparecimento, classificarResposta, classificarSaida, escolherConsulta, escolherPerguntaAberta, ultimos8, ultimos9 } from './resposta.mjs';

// Webhook: quem chama é o servidor da Evolution, nunca um navegador — por isso NÃO há Access-Control-Allow-Origin
// (antes era '*'). Sem esse cabeçalho nenhum site consegue chamar esta função a partir de uma página.
const corsHeaders = {
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-webhook-secret',
};

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}

function extrairTexto(message: Record<string, unknown> | undefined | null): string {
  if (!message) return '';
  const m = message as Record<string, any>;
  return (
    m.conversation ||
    m.extendedTextMessage?.text ||
    m.imageMessage?.caption ||
    m.videoMessage?.caption ||
    m.documentMessage?.caption ||
    ''
  );
}

function soDigitos(s: string): string {
  return String(s || '').replace(/\D/g, '');
}

// Compara números tolerando presença/ausência de código do país (55) —
// um é considerado o mesmo do outro se um "termina" com o outro.
function numerosBatem(a: string, b: string): boolean {
  if (!a || !b) return false;
  return a.endsWith(b) || b.endsWith(a);
}

async function enviarTexto(instanciaNome: string, numero: string, texto: string) {
  const evolutionUrl = Deno.env.get('EVOLUTION_API_URL')!;
  const evolutionKey = Deno.env.get('EVOLUTION_API_KEY')!;
  try {
    await fetch(`${evolutionUrl}/message/sendText/${instanciaNome}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: evolutionKey },
      body: JSON.stringify({ number: numero, text: texto }),
    });
  } catch (e) {
    console.error('[enviarTexto]', e);
  }
}

const MSG_FORMATO =
  'Não entendi o comando. Use exatamente este formato:\n\n' +
  'agendar: Nome completo do paciente, DD/MM HH:MM, Procedimento (opcional)\n\n' +
  'Exemplos:\n' +
  'agendar: Claudio Gallego Dias Filho, 16/09 14:00\n' +
  'agendar: Claudio Gallego Dias Filho, 16/09 14:00, Botox';

interface ComandoAgendar {
  nome: string;
  data: string; // YYYY-MM-DD
  hora: string; // HH:MM
  procedimento: string | null;
}

function parseComandoAgendar(texto: string): ComandoAgendar | null {
  const semPrefixo = texto.replace(/^\s*agendar\s*:?\s*/i, '');
  const partes = semPrefixo.split(',');
  if (partes.length !== 2 && partes.length !== 3) return null;

  const nome = partes[0].trim();
  const dataHora = partes[1].trim();
  const procedimento = partes[2]?.trim() || null;
  if (!nome) return null;

  const m = dataHora.match(/^(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?\s+(\d{1,2}):(\d{2})$/);
  if (!m) return null;

  const [, diaStr, mesStr, anoStr, horaStr, minStr] = m;
  const dia = parseInt(diaStr, 10);
  const mes = parseInt(mesStr, 10);
  const ano = anoStr ? parseInt(anoStr, 10) : new Date().getFullYear();
  const hora = parseInt(horaStr, 10);
  const min = parseInt(minStr, 10);
  if (mes < 1 || mes > 12 || dia < 1 || dia > 31 || hora > 23 || min > 59) return null;

  const data = `${ano}-${String(mes).padStart(2, '0')}-${String(dia).padStart(2, '0')}`;
  const horaFmt = `${String(hora).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
  return { nome, data, hora: horaFmt, procedimento };
}

function fmtDataBR(data: string): string {
  const [ano, mes, dia] = data.split('-');
  return `${dia}/${mes}/${ano}`;
}

function fmtBRL(v: number): string {
  return `R$ ${v.toFixed(2).replace('.', ',')}`;
}

// Servidor roda em UTC; a clínica opera em horário de Brasília (UTC-3).
// Sem esse ajuste, comandos como "receber: hoje" ou "aniversario" mandados
// de madrugada cairiam no dia errado.
function hojeStr(): string {
  const agora = new Date(Date.now() - 3 * 60 * 60 * 1000);
  return `${agora.getUTCFullYear()}-${String(agora.getUTCMonth() + 1).padStart(2, '0')}-${String(agora.getUTCDate()).padStart(2, '0')}`;
}

const DIAS_SEMANA = ['Domingo', 'Segunda-feira', 'Terça-feira', 'Quarta-feira', 'Quinta-feira', 'Sexta-feira', 'Sábado'];

function fmtDiaSemana(data: string): string {
  return DIAS_SEMANA[new Date(`${data}T12:00:00`).getDay()];
}

// Aceita DD/MM ou DD/MM/AAAA (sem hora) — usado pelos comandos de consultar
// e confirmar agenda de um dia.
function parseDataSimples(texto: string): string | null {
  const m = texto.trim().match(/^(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?$/);
  if (!m) return null;
  const [, diaStr, mesStr, anoStr] = m;
  const dia = parseInt(diaStr, 10);
  const mes = parseInt(mesStr, 10);
  const ano = anoStr ? parseInt(anoStr, 10) : new Date().getFullYear();
  if (mes < 1 || mes > 12 || dia < 1 || dia > 31) return null;
  return `${ano}-${String(mes).padStart(2, '0')}-${String(dia).padStart(2, '0')}`;
}

async function estaAutorizado(
  adminClient: ReturnType<typeof createClient>,
  clinicaId: string,
  numeroRemetente: string,
): Promise<boolean> {
  const { data: config } = await adminClient
    .from('config_clinica')
    .select('whatsapp_numeros_autorizados')
    .eq('clinica_id', clinicaId)
    .maybeSingle();

  const autorizados = (config?.whatsapp_numeros_autorizados || '')
    .split(',')
    .map((n: string) => soDigitos(n))
    .filter(Boolean);

  return autorizados.some((n: string) => numerosBatem(n, numeroRemetente));
}

function msgConfirmacaoConsulta(
  consulta: { nome: string; data: string; hora: string; procedimento: string | null },
  nomeClinica: string,
  comResposta = false,
): string {
  const primeiroNome = consulta.nome.split(' ')[0];
  const procTexto = consulta.procedimento ? `Procedimento: ${consulta.procedimento}\n\n` : '';
  // Só pede a resposta "1"/"2" quando a clínica ligou a confirmação pelo WhatsApp
  const instrucao = comResposta ? 'Responda *1* para confirmar ou *2* para remarcar.\n\n' : '';
  return (
    `Olá, ${primeiroNome}! 😊\n\n` +
    `Lembrando que você tem consulta ${fmtDiaSemana(consulta.data)}, dia ${fmtDataBR(consulta.data)} às ${consulta.hora}h na clínica da ${nomeClinica}.\n\n` +
    `${procTexto}Confirma sua presença? ✅\n\n${instrucao}Te esperamos! 💚`
  );
}

type ModoConfirmacao = 'off' | 'registrar' | 'responder';

async function modoConfirmacao(
  adminClient: ReturnType<typeof createClient>,
  clinicaId: string,
): Promise<ModoConfirmacao> {
  const { data } = await adminClient
    .from('config_clinica')
    .select('whatsapp_confirmacao')
    .eq('clinica_id', clinicaId)
    .maybeSingle();
  const m = data?.whatsapp_confirmacao;
  return m === 'registrar' || m === 'responder' ? m : 'off';
}

// Resposta de uma PACIENTE ("1", "sim", "não posso"...) à mensagem de confirmação.
// Só age se a clínica ligou o recurso, se a mensagem for curta e inequívoca, e se a paciente tiver
// consulta em aberto nos próximos 4 dias. "Confirmou" marca a consulta como confirmada; "remarcar"
// NÃO cancela nada: só avisa a recepção na tela Hoje. Em modo 'responder' agradece à paciente —
// uma única vez por resposta (resposta repetida, igual à anterior, é ignorada: evita vai-e-vem).
async function processarRespostaPaciente(
  adminClient: ReturnType<typeof createClient>,
  clinicaId: string,
  instanciaNome: string,
  numeroRemetente: string,
  texto: string,
  modo: ModoConfirmacao,
) {
  const resposta = classificarResposta(texto);
  if (!resposta) return;

  const n9 = ultimos9(numeroRemetente);
  if (!n9) return;

  const hoje = hojeStr();
  const limite = new Date(`${hoje}T12:00:00Z`);
  limite.setUTCDate(limite.getUTCDate() + 4);
  const limiteStr = limite.toISOString().slice(0, 10);

  const { data: candidatas } = await adminClient
    .from('agenda')
    .select('id, nome, data, hora, status, telefone, paciente_id, paciente_resposta, procedimento')
    .eq('clinica_id', clinicaId)
    .gte('data', hoje)
    .lte('data', limiteStr)
    .in('status', ['agendado', 'pendente', 'confirmado']);
  if (!candidatas || !candidatas.length) return;

  // Telefone da consulta ou, se não houver, o da ficha da paciente
  const idsPac = [...new Set(candidatas.map((c: any) => c.paciente_id).filter(Boolean))];
  const telPac: Record<string, string> = {};
  if (idsPac.length) {
    const { data: pacs } = await adminClient.from('pacientes').select('id, telefone').in('id', idsPac);
    (pacs || []).forEach((p: any) => { telPac[p.id] = p.telefone || ''; });
  }
  const dela = candidatas.filter((c: any) =>
    ultimos9(c.telefone) === n9 || (c.paciente_id && ultimos9(telPac[c.paciente_id]) === n9));

  const alvo: any = escolherConsulta(dela, hoje);
  if (!alvo) return;
  if (alvo.paciente_resposta === resposta) return; // já registrado: não repete nem responde de novo

  const mudancas: Record<string, unknown> = {
    paciente_resposta: resposta,
    paciente_respondeu_em: new Date().toISOString(),
  };
  if (resposta === 'confirmou' && alvo.status !== 'confirmado') mudancas.status = 'confirmado';
  const { error } = await adminClient.from('agenda').update(mudancas).eq('id', alvo.id);
  if (error) { console.error('[respostaPaciente]', error.message); return; }

  if (modo !== 'responder') return;
  const primeiroNome = String(alvo.nome || '').split(' ')[0];
  const quando = `${fmtDiaSemana(alvo.data)}, ${fmtDataBR(alvo.data)} às ${String(alvo.hora).slice(0, 5)}h`;
  const msg = resposta === 'confirmou'
    ? `Obrigada, ${primeiroNome}! Sua consulta de ${quando} está confirmada. Te esperamos! 💚`
    : `Tudo bem, ${primeiroNome}! Avisei a equipe e logo entramos em contato para encontrar um novo horário. 😊`;
  await enviarTexto(instanciaNome, numeroRemetente, msg);
}

// A paciente respondeu "1" ou "2" à pergunta "Você conseguiu comparecer?" (enviada às 19h por
// comparecimento-processar). Só age se existir uma pergunta ABERTA para esse número (feita nas últimas
// 24 h, sem resposta, consulta ainda em aberto) — sem isso, "1"/"2" segue o fluxo normal (confirmação).
// "1" marca a consulta como realizada; "2" marca falta. Fica no histórico da paciente como vindo do
// WhatsApp e dá para desfazer na tela. Devolve true se tratou a mensagem.
async function processarRespostaComparecimento(
  adminClient: ReturnType<typeof createClient>,
  clinicaId: string,
  instanciaNome: string,
  numeroRemetente: string,
  texto: string,
): Promise<boolean> {
  const resposta = classificarComparecimento(texto);
  if (!resposta) return false;
  const n9 = ultimos9(numeroRemetente);
  if (!n9) return false;

  const desde = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const { data: candidatas } = await adminClient
    .from('agenda')
    .select('id, nome, data, hora, status, telefone, paciente_id, procedimento, comparecimento_perguntado_em, comparecimento_resposta')
    .eq('clinica_id', clinicaId)
    .gte('comparecimento_perguntado_em', desde)
    .is('comparecimento_resposta', null)
    .in('status', ['agendado', 'pendente', 'confirmado']);
  if (!candidatas || !candidatas.length) return false;

  const idsPac = [...new Set(candidatas.map((c: any) => c.paciente_id).filter(Boolean))];
  const telPac: Record<string, string> = {};
  if (idsPac.length) {
    const { data: pacs } = await adminClient.from('pacientes').select('id, telefone').in('id', idsPac);
    (pacs || []).forEach((p: any) => { telPac[p.id] = p.telefone || ''; });
  }
  const dela = candidatas.filter((c: any) =>
    ultimos9(c.telefone) === n9 || (c.paciente_id && ultimos9(telPac[c.paciente_id]) === n9));
  const alvo: any = escolherPerguntaAberta(dela);
  if (!alvo) return false;

  // .is('comparecimento_resposta', null): se a paciente responder duas vezes seguidas, só a primeira vale
  const { data: atualizada, error } = await adminClient
    .from('agenda')
    .update({ status: resposta === 'compareceu' ? 'realizado' : 'faltou', comparecimento_resposta: resposta })
    .eq('id', alvo.id)
    .is('comparecimento_resposta', null)
    .in('status', ['agendado', 'pendente', 'confirmado'])
    .select('id');
  if (error) { console.error('[comparecimento]', error.message); return true; }
  if (!atualizada || !atualizada.length) return true;

  await adminClient.from('historico_paciente').insert({
    clinica_id: clinicaId,
    paciente_id: alvo.paciente_id || null,
    acao: resposta === 'compareceu' ? 'Comparecimento (WhatsApp)' : 'Falta (WhatsApp)',
    descricao: `${alvo.nome} · ${alvo.data} ${String(alvo.hora).slice(0, 5)} — a paciente respondeu ${resposta === 'compareceu' ? '1 (compareceu)' : '2 (não compareceu)'}`,
  });

  const primeiroNome = String(alvo.nome || '').split(' ')[0];
  await enviarTexto(instanciaNome, numeroRemetente, resposta === 'compareceu'
    ? `Obrigada, ${primeiroNome}! Foi um prazer te receber. 💚`
    : `Tudo bem, ${primeiroNome}! Sentimos sua falta hoje. Quando quiser, é só chamar para marcarmos um novo horário. 😊`);
  return true;
}

// A paciente respondeu "SAIR" a uma divulgação: marca a ficha como "não enviar divulgação" e tira
// da fila o que ainda estava pendente para ela. Só age se esse número RECEBEU uma divulgação nos
// últimos 60 dias — "sair" solto, fora desse contexto, é conversa e fica para a recepção.
// Devolve true se tratou a mensagem. Vale sempre, mesmo com a confirmação de consulta desligada:
// pedido de saída não pode depender de configuração (LGPD, direito de oposição).
async function processarSaidaDivulgacao(
  adminClient: ReturnType<typeof createClient>,
  clinicaId: string,
  instanciaNome: string,
  numeroRemetente: string,
): Promise<boolean> {
  const n8 = ultimos8(numeroRemetente);
  if (!n8) return false;

  const limite = new Date(Date.now() - 60 * 24 * 60 * 60 * 1000).toISOString();
  const { data: recebidos } = await adminClient
    .from('divulgacao_envios')
    .select('paciente_id')
    .eq('clinica_id', clinicaId)
    .eq('status', 'enviado')
    .gte('enviado_em', limite)
    .like('numero', `%${n8}`);
  if (!recebidos || !recebidos.length) return false;

  // Tira da fila qualquer envio pendente para esse número (de qualquer divulgação da clínica)
  await adminClient
    .from('divulgacao_envios')
    .update({ status: 'pulado', erro: 'Paciente respondeu SAIR' })
    .eq('clinica_id', clinicaId)
    .eq('status', 'pendente')
    .like('numero', `%${n8}`);

  const ids = [...new Set(recebidos.map((r: any) => r.paciente_id).filter(Boolean))];
  let novas = 0;
  if (ids.length) {
    const { data: marcadas } = await adminClient
      .from('pacientes')
      .update({ sem_divulgacao: true, sem_divulgacao_em: new Date().toISOString() })
      .eq('clinica_id', clinicaId)
      .eq('sem_divulgacao', false)
      .in('id', ids)
      .select('id');
    novas = (marcadas || []).length;
  }

  // Confirma uma única vez (se já estava marcada, não responde de novo: evita vai-e-vem)
  if (novas) {
    await enviarTexto(instanciaNome, numeroRemetente,
      'Pronto! Você não vai mais receber nossas divulgações por aqui. 💚');
  }
  return true;
}

async function processarComandoListarAgenda(
  adminClient: ReturnType<typeof createClient>,
  clinicaId: string,
  instanciaNome: string,
  numeroRemetente: string,
  texto: string,
) {
  if (!(await estaAutorizado(adminClient, clinicaId, numeroRemetente))) return;

  const dataDigitada = texto.replace(/^\s*agenda\s*:?\s*/i, '').trim();
  const dataAlvo = parseDataSimples(dataDigitada);
  if (!dataAlvo) {
    await enviarTexto(
      instanciaNome,
      numeroRemetente,
      'Não entendi a data. Use: agenda: DD/MM\n\nExemplo: agenda: 18/09',
    );
    return;
  }

  const { data: consultas } = await adminClient
    .from('agenda')
    .select('nome, hora, procedimento, status')
    .eq('clinica_id', clinicaId)
    .eq('data', dataAlvo)
    .neq('status', 'cancelado')
    .order('hora', { ascending: true });

  if (!consultas || !consultas.length) {
    await enviarTexto(
      instanciaNome,
      numeroRemetente,
      `Nenhuma consulta agendada pra ${fmtDataBR(dataAlvo)}.`,
    );
    return;
  }

  const lista = consultas
    .map((c: any) => `${c.hora.slice(0, 5)} — ${c.nome}${c.procedimento ? ' (' + c.procedimento + ')' : ''}`)
    .join('\n');

  await enviarTexto(
    instanciaNome,
    numeroRemetente,
    `📅 Agenda de ${fmtDataBR(dataAlvo)} (${consultas.length}):\n\n${lista}\n\n` +
      `Pra mandar confirmação pra todo mundo desse dia, mande: confirmar agenda: ${dataDigitada}`,
  );
}

async function processarComandoConfirmarAgenda(
  adminClient: ReturnType<typeof createClient>,
  clinicaId: string,
  instanciaNome: string,
  numeroRemetente: string,
  texto: string,
) {
  if (!(await estaAutorizado(adminClient, clinicaId, numeroRemetente))) return;

  const dataAlvo = parseDataSimples(texto.replace(/^\s*confirmar\s+agenda\s*:?\s*/i, ''));
  if (!dataAlvo) {
    await enviarTexto(
      instanciaNome,
      numeroRemetente,
      'Não entendi a data. Use: confirmar agenda: DD/MM\n\nExemplo: confirmar agenda: 18/09',
    );
    return;
  }

  const { data: consultas } = await adminClient
    .from('agenda')
    .select('nome, hora, telefone, procedimento')
    .eq('clinica_id', clinicaId)
    .eq('data', dataAlvo)
    .neq('status', 'cancelado')
    .order('hora', { ascending: true });

  if (!consultas || !consultas.length) {
    await enviarTexto(
      instanciaNome,
      numeroRemetente,
      `Nenhuma consulta agendada pra ${fmtDataBR(dataAlvo)} — nada pra confirmar.`,
    );
    return;
  }

  const { data: clinicaConfig } = await adminClient
    .from('config_clinica')
    .select('nome, whatsapp_confirmacao')
    .eq('clinica_id', clinicaId)
    .maybeSingle();
  const nomeClinica = clinicaConfig?.nome || 'clínica';
  const comResposta = clinicaConfig?.whatsapp_confirmacao === 'registrar' || clinicaConfig?.whatsapp_confirmacao === 'responder';

  let enviadas = 0;
  let semTelefone = 0;
  for (const c of consultas as any[]) {
    const tel = soDigitos(c.telefone || '');
    if (!tel) {
      semTelefone++;
      continue;
    }
    await enviarTexto(instanciaNome, tel, msgConfirmacaoConsulta({ ...c, data: dataAlvo }, nomeClinica, comResposta));
    enviadas++;
    await new Promise((r) => setTimeout(r, 1200));
  }

  await enviarTexto(
    instanciaNome,
    numeroRemetente,
    `✅ Confirmação enviada pra ${enviadas} paciente(s) de ${fmtDataBR(dataAlvo)}` +
      (semTelefone ? `, ${semTelefone} sem telefone cadastrado` : '') +
      '.',
  );
}

async function processarComandoAgendar(
  adminClient: ReturnType<typeof createClient>,
  clinicaId: string,
  instanciaNome: string,
  numeroRemetente: string,
  texto: string,
) {
  if (!(await estaAutorizado(adminClient, clinicaId, numeroRemetente))) return;

  const comando = parseComandoAgendar(texto);
  if (!comando) {
    await enviarTexto(instanciaNome, numeroRemetente, MSG_FORMATO);
    return;
  }

  const { data: exatos } = await adminClient
    .from('pacientes')
    .select('id, nome, telefone')
    .eq('clinica_id', clinicaId)
    .ilike('nome', comando.nome);

  let candidatos = exatos || [];
  if (!candidatos.length) {
    const { data: parciais } = await adminClient
      .from('pacientes')
      .select('id, nome, telefone')
      .eq('clinica_id', clinicaId)
      .ilike('nome', `%${comando.nome}%`);
    candidatos = parciais || [];
  }

  if (!candidatos.length) {
    await enviarTexto(
      instanciaNome,
      numeroRemetente,
      `Não encontrei nenhum paciente chamado "${comando.nome}". Confira o nome cadastrado no sistema e tente de novo.`,
    );
    return;
  }

  if (candidatos.length > 1) {
    const lista = candidatos
      .map((p: any) => `• ${p.nome}${p.telefone ? ' (' + p.telefone + ')' : ''}`)
      .join('\n');
    await enviarTexto(
      instanciaNome,
      numeroRemetente,
      `Encontrei mais de um paciente com esse nome:\n${lista}\n\nMande o comando de novo com o nome completo exatamente como está cadastrado.`,
    );
    return;
  }

  const paciente = candidatos[0] as { id: string; nome: string; telefone: string | null };

  // Não deixa marcar em cima de uma consulta que já existe no mesmo
  // horário — avisa quem já está agendado em vez de sobrepor silenciosamente.
  const { data: conflito } = await adminClient
    .from('agenda')
    .select('nome')
    .eq('clinica_id', clinicaId)
    .eq('data', comando.data)
    .eq('hora', comando.hora)
    .neq('status', 'cancelado')
    .limit(1)
    .maybeSingle();

  if (conflito) {
    await enviarTexto(
      instanciaNome,
      numeroRemetente,
      `⚠️ Já existe uma consulta marcada em ${fmtDataBR(comando.data)} às ${comando.hora}, com ${conflito.nome}. Não agendei — escolha outro horário ou confira o horário certo.`,
    );
    return;
  }

  const { error: erroAgenda } = await adminClient.from('agenda').insert({
    clinica_id: clinicaId,
    paciente_id: paciente.id,
    nome: paciente.nome,
    telefone: paciente.telefone,
    procedimento: comando.procedimento,
    data: comando.data,
    hora: comando.hora,
    status: 'agendado',
    origem: 'whatsapp',
  });

  if (erroAgenda) {
    console.error('[agendar-whatsapp]', erroAgenda);
    await enviarTexto(
      instanciaNome,
      numeroRemetente,
      'Deu erro ao tentar agendar. Tente novamente pelo sistema ou fale com o suporte.',
    );
    return;
  }

  const procTexto = comando.procedimento ? ` (${comando.procedimento})` : '';
  await enviarTexto(
    instanciaNome,
    numeroRemetente,
    `✅ Consulta agendada: ${paciente.nome} — ${fmtDataBR(comando.data)} às ${comando.hora}${procTexto}`,
  );
}

const MSG_FORMATO_CANCELAR =
  'Não entendi o comando. Use: cancelar: Nome completo, DD/MM\n\n' +
  'Exemplo: cancelar: Claudio Gallego Dias Filho, 16/09\n\n' +
  'Se tiver mais de uma consulta com esse nome no mesmo dia, inclua a hora: cancelar: Claudio Gallego Dias Filho, 16/09 14:00';

interface ComandoCancelar {
  nome: string;
  data: string; // YYYY-MM-DD
  hora: string | null; // HH:MM
}

function parseComandoCancelar(texto: string): ComandoCancelar | null {
  const semPrefixo = texto.replace(/^\s*cancelar\s*:?\s*/i, '');
  const partes = semPrefixo.split(',');
  if (partes.length !== 2) return null;

  const nome = partes[0].trim();
  const dataHoraTxt = partes[1].trim();
  if (!nome) return null;

  const comHora = dataHoraTxt.match(/^(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?\s+(\d{1,2}):(\d{2})$/);
  if (comHora) {
    const [, diaStr, mesStr, anoStr, horaStr, minStr] = comHora;
    const dia = parseInt(diaStr, 10);
    const mes = parseInt(mesStr, 10);
    const ano = anoStr ? parseInt(anoStr, 10) : new Date().getFullYear();
    const hora = parseInt(horaStr, 10);
    const min = parseInt(minStr, 10);
    if (mes < 1 || mes > 12 || dia < 1 || dia > 31 || hora > 23 || min > 59) return null;
    const data = `${ano}-${String(mes).padStart(2, '0')}-${String(dia).padStart(2, '0')}`;
    return { nome, data, hora: `${String(hora).padStart(2, '0')}:${String(min).padStart(2, '0')}` };
  }

  const data = parseDataSimples(dataHoraTxt);
  if (!data) return null;
  return { nome, data, hora: null };
}

async function processarComandoCancelar(
  adminClient: ReturnType<typeof createClient>,
  clinicaId: string,
  instanciaNome: string,
  numeroRemetente: string,
  texto: string,
) {
  if (!(await estaAutorizado(adminClient, clinicaId, numeroRemetente))) return;

  const comando = parseComandoCancelar(texto);
  if (!comando) {
    await enviarTexto(instanciaNome, numeroRemetente, MSG_FORMATO_CANCELAR);
    return;
  }

  let query = adminClient
    .from('agenda')
    .select('id, nome, hora, procedimento')
    .eq('clinica_id', clinicaId)
    .eq('data', comando.data)
    .neq('status', 'cancelado')
    .ilike('nome', `%${comando.nome}%`);
  if (comando.hora) query = query.eq('hora', comando.hora);
  const { data: candidatos } = await query;

  if (!candidatos || !candidatos.length) {
    await enviarTexto(
      instanciaNome,
      numeroRemetente,
      `Não encontrei consulta agendada em ${fmtDataBR(comando.data)} pra "${comando.nome}".`,
    );
    return;
  }

  if (candidatos.length > 1) {
    const lista = candidatos
      .map((c: any) => `• ${c.hora.slice(0, 5)} — ${c.nome}${c.procedimento ? ' (' + c.procedimento + ')' : ''}`)
      .join('\n');
    await enviarTexto(
      instanciaNome,
      numeroRemetente,
      `Encontrei mais de uma consulta em ${fmtDataBR(comando.data)}:\n${lista}\n\n` +
        `Mande de novo com a hora, ex: cancelar: ${comando.nome}, ${fmtDataBR(comando.data)} 14:00`,
    );
    return;
  }

  const consulta = candidatos[0] as { id: string; nome: string; hora: string };
  const { error } = await adminClient.from('agenda').update({ status: 'cancelado' }).eq('id', consulta.id);

  if (error) {
    console.error('[cancelar-whatsapp]', error);
    await enviarTexto(
      instanciaNome,
      numeroRemetente,
      'Deu erro ao tentar cancelar. Tente novamente pelo sistema ou fale com o suporte.',
    );
    return;
  }

  await enviarTexto(
    instanciaNome,
    numeroRemetente,
    `❌ Consulta cancelada: ${consulta.nome} — ${fmtDataBR(comando.data)} às ${consulta.hora.slice(0, 5)}`,
  );
}

const MSG_FORMATO_RECEBER = 'Não entendi a data. Use: receber: DD/MM ou receber: hoje\n\nExemplo: receber: 18/09';

async function processarComandoReceber(
  adminClient: ReturnType<typeof createClient>,
  clinicaId: string,
  instanciaNome: string,
  numeroRemetente: string,
  texto: string,
) {
  if (!(await estaAutorizado(adminClient, clinicaId, numeroRemetente))) return;

  const txt = texto.replace(/^\s*receber\s*:?\s*/i, '').trim();
  const dataAlvo = /^hoje$/i.test(txt) ? hojeStr() : parseDataSimples(txt);
  if (!dataAlvo) {
    await enviarTexto(instanciaNome, numeroRemetente, MSG_FORMATO_RECEBER);
    return;
  }

  const { data: lancamentos } = await adminClient
    .from('financeiro')
    .select('descricao, valor')
    .eq('clinica_id', clinicaId)
    .eq('tipo', 'receita')
    .eq('status', 'pendente')
    .eq('data', dataAlvo)
    .order('descricao', { ascending: true });

  if (!lancamentos || !lancamentos.length) {
    await enviarTexto(instanciaNome, numeroRemetente, `Nenhum valor a receber em ${fmtDataBR(dataAlvo)}.`);
    return;
  }

  const total = lancamentos.reduce((s: number, l: any) => s + parseFloat(l.valor || 0), 0);
  const lista = lancamentos.map((l: any) => `• ${l.descricao} — ${fmtBRL(parseFloat(l.valor || 0))}`).join('\n');

  await enviarTexto(
    instanciaNome,
    numeroRemetente,
    `💰 A receber em ${fmtDataBR(dataAlvo)} (${lancamentos.length}):\n\n${lista}\n\nTotal: ${fmtBRL(total)}`,
  );
}

const MSG_FORMATO_PACIENTE = 'Use: paciente: nome completo ou parte do nome\n\nExemplo: paciente: Ana Silva';

async function processarComandoPaciente(
  adminClient: ReturnType<typeof createClient>,
  clinicaId: string,
  instanciaNome: string,
  numeroRemetente: string,
  texto: string,
) {
  if (!(await estaAutorizado(adminClient, clinicaId, numeroRemetente))) return;

  const nome = texto.replace(/^\s*paciente\s*:?\s*/i, '').trim();
  if (!nome) {
    await enviarTexto(instanciaNome, numeroRemetente, MSG_FORMATO_PACIENTE);
    return;
  }

  const { data: exatos } = await adminClient
    .from('pacientes')
    .select('id, nome, telefone')
    .eq('clinica_id', clinicaId)
    .ilike('nome', nome);

  let candidatos = exatos || [];
  if (!candidatos.length) {
    const { data: parciais } = await adminClient
      .from('pacientes')
      .select('id, nome, telefone')
      .eq('clinica_id', clinicaId)
      .ilike('nome', `%${nome}%`);
    candidatos = parciais || [];
  }

  if (!candidatos.length) {
    await enviarTexto(instanciaNome, numeroRemetente, `Não encontrei nenhuma paciente chamada "${nome}".`);
    return;
  }

  if (candidatos.length > 1) {
    const lista = candidatos
      .slice(0, 10)
      .map((p: any) => `• ${p.nome}${p.telefone ? ' (' + p.telefone + ')' : ''}`)
      .join('\n');
    await enviarTexto(
      instanciaNome,
      numeroRemetente,
      `Encontrei mais de uma paciente:\n${lista}\n\nMande de novo com o nome completo.`,
    );
    return;
  }

  const paciente = candidatos[0] as { id: string; nome: string; telefone: string | null };
  const hoje = hojeStr();

  const { data: proxima } = await adminClient
    .from('agenda')
    .select('data, hora, procedimento')
    .eq('clinica_id', clinicaId)
    .eq('paciente_id', paciente.id)
    .neq('status', 'cancelado')
    .gte('data', hoje)
    .order('data', { ascending: true })
    .order('hora', { ascending: true })
    .limit(1)
    .maybeSingle();

  const { data: ultima } = await adminClient
    .from('agenda')
    .select('data, procedimento')
    .eq('clinica_id', clinicaId)
    .eq('paciente_id', paciente.id)
    .eq('status', 'realizado')
    .lte('data', hoje)
    .order('data', { ascending: false })
    .limit(1)
    .maybeSingle();

  let msg = `👤 ${paciente.nome}\n📞 ${paciente.telefone || 'sem telefone cadastrado'}`;
  msg += ultima
    ? `\n🗓️ Último atendimento: ${fmtDataBR((ultima as any).data)}${(ultima as any).procedimento ? ' (' + (ultima as any).procedimento + ')' : ''}`
    : '\n🗓️ Sem atendimentos realizados registrados.';
  msg += proxima
    ? `\n📅 Próxima consulta: ${fmtDataBR((proxima as any).data)} às ${(proxima as any).hora.slice(0, 5)}${(proxima as any).procedimento ? ' (' + (proxima as any).procedimento + ')' : ''}`
    : '\n📅 Sem consulta agendada.';

  await enviarTexto(instanciaNome, numeroRemetente, msg);
}

async function processarComandoEstoque(
  adminClient: ReturnType<typeof createClient>,
  clinicaId: string,
  instanciaNome: string,
  numeroRemetente: string,
  texto: string,
) {
  if (!(await estaAutorizado(adminClient, clinicaId, numeroRemetente))) return;

  const nomeProduto = texto.replace(/^\s*estoque\s*:?\s*/i, '').trim();
  if (!nomeProduto) {
    await enviarTexto(instanciaNome, numeroRemetente, 'Use: estoque: nome do produto\n\nExemplo: estoque: Botox');
    return;
  }

  const { data: exatos } = await adminClient
    .from('produtos')
    .select('nome, quantidade, unidade, estoque_minimo')
    .eq('clinica_id', clinicaId)
    .ilike('nome', nomeProduto);

  let candidatos = exatos || [];
  if (!candidatos.length) {
    const { data: parciais } = await adminClient
      .from('produtos')
      .select('nome, quantidade, unidade, estoque_minimo')
      .eq('clinica_id', clinicaId)
      .ilike('nome', `%${nomeProduto}%`);
    candidatos = parciais || [];
  }

  if (!candidatos.length) {
    await enviarTexto(instanciaNome, numeroRemetente, `Não encontrei nenhum produto chamado "${nomeProduto}".`);
    return;
  }

  if (candidatos.length > 1) {
    const lista = candidatos
      .map((p: any) => `• ${p.nome}: ${p.quantidade} ${p.unidade || 'un'}`)
      .join('\n');
    await enviarTexto(
      instanciaNome,
      numeroRemetente,
      `Encontrei mais de um produto:\n${lista}\n\nMande de novo com o nome completo.`,
    );
    return;
  }

  const p = candidatos[0] as { nome: string; quantidade: number; unidade: string | null; estoque_minimo: number | null };
  const alerta = p.estoque_minimo != null && p.quantidade <= p.estoque_minimo ? '\n⚠️ Estoque crítico!' : '';
  await enviarTexto(
    instanciaNome,
    numeroRemetente,
    `📦 ${p.nome}: ${p.quantidade} ${p.unidade || 'un'} em estoque.${alerta}`,
  );
}

async function processarComandoAniversario(
  adminClient: ReturnType<typeof createClient>,
  clinicaId: string,
  instanciaNome: string,
  numeroRemetente: string,
) {
  if (!(await estaAutorizado(adminClient, clinicaId, numeroRemetente))) return;

  const hoje = hojeStr();
  const mes = hoje.slice(5, 7);
  const dia = hoje.slice(8, 10);

  const { data: pacientes } = await adminClient
    .from('pacientes')
    .select('nome, telefone, data_nascimento')
    .eq('clinica_id', clinicaId)
    .not('data_nascimento', 'is', null);

  const anivs = (pacientes || []).filter((p: any) => {
    const partes = String(p.data_nascimento || '').split('-');
    return partes[1] === mes && partes[2] === dia;
  });

  if (!anivs.length) {
    await enviarTexto(instanciaNome, numeroRemetente, 'Nenhum aniversariante hoje.');
    return;
  }

  const lista = anivs.map((p: any) => `🎂 ${p.nome}${p.telefone ? ' — ' + p.telefone : ''}`).join('\n');
  await enviarTexto(instanciaNome, numeroRemetente, `🎉 Aniversariantes de hoje (${anivs.length}):\n\n${lista}`);
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    // Segredo compartilhado opcional — se EVOLUTION_WEBHOOK_SECRET estiver
    // configurado como secret do projeto, exige que a Evolution o envie de
    // volta (header x-webhook-secret ou ?secret= na URL do webhook).
    const segredoEsperado = Deno.env.get('EVOLUTION_WEBHOOK_SECRET');
    if (segredoEsperado) {
      const url = new URL(req.url);
      const recebido = req.headers.get('x-webhook-secret') || url.searchParams.get('secret');
      if (recebido !== segredoEsperado) {
        return jsonResponse({ error: 'Não autorizado.' }, 401);
      }
    }

    const body = await req.json();
    const evento = String(body?.event || '').toLowerCase().replace(/_/g, '.');
    if (evento !== 'messages.upsert') {
      return jsonResponse({ ok: true, ignorado: true });
    }

    const instanciaNome = body?.instance;
    if (!instanciaNome) {
      return jsonResponse({ error: 'Evento sem instância.' }, 400);
    }

    // A Evolution pode mandar `data` como objeto único ou como array,
    // dependendo da versão/configuração.
    const itens = Array.isArray(body?.data) ? body.data : [body?.data].filter(Boolean);
    if (!itens.length) {
      return jsonResponse({ ok: true, semDados: true });
    }

    const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
    const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
    const adminClient = createClient(supabaseUrl, serviceKey);

    const { data: instancia, error: instanciaError } = await adminClient
      .from('whatsapp_instancias')
      .select('clinica_id')
      .eq('instancia_nome', instanciaNome)
      .maybeSingle();
    if (instanciaError || !instancia?.clinica_id) {
      return jsonResponse({ error: 'Instância não cadastrada.' }, 404);
    }

    const linhas = itens
      .map((item: Record<string, any>) => {
        const messageId = item?.key?.id;
        if (!messageId) return null;
        // Só conversas individuais: grupos (@g.us) e status/broadcast são
        // conversa pessoal do número da clínica, não têm relação com paciente
        // e não devem ser armazenados (LGPD / minimização de dados).
        const jid = String(item?.key?.remoteJid || '');
        if (jid.endsWith('@g.us') || jid.endsWith('@broadcast') || jid.endsWith('@newsletter')) return null;
        return {
          clinica_id: instancia.clinica_id,
          instancia_nome: instanciaNome,
          message_id: messageId,
          remote_jid: item?.key?.remoteJid || null,
          texto: extrairTexto(item?.message) || null,
          from_me: !!item?.key?.fromMe,
          payload_bruto: item,
        };
      })
      .filter(Boolean);

    if (!linhas.length) {
      return jsonResponse({ ok: true, semMessageId: true });
    }

    // Idempotente: duplicata por message_id é ignorada em vez de dar erro.
    // O upsert com ignoreDuplicates só devolve as linhas realmente NOVAS —
    // é assim que garantimos que um comando "agendar:" só roda uma vez,
    // mesmo se a Evolution reenviar o mesmo evento (evita agendamento em
    // duplicidade).
    const { data: gravadas, error: insertError } = await adminClient
      .from('whatsapp_mensagens_recebidas')
      .upsert(linhas, { onConflict: 'message_id', ignoreDuplicates: true })
      .select('remote_jid, texto, from_me');

    if (insertError) {
      return jsonResponse({ error: insertError.message }, 500);
    }

    // Confirmação pela paciente: desligada por padrão (config_clinica.whatsapp_confirmacao = 'off').
    const modoConf = (gravadas || []).length ? await modoConfirmacao(adminClient, instancia.clinica_id) : 'off';

    // Comandos por WhatsApp: mensagem de/para um número autorizado.
    // Não filtra por from_me porque o uso normal é a própria clínica
    // mandando o comando pra si mesma (chat "Você" no WhatsApp) — nesse
    // caso a mensagem sempre vem como from_me: true, mesmo sendo um comando
    // novo. Quem trava isso é a lista de números autorizados dentro de
    // cada handler (estaAutorizado).
    for (const linha of gravadas || []) {
      const texto = (linha.texto || '').trim();
      const numeroRemetente = soDigitos((linha.remote_jid || '').split('@')[0]);
      if (!numeroRemetente) continue;

      // "SAIR" de quem recebeu divulgação: atende sempre, antes de qualquer outra regra.
      if (!linha.from_me && classificarSaida(texto)
        && await processarSaidaDivulgacao(adminClient, instancia.clinica_id, instanciaNome, numeroRemetente)) {
        continue;
      }

      // "1"/"2" em resposta à pergunta de comparecimento (só se houver pergunta aberta para esse número).
      if (!linha.from_me && classificarComparecimento(texto)
        && !(await estaAutorizado(adminClient, instancia.clinica_id, numeroRemetente))
        && await processarRespostaComparecimento(adminClient, instancia.clinica_id, instanciaNome, numeroRemetente, texto)) {
        continue;
      }

      // Mensagem RECEBIDA de quem não é número autorizado (a paciente): só interessa como
      // resposta de confirmação. Comandos (agenda:, cancelar:...) continuam só para autorizados.
      if (modoConf !== 'off' && !linha.from_me && !(await estaAutorizado(adminClient, instancia.clinica_id, numeroRemetente))) {
        await processarRespostaPaciente(adminClient, instancia.clinica_id, instanciaNome, numeroRemetente, texto, modoConf);
        continue;
      }

      // Detecção por palavra (não exige ":" logo em seguida) — se a
      // pessoa esqueceu o formato exato (ex: "Agenda do dia 18/09" em vez
      // de "agenda: 18/09"), ainda cai no handler certo, que aí sim explica
      // o formato certo em vez de ficar em silêncio.
      if (/^confirmar\s+agenda\b/i.test(texto)) {
        await processarComandoConfirmarAgenda(adminClient, instancia.clinica_id, instanciaNome, numeroRemetente, texto);
      } else if (/^agenda\b/i.test(texto)) {
        await processarComandoListarAgenda(adminClient, instancia.clinica_id, instanciaNome, numeroRemetente, texto);
      } else if (/^agendar\b/i.test(texto)) {
        await processarComandoAgendar(adminClient, instancia.clinica_id, instanciaNome, numeroRemetente, texto);
      } else if (/^cancelar\b/i.test(texto)) {
        await processarComandoCancelar(adminClient, instancia.clinica_id, instanciaNome, numeroRemetente, texto);
      } else if (/^receber\b/i.test(texto)) {
        await processarComandoReceber(adminClient, instancia.clinica_id, instanciaNome, numeroRemetente, texto);
      } else if (/^paciente\b/i.test(texto)) {
        await processarComandoPaciente(adminClient, instancia.clinica_id, instanciaNome, numeroRemetente, texto);
      } else if (/^estoque\b/i.test(texto)) {
        await processarComandoEstoque(adminClient, instancia.clinica_id, instanciaNome, numeroRemetente, texto);
      } else if (/^anivers/i.test(texto)) {
        await processarComandoAniversario(adminClient, instancia.clinica_id, instanciaNome, numeroRemetente);
      }
    }

    return jsonResponse({ ok: true, gravadas: linhas.length });
  } catch (e) {
    return jsonResponse({ error: String(e?.message || e) }, 500);
  }
});
