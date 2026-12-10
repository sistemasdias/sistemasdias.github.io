// Script principal de configuracoes.html. Estava inline no HTML; movido para arquivo para o navegador guardar em cache.
// Roda no mesmo ponto e na mesma ordem de antes (script clássico, sem defer). Depois de editar, rode: node tests/atualizar-versao-js.js
// ── Auth ──
const authData = JSON.parse(localStorage.getItem('clinica_auth')||'{}');
if(!authData.ok || authData.expires < Date.now()) window.location.href='login.html?r=configuracoes.html';

const sb = sbClient();

let configId = null;
let corAtual = '#1D9E75';
let pinNovo = '';
let pinTamanhoAtual = 4;
const PIN_MIN = 4, PIN_MAX = 6;

// ══════════════════════════════════════════
// INTEGRAÇÃO WHATSAPP
// ══════════════════════════════════════════
const WZ_KEY = 'clinica_wz_config';

function wzCarregar(){
  const cfg = JSON.parse(localStorage.getItem(WZ_KEY)||'{}');
  if(cfg.ativo) document.getElementById('wz-ativo').checked = true;
  if(cfg.provedor) document.getElementById('wz-provedor').value = cfg.provedor;
  if(cfg.zapiInstance) document.getElementById('wz-zapi-instance').value = cfg.zapiInstance;
  if(cfg.zapiToken) document.getElementById('wz-zapi-token').value = cfg.zapiToken;
  if(cfg.zapiClientToken) document.getElementById('wz-zapi-client-token').value = cfg.zapiClientToken;
  if(cfg.evoUrl) document.getElementById('wz-evo-url').value = cfg.evoUrl;
  if(cfg.evoKey) document.getElementById('wz-evo-key').value = cfg.evoKey;
  if(cfg.evoInstance) document.getElementById('wz-evo-instance').value = cfg.evoInstance;
  if(cfg.nConfirmacao) document.getElementById('wz-n-confirmacao').checked = true;
  if(cfg.nRetorno) document.getElementById('wz-n-retorno').checked = true;
  if(cfg.nCobranca) document.getElementById('wz-n-cobranca').checked = true;
  if(cfg.nAniversario) document.getElementById('wz-n-aniversario').checked = true;
  onWzToggle(false);
  onWzProvedor();
  atualizarBadgeWZ(cfg);
}

function wzSalvar(){
  const cfg = {
    ativo: document.getElementById('wz-ativo').checked,
    provedor: document.getElementById('wz-provedor').value,
    zapiInstance: document.getElementById('wz-zapi-instance').value.trim(),
    zapiToken: document.getElementById('wz-zapi-token').value.trim(),
    zapiClientToken: document.getElementById('wz-zapi-client-token').value.trim(),
    evoUrl: document.getElementById('wz-evo-url').value.trim(),
    evoKey: document.getElementById('wz-evo-key').value.trim(),
    evoInstance: document.getElementById('wz-evo-instance').value.trim(),
    nConfirmacao: document.getElementById('wz-n-confirmacao').checked,
    nRetorno: document.getElementById('wz-n-retorno').checked,
    nCobranca: document.getElementById('wz-n-cobranca').checked,
    nAniversario: document.getElementById('wz-n-aniversario').checked,
  };
  localStorage.setItem(WZ_KEY, JSON.stringify(cfg));
  atualizarBadgeWZ(cfg);
  return cfg;
}

function atualizarBadgeWZ(cfg){
  const badge = document.getElementById('integ-status-badge');
  if(!cfg||!cfg.ativo){
    badge.innerHTML = '<span class="integ-status off">⚪ Desativada</span>';
  } else {
    badge.innerHTML = '<span class="integ-status ok">🟢 Ativa</span>';
  }
}

function onWzToggle(salvar=true){
  const ativo = document.getElementById('wz-ativo').checked;
  document.getElementById('wz-config').style.display = ativo ? 'block' : 'none';
  if(salvar) wzSalvar();
}

function onWzProvedor(){
  const p = document.getElementById('wz-provedor').value;
  document.getElementById('wz-zapi-fields').style.display = p==='zapi' ? 'block' : 'none';
  document.getElementById('wz-evo-fields').style.display = p==='evolution' ? 'block' : 'none';
}

async function testarConexaoWZ(){
  const cfg = wzSalvar();
  const res = document.getElementById('wz-teste-result');
  res.textContent = '⏳ Testando...';
  try{
    if(cfg.provedor==='zapi'){
      if(!cfg.zapiInstance||!cfg.zapiToken){res.textContent='❌ Preencha Instance ID e Token';return;}
      const headers = {'Content-Type':'application/json','Client-Token':cfg.zapiClientToken||''};
      const r = await fetch(`https://api.z-api.io/instances/${cfg.zapiInstance}/token/${cfg.zapiToken}/status`,{headers});
      const d = await r.json();
      if(r.ok && d.connected){
        res.textContent = '✅ Conectado! Número: '+(d.smartphoneConnected||'WhatsApp OK');
      } else {
        res.textContent = '❌ Erro: '+(d.message||d.error||JSON.stringify(d));
      }
    } else {
      if(!cfg.evoUrl||!cfg.evoKey||!cfg.evoInstance){res.textContent='❌ Preencha URL, API Key e Instância';return;}
      const r = await fetch(`${cfg.evoUrl}/instance/fetchInstances`,{
        headers:{'apikey':cfg.evoKey,'Content-Type':'application/json'}
      });
      const d = await r.json();
      if(r.ok){
        const inst = Array.isArray(d)?d.find(i=>i.instance?.instanceName===cfg.evoInstance):null;
        res.textContent = inst ? '✅ Instância encontrada: '+inst.instance.state : '✅ API conectada (verifique o nome da instância)';
      } else {
        res.textContent = '❌ Erro: '+(d.message||JSON.stringify(d));
      }
    }
  }catch(e){
    res.textContent = '❌ Falha de conexão: '+e.message;
  }
}

