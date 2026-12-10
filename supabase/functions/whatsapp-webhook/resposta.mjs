// Interpretação das respostas das PACIENTES à mensagem de confirmação de consulta.
// Módulo puro (sem Deno/Supabase) para poder ser testado em Node: tests/resposta.test.js.
//
// Regra de ouro: só reage a mensagens CURTAS e INEQUÍVOCAS ("1", "sim", "não posso"...).
// Qualquer outra coisa é ignorada — quem lê é a recepção. Melhor deixar passar uma resposta
// ambígua do que confirmar/remarcar por engano.

const CONFIRMA = new Set([
  '1', 's', 'ss', 'sim', 'sim obrigado', 'sim obrigada', 'confirmo', 'confirmo sim', 'confirmado',
  'confirmada', 'ok', 'okay', 'ok obrigado', 'ok obrigada', 'blz', 'beleza', 'combinado', 'certo',
  'tudo certo', 'pode ser', 'vou sim', 'estarei la', 'estarei presente', 'ate la', 'ate amanha',
  'confirmo presenca', 'presenca confirmada',
]);

const REMARCA = new Set([
  '2', 'remarcar', 'quero remarcar', 'preciso remarcar', 'queria remarcar', 'gostaria de remarcar',
  'nao posso', 'nao vou', 'nao vou poder', 'nao consigo', 'nao poderei', 'nao vai dar',
  'desmarcar', 'cancelar', 'cancela', 'preciso cancelar', 'quero cancelar', 'queria cancelar',
  'outro dia', 'outro horario', 'adiar', 'preciso adiar',
]);

// minúsculas, sem acento, sem pontuação, espaços únicos. Emoji de "ok" (👍 ✅ 👌 🙏) sozinho
// vale como "ok"; junto de palavras ("confirmado ✅") é só enfeite e é descartado.
export function normalizar(texto) {
  const original = String(texto ?? '');
  let t = original.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
  t = t.replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!t && /[👍✅👌🙏]/u.test(original)) return 'ok';
  return t;
}

// -> 'confirmou' | 'remarcar' | null
export function classificarResposta(texto) {
  const bruto = String(texto ?? '');
  if (bruto.length > 40) return null;      // mensagem longa = conversa de verdade, não resposta
  const t = normalizar(bruto);
  if (!t) return null;
  if (CONFIRMA.has(t)) return 'confirmou';
  if (REMARCA.has(t)) return 'remarcar';
  return null;
}

// Pedido para NÃO receber mais divulgações (resposta à frase "responda SAIR").
// Mesma regra de ouro: só mensagem curta e inequívoca. "Quero sair mais cedo da consulta" não é.
const SAIDA = new Set([
  'sair', 'sai', 'parar', 'pare', 'para', 'stop', 'remover', 'remova', 'descadastrar', 'cancelar envio',
  'nao quero receber', 'nao quero mais receber', 'nao quero mais', 'nao enviar', 'nao envie mais',
  'nao me envie mais', 'nao mande mais', 'nao me mande mais', 'me tira da lista', 'me tire da lista',
]);

export function classificarSaida(texto) {
  const bruto = String(texto ?? '');
  if (bruto.length > 40) return false;
  return SAIDA.has(normalizar(bruto));
}

// Últimos 8 dígitos: contas antigas do WhatsApp chegam sem o "9" na frente do celular,
// então comparar 9 dígitos deixaria de reconhecer a paciente.
export function ultimos8(telefone) {
  const d = String(telefone ?? '').replace(/\D/g, '');
  return d.length >= 8 ? d.slice(-8) : '';
}

// Últimos 9 dígitos do telefone (tolera +55, 0 do DDD, formatação)
export function ultimos9(telefone) {
  const d = String(telefone ?? '').replace(/\D/g, '');
  return d.length >= 9 ? d.slice(-9) : '';
}

function somaDias(iso, dias) {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + dias);
  return d.toISOString().slice(0, 10);
}

// Entre as consultas da paciente, a que a resposta provavelmente se refere: a PRÓXIMA ainda em
// aberto, de hoje até daqui a 4 dias. Passou disso, é conversa fora de contexto → null.
export function escolherConsulta(consultas, hojeISO, janelaDias = 4) {
  const limite = somaDias(hojeISO, janelaDias);
  const candidatas = (consultas || [])
    .filter(c => ['agendado', 'pendente', 'confirmado'].includes(c.status) && c.data >= hojeISO && c.data <= limite)
    .sort((a, b) => (a.data + (a.hora || '')).localeCompare(b.data + (b.hora || '')));
  return candidatas[0] || null;
}

// ── Resposta à pergunta "Você conseguiu comparecer?" (1 = sim, 2 = não) ──
// Só vale quando há uma pergunta ABERTA para aquele número (ver escolherPerguntaAberta). Regra de ouro
// de sempre: só mensagem curta e inequívoca.
// "sim"/"não" valem aqui porque a pergunta pede exatamente isso e só são lidos com uma pergunta ABERTA para o número.
const COMPARECEU = new Set(['1', 'sim', 's', 'ss', 'compareci', 'eu compareci', 'sim compareci', 'fui', 'eu fui', 'sim fui', 'estive la']);
const FALTOU = new Set(['2', 'nao', 'n', 'nao compareci', 'nao fui', 'faltei', 'nao consegui ir', 'nao consegui comparecer', 'nao pude ir', 'nao pude comparecer']);

// -> 'compareceu' | 'faltou' | null
export function classificarComparecimento(texto) {
  const bruto = String(texto ?? '');
  if (bruto.length > 40) return null;
  const t = normalizar(bruto);
  if (COMPARECEU.has(t)) return 'compareceu';
  if (FALTOU.has(t)) return 'faltou';
  return null;
}

// Entre as consultas do número, a pergunta aberta mais recente: perguntada nas últimas 24 h, ainda sem
// resposta e com a consulta ainda em aberto. Sem pergunta aberta -> null (a mensagem segue o fluxo normal).
export function escolherPerguntaAberta(consultas, agora = new Date(), horas = 24) {
  const corte = agora.getTime() - horas * 60 * 60 * 1000;
  const abertas = (consultas || []).filter((c) => c
    && c.comparecimento_perguntado_em
    && !c.comparecimento_resposta
    && ['agendado', 'pendente', 'confirmado'].includes(c.status)
    && new Date(c.comparecimento_perguntado_em).getTime() >= corte);
  abertas.sort((a, b) => new Date(b.comparecimento_perguntado_em) - new Date(a.comparecimento_perguntado_em));
  return abertas[0] || null;
}
