-- LIGA o envio automático da pergunta de comparecimento. Aplicar SÓ depois de:
--   1) aplicar 20261210_comparecimento_whatsapp.sql,
--   2) publicar as Edge Functions comparecimento-processar (verify_jwt: false) e whatsapp-webhook,
--   3) ligar config_clinica.whatsapp_comparecimento na clínica desejada.
-- Para desligar tudo:  select cron.unschedule('comparecimento-processar');
-- Reaproveita o segredo do Vault da divulgação (divulgacao_cron_secret) e a função divulgacao_cron_confere().
-- A cada 5 minutos; a função só envia entre 19h e 22h (horário de Brasília) e no máximo 5 mensagens por clínica por chamada.

select cron.schedule('comparecimento-processar', '*/5 * * * *', $cron$
  select net.http_post(
    url := 'https://nathaeuqbeqlvkftbmes.supabase.co/functions/v1/comparecimento-processar',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'divulgacao_cron_secret')
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 55000
  );
$cron$);