// ══════════════════════════════════════════
// INSTÂNCIA EVOLUTION API (self-hosted) — whatsapp_instancias
// ══════════════════════════════════════════
function _escEvo(s){const d=document.createElement('div');d.textContent=s==null?'':String(s);return d.innerHTML;}

async function carregarInstanciasEvolution(){
  const {data} = await sb.from('whatsapp_instancias').select('*').order('criado_em',{ascending:true});
  renderInstanciasEvolution(data||[]);
}

function renderInstanciasEvolution(lista){
  const el = document.getElementById('wz-evo-instancias-lista');
  if(!lista.length){
    el.innerHTML = `<div style="font-size:12px;color:var(--ct)">Nenhuma instância cadastrada ainda.</div>`;
    return;
  }
  el.innerHTML = lista.map(i=>`
    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:8px 10px;background:var(--bg);border-radius:8px;margin-bottom:6px;flex-wrap:wrap">
      <div>
        <div style="font-size:13px;font-weight:600">${_escEvo(i.instancia_nome)}</div>
        <div style="font-size:11px;color:var(--ct)">${_escEvo(i.numero_conectado||'—')}</div>
      </div>
      <div style="display:flex;gap:6px;align-items:center">
        <span style="font-size:11px;font-weight:600;padding:3px 9px;border-radius:20px;background:${i.ativo?'var(--verde-c)':'#eee'};color:${i.ativo?'var(--verde-e)':'#888'}">${i.ativo?'🟢 Ativa':'⚪ Inativa'}</span>
        <button onclick="toggleInstanciaEvolution('${i.id}',${!i.ativo})" style="padding:4px 10px;font-size:11px;border:1px solid var(--borda);border-radius:7px;background:var(--card);cursor:pointer;font-family:inherit">${i.ativo?'Desativar':'Ativar'}</button>
        <button onclick="removerInstanciaEvolution('${i.id}')" style="padding:4px 10px;font-size:11px;border:1px solid var(--borda);border-radius:7px;background:var(--card);color:var(--vermelho);cursor:pointer;font-family:inherit">Remover</button>
      </div>
    </div>`).join('');
}

async function salvarInstanciaEvolution(){
  const nome = document.getElementById('wz-evo-inst-nome').value.trim();
  const numero = document.getElementById('wz-evo-inst-numero').value.trim();
  const msg = document.getElementById('wz-evo-inst-msg');
  if(!nome){
    msg.textContent = '❌ Informe o nome da instância';
    msg.style.color = 'var(--vermelho)';
    return;
  }
  const {error} = await sb.from('whatsapp_instancias')
    .upsert({instancia_nome:nome, numero_conectado:numero||null}, {onConflict:'instancia_nome'});
  if(error){
    msg.textContent = '❌ '+error.message;
    msg.style.color = 'var(--vermelho)';
    return;
  }
  msg.textContent = '✅ Instância salva';
  msg.style.color = 'var(--verde-e)';
  document.getElementById('wz-evo-inst-nome').value = '';
  document.getElementById('wz-evo-inst-numero').value = '';
  carregarInstanciasEvolution();
}

async function toggleInstanciaEvolution(id, novoAtivo){
  const {error} = await sb.from('whatsapp_instancias').update({ativo:novoAtivo}).eq('id',id);
  if(error){toast('Erro ao atualizar instância','err');return;}
  carregarInstanciasEvolution();
}

async function removerInstanciaEvolution(id){
  if(!confirm('Remover esta instância? O envio automático de WhatsApp para de funcionar até cadastrar outra.')) return;
  const {error} = await sb.from('whatsapp_instancias').delete().eq('id',id);
  if(error){toast('Erro ao remover instância','err');return;}
  carregarInstanciasEvolution();
}

async function salvarNumerosAutorizados(){
  const valor = document.getElementById('wz-evo-numeros-autorizados').value.trim();
  const msg = document.getElementById('wz-evo-numeros-msg');
  if(!configId){
    msg.textContent = '❌ Configuração da clínica ainda não carregou, aguarde e tente de novo';
    msg.style.color = 'var(--vermelho)';
    return;
  }
  const {error} = await sb.from('config_clinica')
    .update({whatsapp_numeros_autorizados: valor || null})
    .eq('id', configId);
  if(error){
    msg.textContent = '❌ '+error.message;
    msg.style.color = 'var(--vermelho)';
    return;
  }
  msg.textContent = '✅ Salvo';
  msg.style.color = 'var(--verde-e)';
}

// Liga/desliga a confirmação de consulta pela paciente. Salva na hora (é uma chave, não um texto).
async function salvarConfirmacaoWhatsapp(){
  const sel = document.getElementById('cfg-whatsapp-confirmacao');
  const msg = document.getElementById('cfg-whatsapp-confirmacao-msg');
  if(!configId){
    msg.textContent = '❌ Configuração da clínica ainda não carregou, aguarde e tente de novo';
    msg.style.color = 'var(--vermelho)';
    return;
  }
  const {error} = await sb.from('config_clinica').update({whatsapp_confirmacao: sel.value}).eq('id', configId);
  if(error){
    msg.textContent = '❌ '+error.message;
    msg.style.color = 'var(--vermelho)';
    return;
  }
  msg.textContent = sel.value === 'off' ? '✅ Desligado' : '✅ Ligado — vale para as próximas confirmações enviadas';
  msg.style.color = 'var(--verde-e)';
}

