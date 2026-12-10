// Regras puras da pergunta de comparecimento (sem Deno/Supabase): testadas em tests/comparecimento.test.js.

export const HORA_INICIO = 19;       // a pergunta sai a partir das 19h (Brasília)
export const HORA_FIM = 22;          // depois das 22h não manda mais (a paciente já está dormindo)
export const MAX_POR_RODADA = 5;     // por clínica, por chamada do cron
const STATUS_ABERTOS = ['agendado', 'pendente', 'confirmado'];

// Brasília = UTC-3 (sem horário de verão). Devolve { data: 'AAAA-MM-DD', hora: 0-23 }.
export function agoraBrasilia(agora = new Date()) {
  const d = new Date(agora.getTime() - 3 * 60 * 60 * 1000);
  const p = (n) => String(n).padStart(2, '0');
  return { data: `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}`, hora: d.getUTCHours() };
}

export function dentroDaJanela(agora = new Date()) {
  const { hora } = agoraBrasilia(agora);
  return hora >= HORA_INICIO && hora < HORA_FIM;
}

function soDigitos(t) { return String(t ?? '').replace(/\D/g, ''); }

// Consultas de HOJE que ainda merecem a pergunta: em aberto, nunca perguntadas, com telefone e paciente.
// Uma pergunta por número por dia (duas consultas no mesmo dia para o mesmo número: pergunta pela primeira),
// para a resposta "1/2" nunca ficar ambígua.
export function escolherParaPerguntar(consultas, hojeISO, limite = MAX_POR_RODADA) {
  const vistos = new Set();
  const ordenadas = [...(consultas || [])]
    .filter((c) => c && c.data === hojeISO
      && STATUS_ABERTOS.includes(c.status)
      && !c.comparecimento_perguntado_em
      && c.paciente_id
      && soDigitos(c.telefone).length >= 8)
    .sort((a, b) => String(a.hora).localeCompare(String(b.hora)));
  const saida = [];
  for (const c of ordenadas) {
    const chave = soDigitos(c.telefone).slice(-8);
    if (vistos.has(chave)) continue;
    vistos.add(chave);
    saida.push(c);
    if (saida.length >= limite) break;
  }
  return saida;
}

export function montarPergunta(nome, hora) {
  const primeiro = String(nome || '').trim().split(/\s+/)[0] || 'tudo bem';
  const h = String(hora || '').slice(0, 5);
  return `Olá, ${primeiro}! Você conseguiu comparecer à sua consulta de hoje${h ? ` (${h}h)` : ''}?\n\n` +
    `Responda *1* para SIM ou *2* para NÃO. 💚`;
}
