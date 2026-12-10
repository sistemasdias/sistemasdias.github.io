// Edge Function: whatsapp-conectar
// Chamada pela tela Configurações (usuário logado) para conectar o WhatsApp da PRÓPRIA clínica:
//   { acao: 'estado' } -> { estado: 'open' | 'connecting' | 'close' }  (open = conectado)
//   { acao: 'qr' }     -> { qr: 'data:image/png;base64,...' }           (escanear em WhatsApp > Aparelhos conectados)
// A chave da Evolution API nunca chega ao navegador. Só mexe na instância ativa da clínica de quem chama,
// e só o administrador (usuarios.eh_admin) da clínica pode pedir o QR (o QR dá acesso à conversa do número).

import { createClient } from 'jsr:@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

function origemPermitida(origin: string | null): boolean {
  return !!origin && /^https:\/\/(sistemasdias\.github\.io|([a-z0-9-]+\.)?sistemasdias\.com\.br)$/.test(origin);
}
function comCors(req: Request, res: Response): Response {
  const origin = req.headers.get('Origin');
  if (!origemPermitida(origin)) return res;
  const h = new Headers(res.headers);
  h.set('Access-Control-Allow-Origin', origin!);
  h.append('Vary', 'Origin');
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers: h });
}
function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
}

async function tratar(req: Request): Promise<Response> {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });

  const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY')!;
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
  const adminClient = createClient(supabaseUrl, serviceKey);

  try {
    const authHeader = req.headers.get('Authorization');
    if (!authHeader) return jsonResponse({ error: 'Não autenticado.' }, 401);

    const callerClient = createClient(supabaseUrl, anonKey, { global: { headers: { Authorization: authHeader } } });
    const { data: userData, error: userError } = await callerClient.auth.getUser();
    if (userError || !userData?.user) return jsonResponse({ error: 'Sessão inválida ou expirada.' }, 401);

    const { data: chamador } = await adminClient
      .from('usuarios')
      .select('clinica_id, eh_admin, ativo')
      .eq('id', userData.user.id)
      .maybeSingle();
    if (!chamador?.clinica_id) return jsonResponse({ error: 'Não foi possível identificar a clínica do usuário.' }, 400);
    if (!chamador.eh_admin || chamador.ativo === false) {
      return jsonResponse({ error: 'Só o administrador da clínica pode conectar o WhatsApp.' }, 403);
    }

    const { acao } = await req.json().catch(() => ({}));
    if (acao !== 'estado' && acao !== 'qr') return jsonResponse({ error: 'Ação inválida.' }, 400);

    const { data: instancia } = await adminClient
      .from('whatsapp_instancias')
      .select('instancia_nome')
      .eq('clinica_id', chamador.clinica_id)
      .eq('ativo', true)
      .order('criado_em', { ascending: true })
      .limit(1)
      .maybeSingle();
    if (!instancia?.instancia_nome) return jsonResponse({ error: 'Nenhuma instância WhatsApp ativa cadastrada para esta clínica.' }, 400);

    const evolutionUrl = Deno.env.get('EVOLUTION_API_URL')!;
    const evolutionKey = Deno.env.get('EVOLUTION_API_KEY')!;
    const nome = encodeURIComponent(instancia.instancia_nome);

    const rEstado = await fetch(`${evolutionUrl}/instance/connectionState/${nome}`, { headers: { apikey: evolutionKey } });
    const dEstado = await rEstado.json().catch(() => ({}));
    const estado = String(dEstado?.instance?.state ?? dEstado?.state ?? 'desconhecido');
    if (acao === 'estado') return jsonResponse({ estado });
    if (estado === 'open') return jsonResponse({ estado, qr: null });

    const rQr = await fetch(`${evolutionUrl}/instance/connect/${nome}`, { headers: { apikey: evolutionKey } });
    const dQr = await rQr.json().catch(() => ({}));
    if (!rQr.ok) return jsonResponse({ error: 'A Evolution API não gerou o QR. Tente de novo em instantes.' }, 502);
    const base64 = typeof dQr?.base64 === 'string' ? dQr.base64 : '';
    if (!base64) return jsonResponse({ estado, qr: null, aguardando: true });
    return jsonResponse({ estado, qr: base64.startsWith('data:') ? base64 : `data:image/png;base64,${base64}` });
  } catch (e) {
    return jsonResponse({ error: String(e?.message || e) }, 500);
  }
}

Deno.serve(async (req) => comCors(req, await tratar(req)));