// Conectar o WhatsApp: pergunta o estado da instância ativa e, se não estiver conectada, mostra o QR (renova a cada 20 s até conectar).
let _conectarTimer = null;
async function _chamarConectar(acao){
  const auth = JSON.parse(localStorage.getItem('clinica_auth')||'{}');
  if(!auth.access_token) throw new Error('Sessão expirada, faça login novamente');
  const res = await fetch(`${SB_URL}/functions/v1/whatsapp-conectar`, {
    method:'POST',
    headers:{'Content-Type':'application/json','Authorization':`Bearer ${auth.access_token}`,'apikey':SB_KEY},
    body: JSON.stringify({acao})
  });
  const d = await res.json().catch(()=>({}));
  if(!res.ok) throw new Error(d.error || 'falha ao falar com o servidor');
  return d;
}
async function conectarWhatsapp(){
  const msg = document.getElementById('wz-conectar-msg');
  const box = document.getElementById('wz-conectar-qr');
  const btn = document.getElementById('wz-conectar-btn');
  clearTimeout(_conectarTimer);
  btn.disabled = true;
  try{
    const d = await _chamarConectar('qr');
    if(d.estado === 'open'){
      box.innerHTML = '';
      msg.textContent = '✅ WhatsApp conectado';
      msg.style.color = 'var(--verde-e)';
      return;
    }
    if(d.qr && /^data:image\/(png|jpeg);base64,[A-Za-z0-9+\/=]+$/.test(d.qr)){
      box.innerHTML = '<img alt="QR code do WhatsApp" style="width:220px;height:220px;background:#fff;padding:8px;border-radius:8px"/>';
      box.firstChild.src = d.qr;
      msg.textContent = 'Escaneie com o celular. O QR se renova sozinho.';
    } else {
      msg.textContent = 'Gerando o QR, aguarde…';
    }
    msg.style.color = 'var(--ct)';
    _conectarTimer = setTimeout(conectarWhatsapp, 20000);
  }catch(e){
    msg.textContent = '❌ ' + (e.message||e);
    msg.style.color = 'var(--vermelho)';
  }finally{
    btn.disabled = false;
  }
}

// Liga/desliga a pergunta das 19h "Você conseguiu comparecer?" (config_clinica.whatsapp_comparecimento). Salva na hora.
async function salvarComparecimentoWhatsapp(){
  const sel = document.getElementById('cfg-whatsapp-comparecimento');
  const msg = document.getElementById('cfg-whatsapp-comparecimento-msg');
  if(!configId){
    msg.textContent = '❌ Configuração da clínica ainda não carregou, aguarde e tente de novo';
    msg.style.color = 'var(--vermelho)';
    return;
  }
  const ligado = sel.value === 'on';
  const {error} = await sb.from('config_clinica').update({whatsapp_comparecimento: ligado}).eq('id', configId);
  if(error){
    msg.textContent = '❌ '+error.message;
    msg.style.color = 'var(--vermelho)';
    return;
  }
  msg.textContent = ligado ? '✅ Ligado — a primeira pergunta sai às 19h, só para consultas de hoje ainda em aberto' : '✅ Desligado';
  msg.style.color = 'var(--verde-e)';
}

// Função global para enviar mensagem via API (usada pelo index.html)
// Salva no localStorage para o index.html consumir
function wzEnviarMensagem(telefone, mensagem, tipoNotif){
  const cfg = JSON.parse(localStorage.getItem(WZ_KEY)||'{}');
  if(!cfg.ativo) return false; // não está ativo, usar WA Web
  if(tipoNotif==='confirmacao' && !cfg.nConfirmacao) return false;
  if(tipoNotif==='retorno' && !cfg.nRetorno) return false;
  if(tipoNotif==='cobranca' && !cfg.nCobranca) return false;
  if(tipoNotif==='aniversario' && !cfg.nAniversario) return false;
  return true; // está ativo e notif habilitada
}

// ══════════════════════════════════════════
// MINHA ASSINATURA
// ══════════════════════════════════════════
let _assUsuario = null;
let _assAtual = null;     // data URL salva no banco
let _assNova = null;      // data URL ainda não salva (desenhada ou enviada)
let _assDesenhou = false;

function modoSoAssinatura(){
  document.querySelectorAll('.wrap > .secao').forEach(s => { if (s.id !== 'sec-minha-assinatura') s.hidden = true; });
  const prev = document.getElementById('preview-card'); if (prev) prev.hidden = true;
  const bs = document.getElementById('btn-salvar'); if (bs) bs.hidden = true;
  const h1 = document.querySelector('.hdr h1'); if (h1) h1.textContent = '✍️ Minha assinatura';
  const badge = document.querySelector('.hdr .badge'); if (badge) badge.hidden = true;
}

async function assIniciar(usuario){
  _assUsuario = usuario;
  const { data } = await sb.from('usuarios').select('nome,assinatura,registro_profissional').eq('id', usuario.id).maybeSingle();
  _assAtual = data?.assinatura || null;
  let registro = data?.registro_profissional || '';
  if (!registro && usuario.eh_admin) {
    const { data: cfg } = await sb.from('config_clinica').select('registro_profissional').limit(1).maybeSingle();
    registro = cfg?.registro_profissional || '';
  }
  document.getElementById('ass-registro').value = registro;
  document.getElementById('ass-registro').addEventListener('input', assAtualizarPrevia);
  document.getElementById('ass-quem').textContent = data?.nome || usuario.nome || '';
  assPrepararCanvas();
  assAtualizarPrevia();
}

function assTrocarAba(aba){
  document.getElementById('ass-aba-desenhar').classList.toggle('on', aba === 'desenhar');
  document.getElementById('ass-aba-imagem').classList.toggle('on', aba === 'imagem');
  document.getElementById('ass-painel-desenhar').hidden = aba !== 'desenhar';
  document.getElementById('ass-painel-imagem').hidden = aba !== 'imagem';
}

