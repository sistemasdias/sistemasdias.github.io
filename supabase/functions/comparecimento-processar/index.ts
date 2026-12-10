// Edge Function: comparecimento-processar
// Chamada a cada 5 minutos pelo pg_cron. Entre 19h e 22h (Brasília) pergunta "você compareceu?" às
// pacientes que tinham consulta hoje, nas clínicas com config_clinica.whatsapp_comparecimento ligado.
// A resposta ("1" ou "2") é tratada em whatsapp-webhook.
//
// verify_jwt: false — quem chama é o banco. A proteção é o header x-cron-secret, conferido contra o
// Vault por divulgacao_cron_confere() (mesmo segredo da divulgação). Sem segredo, recusa tudo.

import { createClient } from 'jsr:@supabase/supabase-js@2';
import { processarComparecimento } from './processar.mjs';

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return jsonResponse({ error: 'Método não permitido.' }, 405);
  const adminClient = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
  try {
    const segredo = req.headers.get('x-cron-secret') || '';
    const { data: autorizado } = await adminClient.rpc('divulgacao_cron_confere', { p_segredo: segredo });
    if (autorizado !== true) return jsonResponse({ error: 'Não autorizado.' }, 401);

    const evolutionUrl = Deno.env.get('EVOLUTION_API_URL')!;
    const evolutionKey = Deno.env.get('EVOLUTION_API_KEY')!;
    const enviar = async ({ instancia, numero, texto }: { instancia: string; numero: string; texto: string }) => {
      const r = await fetch(`${evolutionUrl}/message/sendText/${instancia}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', apikey: evolutionKey },
        body: JSON.stringify({ number: numero, text: texto, delay: 2000 }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) {
        const msg = d?.response?.message ?? d?.message ?? d?.error ?? `Evolution API retornou ${r.status}`;
        return { ok: false, erro: typeof msg === 'string' ? msg : JSON.stringify(msg) };
      }
      return { ok: true };
    };
    const resumo = await processarComparecimento(adminClient, enviar);
    return jsonResponse({ ok: true, ...resumo });
  } catch (e) {
    console.error('[comparecimento-processar]', e);
    return jsonResponse({ error: String((e as Error)?.message || e) }, 500);
  }
});
