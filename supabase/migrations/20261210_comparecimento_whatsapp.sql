-- Pergunta de comparecimento pelo WhatsApp ("Você conseguiu comparecer? 1 = sim, 2 = não").
-- NASCE DESLIGADA: nenhuma clínica recebe nada até ligar whatsapp_comparecimento.
-- Para ligar numa clínica:  update config_clinica set whatsapp_comparecimento = true where clinica_id = '...';
-- Para ligar o envio automático é preciso também o cron (20261210_comparecimento_cron_LIGAR.sql).

alter table public.config_clinica
  add column if not exists whatsapp_comparecimento boolean not null default false;

alter table public.agenda
  add column if not exists comparecimento_perguntado_em timestamptz,
  add column if not exists comparecimento_resposta text
    check (comparecimento_resposta is null or comparecimento_resposta in ('compareceu', 'faltou'));

-- Consulta do dia ainda sem pergunta: o cron olha só isto
create index if not exists agenda_comparecimento_pendente_idx
  on public.agenda (clinica_id, data)
  where comparecimento_perguntado_em is null;