function assPrepararCanvas(){
  const cv = document.getElementById('ass-canvas');
  const ctx = cv.getContext('2d');
  ctx.strokeStyle = '#14213d'; ctx.lineWidth = 3; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  let desenhando = false;
  const pos = e => {
    const r = cv.getBoundingClientRect();
    return { x: (e.clientX - r.left) * cv.width / r.width, y: (e.clientY - r.top) * cv.height / r.height };
  };
  cv.addEventListener('pointerdown', e => {
    desenhando = true; cv.setPointerCapture(e.pointerId);
    const p = pos(e); ctx.beginPath(); ctx.moveTo(p.x, p.y);
    document.getElementById('ass-canvas-dica').hidden = true;
  });
  cv.addEventListener('pointermove', e => {
    if (!desenhando) return;
    const p = pos(e); ctx.lineTo(p.x, p.y); ctx.stroke();
    _assDesenhou = true;
  });
  const fim = () => {
    if (!desenhando) return;
    desenhando = false;
    if (_assDesenhou) { _assNova = assRecortar(cv); assAtualizarPrevia(); }
  };
  cv.addEventListener('pointerup', fim);
  cv.addEventListener('pointercancel', fim);
}

function assLimparCanvas(){
  const cv = document.getElementById('ass-canvas');
  cv.getContext('2d').clearRect(0, 0, cv.width, cv.height);
  document.getElementById('ass-canvas-dica').hidden = false;
  _assDesenhou = false;
  _assNova = null;
  assAtualizarPrevia();
}

// Recorta as bordas vazias e reduz pra no máx. 600x200 — a assinatura sai
// do tamanho certo no documento e o arquivo fica pequeno.
function assRecortar(origem){
  const w = origem.width, h = origem.height;
  const px = origem.getContext('2d').getImageData(0, 0, w, h).data;
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (px[(y * w + x) * 4 + 3] > 10) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  }
  if (x1 < 0) return null;
  const pad = 6;
  x0 = Math.max(0, x0 - pad); y0 = Math.max(0, y0 - pad);
  x1 = Math.min(w - 1, x1 + pad); y1 = Math.min(h - 1, y1 + pad);
  const cw = x1 - x0 + 1, ch = y1 - y0 + 1;
  const esc = Math.min(1, 600 / cw, 200 / ch);
  const out = document.createElement('canvas');
  out.width = Math.round(cw * esc); out.height = Math.round(ch * esc);
  out.getContext('2d').drawImage(origem, x0, y0, cw, ch, 0, 0, out.width, out.height);
  return out.toDataURL('image/png');
}

// Foto/scan de assinatura no papel: o fundo claro vira transparente e o
// traço vira tinta escura, pra ficar limpo em cima da linha do documento.
function assCarregarArquivo(input){
  const arq = input.files && input.files[0];
  input.value = '';
  if (!arq) return;
  if (!arq.type.startsWith('image/')) { toast('Escolha um arquivo de imagem', 'err'); return; }
  const url = URL.createObjectURL(arq);
  const img = new Image();
  img.onload = () => {
    URL.revokeObjectURL(url);
    const esc = Math.min(1, 1400 / img.width, 1400 / img.height);
    const cv = document.createElement('canvas');
    cv.width = Math.round(img.width * esc); cv.height = Math.round(img.height * esc);
    const ctx = cv.getContext('2d');
    ctx.drawImage(img, 0, 0, cv.width, cv.height);
    const dados = ctx.getImageData(0, 0, cv.width, cv.height);
    const p = dados.data;
    for (let i = 0; i < p.length; i += 4) {
      const lum = 0.299 * p[i] + 0.587 * p[i + 1] + 0.114 * p[i + 2];
      if (lum > 170) { p[i + 3] = 0; continue; }
      const forca = Math.min(1, (170 - lum) / 110);
      p[i] = 20; p[i + 1] = 33; p[i + 2] = 61; p[i + 3] = Math.round(255 * forca);
    }
    ctx.putImageData(dados, 0, 0);
    const recortada = assRecortar(cv);
    if (!recortada) { toast('Não achei a assinatura na imagem — tente uma foto mais nítida', 'err'); return; }
    _assNova = recortada;
    assAtualizarPrevia();
  };
  img.onerror = () => { URL.revokeObjectURL(url); toast('Não consegui abrir essa imagem', 'err'); };
  img.src = url;
}

function assAtualizarPrevia(){
  const src = _assNova || _assAtual;
  const img = document.getElementById('ass-previa-img');
  img.hidden = !src;
  if (src) img.src = src;
  document.getElementById('ass-previa-vazio').hidden = !!src;
  const registro = document.getElementById('ass-registro').value.trim();
  document.getElementById('ass-previa-linha').textContent =
    [document.getElementById('ass-quem').textContent, registro].filter(Boolean).join(' — ');
  document.getElementById('btn-remover-ass').hidden = !_assAtual;
}

async function assSalvar(){
  const msg = document.getElementById('ass-msg');
  const assinatura = _assNova || _assAtual;
  if (!assinatura) { msg.style.color = 'var(--vermelho)'; msg.textContent = 'Desenhe ou envie a assinatura primeiro.'; return; }
  const btn = document.getElementById('btn-salvar-ass');
  btn.disabled = true; msg.textContent = '';
  const { error } = await sb.rpc('salvar_minha_assinatura', {
    p_assinatura: assinatura,
    p_registro: document.getElementById('ass-registro').value.trim()
  });
  btn.disabled = false;
  if (error) { msg.style.color = 'var(--vermelho)'; msg.textContent = '❌ ' + error.message; return; }
  _assAtual = assinatura; _assNova = null;
  assAtualizarPrevia();
  msg.style.color = 'var(--verde-e)'; msg.textContent = '✅ Assinatura salva';
}

async function assRemover(){
  if (!confirm('Remover sua assinatura? Os receituários novos voltam a sair só com o nome da clínica.')) return;
  const { error } = await sb.rpc('salvar_minha_assinatura', {
    p_assinatura: null,
    p_registro: document.getElementById('ass-registro').value.trim()
  });
  const msg = document.getElementById('ass-msg');
  if (error) { msg.style.color = 'var(--vermelho)'; msg.textContent = '❌ ' + error.message; return; }
  _assAtual = null; _assNova = null;
  assLimparCanvas();
  msg.style.color = 'var(--ct)'; msg.textContent = 'Assinatura removida';
}

