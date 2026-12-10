// Uma rodada: pergunta "você compareceu?" às pacientes de HOJE, nas clínicas que ligaram o recurso.
// Recebe o banco (service role) e `enviar` para poder rodar em teste com banco e envio falsos.
import { agoraBrasilia, dentroDaJanela, escolherParaPerguntar, montarPergunta } from './selecao.mjs';

export async function processarComparecimento(db, enviar, agora = new Date()) {
  const resumo = { perguntas: 0, erros: 0, clinicas: 0, foraDaJanela: false };
  if (!dentroDaJanela(agora)) { resumo.foraDaJanela = true; return resumo; }
  const hoje = agoraBrasilia(agora).data;

  const { data: clinicas, error } = await db.from('config_clinica').select('clinica_id').eq('whatsapp_comparecimento', true);
  if (error) throw new Error(error.message);

  for (const cl of clinicas || []) {
    try {
      resumo.clinicas++;
      const { data: inst } = await db.from('whatsapp_instancias').select('instancia_nome')
        .eq('clinica_id', cl.clinica_id).eq('ativo', true).order('criado_em', { ascending: true }).limit(1).maybeSingle();
      if (!inst?.instancia_nome) continue;

      const { data: consultas } = await db.from('agenda')
        .select('id, nome, data, hora, status, telefone, paciente_id, comparecimento_perguntado_em')
        .eq('clinica_id', cl.clinica_id).eq('data', hoje).is('comparecimento_perguntado_em', null)
        .in('status', ['agendado', 'pendente', 'confirmado']);

      // Quem pediu para não receber mensagens da clínica não recebe pergunta (mesmo critério da divulgação)
      const ids = [...new Set((consultas || []).map((c) => c.paciente_id).filter(Boolean))];
      const bloqueadas = new Set();
      if (ids.length) {
        const { data: pacs } = await db.from('pacientes').select('id, sem_divulgacao').in('id', ids);
        (pacs || []).forEach((p) => { if (p.sem_divulgacao) bloqueadas.add(p.id); });
      }
      const alvos = escolherParaPerguntar((consultas || []).filter((c) => !bloqueadas.has(c.paciente_id)), hoje);

      for (const c of alvos) {
        // Trava de concorrência: só segue quem conseguiu marcar "perguntado" primeiro
        const { data: reservada } = await db.from('agenda')
          .update({ comparecimento_perguntado_em: agora.toISOString() })
          .eq('id', c.id).is('comparecimento_perguntado_em', null).select('id');
        if (!reservada || !reservada.length) continue;

        const r = await enviar({ instancia: inst.instancia_nome, numero: String(c.telefone).replace(/\D/g, ''), texto: montarPergunta(c.nome, c.hora) });
        if (r.ok) { resumo.perguntas++; continue; }
        resumo.erros++;
        // Não deu para enviar: libera para tentar de novo na próxima rodada (a janela é de 3 horas)
        await db.from('agenda').update({ comparecimento_perguntado_em: null }).eq('id', c.id);
      }
    } catch (e) {
      console.error('[comparecimento]', cl.clinica_id, e?.message || e);
    }
  }
  return resumo;
}