// ── Taxas da maquininha ──
const FORMAS_CARTAO = [['debito','Débito'],['credito-1x','Crédito 1x'],['credito-2x','Crédito 2x'],['credito-3x','Crédito 3x'],['credito-4x','Crédito 4x'],['credito-5x','Crédito 5x'],['credito-6x','Crédito 6x'],['credito-10x','Crédito 10x'],['credito-12x','Crédito 12x']];
function taxasCartaoMontar(){
  const box = document.getElementById('taxas-cartao-campos');
  if(!box || box.children.length) return;
  box.innerHTML = FORMAS_CARTAO.map(([k,l]) =>
    `<div class="fi"><label>${l} (%)</label><input type="text" inputmode="decimal" id="taxa-${k}" placeholder="Ex: 3,5"/></div>`).join('');
}
function taxasCartaoPreencher(t){
  taxasCartaoMontar();
  FORMAS_CARTAO.forEach(([k]) => {
    const v = t && t[k] !== undefined && t[k] !== null ? String(t[k]).replace('.', ',') : '';
    document.getElementById('taxa-'+k).value = v;
  });
}
function taxasCartaoLer(){
  const out = {};
  for(const [k,l] of FORMAS_CARTAO){
    const raw = document.getElementById('taxa-'+k).value.trim().replace('%','').replace(',', '.');
    if(!raw) continue;
    const n = Number(raw);
    if(!isFinite(n) || n < 0 || n > 30) return { erro: `Taxa inválida em "${l}" — use um número entre 0 e 30 (ex: 3,5).` };
    out[k] = n;
  }
  return { valor: Object.keys(out).length ? out : null };
}

// ── Init ──
async function init(){
  const usuario = await usuarioAtual();
  if(!usuario){ window.location.replace('login.html'); return; }
  assIniciar(usuario);
  // Sem permissão de Configurações: a pessoa ainda pode configurar a PRÓPRIA
  // assinatura — o resto da página fica escondido.
  if(!temPermissao(usuario,'configuracoes')){ modoSoAssinatura(); return; }
  taxasCartaoMontar();
  const {data} = await sb.from('config_clinica').select('*').limit(1);
  if(data && data.length){
    const c = data[0];
    configId = c.id;
    taxasCartaoPreencher(c.taxas_cartao);
    document.getElementById('cfg-whatsapp-confirmacao').value = c.whatsapp_confirmacao || 'off';
    document.getElementById('cfg-whatsapp-comparecimento').value = c.whatsapp_comparecimento ? 'on' : 'off';
    document.getElementById('cfg-pix-chave').value   = c.pix_chave || '';
    document.getElementById('cfg-pix-titular').value = c.pix_titular || '';
    document.getElementById('cfg-logo').value  = c.logo_url || '';
    document.getElementById('cfg-nome').value  = c.nome || '';
    document.getElementById('cfg-esp').value   = c.especialidade || '';
    document.getElementById('cfg-registro').value = c.registro_profissional || '';
    document.getElementById('cfg-cnpj-cpf').value = c.cnpj_cpf || '';
    document.getElementById('cfg-tel').value   = c.telefone || '';
    document.getElementById('cfg-wpp').value   = c.whatsapp || '';
    document.getElementById('cfg-email').value = c.email || '';
    document.getElementById('cfg-insta').value = c.instagram || '';
    document.getElementById('wz-evo-numeros-autorizados').value = c.whatsapp_numeros_autorizados || '';
    // Endereço estruturado
    document.getElementById('cfg-cep').value    = c.cep    || '';
    document.getElementById('cfg-rua').value    = c.rua    || '';
    document.getElementById('cfg-num').value    = c.numero || '';
    document.getElementById('cfg-comp').value   = c.complemento || '';
    document.getElementById('cfg-bairro').value = c.bairro || '';
    document.getElementById('cfg-cidade').value = c.cidade || '';
    document.getElementById('cfg-uf').value     = c.uf     || '';

    // PIN atual — mostra pontos (apenas o tamanho é armazenado, nunca o valor)
    pinTamanhoAtual = c.pin_len || 4;
    renderPinAtual(pinTamanhoAtual);

    // Cor
    selecionarCor(c.cor_principal || '#1D9E75', null);

    atualizarPreview();
  }
  renderPdots();
  wzCarregar();
  carregarInstanciasEvolution();
  carregarEquipe();
}

// ── Equipe ──
let _equipeCache = [];
async function carregarEquipe(){
  const div = document.getElementById('lista-equipe');
  const {data, error} = await sb.from('usuarios').select('*').order('criado_em');
  if(error){ div.textContent = 'Erro ao carregar equipe.'; return; }
  _equipeCache = data || [];
  if(!data || !data.length){ div.textContent = 'Nenhum funcionário cadastrado ainda.'; return; }
  div.innerHTML = data.map(u => `
    <div style="display:flex;justify-content:space-between;align-items:center;padding:.5rem 0;border-bottom:1px solid var(--borda);gap:8px">
      <div>
        <strong>${u.nome}</strong>${u.cargo ? ' · '+u.cargo : ''}${u.eh_admin ? ' · <span style="color:var(--verde-e,#1a6e4a)">admin</span>' : ''}
        <div style="font-size:11px;color:var(--ct)">${u.email}${u.ativo ? '' : ' · INATIVO'}${u.comissao_percentual ? ' · comissão '+u.comissao_percentual+'%' : ''}</div>
      </div>
      <button class="pkey" style="width:auto;padding:.4rem .8rem;font-size:12px;flex-shrink:0" onclick="abrirFormFuncionario('${u.id}')">⚙️ Permissões</button>
    </div>
  `).join('');
}

function renderFuncPermissoesChecks(permissoesAtuais){
  const cont = document.getElementById('func-permissoes-checks');
  permissoesAtuais = permissoesAtuais || {};
  cont.innerHTML = SECOES_PERMISSAO.map(s => `
    <label style="display:flex;align-items:center;gap:4px;cursor:pointer">
      <input type="checkbox" class="func-perm-check" data-secao="${s.chave}" ${permissoesAtuais[s.chave]===true?'checked':''} style="width:auto"/>
      ${s.emoji} ${s.label}
    </label>
  `).join('');
}

function toggleFuncPermissoes(){
  const ehAdmin = document.getElementById('func-admin').checked;
  document.getElementById('func-permissoes-bloco').style.display = ehAdmin ? 'none' : 'block';
}

function toggleFuncComissao(){
  const paga = document.getElementById('func-paga-comissao').checked;
  document.getElementById('func-comissao-bloco').style.display = paga ? 'block' : 'none';
  if(!paga) document.getElementById('func-comissao').value = '';
}

function abrirFormFuncionario(usuarioId){
  document.getElementById('form-funcionario').style.display = 'block';
  renderFuncPermissoesChecks({});
  document.getElementById('func-edit-id').value = usuarioId || '';
  const usuario = usuarioId ? _equipeCache.find(u => u.id === usuarioId) : null;
  const tituloEl = document.getElementById('func-form-titulo');
  const camposCriacao = document.getElementById('func-campos-criacao');
  if(usuario){
    if(tituloEl) tituloEl.textContent = 'Permissões de ' + usuario.nome;
    if(camposCriacao) camposCriacao.style.display = 'none';
    document.getElementById('func-admin').checked = !!usuario.eh_admin;
    document.getElementById('func-paga-comissao').checked = usuario.comissao_percentual !== null && usuario.comissao_percentual !== undefined;
    document.getElementById('func-comissao').value = usuario.comissao_percentual ?? '';
    renderFuncPermissoesChecks(usuario.permissoes || {});
  } else {
    if(tituloEl) tituloEl.textContent = 'Novo funcionário';
    if(camposCriacao) camposCriacao.style.display = '';
    document.getElementById('func-admin').checked = false;
    document.getElementById('func-paga-comissao').checked = false;
    document.getElementById('func-comissao').value = '';
  }
  toggleFuncPermissoes();
  toggleFuncComissao();
}
function fecharFormFuncionario(){
  document.getElementById('form-funcionario').style.display = 'none';
  document.getElementById('func-nome').value = '';
  document.getElementById('func-cargo').value = '';
  document.getElementById('func-email').value = '';
  document.getElementById('func-senha').value = '';
  document.getElementById('func-admin').checked = false;
  document.getElementById('func-paga-comissao').checked = false;
  document.getElementById('func-comissao-bloco').style.display = 'none';
  document.getElementById('func-comissao').value = '';
  document.getElementById('func-edit-id').value = '';
  document.getElementById('func-msg').textContent = '';
  renderFuncPermissoesChecks({});
}

function _lerPermissoesForm(){
  const permissoes = {};
  document.querySelectorAll('.func-perm-check').forEach(chk => {
    if(chk.checked) permissoes[chk.dataset.secao] = true;
  });
  return permissoes;
}

async function salvarFuncionario(){
  const editId = document.getElementById('func-edit-id').value;
  const ehAdmin = document.getElementById('func-admin').checked;
  const pagaComissao = document.getElementById('func-paga-comissao').checked;
  const comissaoVal = document.getElementById('func-comissao').value;
  const comissao = (!pagaComissao || comissaoVal === '') ? null : parseFloat(comissaoVal);
  const permissoes = ehAdmin ? {} : _lerPermissoesForm();
  const msg = document.getElementById('func-msg');
  const btn = document.getElementById('btn-salvar-func');

  // ── Modo edição: só atualiza admin/permissões/comissão de quem já existe ──
  if(editId){
    btn.disabled = true; btn.textContent = 'Salvando...';
    const {error} = await sb.from('usuarios').update({eh_admin: ehAdmin, permissoes, comissao_percentual: comissao}).eq('id', editId);
    btn.disabled = false; btn.textContent = 'Salvar';
    if(error){ msg.textContent = 'Erro: '+error.message; msg.style.color = '#c0392b'; return; }
    toast('Permissões atualizadas!','ok');
    fecharFormFuncionario();
    carregarEquipe();
    return;
  }

  // ── Modo criação: cria login novo ──
  const nome  = document.getElementById('func-nome').value.trim();
  const cargo = document.getElementById('func-cargo').value.trim();
  const email = document.getElementById('func-email').value.trim();
  const senha = document.getElementById('func-senha').value;

  if(!nome || !email || !senha){
    msg.textContent = 'Preencha nome, e-mail e senha.';
    msg.style.color = '#c0392b';
    return;
  }

  btn.disabled = true;
  btn.textContent = 'Salvando...';
  msg.textContent = '';

  try{
    const auth = JSON.parse(localStorage.getItem('clinica_auth')||'{}');
    const token = auth.access_token;
    const res = await fetch(`${SB_URL}/functions/v1/criar-funcionario`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`,
        'apikey': SB_KEY
      },
      body: JSON.stringify({ nome, cargo, email, senha, eh_admin: ehAdmin, permissoes, comissao_percentual: comissao })
    });
    const d = await res.json();
    if(!res.ok){
      msg.textContent = d.error || 'Erro ao criar funcionário.';
      msg.style.color = '#c0392b';
      return;
    }
    toast('Funcionário criado com sucesso!','ok');
    fecharFormFuncionario();
    carregarEquipe();
  }catch(e){
    msg.textContent = 'Erro de conexão: '+e.message;
    msg.style.color = '#c0392b';
  }finally{
    btn.disabled = false;
    btn.textContent = 'Salvar';
  }
}

// ── Preview ao vivo ──
function atualizarPreview(){
  const nome = document.getElementById('cfg-nome').value || 'Clínica';
  const esp  = document.getElementById('cfg-esp').value || '';
  const logo = document.getElementById('cfg-logo').value || LOGO_VAZIO;
  document.getElementById('prev-nome').textContent = nome;
  document.getElementById('prev-esp').textContent  = esp;
  document.getElementById('prev-logo').src = logo;
  document.getElementById('logo-img').src  = logo;
  document.title = 'Configurações — ' + nome;
}

async function previewLogoFile(input){
  const file = input.files[0];
  if(!file) return;
  if(!/^image\/(png|jpeg|webp)$/.test(file.type)){ toast('Use uma imagem PNG, JPG ou WEBP.','err'); input.value=''; return; }
  if(file.size > 3*1024*1024){ toast('A imagem passa de 3 MB. Use uma menor.','err'); input.value=''; return; }
  const hint = document.getElementById('logo-hint');
  hint.textContent = 'Enviando logo...';
  try{
    const { data: clinicaId, error: eId } = await sb.rpc('current_clinica_id');
    if(eId || !clinicaId) throw new Error('não foi possível identificar a clínica');
    const ext = file.type === 'image/png' ? 'png' : file.type === 'image/webp' ? 'webp' : 'jpg';
    const caminho = `${clinicaId}/logo-${Date.now()}.${ext}`;
    const { error: eUp } = await sb.storage.from('logos').upload(caminho, file, { contentType: file.type, upsert: false });
    if(eUp) throw eUp;
    const url = sb.storage.from('logos').getPublicUrl(caminho).data.publicUrl;
    document.getElementById('cfg-logo').value = url;
    atualizarPreview();
    // Salva na hora só a logo, pra não depender de lembrar do botão "Salvar"
    if(configId){
      const { error: eSave } = await sb.from('config_clinica').update({ logo_url: url, updated_at: new Date().toISOString() }).eq('id', configId);
      if(eSave) throw eSave;
      hint.textContent = 'Logo salva e aplicada. Recarregue as outras telas abertas para ver.';
      toast('Logo atualizada!','ok');
    } else {
      hint.textContent = 'Logo enviada. Clique em "Salvar todas as configurações" para aplicar.';
    }
  }catch(e){
    hint.textContent = 'Não foi possível enviar a logo: ' + (e.message || e);
    toast('Erro ao enviar a logo.','err');
  }finally{
    input.value='';
  }
}

// ── Cor ──
function selecionarCor(cor, el){
  corAtual = cor;
  document.querySelectorAll('.cor-swatch').forEach(s=>s.classList.remove('sel'));
  if(el) el.classList.add('sel');
  document.getElementById('cor-picker').value = cor;
  document.getElementById('cor-hex').value = cor;
  document.getElementById('preview-card').style.background = cor;
  document.documentElement.style.setProperty('--verde', cor);
}
function selecionarCorCustom(cor){
  corAtual = cor;
  document.querySelectorAll('.cor-swatch').forEach(s=>s.classList.remove('sel'));
  document.getElementById('cor-hex').value = cor;
  document.getElementById('preview-card').style.background = cor;
  document.documentElement.style.setProperty('--verde', cor);
}
function selecionarCorHex(v){
  if(/^#[0-9A-Fa-f]{6}$/.test(v)) selecionarCorCustom(v);
}

// ── PIN ──
function renderPinAtual(len){
  const el = document.getElementById('pin-atual-dots');
  el.innerHTML = Array(len).fill('<div class="pin-dot"></div>').join('');
}
function renderPdots(){
  const el = document.getElementById('pdots');
  el.innerHTML = Array(PIN_MAX).fill(0).map((_,i)=>
    `<div class="pdot${i < pinNovo.length?' f':''}"></div>`
  ).join('');
  document.getElementById('btn-conf-pin').disabled = pinNovo.length < PIN_MIN;
}
function pinKey(k){
  const msg = document.getElementById('pin-msg');
  if(k==='del'){ pinNovo=pinNovo.slice(0,-1); msg.textContent=''; renderPdots(); return; }
  if(pinNovo.length >= PIN_MAX) return;
  pinNovo += k;
  msg.textContent='';
  renderPdots();
}
async function confirmarPin(){
  if(pinNovo.length < PIN_MIN){
    document.getElementById('pin-msg').className='pin-msg err';
    document.getElementById('pin-msg').textContent=`Mínimo ${PIN_MIN} dígitos.`;
    return;
  }
  // Atualiza senha no Supabase Auth
  const btnConf = document.getElementById('btn-conf-pin');
  btnConf.textContent='...'; btnConf.disabled=true;
  try {
    const res = await fetch(`${SB_URL}/auth/v1/user`, {
      method:'PUT',
      headers:{
        'Content-Type':'application/json',
        'apikey': SB_KEY,
        'Authorization': `Bearer ${authData.access_token}`
      },
      body: JSON.stringify({ password: pinNovo })
    });
    const data = await res.json();
    if(!res.ok){
      document.getElementById('pin-msg').className='pin-msg err';
      document.getElementById('pin-msg').textContent='Erro ao atualizar PIN: ' + (data.message||'tente novamente.');
      btnConf.textContent='OK'; btnConf.disabled=false;
      return;
    }
    // Salva apenas o TAMANHO do novo PIN na config_clinica (nunca o valor em si)
    if(configId){
      await sb.from('config_clinica').update({pin_len: pinNovo.length}).eq('id', configId);
    }
    pinTamanhoAtual = pinNovo.length;
    renderPinAtual(pinTamanhoAtual);
    document.getElementById('pin-msg').className='pin-msg ok';
    document.getElementById('pin-msg').textContent='✅ PIN atualizado com sucesso!';
    pinNovo=''; renderPdots();
    toast('PIN atualizado!');
  } catch(e){
    document.getElementById('pin-msg').className='pin-msg err';
    document.getElementById('pin-msg').textContent='Erro de conexão.';
  }
  btnConf.textContent='OK'; btnConf.disabled=false;
}

// ── Salvar configurações ──
async function salvar(){
  const btn = document.getElementById('btn-salvar');
  btn.disabled=true; btn.textContent='Salvando...';

  const dados = {
    nome:          document.getElementById('cfg-nome').value.trim(),
    especialidade: document.getElementById('cfg-esp').value.trim(),
    registro_profissional: document.getElementById('cfg-registro').value.trim(),
    cnpj_cpf: document.getElementById('cfg-cnpj-cpf').value.trim(),
    logo_url:      document.getElementById('cfg-logo').value.trim(),
    cor_principal: corAtual,
    telefone:      document.getElementById('cfg-tel').value.trim(),
    whatsapp:      document.getElementById('cfg-wpp').value.trim(),
    email:         document.getElementById('cfg-email').value.trim(),
    instagram:     document.getElementById('cfg-insta').value.trim(),
    cep:           document.getElementById('cfg-cep').value.trim(),
    rua:           document.getElementById('cfg-rua').value.trim(),
    numero:        document.getElementById('cfg-num').value.trim(),
    complemento:   document.getElementById('cfg-comp').value.trim(),
    bairro:        document.getElementById('cfg-bairro').value.trim(),
    cidade:        document.getElementById('cfg-cidade').value.trim(),
    uf:            document.getElementById('cfg-uf').value.trim().toUpperCase(),
    endereco:      montarEndereco(),
    updated_at:    new Date().toISOString()
  };

  if(!dados.nome){ toast('O nome da clínica é obrigatório.','err'); btn.disabled=false; btn.textContent='💾 Salvar todas as configurações'; return; }
  const tx = taxasCartaoLer();
  if(tx.erro){ toast(tx.erro,'err'); btn.disabled=false; btn.textContent='💾 Salvar todas as configurações'; return; }
  dados.taxas_cartao = tx.valor;
  dados.pix_chave   = document.getElementById('cfg-pix-chave').value.trim() || null;
  dados.pix_titular = document.getElementById('cfg-pix-titular').value.trim() || null;

  let error;
  if(configId){
    const r = await sb.from('config_clinica').update(dados).eq('id', configId);
    error = r.error;
  } else {
    const r = await sb.from('config_clinica').insert([dados]).select();
    error = r.error;
    if(!error && r.data) configId = r.data[0].id;
  }

  btn.disabled=false; btn.textContent='💾 Salvar todas as configurações';

  if(error){ toast('Erro ao salvar: '+error.message,'err'); return; }
  wzSalvar();
  toast('Configurações salvas!');
  atualizarPreview();
}

// ── Toast ──
let toastT;
function toast(msg, tipo='ok'){
  const el=document.getElementById('toast');
  el.textContent=(tipo==='err'?'⚠️ ':'✅ ')+msg;
  el.className='toast show '+(tipo==='err'?'err':'ok');
  clearTimeout(toastT);
  toastT=setTimeout(()=>el.classList.remove('show'),3000);
}

// ── Máscaras ──
function mascaraTel(el){
  let v = el.value.replace(/\D/g,'').slice(0,11);
  if(v.length > 10)
    v = v.replace(/^(\d{2})(\d{5})(\d{4})$/,'($1) $2-$3');
  else if(v.length > 6)
    v = v.replace(/^(\d{2})(\d{4})(\d*)$/,'($1) $2-$3');
  else if(v.length > 2)
    v = v.replace(/^(\d{2})(\d*)$/,'($1) $2');
  else if(v.length > 0)
    v = '(' + v;
  el.value = v;
}
function mascaraWpp(el){
  let v = el.value.replace(/\D/g,'').slice(0,13);
  if(v.length > 12)
    v = v.replace(/^(\d{2})(\d{2})(\d{5})(\d{4})$/,'+$1 ($2) $3-$4');
  else if(v.length > 7)
    v = v.replace(/^(\d{2})(\d{2})(\d*)$/,'+$1 ($2) $3');
  else if(v.length > 4)
    v = v.replace(/^(\d{2})(\d*)$/,'+$1 ($2');
  else if(v.length > 0)
    v = '+' + v;
  el.value = v;
}
function mascaraCep(el){
  let v = el.value.replace(/\D/g,'').slice(0,8);
  if(v.length > 5) v = v.replace(/^(\d{5})(\d*)$/,'$1-$2');
  el.value = v;
}

// ── Busca CEP (ViaCEP) ──
async function buscarCep(val){
  const cep = val.replace(/\D/g,'');
  if(cep.length !== 8) return;
  document.getElementById('cep-spin').style.display='block';
  try {
    const r = await fetch(`https://viacep.com.br/ws/${cep}/json/`);
    const d = await r.json();
    if(d.erro){ toast('CEP não encontrado.','err'); return; }
    document.getElementById('cfg-rua').value    = d.logradouro || '';
    document.getElementById('cfg-bairro').value = d.bairro     || '';
    document.getElementById('cfg-cidade').value = d.localidade || '';
    document.getElementById('cfg-uf').value     = d.uf         || '';
    document.getElementById('cfg-num').focus();
    toast('Endereço preenchido!');
  } catch(e){ toast('Erro ao buscar CEP.','err'); }
  finally { document.getElementById('cep-spin').style.display='none'; }
}

// ── Montar endereço completo (para campo legado) ──
function montarEndereco(){
  const r = document.getElementById('cfg-rua').value.trim();
  const n = document.getElementById('cfg-num').value.trim();
  const c = document.getElementById('cfg-comp').value.trim();
  const b = document.getElementById('cfg-bairro').value.trim();
  const ci= document.getElementById('cfg-cidade').value.trim();
  const uf= document.getElementById('cfg-uf').value.trim().toUpperCase();
  const cep= document.getElementById('cfg-cep').value.trim();
  let end = '';
  if(r) end += r;
  if(n) end += ', ' + n;
  if(c) end += ' — ' + c;
  if(b) end += ' — ' + b;
  if(ci||uf) end += ' — ' + [ci,uf].filter(Boolean).join('/');
  if(cep) end += ' — CEP ' + cep;
  return end;
}

init();
