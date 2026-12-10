// Script principal de paciente.html. Estava inline no HTML; movido para arquivo para o navegador guardar em cache.
// Roda no mesmo ponto e na mesma ordem de antes (script clássico, sem defer). Depois de editar, rode: node tests/atualizar-versao-js.js
const {createClient}=supabase;
const _noOp={getItem:()=>null,setItem:()=>{},removeItem:()=>{}};
const _dbClient=createClient(SB_URL,SB_KEY,{
  auth:{storage:_noOp,persistSession:false,autoRefreshToken:false,detectSessionInUrl:false},
  global:{fetch:(url,opts={})=>{
    const _a=JSON.parse(localStorage.getItem('clinica_auth')||'{}');
    const _t=_a.access_token||SB_KEY;
    // new Headers() preserva Headers objects e plain objects — evita perder Content-Type
    const _h=new Headers(opts.headers||{});
    _h.set('Authorization',`Bearer ${_t}`);
    _h.set('apikey',SB_KEY);
    return fetch(url,{...opts,headers:_h}).then(res=>{
      if(res.status===401){
        localStorage.removeItem('clinica_auth');
        sessionStorage.removeItem('clinica_auth');
        if(typeof toast==='function') toast('Sessão expirada. Redirecionando para login...','vermelho');
        setTimeout(()=>window.location.replace('login.html'),1500);
      }
      return res;
    });
  }}
});
const _ACAO_ERR={insert:'salvar',update:'atualizar',delete:'excluir',upsert:'salvar'};
const db={
  from:function(tabela){
    const qb=_dbClient.from(tabela);
    ['insert','update','delete','upsert'].forEach(function(metodo){
      const orig=qb[metodo];
      if(typeof orig!=='function')return;
      qb[metodo]=function(...args){
        const res=orig.apply(qb,args);
        const origThen=res.then.bind(res);
        res.then=function(onOk,onErr){
          return origThen(function(r){
            if(r&&r.error){
              console.error('['+tabela+'.'+metodo+']',r.error);
              if(typeof toast==='function')toast('Erro ao '+_ACAO_ERR[metodo]+' ('+tabela+'): '+(r.error.message||'falha desconhecida'),'vermelho');
            }
            return onOk?onOk(r):r;
          },onErr);
        };
        return res;
      };
    });
    return qb;
  },
  rpc:function(fn,args){
    const res=_dbClient.rpc(fn,args);
    const origThen=res.then.bind(res);
    res.then=function(onOk,onErr){
      return origThen(function(r){
        if(r&&r.error){
          console.error('[rpc.'+fn+']',r.error);
          if(typeof toast==='function')toast('Erro ao chamar '+fn+': '+(r.error.message||'falha desconhecida'),'vermelho');
        }
        return onOk?onOk(r):r;
      },onErr);
    };
    return res;
  },
  storage:_dbClient.storage
};

if(window.CLINICA_CONFIG_PRONTO) window.CLINICA_CONFIG_PRONTO.then(()=>{
  if(CLINICA_CONFIG.nome) document.title='Ficha do Paciente — '+CLINICA_CONFIG.nome;
});

let pac=null;
let todasFotos=[];
let fotoFiltroAtivo='todas';
let comparacaoSlot=null; // 'antes' ou 'depois'
let lembrEditandoId=null;
// Data LOCAL (não UTC): toISOString() dá o dia seguinte a partir das 21h no Brasil
let HOJE=(()=>{const d=new Date();return new Date(d.getTime()-d.getTimezoneOffset()*60000).toISOString().split('T')[0];})();

// ─── UTILS ───
function toast(m,t=''){const el=document.getElementById('toast');el.textContent=m;el.className='toast show '+t;setTimeout(()=>el.className='toast',3000);}
function fDt(s){if(!s)return'—';const[y,m,d]=s.split('-');return`${d}/${m}/${y}`;}
function fmtBRL(v){return v?'R$ '+parseFloat(v).toLocaleString('pt-BR',{minimumFractionDigits:2}):'—';}
function ini(n){return n.split(' ').filter(Boolean).slice(0,2).map(p=>p[0].toUpperCase()).join('');}
// Escapa caracteres HTML perigosos antes de inserir dados do paciente via innerHTML (previne XSS armazenado)

// ── Autocomplete Responsável (edição) ──
function sugRespEdit(){
  const val=document.getElementById('e-resp').value.trim();
  const box=document.getElementById('e-resp-sug');
  document.getElementById('e-resp-id').value='';
  if(val.length<2){box.innerHTML='';return;}
  const vl=val.toLowerCase();
  const r=(window._pacs||[]).filter(p=>p.nome.toLowerCase().includes(vl)||(p.apelido&&p.apelido.toLowerCase().includes(vl))).slice(0,6);
  if(!r.length){box.innerHTML='';return;}
  box.innerHTML=`<div class="sug">${r.map(p=>`<div class="sug-item" onclick="selRespEdit('${p.id}')"><strong>${escapeHtml(p.nome)}</strong>${p.apelido?` (${escapeHtml(p.apelido)})`:''}<br><span style="font-size:12px;color:var(--ct)">${p.telefone||''}</span></div>`).join('')}</div>`;
}
function selRespEdit(id){
  const p=(window._pacs||[]).find(x=>x.id===id);
  if(!p)return;
  document.getElementById('e-resp').value=p.nome+(p.apelido?` (${escapeHtml(p.apelido)})`:'');
  document.getElementById('e-resp-id').value=p.id;
  document.getElementById('e-resp-sug').innerHTML='';
}

function escapeHtml(s){if(s===null||s===undefined)return'';return String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
function chamada(p){return p.apelido||p.nome.split(' ')[0];}
function dias(dr){if(!dr)return null;const h=new Date();h.setHours(0,0,0,0);const r=new Date(dr+'T12:00:00');return Math.ceil((r-h)/86400000);}
function anivHoje(dn){if(!dn)return false;const[,m,d]=dn.split('-');return m===String(new Date().getMonth()+1).padStart(2,'0')&&d===String(new Date().getDate()).padStart(2,'0');}
function idade(dn){if(!dn)return null;const hoje=new Date();const nasc=new Date(dn+'T12:00:00');let a=hoje.getFullYear()-nasc.getFullYear();const m=hoje.getMonth()-nasc.getMonth();if(m<0||(m===0&&hoje.getDate()<nasc.getDate()))a--;return a;}

// ─── DARK MODE ───

// ── Timer de inatividade ──
(function(){
  const TOTAL_MS=60*60*1000,AVISO_MS=2*60*1000,AMARELO_MS=5*60*1000,VERMELHO_MS=2*60*1000;
  let _restante=TOTAL_MS,_avisado=false;
  const elTimer=document.getElementById('inatividade-timer');
  const elIcon=document.getElementById('inatividade-icon');
  const elTempo=document.getElementById('inatividade-tempo');
  function _reset(){_restante=TOTAL_MS;_avisado=false;}
  function _fmt(ms){const t=Math.max(0,Math.ceil(ms/1000));return String(Math.floor(t/60)).padStart(2,'0')+':'+String(t%60).padStart(2,'0');}
  function _render(){
    const t=_restante;
    if(elTempo)elTempo.textContent=_fmt(t);
    if(elTimer&&elIcon){
      if(t>AMARELO_MS){elIcon.textContent='🟢';elTimer.style.background='rgba(255,255,255,.15)';elTimer.style.borderColor='rgba(255,255,255,.25)';}
      else if(t>VERMELHO_MS){elIcon.textContent='🟡';elTimer.style.background='rgba(239,159,39,.35)';elTimer.style.borderColor='rgba(239,159,39,.6)';}
      else{elIcon.textContent='🔴';elTimer.style.background='rgba(226,75,74,.4)';elTimer.style.borderColor='rgba(226,75,74,.7)';}
    }
    if(t<=AVISO_MS&&!_avisado){_avisado=true;if(typeof toast==='function')toast('⚠️ Inatividade: logout automático em 2 minutos!','vermelho');}
    if(t<=0){localStorage.removeItem('clinica_auth');sessionStorage.removeItem('clinica_auth');window.location.replace('login.html');}
  }
  setInterval(()=>{_restante-=1000;_render();},1000);
  ['mousemove','mousedown','keydown','touchstart','touchmove','scroll','click','wheel']
    .forEach(ev=>document.addEventListener(ev,_reset,{passive:true}));
  _render();
})();
function toggleDark(){
  const html=document.documentElement;
  const isDark=html.getAttribute('data-theme')==='dark';
  html.setAttribute('data-theme',isDark?'light':'dark');
  document.getElementById('btn-dark-icon').textContent=isDark?'🌙':'☀️';
  localStorage.setItem('theme',isDark?'light':'dark');
}
const savedTheme=localStorage.getItem('theme');
if(savedTheme){document.documentElement.setAttribute('data-theme',savedTheme);document.getElementById('btn-dark-icon').textContent=savedTheme==='dark'?'☀️':'🌙';}

// ─── ABAS ───
function aba(id,btn){
  document.querySelectorAll('.panel').forEach(p=>p.classList.remove('active'));
  document.querySelectorAll('.tb').forEach(b=>b.classList.remove('active'));
  document.getElementById('p-'+id).classList.add('active');
  btn.classList.add('active');
  if(id==='historico') renderHistorico();
  if(id==='fotos') renderFotos();
  if(id==='documentos'){ renderDocumentos(); carregarFichasAntigas(); }
  if(id==='lembretes') renderLembretes();
  if(id==='financeiro') renderFinanceiro();
}

// ─── CARREGAR PACIENTE ───
async function iniciar(){
  const params=new URLSearchParams(window.location.search);
  const id=params.get('id');
  if(!id){document.getElementById('loading-main').innerHTML='<div class="empty"><div class="empty-icon">❌</div><p>ID do paciente não informado.</p><a href="index.html" class="btn" style="margin-top:1rem">← Voltar</a></div>';return;}

  const{data,error}=await db.from('pacientes').select('*').eq('id',id).single();
  if(error||!data){document.getElementById('loading-main').innerHTML='<div class="empty"><div class="empty-icon">❌</div><p>Paciente não encontrado.</p><a href="index.html" class="btn" style="margin-top:1rem">← Voltar</a></div>';return;}

  pac=data;
  // Atualizar link documentos
  document.getElementById('hdr-docs-link').href=`documentos.html?pac=${pac.id}`;
  document.getElementById('btn-novo-doc').href=`documentos.html?pac=${pac.id}`;

  renderHero();
  renderResumo();
  carregarStatusAnamnese();
  carregarHistoricoPaciente();
  carregarAlertaAlergia();
  carregarPacotes();

  document.getElementById('loading-main').style.display='none';
  document.getElementById('conteudo').style.display='block';
}

// ── Exportação completa de dados (portabilidade LGPD) ──
async function exportarDadosPaciente(){
  if(!confirm(`Exportar todos os dados de ${pac.nome} em formato JSON (portabilidade LGPD)?`)) return;
  // Busca documentos e financeiro do paciente
  const [{data:docs},{data:lancs}] = await Promise.all([
    db.from('documentos').select('tipo,dados,data_assinatura,criado_em').eq('paciente_id',pac.id).order('criado_em',{ascending:false}),
    db.from('financeiro').select('descricao,valor,tipo,status,data_vencimento,data_pagamento,criado_em').eq('paciente_id',pac.id).order('criado_em',{ascending:false})
  ]);
  const exportData = {
    exportado_em: new Date().toISOString(),
    base_legal_lgpd: 'Portabilidade de dados — Art. 18, V, Lei nº 13.709/2018',
    paciente: {
      nome: pac.nome,
      apelido: pac.apelido||null,
      telefone: pac.telefone,
      cpf: pac.cpf||null,
      rg: pac.rg||null,
      data_nascimento: pac.data_nascimento||null,
      sexo: pac.sexo||null,
      email: pac.email||null,
      endereco: [pac.rua,pac.numero,pac.bairro,pac.cidade,pac.cep].filter(Boolean).join(', ')||pac.endereco||null,
      como_conheceu: pac.como_conheceu||null,
      indicacao: pac.indicacao||null,
      observacoes: pac.observacoes||null,
      instagram: pac.instagram||null,
      facebook: pac.facebook||null,
      data_cadastro: pac.data_atendimento||pac.criado_em||null,
    },
    atendimentos: (pac.atendimentos||[]).map(a=>({
      data: a.data,
      procedimentos: (a.trats||[]).map(t=>t.nome),
      valor: a.valor||null,
      verificacao_agendada: a.verificacaoData||null,
    })),
    documentos: (docs||[]).map(d=>({tipo:d.tipo,data:d.data_assinatura||d.criado_em?.split('T')[0]})),
    financeiro: lancs||[],
  };
  const blob = new Blob([JSON.stringify(exportData,null,2)],{type:'application/json'});
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `dados_${pac.nome.replace(/\s+/g,'_')}_${new Date().toISOString().split('T')[0]}.json`;
  a.click();
  URL.revokeObjectURL(url);
  toast('Dados exportados ✓','verde');
  await registrarHistorico('Exportação de dados (LGPD)', 'Todos os dados do paciente foram exportados');
}

// ── Alerta fixo de alergia (lê a Anamnese mais recente) ──
async function carregarAlertaAlergia(){
  const{data}=await db.from('documentos').select('dados').eq('paciente_id',pac.id).eq('tipo','anamnese').order('criado_em',{ascending:false}).limit(1);
  if(!data||!data.length) return;
  const r=data[0].dados?.respostas||{};
  const ROTULOS={'alergia':'Alergia','alergia-ovo':'Alergia a ovo','alergia-abelha':'Alergia a picada de abelha'};
  const achados=[];
  Object.keys(ROTULOS).forEach(id=>{
    const resp=r[id];
    if(resp&&resp.v==='sim') achados.push(ROTULOS[id]+(resp.qual?': '+escapeHtml(resp.qual):''));
  });
  if(!achados.length) return;
  const el=document.getElementById('alerta-alergia');
  el.innerHTML=`<div style="display:flex;align-items:flex-start;gap:10px"><span style="font-size:22px">⚠️</span><div><div style="font-weight:700;color:#8a1d1d;margin-bottom:2px">Alerta de alergia registrado na Anamnese</div><div style="font-size:13px;color:#8a1d1d">${achados.join(' · ')}</div></div></div>`;
  el.style.display='block';
}

// ─── HERO ───
function renderHero(){
  const p=pac;
  document.title=`${escapeHtml(p.nome)} — Ficha`;
  const avatarEl=document.getElementById('hero-avatar');
  if(p.foto_url){
    avatarEl.innerHTML='';
    const img=document.createElement('img');
    img.src=p.foto_url;
    img.alt=p.nome||'';
    img.onerror=function(){
      avatarEl.textContent=ini(p.nome);
      avatarEl.style.fontSize='26px';
    };
    avatarEl.appendChild(img);
    avatarEl.style.background='transparent';
  } else {
    avatarEl.textContent=ini(p.nome);
    avatarEl.style.background='';
  }
  avatarEl.onclick=()=>abrirFotoPerfil();
  document.getElementById('hero-nome').textContent=p.nome;
  document.getElementById('hero-apelido').textContent=p.apelido?`Como chamar: ${escapeHtml(p.apelido)}`:'';

  const meta=[];
  if(p.telefone) meta.push(`📱 ${escapeHtml(p.telefone)}`);
  if(p.data_nascimento){const i=idade(p.data_nascimento);meta.push(`🎂 ${fDt(p.data_nascimento)}${i!==null?' ('+i+' anos)':''}`);}
  if(p.sexo) meta.push(`👤 ${escapeHtml(p.sexo)}`);
  if(anivHoje(p.data_nascimento)) meta.push(`🎉 Aniversário hoje!`);
  document.getElementById('hero-meta').innerHTML=meta.map(m=>`<span class="hero-badge">${m}</span>`).join('');

  const tel=numeroWhatsApp(p.telefone);
  const actions=[];
  actions.push(`<a href="https://wa.me/${tel}" target="_blank" class="btn-hero" aria-label="Enviar WhatsApp">💬 WhatsApp</a>`);
  if(p.link_drive) actions.push(`<a href="${escapeHtml(p.link_drive)}" target="_blank" class="btn-hero" aria-label="Abrir pasta no Drive">📁 Drive</a>`);
  if(p.instagram) actions.push(`<a href="https://instagram.com/${encodeURIComponent(p.instagram.replace('@','').trim())}" target="_blank" class="btn-hero" style="background:#E1306C">📷 Instagram</a>`);
  if(p.facebook){const _fb=(p.facebook||'').trim();const _fbUrl=_fb.startsWith('http')&&!_fb.includes('javascript')?escapeHtml(_fb):'https://facebook.com/'+encodeURIComponent(_fb);actions.push(`<a href="${_fbUrl}" target="_blank" class="btn-hero" style="background:#1877F2">👥 Facebook</a>`);}
  actions.push(`<button class="btn-hero" aria-label="Copiar" style="background:#7c3aed" onclick="gerarLinkAnamnese()">📋 Anamnese</button>`);
  actions.push(`<button class="btn-hero" style="background:#6b7280" onclick="exportarDadosPaciente()" aria-label="Exportar dados do paciente (LGPD)">📤 Exportar dados</button>`);
  actions.push(`<a href="documentos.html?pac=${p.id}" class="btn-hero" aria-label="Documentos">📄 Documentos</a>`);
  document.getElementById('hero-actions').innerHTML=actions.join('');
}

// ─── PACOTES DE SESSÕES ───
// A sessão sai do pacote sozinha: quando a consulta ligada ao pacote vira "realizado" (trigger no banco).
let pacotes=[];
async function carregarPacotes(){
  const{data,error}=await db.from('pacotes_sessoes').select('*').eq('paciente_id',pac.id).order('criado_em',{ascending:false});
  pacotes=error?[]:(data||[]);
  renderPacotes();
}
function renderPacotes(){
  const el=document.getElementById('res-pacotes'); if(!el) return;
  const ativos=pacotes.filter(p=>p.status==='ativo'), outros=pacotes.filter(p=>p.status!=='ativo');
  const linha=p=>{
    const feitas=p.sessoes_realizadas, total=p.total_sessoes, pct=Math.min(100,Math.round(100*feitas/total));
    const restam=Math.max(0,total-feitas);
    const vencido=p.validade&&p.validade<HOJE&&p.status==='ativo';
    const cor=p.status==='concluido'?'var(--verde)':p.status==='cancelado'?'#9ca3af':vencido?'var(--vermelho)':'var(--verde)';
    return `<div style="border:1px solid var(--borda);border-radius:10px;padding:10px 12px;margin-bottom:8px">
      <div style="display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap;align-items:flex-start">
        <div><div style="font-weight:600;font-size:14px">${escapeHtml(p.procedimento)}</div>
          <div style="font-size:12px;color:var(--ct)">${p.valor_total?fmtBRL(p.valor_total)+' · ':''}${p.validade?'válido até '+fDt(p.validade)+' · ':''}criado em ${fDt((p.criado_em||'').slice(0,10))}${p.obs?' · '+escapeHtml(p.obs):''}</div></div>
        <div style="font-size:13px;font-weight:700;color:${cor}">${feitas} de ${total} sessões${feitas>total?' (excedeu)':''}</div>
      </div>
      <div style="height:8px;background:var(--bg);border-radius:99px;margin:8px 0 4px;overflow:hidden"><div style="height:100%;width:${pct}%;background:${cor}"></div></div>
      <div style="display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap;align-items:center">
        <span style="font-size:12px;color:var(--ct)">${p.status==='concluido'?'✅ Concluído':p.status==='cancelado'?'🚫 Cancelado':vencido?'⚠️ Validade vencida — restam '+restam:'Restam '+restam+(restam===1?' sessão':' sessões')}</span>
        ${p.status==='ativo'?`<span style="display:flex;gap:6px"><button class="btn sm" onclick="mudarStatusPacote('${p.id}','concluido')">✔ Concluir</button><button class="btn sm" onclick="mudarStatusPacote('${p.id}','cancelado')">🚫 Cancelar</button></span>`
          :`<button class="btn sm" onclick="mudarStatusPacote('${p.id}','ativo')">↩ Reativar</button>`}
      </div></div>`;
  };
  el.innerHTML=!pacotes.length?'<div style="font-size:13px;color:var(--ct)">Nenhum pacote. Use "Novo pacote" quando a paciente comprar várias sessões de um procedimento — o sistema conta as sessões sozinho quando você marcar as consultas como realizadas.</div>'
    :(ativos.map(linha).join('')||'<div style="font-size:13px;color:var(--ct);margin-bottom:8px">Nenhum pacote ativo.</div>')
     +(outros.length?`<details style="margin-top:6px"><summary style="font-size:12px;color:var(--ct);cursor:pointer">Histórico (${outros.length})</summary><div style="margin-top:8px">${outros.map(linha).join('')}</div></details>`:'');
}
function abrirNovoPacote(){
  const nomes=[...new Set([...(pac.tratamentos_adicionais||[]).map(t=>t.nome),pac.tratamento].filter(Boolean))];
  document.getElementById('pk-proc-lista').innerHTML=nomes.map(n=>`<option value="${escapeHtml(n)}">`).join('');
  ['pk-proc','pk-valor','pk-validade','pk-obs'].forEach(id=>document.getElementById(id).value='');
  document.getElementById('pk-total').value='6';
  document.getElementById('pk-financeiro').checked=false;
  document.getElementById('pacote-form').style.display='block';
  document.getElementById('pk-proc').focus();
}
async function salvarPacote(){
  const proc=document.getElementById('pk-proc').value.trim();
  const total=parseInt(document.getElementById('pk-total').value,10);
  const valor=parseFloat(document.getElementById('pk-valor').value)||null;
  const validade=document.getElementById('pk-validade').value||null;
  if(!proc){toast('Informe o procedimento do pacote','vermelho');return;}
  if(!total||total<1||total>100){toast('Número de sessões deve ser de 1 a 100','vermelho');return;}
  const{error}=await db.from('pacotes_sessoes').insert({paciente_id:pac.id,procedimento:proc,total_sessoes:total,valor_total:valor,validade,obs:document.getElementById('pk-obs').value.trim()||null});
  if(error) return; // o wrapper db já mostrou o erro
  if(document.getElementById('pk-financeiro').checked&&valor>0){
    const{error:eFin}=await db.from('financeiro').insert({tipo:'receita',data:HOJE,descricao:`Pacote ${proc} (${total} sessões) — ${pac.nome}`,categoria:(typeof CATEGORIA_PADRAO==='function'?CATEGORIA_PADRAO():'Odontologia'),valor,status:'pendente',paciente_id:pac.id});
    if(!eFin) toast('Pacote criado e valor lançado como a receber ✓','verde'); else toast('Pacote criado, mas o lançamento no financeiro falhou — lance manualmente','amarelo');
  } else toast('Pacote criado ✓','verde');
  document.getElementById('pacote-form').style.display='none';
  carregarPacotes();
}
async function mudarStatusPacote(id,status){
  const txt={concluido:'Marcar este pacote como concluído?',cancelado:'Cancelar este pacote? As sessões já feitas continuam registradas.',ativo:'Reativar este pacote?'}[status];
  if(!confirm(txt)) return;
  const{error}=await db.from('pacotes_sessoes').update({status}).eq('id',id);
  if(error) return;
  carregarPacotes();
}

// ─── RESUMO ───
function renderResumo(){
  const p=pac;
  const trats=p.tratamentos_adicionais||[];
  const total=trats.length;
  const procs=[...new Set(trats.map(t=>t.nome))].length;
  const retPend=trats.filter(t=>{const d=dias(t.dataRetorno);return d!==null&&d<=30;}).length;

  document.getElementById('res-stats').innerHTML=`
    <div class="rc"><div class="ri" style="background:var(--verde-c)">🩺</div><div><div class="rn">${total}</div><div class="rl">Atendimentos</div></div></div>
    <div class="rc"><div class="ri" style="background:var(--azul-c)">💉</div><div><div class="rn">${procs}</div><div class="rl">Procedimentos</div></div></div>
    <div class="rc"><div class="ri" style="background:var(--amarelo-c)">🔔</div><div><div class="rn">${retPend}</div><div class="rl">Retornos (30d)</div></div></div>
  `;

  // Retornos pendentes
  const rets=trats.filter(t=>{const d=dias(t.dataRetorno);return d!==null&&d<=30;}).sort((a,b)=>dias(a.dataRetorno)-dias(b.dataRetorno));
  if(rets.length>0){
    document.getElementById('res-retornos-card').style.display='block';
    document.getElementById('res-retornos').innerHTML=rets.map(t=>{
      const d=dias(t.dataRetorno);
      const cls=d<0?'ret-urg':d<=7?'ret-ate':'ret-ok';
      const txt=d<0?`${Math.abs(d)}d atrasado`:d===0?'Hoje!':` em ${d}d`;
      return `<div class="retorno-alert ${cls}">
        <div><div style="font-weight:600;font-size:14px">${escapeHtml(t.nome)}</div><div style="font-size:12px;color:var(--ct)">Retorno: ${fDt(t.dataRetorno)}</div></div>
        <span style="font-size:12px;font-weight:600;padding:3px 10px;border-radius:20px;background:rgba(0,0,0,.07)">${txt}</span>
      </div>`;
    }).join('');
  }

  // Dados pessoais
  const endereco=[p.rua,p.numero,p.bairro,p.cidade].filter(Boolean).join(', ')||p.endereco||'—';
  document.getElementById('res-dados').innerHTML=`
    <div class="dado-item"><div class="dado-label">Telefone</div><div class="dado-val">${p.telefone||'—'}</div></div>
    ${p.responsavel?`<div class="dado-item"><div class="dado-label">👤 Responsável</div><div class="dado-val">${p.responsavel_id?`<a href="paciente.html?id=${p.responsavel_id}" style="color:var(--verde);font-weight:600;text-decoration:none">${escapeHtml(p.responsavel)} →</a>`:`${escapeHtml(p.responsavel)}`}</div></div>`:''}
    <div class="dado-item"><div class="dado-label">CPF</div><div class="dado-val">${escapeHtml(p.cpf)||'—'}</div></div>
    <div class="dado-item"><div class="dado-label">RG</div><div class="dado-val">${escapeHtml(p.rg)||'—'}</div></div>
    <div class="dado-item"><div class="dado-label">Sexo</div><div class="dado-val">${p.sexo||'—'}</div></div>
    <div class="dado-item"><div class="dado-label">Data de nascimento</div><div class="dado-val">${fDt(p.data_nascimento)}${idade(p.data_nascimento)?' ('+idade(p.data_nascimento)+' anos)':''}</div></div>
    <div class="dado-item"><div class="dado-label">Indicação</div><div class="dado-val">${escapeHtml(p.indicacao)||'—'}</div></div>
    <div class="dado-item full"><div class="dado-label">Endereço</div><div class="dado-val">${escapeHtml(endereco)}</div></div>
    ${p.link_drive?`<div class="dado-item full"><div class="dado-label">Google Drive</div><div class="dado-val"><a href="${escapeHtml(p.link_drive)}" target="_blank" style="color:var(--verde)">Abrir pasta</a></div></div>`:''}
    ${p.instagram?`<div class="dado-item"><div class="dado-label">📷 Instagram</div><div class="dado-val"><a href="https://instagram.com/${encodeURIComponent(p.instagram.replace('@','').trim())}" target="_blank" style="color:#E1306C;font-weight:500">${escapeHtml(p.instagram)}</a></div></div>`:''}
    ${p.facebook?`<div class="dado-item"><div class="dado-label">👥 Facebook</div><div class="dado-val"><a href="${((p.facebook||'').trim().startsWith('http')&&!(p.facebook||'').includes('javascript'))?escapeHtml((p.facebook||'').trim()):'https://facebook.com/'+encodeURIComponent((p.facebook||'').trim())}" target="_blank" style="color:#1877F2;font-weight:500">${escapeHtml(p.facebook)}</a></div></div>`:''}
    ${p.como_conheceu?`<div class="dado-item"><div class="dado-label">Como conheceu</div><div class="dado-val">${escapeHtml(p.como_conheceu)}</div></div>`:''}
    <div class="dado-item"><div class="dado-label">Cadastro</div><div class="dado-val">${fDt(p.data_atendimento||p.criado_em?.split('T')[0])}</div></div>
  `;

  // Último atendimento
  const ats=p.atendimentos||[];
  if(ats.length>0){
    const ult=ats.sort((a,b)=>b.data.localeCompare(a.data))[0];
    document.getElementById('res-ult-card').style.display='block';
    const tlist=(ult.trats||[]).map(t=>t.nome).join(', ')||'—';
    document.getElementById('res-ult').innerHTML=`
      <div style="font-size:13px;color:var(--ct);margin-bottom:4px">${fDt(ult.data)}</div>
      <div style="font-weight:500;font-size:14px">${tlist}</div>
      ${ult.valor?`<div style="font-size:13px;color:var(--ct);margin-top:4px">Valor: ${fmtBRL(ult.valor)}</div>`:''}
    `;
  }

  // Observações
  if(p.observacoes){
    document.getElementById('res-obs-card').style.display='block';
    document.getElementById('res-obs').textContent=p.observacoes;
  }
}

// ── Badge status de anamnese ──
async function carregarStatusAnamnese(){
  const el=document.getElementById('res-anamnese-badge');
  if(!el||!pac?.id) return;
  const{data}=await db.from('anamnese_links').select('status,criado_em,preenchido_em').eq('paciente_id',pac.id).order('criado_em',{ascending:false}).limit(1);
  const link=data?.[0];
  if(!link){
    // Sem anamnese — mostrar hint sutil
    el.innerHTML=`
      <div style="background:var(--bg);border:1.5px dashed var(--borda);border-radius:10px;padding:10px 14px;display:flex;align-items:center;justify-content:space-between;gap:8px">
        <div style="display:flex;align-items:center;gap:8px">
          <span style="font-size:18px">📋</span>
          <div>
            <div style="font-size:12px;font-weight:600;color:var(--ct)">Anamnese não enviada</div>
            <div style="font-size:11px;color:var(--ct)">Gere um link para a paciente preencher antes da consulta</div>
          </div>
        </div>
        <button class="btn" aria-label="Copiar" style="font-size:11px;padding:5px 12px;white-space:nowrap;background:#7c3aed;color:white;border-color:#7c3aed" onclick="gerarLinkAnamnese()">📋 Gerar link</button>
      </div>`;
    return;
  }
  if(link.status==='preenchido'||link.status==='revisado'){
    const dt=link.preenchido_em?fDt(link.preenchido_em.split('T')[0]):'';
    el.innerHTML=`
      <div style="background:var(--verde-c);border:1.5px solid var(--verde);border-radius:10px;padding:10px 14px;display:flex;align-items:center;gap:10px">
        <span style="font-size:20px">✅</span>
        <div>
          <div style="font-size:12px;font-weight:700;color:var(--verde-e)">Anamnese preenchida pela paciente</div>
          <div style="font-size:11px;color:var(--verde-e)">${dt?'Preenchida em '+dt:''}${link.status==='revisado'?' · Revisada ✓':''}</div>
        </div>
      </div>`;
  } else {
    el.innerHTML=`
      <div style="background:var(--amarelo-c);border:1.5px solid var(--amarelo);border-radius:10px;padding:10px 14px;display:flex;align-items:center;justify-content:space-between;gap:8px">
        <div style="display:flex;align-items:center;gap:8px">
          <span style="font-size:20px">⏳</span>
          <div>
            <div style="font-size:12px;font-weight:700;color:#8a6000">Aguardando paciente preencher</div>
            <div style="font-size:11px;color:#8a6000">Link enviado — paciente ainda não preencheu</div>
          </div>
        </div>
        <button class="btn" style="font-size:11px;padding:5px 12px;white-space:nowrap" onclick="gerarLinkAnamnese()">🔁 Reenviar</button>
      </div>`;
  }
}


function renderVerificacao(verif, dv) {
  const cor = dv !== null && dv <= 3 ? 'var(--vermelho)' : 'var(--ct)';
  const info = dv !== null ? ' (' + Math.abs(dv) + 'd' + (dv < 0 ? ' atrás' : '') + ')' : '';
  return '<div class="tl-retorno" style="color:' + cor + '">🔬 Verificação: ' + fDt(verif) + info + '</div>';
}
// ─── HISTÓRICO ───
function renderHistorico(){
  const el=document.getElementById('hist-timeline');
  const trats=pac.tratamentos_adicionais||[];

  // Agrupar por data de atendimento
  const porData={};
  trats.forEach(t=>{
    const key=t.dataAtendimento||pac.data_atendimento||'—';
    if(!porData[key]) porData[key]=[];
    porData[key].push(t);
  });

  // Também incluir atendimentos extras
  const ats=pac.atendimentos||[];
  ats.forEach(a=>{
    if(!porData[a.data]) porData[a.data]=[];
    // marcar como "atendimento" se não tiver trats ainda
  });

  _porData = porData; // cache global para modal de detalhes
  const datas=Object.keys(porData).filter(d=>d!=='—').sort((a,b)=>b.localeCompare(a));
  if(datas.length===0&&(!ats.length)){
    el.innerHTML='<div class="empty"><div class="empty-icon">🩺</div><p>Nenhum atendimento registrado.</p></div>';
    return;
  }

  el.innerHTML=datas.map(data=>{
    const ts=porData[data]||[];
    const atend=ats.find(a=>a.data===data);
    const verif=atend?.verificacaoData;
    const dv=verif?dias(verif):null;
    const valor=atend?.valor||ts.reduce((s,t)=>s+(parseFloat(t.valor)||0),0)||null;
    return `<div class="tl-item">
      <div class="tl-dot"></div>
      <div class="tl-card">
        <div class="tl-header" onclick="abrirDetAtendKey('${data}')" style="cursor:pointer">
          <span class="tl-data">📅 ${fDt(data)}</span>
          <div style="display:flex;align-items:center;gap:6px">
            ${valor?`<span class="tl-badge" style="background:var(--verde-c);color:var(--verde-e)">${fmtBRL(valor)}</span>`:''}
            <span style="font-size:11px;color:var(--ct);padding:2px 8px;border-radius:20px;border:1px solid var(--borda)">Ver detalhes</span>
          </div>
        </div>
        <div class="tl-trats">
          ${ts.map(t=>`<span class="trat-chip">${escapeHtml(t.nome)}</span>`).join('')}
        </div>
        ${(()=>{
          const pgto=ts.find(t=>t.formaPagamento)?.formaPagamento||atend?.formaPagamento||'';
          const sts=ts.find(t=>t.statusPagamento)?.statusPagamento||atend?.statusPagamento||'';
          const obs=ts.find(t=>t.obsFinanceiro)?.obsFinanceiro||atend?.obsFinanceiro||'';
          let html='';
          if(pgto||sts){
            const stsLabel=sts==='recebido'?'✅ Pago':'⏳ A receber';
            const stsCor=sts==='recebido'?'var(--verde)':'var(--amarelo)';
            const pgtoLabel=pgto?pgto.replace('pix','Pix').replace('dinheiro','Dinheiro').replace('debito','Débito').replace('transferencia','Transferência').replace('credito-','Crédito '):'';
            html+=`<div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:4px">`;
            if(pgto) html+=`<span style="font-size:11px;padding:2px 8px;border-radius:20px;background:var(--azul-c);color:var(--azul);font-weight:500">💳 ${pgtoLabel}</span>`;
            if(sts) html+=`<span style="font-size:11px;padding:2px 8px;border-radius:20px;background:${sts==='recebido'?'var(--verde-c)':'var(--amarelo-c)'};color:${stsCor};font-weight:500">${stsLabel}</span>`;
            html+='</div>';
          }
          if(obs) html+=`<div style="font-size:12px;color:var(--ct);margin-top:3px;font-style:italic">💬 ${escapeHtml(obs)}</div>`;
          return html;
        })()}
        ${ts.filter(t=>t.dataRetorno).map(t=>`<div class="tl-retorno">🔔 Retorno ${escapeHtml(t.nome)}: ${fDt(t.dataRetorno)}</div>`).join('')}
        ${verif ? renderVerificacao(verif, dv) : ''}
      </div>
    </div>`;
  }).join('');
}

// ─── FOTOS ───
async function getFotosSignedUrls(paths){
  if(!paths.length) return {};
  const {data,error}=await db.storage.from('fotos-pacientes').createSignedUrls(paths,3600);
  if(error||!data) return {};
  const map={};
  data.forEach(d=>{ if(d.signedUrl) map[d.path]=d.signedUrl; });
  return map;
}
async function carregarFotos(){
  const {data}=await db.storage.from('fotos-pacientes').list(`${pac.id}/`,{sortBy:{column:'created_at',order:'desc'}});
  todasFotos=data||[];
}

async function renderFotos(){
  await carregarFotos();
  await aplicarFiltroFotos();

  // Mostrar filtros se tiver fotos
  if(todasFotos.length>0) document.getElementById('foto-filtros').style.display='flex';
}

async function aplicarFiltroFotos(){
  const el=document.getElementById('fotos-grid');
  const fotos=fotoFiltroAtivo==='todas'?todasFotos:todasFotos.filter(f=>{
    const meta=parseFotoMeta(f.name);
    return meta.cat===fotoFiltroAtivo;
  });

  if(fotos.length===0){
    el.innerHTML='<div class="empty" style="grid-column:1/-1"><div class="empty-icon">📷</div><p>Nenhuma foto ainda. Clique acima para adicionar.</p></div>';
    return;
  }

  const paths=fotos.map(f=>`${pac.id}/${f.name}`);
  const urlMap=await getFotosSignedUrls(paths);

  el.innerHTML=fotos.map(f=>{
    const url=urlMap[`${pac.id}/${f.name}`]||'';
    const meta=parseFotoMeta(f.name);
    const data=f.created_at?f.created_at.split('T')[0]:'';
    return `<div class="foto-item" onclick="openLightbox('${url}')">
      <img src="${url}" alt="${meta.desc||'foto'}" loading="lazy"/>
      <button class="foto-del" onclick="event.stopPropagation();deletarFoto('${f.name}')" title="Excluir">✕</button>
      <div class="foto-meta">
        ${meta.cat&&meta.cat!=='geral'?`<div class="foto-label">${meta.cat.charAt(0).toUpperCase()+meta.cat.slice(1)}</div>`:''}
        ${meta.desc?`<div class="foto-data">${meta.desc}</div>`:''}
        ${data?`<div class="foto-data">${fDt(data)}</div>`:''}
      </div>
    </div>`;
  }).join('');
}

function parseFotoMeta(filename){
  // formato: ts_cat_desc.ext  ou  ts_.ext
  const parts=filename.split('_');
  const cat=parts[1]||'geral';
  const descWithExt=(parts.slice(2).join('_')||'');
  const desc=descWithExt.replace(/\.[^.]+$/,'').replace(/-/g,' ');
  return{cat,desc};
}

function filtrarFotos(cat,btn){
  fotoFiltroAtivo=cat;
  document.querySelectorAll('[onclick^="filtrarFotos"]').forEach(b=>b.classList.remove('active'));
  btn.classList.add('active');
  aplicarFiltroFotos();
}

async function uploadFotos(files){
  if(!files||!files.length) return;
  const prog=document.getElementById('upload-progress');
  const fill=document.getElementById('progress-fill');
  const status=document.getElementById('upload-status');
  prog.style.display='block';

  // Modal para categoria
  const cat=await pedirCategoria();

  for(let i=0;i<files.length;i++){
    const f=files[i];
    if(f.size>5*1024*1024){toast(`${f.name} muito grande (máx 5 MB)`,'vermelho');continue;}

    status.textContent=`Enviando ${i+1} de ${files.length}...`;
    fill.style.width=Math.round(((i)/files.length)*100)+'%';

    const ts=Date.now();
    const ext=f.name.split('.').pop();
    const path=`${pac.id}/${ts}_${cat}_.${ext}`;
    const{error}=await db.storage.from('fotos-pacientes').upload(path,f,{cacheControl:'3600',upsert:false});
    if(error) toast(`Erro ao enviar ${f.name}`,'vermelho');
  }

  fill.style.width='100%';
  status.textContent='Pronto!';
  setTimeout(()=>{prog.style.display='none';fill.style.width='0%';},1200);
  toast('Fotos enviadas! ✅','verde');
  document.getElementById('upload-input').value='';
  await renderFotos();
}

function pedirCategoria(){
  return new Promise(resolve=>{
    const cats=['geral','antes','depois','evolucao'];
    const labels={geral:'Geral',antes:'Antes',depois:'Depois',evolucao:'Evolução'};

    const overlay=document.createElement('div');
    overlay.style.cssText='position:fixed;inset:0;background:rgba(0,0,0,.5);z-index:999;display:flex;align-items:center;justify-content:center;padding:1rem';

    const box=document.createElement('div');
    box.style.cssText='background:var(--card);border-radius:16px;padding:1.5rem;max-width:340px;width:100%;box-shadow:var(--sm)';

    const titulo=document.createElement('div');
    titulo.style.cssText='font-size:16px;font-weight:600;margin-bottom:1rem';
    titulo.textContent='📷 Categoria da foto';
    box.appendChild(titulo);

    const grid=document.createElement('div');
    grid.style.cssText='display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:1rem';

    let catSelecionada='geral';

    cats.forEach(c=>{
      const btn=document.createElement('button');
      btn.style.cssText='padding:12px;border-radius:8px;border:1.5px solid var(--borda);cursor:pointer;font-size:14px;background:var(--card);color:var(--txt);font-family:sans-serif';
      btn.textContent=labels[c];
      btn.onclick=()=>{
        catSelecionada=c;
        grid.querySelectorAll('button').forEach(b=>b.style.background='var(--card)');
        btn.style.background='var(--verde-c)';
      };
      grid.appendChild(btn);
    });
    box.appendChild(grid);

    const acoes=document.createElement('div');
    acoes.style.cssText='display:flex;gap:8px;justify-content:flex-end';

    const btnPular=document.createElement('button');
    btnPular.style.cssText='padding:8px 14px;border-radius:8px;border:1.5px solid var(--borda);cursor:pointer;background:var(--card);color:var(--txt);font-size:13px';
    btnPular.textContent='Pular';
    btnPular.onclick=()=>{document.body.removeChild(overlay);resolve('geral');};

    const btnOk=document.createElement('button');
    btnOk.style.cssText='padding:8px 14px;border-radius:8px;background:var(--verde);color:white;border:none;cursor:pointer;font-size:13px;font-weight:500';
    btnOk.textContent='Confirmar';
    btnOk.onclick=()=>{document.body.removeChild(overlay);resolve(catSelecionada);};

    acoes.appendChild(btnPular);
    acoes.appendChild(btnOk);
    box.appendChild(acoes);
    overlay.appendChild(box);
    document.body.appendChild(overlay);
  });
}

async function deletarFoto(filename){
  if(!confirm('Excluir esta foto?')) return;
  const{error}=await db.storage.from('fotos-pacientes').remove([`${pac.id}/${filename}`]);
  if(error){toast('Erro ao excluir','vermelho');return;}
  toast('Foto excluída','verde');
    await registrarHistorico('Foto excluída', 'Foto removida da galeria');
  await renderFotos();
}

function openLightbox(url){
  document.getElementById('lb-img').src=url;
  document.getElementById('lightbox').classList.add('open');
}

// ══════════════════ FICHAS ANTIGAS DIGITALIZADAS ══════════════════
// Comprime a imagem no navegador (canvas) antes de enviar: redimensiona
// para no máx. 1800px de largura e exporta como JPEG qualidade 80%.
// Isso reduz fotos de celular (3-8MB) para ~200-500KB, evitando pesar
// o Storage sem perder legibilidade do documento.
function comprimirImagem(file){
  return new Promise((resolve,reject)=>{
    const img=new Image();
    const reader=new FileReader();
    reader.onload=e=>{ img.src=e.target.result; };
    reader.onerror=reject;
    img.onload=()=>{
      const MAX_W=1800;
      let w=img.width, h=img.height;
      if(w>MAX_W){ h=Math.round(h*(MAX_W/w)); w=MAX_W; }
      const canvas=document.createElement('canvas');
      canvas.width=w; canvas.height=h;
      canvas.getContext('2d').drawImage(img,0,0,w,h);
      canvas.toBlob(blob=>{
        if(!blob){ reject(new Error('Falha ao comprimir')); return; }
        resolve(blob);
      },'image/jpeg',0.8);
    };
    img.onerror=reject;
    reader.readAsDataURL(file);
  });
}

async function uploadFichasAntigas(files){
  if(!files||!files.length) return;
  const prog=document.getElementById('ficha-progress');
  const fill=document.getElementById('ficha-progress-fill');
  const status=document.getElementById('ficha-progress-status');
  prog.style.display='block';

  for(let i=0;i<files.length;i++){
    const f=files[i];
    status.textContent=`Comprimindo e enviando ${i+1} de ${files.length}...`;
    fill.style.width=Math.round((i/files.length)*100)+'%';
    try{
      const blob=await comprimirImagem(f);
      const ts=Date.now();
      const path=`${pac.id}/fichas/${ts}.jpg`;
      const{error}=await db.storage.from('fotos-pacientes').upload(path,blob,{cacheControl:'3600',upsert:false,contentType:'image/jpeg'});
      if(error) toast(`Erro ao enviar página ${i+1}`,'vermelho');
    }catch(e){
      toast(`Erro ao processar página ${i+1}`,'vermelho');
    }
  }

  fill.style.width='100%';
  status.textContent='Pronto!';
  setTimeout(()=>{prog.style.display='none';fill.style.width='0%';status.textContent='';},1200);
  toast('Ficha digitalizada! ✅','verde');
  document.getElementById('ficha-input').value='';
  await registrarHistorico('Ficha antiga digitalizada', `${files.length} página(s) anexada(s)`);
  await carregarFichasAntigas();
}

async function carregarFichasAntigas(){
  const{data}=await db.storage.from('fotos-pacientes').list(`${pac.id}/fichas/`,{sortBy:{column:'created_at',order:'desc'}});
  await renderFichasAntigas(data||[]);
}

async function renderFichasAntigas(arquivos){
  const cont=document.getElementById('fichas-lista');
  if(!arquivos.length){
    cont.innerHTML='<p style="font-size:12px;color:var(--ct);grid-column:1/-1">Nenhuma ficha digitalizada ainda.</p>';
    return;
  }
  const paths=arquivos.map(f=>`${pac.id}/fichas/${f.name}`);
  const urlMap=await getFotosSignedUrls(paths);
  cont.innerHTML=arquivos.map(f=>{
    const url=urlMap[`${pac.id}/fichas/${f.name}`]||'';
    const data=f.created_at?new Date(f.created_at).toLocaleDateString('pt-BR'):'';
    return`<div style="position:relative">
      <img src="${url}" onclick="openLightbox('${url}')" style="width:100%;aspect-ratio:3/4;object-fit:cover;border-radius:8px;cursor:pointer;border:1px solid var(--borda)"/>
      <button onclick="deletarFichaAntiga('${f.name}')" style="position:absolute;top:4px;right:4px;background:rgba(0,0,0,.6);color:white;border:none;border-radius:6px;width:22px;height:22px;cursor:pointer;font-size:12px;line-height:1">✕</button>
      <div style="font-size:10px;color:var(--ct);text-align:center;margin-top:2px">${data}</div>
    </div>`;
  }).join('');
}

async function deletarFichaAntiga(filename){
  if(!confirm('Excluir esta página da ficha digitalizada?')) return;
  const{error}=await db.storage.from('fotos-pacientes').remove([`${pac.id}/fichas/${filename}`]);
  if(error){ toast('Erro ao excluir','vermelho'); return; }
  toast('Página excluída','verde');
  await registrarHistorico('Ficha antiga excluída', 'Página removida da ficha digitalizada');
  await carregarFichasAntigas();
}


// ANTES/DEPOIS
function fotoTab(tab,btn){
  document.querySelectorAll('.foto-stb').forEach(b=>b.classList.remove('active'));
  btn.classList.add('active');
  document.getElementById('ft-galeria').style.display=tab==='galeria'?'block':'none';
  document.getElementById('ft-comparar').style.display=tab==='comparar'?'block':'none';
}

async function selecionarParaComparar(slot){
  comparacaoSlot=slot;
  // Montar grid de seleção
  const grid=document.getElementById('m-sel-grid');
  if(!todasFotos.length){grid.innerHTML='<div class="empty"><p>Nenhuma foto disponível.</p></div>';document.getElementById('m-sel-foto').classList.add('open');return;}
  const paths=todasFotos.map(f=>`${pac.id}/${f.name}`);
  const urlMap=await getFotosSignedUrls(paths);
  grid.innerHTML=todasFotos.map(f=>{
    const url=urlMap[`${pac.id}/${f.name}`]||'';
    return `<div class="foto-item" style="cursor:pointer" onclick="confirmarComparacao('${url}')"><img src="${url}" loading="lazy"/></div>`;
  }).join('');
  document.getElementById('m-sel-foto').classList.add('open');
}

function confirmarComparacao(url){
  document.getElementById('m-sel-foto').classList.remove('open');
  const slot=document.getElementById('cp-'+comparacaoSlot);
  const label=comparacaoSlot==='antes'?'antes':'depois';
  slot.innerHTML=`
    <div class="compare-label ${label}">${label.toUpperCase()}</div>
    <img src="${url}" style="width:100%;height:100%;object-fit:cover"/>
    <button style="position:absolute;bottom:8px;right:8px;padding:5px 10px;border-radius:6px;background:rgba(0,0,0,.5);color:white;border:none;cursor:pointer;font-size:12px" onclick="selecionarParaComparar('${label}')">Trocar</button>
  `;
  // Guardar URL para o slider
  _slUrls[comparacaoSlot] = url;
  // Atualizar slider se estiver ativo
  if(_cpView==='slider') iniciarSlider();
}

function limparComparacao(){
  _slUrls = {antes:null, depois:null};
  ['antes','depois'].forEach(s=>{
    const slot=document.getElementById('cp-'+s);
    const label=s==='antes'?'antes':'depois';
    slot.innerHTML=`
      <div class="compare-label ${label}">${s.toUpperCase()}</div>
      <div class="compare-empty"><span style="font-size:22px">📷</span><span>Selecionar foto</span><button class="btn sm" onclick="selecionarParaComparar('${s}')">Escolher</button></div>
    `;
  });
  // Resetar slider
  document.getElementById('sl-img-antes').src='';
  document.getElementById('sl-img-depois').src='';
  document.getElementById('sl-empty').style.display='block';
  setPct(50);
}

// ── SLIDER ANTES/DEPOIS ──
let _cpView = 'side'; // 'side' | 'slider'
let _slDragging = false;
let _slUrls = {antes: null, depois: null};

function setCpView(view, btn){
  _cpView = view;
  document.querySelectorAll('#cp-view-side,#cp-view-slider').forEach(b=>b.classList.remove('active'));
  btn.classList.add('active');
  document.getElementById('cp-side-view').style.display  = view==='side'   ? 'block':'none';
  document.getElementById('cp-slider-view').style.display = view==='slider' ? 'block':'none';
  if(view==='slider') iniciarSlider();
}

function iniciarSlider(){
  const urlAntes  = _slUrls.antes;
  const urlDepois = _slUrls.depois;
  const empty = document.getElementById('sl-empty');
  const cont  = document.getElementById('slider-container');
  if(!urlAntes || !urlDepois){
    empty.style.display='block';
    cont.querySelector('.slider-after').style.opacity='0.3';
    cont.querySelector('#sl-before').style.opacity='0.3';
    return;
  }
  empty.style.display='none';
  cont.querySelector('.slider-after').style.opacity='1';
  cont.querySelector('#sl-before').style.opacity='1';
  document.getElementById('sl-img-antes').src  = urlAntes;
  document.getElementById('sl-img-depois').src = urlDepois;
  // Resetar posição ao centro
  setPct(50);
  // Garantir largura da imagem antes = largura do container
  const w = cont.offsetWidth;
  document.getElementById('sl-img-antes').style.width = w+'px';
  attachSliderEvents();
}

function setPct(pct){
  pct = Math.max(2, Math.min(98, pct));
  document.getElementById('sl-before').style.width = pct+'%';
  document.getElementById('sl-handle').style.left  = pct+'%';
  document.getElementById('sl-pct').textContent    = Math.round(pct)+'%';
}

function attachSliderEvents(){
  const cont = document.getElementById('slider-container');
  const handle = document.getElementById('sl-handle');
  if(cont._sliderBound) return;
  cont._sliderBound = true;

  function getPct(clientX){
    const r = cont.getBoundingClientRect();
    return ((clientX - r.left) / r.width) * 100;
  }

  // Mouse
  handle.addEventListener('mousedown', e=>{_slDragging=true; e.preventDefault();});
  cont.addEventListener('mousedown', e=>{_slDragging=true; setPct(getPct(e.clientX));});
  window.addEventListener('mousemove', e=>{if(_slDragging) setPct(getPct(e.clientX));});
  window.addEventListener('mouseup', ()=>_slDragging=false);

  // Touch
  handle.addEventListener('touchstart', e=>{_slDragging=true; e.preventDefault();},{passive:false});
  cont.addEventListener('touchstart', e=>{_slDragging=true; setPct(getPct(e.touches[0].clientX));},{passive:false});
  window.addEventListener('touchmove', e=>{if(_slDragging){e.preventDefault();setPct(getPct(e.touches[0].clientX));}},{passive:false});
  window.addEventListener('touchend', ()=>_slDragging=false);

  // Atualizar largura da img-antes ao redimensionar
  new ResizeObserver(()=>{
    document.getElementById('sl-img-antes').style.width = cont.offsetWidth+'px';
  }).observe(cont);
}

// ─── DOCUMENTOS ───
async function renderDocumentos(){
  const el=document.getElementById('docs-lista');
  const{data}=await db.from('documentos').select('*').eq('paciente_id',pac.id).order('criado_em',{ascending:false});
  const nomes={anamnese:'📋 Ficha de Anamnese','termo-botox':'💉 Termo — Toxina Botulínica','termo-preenchimento':'💉 Termo — Preenchimento Facial','termo-bioestimulador':'💉 Termo — Bioestimuladores','autorizacao-imagem':'📸 Autorização de Uso de Imagem',orcamento:'💰 Ficha de Orçamento',planejamento:'📐 Planejamento de Procedimentos',odontograma:'🦷 Ficha Clínica / Odontograma','anamnese-odonto':'📋 Anamnese Odontológica',receituario:'💊 Receituário Médico','receituario-estetico':'✨ Receituário Estético'};
  if(!data||!data.length){el.innerHTML='<div class="empty"><div class="empty-icon">📄</div><p>Nenhum documento salvo ainda.</p><a href="documentos.html?pac='+pac.id+'" class="btn pri" style="margin-top:1rem;display:inline-flex">+ Criar documento</a></div>';return;}
  el.innerHTML=data.map(d=>`
    <div class="doc-item">
      <div class="doc-icon2">📄</div>
      <div class="doc-info">
        <div class="doc-nome">${nomes[d.tipo]||d.tipo}</div>
        <div class="doc-sub2">Salvo em ${fDt(d.data_assinatura||d.criado_em?.split('T')[0])}</div>
      </div>
      <div class="doc-acoes">
        <a href="documentos.html?pac=${pac.id}&doc=${d.id}&tipo=${d.tipo}" class="btn sm" aria-label="Ver documento">👁 Ver</a>
        <a href="documentos.html?pac=${pac.id}&doc=${d.id}&tipo=${d.tipo}&wa=1" class="btn sm" aria-label="Enviar por WhatsApp: ${nomes[d.tipo]||d.tipo}" style="color:#25D366;border-color:#25D366" title="Enviar por WhatsApp">📲 WhatsApp</a>
        <button class="btn sm dan" aria-label="Excluir: ${nomes[d.tipo]||d.tipo}" onclick="excluirDoc('${d.id}')" title="Excluir: ${nomes[d.tipo]||d.tipo}">🗑 Excluir</button>
      </div>
    </div>
  `).join('');
}

async function excluirDoc(id){
  // Buscar o documento para verificar o tipo
  const{data:doc}=await db.from('documentos').select('*').eq('id',id).single();
  if(!doc){toast('Documento não encontrado','vermelho');return;}

  // Documentos comuns — exclusão simples
  if(doc.tipo!=='orcamento'){
    if(!confirm('Excluir este documento?\n\nEle fica guardado na Lixeira (Gestão → Lixeira) e pode ser restaurado.')) return;
    const{error:eDelDoc}=await db.from('documentos').delete().eq('id',id);
    if(eDelDoc){toast('Erro ao excluir documento','vermelho');return;}
    toast('Documento excluído');
    await registrarHistorico('Documento excluído', `Tipo: ${doc.tipo} · Data: ${fDt(doc.data_assinatura||doc.criado_em?.split('T')[0])}`);
    renderDocumentos();
    return;
  }

  // ── ORÇAMENTO: exclusão em CASCATA (financeiro + estoque + plano) ──
  if(!confirm('⚠️ EXCLUIR ORÇAMENTO\n\nSerão excluídos também:\n• Lançamentos financeiros vinculados\n• Estorno dos produtos baixados no estoque\n• O plano de tratamento e seus itens\n\nO orçamento fica guardado na Lixeira (Gestão → Lixeira) e pode ser restaurado, mas o estoque estornado não é descontado de novo. Continuar?'))return;

  let planoId = doc.dados?.plano_id || null;

  // Fallback 1: plano único criado no mesmo dia
  if(!planoId && doc.paciente_id){
    const docData=(doc.criado_em||doc.data_assinatura||'').split('T')[0];
    if(docData){
      const{data:planos}=await db.from('planos_tratamento').select('id,criado_em')
        .eq('paciente_id',doc.paciente_id).gte('criado_em',docData+'T00:00:00').lte('criado_em',docData+'T23:59:59');
      if(planos&&planos.length===1) planoId=planos[0].id;
    }
  }

  // Fallback 2: match exato dos itens do orçamento com plano_itens
  if(!planoId && doc.paciente_id && doc.dados?.itens?.length){
    const{data:planosTodos}=await db.from('planos_tratamento').select('id').eq('paciente_id',doc.paciente_id);
    for(const pl of (planosTodos||[])){
      const{data:itensPl}=await db.from('plano_itens').select('procedimento,valor').eq('plano_id',pl.id);
      if(!itensPl||itensPl.length!==doc.dados.itens.length) continue;
      const match=doc.dados.itens.every(di=>itensPl.some(ip=>
        ip.procedimento===di.trat&&Math.abs(parseFloat(ip.valor||0)-parseFloat(di.val||0))<0.01));
      if(match){planoId=pl.id;break;}
    }
  }

  let resumo=[];

  // RPC (SECURITY DEFINER): exclui em cascata (financeiro vinculado, estorno de
  // estoque, itens e plano) mesmo sem as permissões 'financeiro'/'estoque' —
  // reproduz a mesma lógica que antes rodava aqui em INSERT/UPDATE/DELETE diretos.
  const descricoes=[];
  if(doc.paciente_id && doc.dados?.itens?.length){
    const descBase=doc.dados.itens.map(i=>i.trat).join(' + ');
    const descExata=`${descBase} — ${escapeHtml(pac.nome)}`;
    descricoes.push(descExata, descExata+' (restante)');
  }
  const{data:resCascata,error:eCascata}=await db.rpc('excluir_orcamento_cascata',{
    p_plano_id: planoId||null,
    p_paciente_id: doc.paciente_id||null,
    p_descricoes: descricoes.length?descricoes:null
  });
  if(eCascata){ console.warn('[excluir-cascata]',eCascata); }
  else if(resCascata){
    if(resCascata.lancamentos>0) resumo.push(`${resCascata.lancamentos} lançamento(s) (${Number(resCascata.total_financeiro).toLocaleString('pt-BR',{style:'currency',currency:'BRL'})})`);
    if(resCascata.produtos_estornados>0) resumo.push(`${resCascata.produtos_estornados} produto(s) estornado(s)`);
    if(planoId) resumo.push('Plano excluído');
  }

  const{error:eDocOrc}=await db.from('documentos').delete().eq('id',id);
  if(eDocOrc){toast('Erro ao excluir orçamento','vermelho');return;}
  toast('Orçamento excluído ✓ '+(resumo.length?resumo.join(' · '):''),'verde');
  await registrarHistorico('Orçamento excluído', resumo.join(' · ')||'Orçamento removido');
  renderDocumentos();
  // Recarregar financeiro se a aba estiver ativa
  if(typeof renderFinanceiro==='function') renderFinanceiro();
}

// ─── LEMBRETES ───
function renderLembretes(){
  const el=document.getElementById('lemb-lista');
  const lembs=pac.lembretes||[];
  if(!lembs.length){el.innerHTML='<div class="empty"><div class="empty-icon">📌</div><p>Nenhum lembrete.</p></div>';return;}

  const agora=lembs.map(l=>({...l,_d:dias(l.data)})).sort((a,b)=>a._d-b._d);
  el.innerHTML=agora.map(l=>{
    const cls=l._d<0?'venc':l._d===0?'hoje':'fut';
    const txt=l._d<0?`${Math.abs(l._d)}d atrasado`:l._d===0?'Hoje!':` em ${l._d}d`;
    const icone=l.tipo==='cobranca'?'💰':'📌';
    return `<div class="lembrete-item ${cls}">
      <div style="flex:1">
        <div style="font-weight:600;font-size:14px">${icone} ${l.recado||l.texto||'—'}</div>
        <div style="font-size:12px;color:var(--ct);margin-top:3px">📅 ${fDt(l.data)} · <strong>${txt}</strong></div>
      </div>
      <div style="display:flex;gap:6px;flex-shrink:0">
        <button class="btn sm" aria-label="Editar lembrete" onclick="editarLembrete(${JSON.stringify(l).replace(/"/g,'&quot;')})" title="Editar lembrete">✏️</button>
        <button class="btn sm dan" onclick="delLembr('${l.id}')">✓ Feito</button>
      </div>
    </div>`;
  }).join('');
}

const _CAMPOS_LEMBRETE=['l-recado','l-prazo','l-data'];

function abrirNovoLembrete(){
  lembrEditandoId=null;
  document.getElementById('l-id').value='';
  document.getElementById('l-recado').value='';
  document.getElementById('l-prazo').value='30';
  document.getElementById('l-data').value='';
  document.getElementById('l-data-g').style.display='none';
  document.getElementById('l-del-btn').style.display='none';
  document.getElementById('m-lembr').classList.add('open');
  const quandoL=rascunhoChecar('lembrete_novo_'+pac.id,_CAMPOS_LEMBRETE);
  if(quandoL) toast('📝 Recuperamos o que você tinha digitado às '+rascunhoFormatarHora(quandoL),'amarelo');
  rascunhoAtivar('lembrete_novo_'+pac.id,_CAMPOS_LEMBRETE);
}

function editarLembrete(l){
  lembrEditandoId=l.id;
  document.getElementById('l-id').value=l.id;
  document.getElementById('l-recado').value=l.recado||l.texto||'';
  document.getElementById('l-prazo').value='0';
  document.getElementById('l-data').value=l.data||'';
  document.getElementById('l-data-g').style.display='flex';
  document.getElementById('l-del-btn').style.display='inline-flex';
  document.getElementById('m-lembr').classList.add('open');
  const quandoLe=rascunhoChecar('lembrete_edit_'+l.id,_CAMPOS_LEMBRETE);
  if(quandoLe) toast('📝 Recuperamos o que você tinha digitado às '+rascunhoFormatarHora(quandoLe),'amarelo');
  rascunhoAtivar('lembrete_edit_'+l.id,_CAMPOS_LEMBRETE);
}

function fchLembr(){
  document.getElementById('m-lembr').classList.remove('open');
  rascunhoLimpar(lembrEditandoId?'lembrete_edit_'+lembrEditandoId:'lembrete_novo_'+pac.id);
}

async function salvarLembr(){
  const recado=document.getElementById('l-recado').value.trim();
  if(!recado){toast('Digite o recado','vermelho');return;}
  const prazo=document.getElementById('l-prazo').value;
  let data;
  if(prazo==='0'){data=document.getElementById('l-data').value;}
  else{const d=new Date();d.setDate(d.getDate()+parseInt(prazo));data=d.toISOString().split('T')[0];}
  if(!data){toast('Informe a data','vermelho');return;}

  const lembs=[...(pac.lembretes||[])];
  if(lembrEditandoId){
    const idx=lembs.findIndex(l=>l.id===lembrEditandoId);
    if(idx>=0)lembs[idx]={...lembs[idx],recado,data};
  } else {
    lembs.push({id:Date.now().toString(),recado,data,tipo:'geral'});
  }

  const{error}=await db.from('pacientes').update({lembretes:lembs}).eq('id',pac.id);
  if(error){toast('Erro ao salvar','vermelho');return;}
  pac.lembretes=lembs;
  toast('Lembrete salvo 📌','verde');
  await registrarHistorico('Lembrete adicionado', document.getElementById('lemb-txt')?.value?.slice(0,80)||'Lembrete criado');
  fchLembr();
  renderLembretes();
}

async function delLembr(lid){
  const lembs=(pac.lembretes||[]).filter(l=>l.id!==lid);
  const{error:eLemb}=await db.from('pacientes').update({lembretes:lembs}).eq('id',pac.id);
  if(eLemb) console.warn('[lemb]',eLemb);
  pac.lembretes=lembs;
  toast('Lembrete removido ✓');
  await registrarHistorico('Lembrete removido', 'Lembrete excluído da ficha');
  renderLembretes();
}

function delLembrAtual(){
  const id=document.getElementById('l-id').value;
  if(id){fchLembr();delLembr(id);}
}

// ─── EDITAR DADOS ───
const _CAMPOS_EDIT_PACIENTE=['e-nome','e-apelido','e-tel','e-resp','e-nasc','e-cpf','e-rg','e-sexo','e-cep','e-rua','e-numero','e-bairro','e-cidade','e-drive','e-indic','e-instagram','e-facebook','e-conheceu','e-obs','e-convenio'];

async function carregarConveniosSelectEdit(valorAtual){
  const sel=document.getElementById('e-convenio');
  if(!sel) return;
  const{data}=await db.from('convenios').select('id,nome').eq('ativo',true).order('nome');
  sel.innerHTML='<option value="">Particular (sem convênio)</option>'+(data||[]).map(c=>`<option value="${c.id}">${escapeHtml(c.nome)}</option>`).join('');
  sel.value=valorAtual||'';
}

function abrirEditarDados(){
  const p=pac;
  carregarConveniosSelectEdit(p.convenio_id||'');
  document.getElementById('e-nome').value=p.nome||'';
  document.getElementById('e-apelido').value=p.apelido||'';
  document.getElementById('e-tel').value=p.telefone||'';
  document.getElementById('e-resp').value=p.responsavel||'';
  if(typeof renderDependentes==='function') renderDependentes(p.id);
  document.getElementById('e-resp-id').value=p.responsavel_id||'';
  document.getElementById('e-nasc').value=p.data_nascimento||'';
  document.getElementById('e-cpf').value=p.cpf||'';
  document.getElementById('e-rg').value=p.rg||'';
  document.getElementById('e-sexo').value=p.sexo||'';
  document.getElementById('e-cep').value=p.cep||'';
  document.getElementById('e-rua').value=p.rua||'';
  document.getElementById('e-numero').value=p.numero||'';
  document.getElementById('e-bairro').value=p.bairro||'';
  document.getElementById('e-cidade').value=p.cidade||'';
  document.getElementById('e-drive').value=p.link_drive||'';
  document.getElementById('e-indic').value=p.indicacao||'';
  document.getElementById('e-instagram').value=p.instagram||'';
  document.getElementById('e-facebook').value=p.facebook||'';
  document.getElementById('e-conheceu').value=p.como_conheceu||'';
  document.getElementById('e-obs').value=p.observacoes||'';
  document.getElementById('e-sem-divulgacao').checked=!!p.sem_divulgacao;

  // Rascunho automático: se havia algo não salvo (sessão caiu, aba fechou, etc.), recupera
  const aviso=document.getElementById('e-rascunho-aviso');
  const quando=rascunhoChecar('paciente_edit_'+p.id,_CAMPOS_EDIT_PACIENTE);
  if(quando){
    document.getElementById('e-rascunho-hora').textContent=rascunhoFormatarHora(quando);
    aviso.style.display='block';
  } else {
    aviso.style.display='none';
  }
  rascunhoAtivar('paciente_edit_'+p.id,_CAMPOS_EDIT_PACIENTE);

  document.getElementById('m-edit').classList.add('open');
}

function descartarRascunhoEdit(){
  rascunhoLimpar('paciente_edit_'+pac.id);
  document.getElementById('e-rascunho-aviso').style.display='none';
  abrirEditarDados(); // recarrega os campos com os dados originais do paciente
}

function fchEdit(){
  document.getElementById('m-edit').classList.remove('open');
  if(pac?.id) rascunhoLimpar('paciente_edit_'+pac.id);
}

async function salvarEdit(){
  const nome=document.getElementById('e-nome').value.trim();
  const tel=document.getElementById('e-tel').value.trim();
  if(!nome||!tel){toast('Nome e telefone são obrigatórios','vermelho');return;}
  const updates={
    nome,telefone:tel,
    apelido:document.getElementById('e-apelido').value||null,
    data_nascimento:document.getElementById('e-nasc').value||null,
    cpf:document.getElementById('e-cpf').value||null,
    rg:document.getElementById('e-rg').value||null,
    sexo:document.getElementById('e-sexo').value||null,
    cep:document.getElementById('e-cep').value||null,
    rua:document.getElementById('e-rua').value||null,
    numero:document.getElementById('e-numero').value||null,
    bairro:document.getElementById('e-bairro').value||null,
    cidade:document.getElementById('e-cidade').value||null,
    link_drive:document.getElementById('e-drive').value||null,
    indicacao:document.getElementById('e-indic').value||null,
    como_conheceu:document.getElementById('e-conheceu').value||null,
    instagram:document.getElementById('e-instagram').value.trim()||null,
    facebook:document.getElementById('e-facebook').value.trim()||null,
    observacoes:document.getElementById('e-obs').value||null,
    responsavel:document.getElementById('e-resp').value.trim()||null,
    responsavel_id:document.getElementById('e-resp-id').value||null,
    convenio_id:document.getElementById('e-convenio').value||null,
  };
  // Só grava a marcação de divulgação se ela mudou (mantém a data de quando a paciente pediu para sair)
  const semDiv=document.getElementById('e-sem-divulgacao').checked;
  if(semDiv!==!!pac.sem_divulgacao){ updates.sem_divulgacao=semDiv; updates.sem_divulgacao_em=semDiv?new Date().toISOString():null; }
  const{error}=await db.from('pacientes').update(updates).eq('id',pac.id);
  if(error){toast('Erro ao salvar','vermelho');return;}
  rascunhoLimpar('paciente_edit_'+pac.id);
  Object.assign(pac,updates);
  await registrarHistorico('Cadastro atualizado','Dados pessoais foram editados');
  toast('Dados atualizados ✅','verde');
  await registrarHistorico('Dados pessoais atualizados', 'Cadastro editado manualmente');
  fchEdit();
  renderHero();
  renderResumo();
  carregarHistoricoPaciente();
}

async function buscarCep(input){
  const cep=input.value.replace(/\D/g,'');
  if(cep.length!==8) return;
  try{
    const r=await fetch(`https://viacep.com.br/ws/${cep}/json/`);
    const d=await r.json();
    if(!d.erro){
      document.getElementById('e-rua').value=d.logradouro||'';
      document.getElementById('e-bairro').value=d.bairro||'';
      document.getElementById('e-cidade').value=d.localidade||'';
    }
  }catch(e){}
}

// ─── BUSCA REVERSA: RUA + CIDADE → CEP ───
async function buscarCepReverso(prefix,uf='SP'){
  const ruaEl=document.getElementById(prefix+'-rua');
  const cidadeEl=document.getElementById(prefix+'-cidade');
  const rua=(ruaEl?.value||'').trim();
  const cidade=(cidadeEl?.value||'').trim();
  if(cidade.length<2||rua.length<3){
    toast('Preencha Cidade e ao menos 3 letras da Rua','vermelho');
    return;
  }
  try{
    const r=await fetch(`https://viacep.com.br/ws/${uf}/${encodeURIComponent(cidade)}/${encodeURIComponent(rua)}/json/`);
    const d=await r.json();
    if(!Array.isArray(d)||d.length===0){
      toast('Nenhum CEP encontrado para esse endereço','vermelho');
      return;
    }
    if(d.length===1){
      preencherEnderecoPorCep(prefix,d[0]);
      toast('CEP encontrado ✓','verde');
    }else{
      mostrarOpcoesCep(prefix,d);
    }
  }catch(e){
    toast('Erro ao buscar CEP','vermelho');
  }
}

function preencherEnderecoPorCep(prefix,item){
  const cepEl=document.getElementById(prefix+'-cep');
  if(cepEl) cepEl.value=item.cep;
  document.getElementById(prefix+'-rua').value=item.logradouro;
  document.getElementById(prefix+'-bairro').value=item.bairro;
  document.getElementById(prefix+'-cidade').value=item.localidade;
  document.getElementById(prefix+'-cep-opcoes')?.remove();
}

function mostrarOpcoesCep(prefix,lista){
  document.getElementById(prefix+'-cep-opcoes')?.remove();
  const ruaEl=document.getElementById(prefix+'-rua');
  const box=document.createElement('div');
  box.id=prefix+'-cep-opcoes';
  box.style.cssText='margin-top:6px;border:1px solid #ddd;border-radius:8px;overflow:hidden;max-height:180px;overflow-y:auto';
  lista.forEach(item=>{
    const opt=document.createElement('div');
    opt.style.cssText='padding:8px 10px;cursor:pointer;font-size:13px;border-bottom:1px solid #eee;background:#fff';
    opt.textContent=`${item.logradouro} — ${item.bairro} (${item.cep})`;
    opt.onmouseenter=()=>opt.style.background='#f5f5f5';
    opt.onmouseleave=()=>opt.style.background='#fff';
    opt.onclick=()=>{preencherEnderecoPorCep(prefix,item);toast('CEP preenchido ✓','verde');};
    box.appendChild(opt);
  });
  ruaEl.parentElement.appendChild(box);
}

// ─── NOVO ATENDIMENTO (redireciona para index) ───
function novoAtendimento(){
  window.location.href=`index.html?abrirAtend=${pac.id}`;
}

// ─── FECHAR MODAIS AO CLICAR FORA ───
document.addEventListener('click',e=>{
  if(e.target.classList.contains('mb')) e.target.classList.remove('open');
});


// ─── MODAL DETALHES DO ATENDIMENTO ───
let atendAtual = null; // {data, trats, idx}
let _porData = {}; // cache global para abrirDetAtendKey

function abrirDetAtendKey(data) {
  const trats = _porData[data] || [];
  abrirDetAtend(data, trats);
}

function abrirDetAtend(data, trats) {
  atendAtual = { data, trats };

  document.getElementById('det-data').textContent = '📅 ' + fDt(data);

  // Procedimentos
  const procsEl = document.getElementById('det-procs');
  const total = trats.reduce((s,t)=>s+(parseFloat(t.valor)||0),0);
  procsEl.innerHTML = trats.map(t=>`
    <div style="display:flex;align-items:center;justify-content:space-between;padding:8px 12px;background:var(--bg);border-radius:8px;margin-bottom:5px">
      <span style="font-size:14px">${escapeHtml(t.nome)}</span>
      ${t.valor?`<span style="font-size:13px;font-weight:600;color:var(--verde-e)">${fmtBRL(t.valor)}</span>`:''}
    </div>
  `).join('') + (total ? `<div style="display:flex;justify-content:space-between;padding:8px 12px;background:var(--verde-c);border-radius:8px;font-weight:600;color:var(--verde-e)"><span>Total</span><span>${fmtBRL(total)}</span></div>` : '');

  // Financeiro
  const pgto = trats.find(t=>t.formaPagamento)?.formaPagamento || '';
  const status = trats.find(t=>t.statusPagamento)?.statusPagamento || '';
  const obs = trats.find(t=>t.obsFinanceiro)?.obsFinanceiro || '';
  const verif = trats.find(t=>t.verificacaoData)?.verificacaoData || '';

  const pgtoLabel = pgto ? pgto.replace('pix','Pix').replace('dinheiro','Dinheiro').replace('debito','Débito').replace('transferencia','Transferência').replace('credito-','Crédito ') : '—';
  const statusLabel = status === 'recebido' ? '✅ Pago' : status === 'pendente' ? '⏳ A receber' : '—';
  const statusCor = status === 'recebido' ? 'var(--verde)' : status === 'pendente' ? 'var(--amarelo)' : 'var(--ct)';

  // Calcular valor pago e pendente
  const totalAtend = trats.reduce((s,t)=>s+(parseFloat(t.valor)||0),0);
  const valorPago = trats.find(t=>t.valorPago)?.valorPago || (status==='recebido'?totalAtend:0);
  const valorPendente = trats.find(t=>t.valorPendente)?.valorPendente || (status==='pendente'?totalAtend:0);
  const temParcial = valorPago > 0 && valorPendente > 0;

  document.getElementById('det-fin').innerHTML = `
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:8px">
      <div style="background:var(--bg);border-radius:8px;padding:10px 12px">
        <div style="font-size:11px;color:var(--ct);font-weight:600;text-transform:uppercase;letter-spacing:.04em;margin-bottom:4px">Forma de pagamento</div>
        <div style="font-size:14px;font-weight:500">💳 ${pgtoLabel}</div>
      </div>
      <div style="background:var(--bg);border-radius:8px;padding:10px 12px">
        <div style="font-size:11px;color:var(--ct);font-weight:600;text-transform:uppercase;letter-spacing:.04em;margin-bottom:4px">Status</div>
        <div style="font-size:14px;font-weight:600;color:${statusCor}">${statusLabel}</div>
      </div>
    </div>
    ${temParcial ? `
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">
      <div style="background:var(--verde-c);border-radius:8px;padding:10px 12px">
        <div style="font-size:11px;color:var(--verde-e);font-weight:600;text-transform:uppercase;letter-spacing:.04em;margin-bottom:4px">✅ Valor pago</div>
        <div style="font-size:16px;font-weight:700;color:var(--verde-e)">${fmtBRL(valorPago)}</div>
      </div>
      <div style="background:var(--amarelo-c);border-radius:8px;padding:10px 12px">
        <div style="font-size:11px;color:#8a6000;font-weight:600;text-transform:uppercase;letter-spacing:.04em;margin-bottom:4px">⏳ A receber</div>
        <div style="font-size:16px;font-weight:700;color:#8a6000">${fmtBRL(valorPendente)}</div>
      </div>
    </div>` : ''}
  `;

  // Verificação
  if (verif) {
    const dv = dias(verif);
    const txt = dv < 0 ? Math.abs(dv)+'d atrás' : dv === 0 ? 'Hoje' : 'em '+dv+'d';
    document.getElementById('det-verif-wrap').style.display = 'block';
    document.getElementById('det-verif').innerHTML = `
      <div style="background:var(--roxo-c);border-radius:8px;padding:10px 12px;display:flex;justify-content:space-between;align-items:center">
        <span style="font-size:14px">📅 ${fDt(verif)}</span>
        <span style="font-size:12px;font-weight:600;color:var(--roxo)">${txt}</span>
      </div>
    `;
  } else {
    document.getElementById('det-verif-wrap').style.display = 'none';
  }

  // Obs
  if (obs) {
    document.getElementById('det-obs-wrap').style.display = 'block';
    document.getElementById('det-obs').textContent = obs;
  } else {
    document.getElementById('det-obs-wrap').style.display = 'none';
  }

  // Preencher campos de edição
  document.getElementById('det-pgto').value = pgto || 'pix';
  document.getElementById('det-status').value = status || 'recebido';
  document.getElementById('det-verif-data').value = verif || '';
  document.getElementById('det-obs-edit').value = obs || '';
  document.getElementById('det-edit-wrap').style.display = 'none';

  document.getElementById('m-atend-det').classList.add('open');
}

function toggleEditAtend() {
  const wrap = document.getElementById('det-edit-wrap');
  wrap.style.display = wrap.style.display === 'none' ? 'block' : 'none';
}

async function salvarEditAtend() {
  if (!atendAtual || !pac) return;

  const pgto   = document.getElementById('det-pgto').value;
  const status = document.getElementById('det-status').value;
  const verif  = document.getElementById('det-verif-data').value;
  const obs    = document.getElementById('det-obs-edit').value;

  // Atualizar os tratamentos_adicionais do paciente
  const trats = (pac.tratamentos_adicionais || []).map(t => {
    if (t.dataAtendimento === atendAtual.data) {
      return { ...t, formaPagamento: pgto, statusPagamento: status, verificacaoData: verif||t.verificacaoData, obsFinanceiro: obs };
    }
    return t;
  });

  const { error } = await db.from('pacientes').update({ tratamentos_adicionais: trats }).eq('id', pac.id);
  if (error) { toast('Erro ao salvar', 'vermelho'); return; }

  pac.tratamentos_adicionais = trats;
  toast('Atendimento atualizado ✅', 'verde');
  await registrarHistorico('Atendimento atualizado', `Data: ${atendAtual?.data||'—'} · Forma: ${document.getElementById('det-pgto')?.value||'—'}`);
  document.getElementById('m-atend-det').classList.remove('open');
  renderHistorico();
  renderResumo();
}

// ─── FINANCEIRO ───
function fmtPgto(p){
  if(!p) return '';
  return p.replace('pix','Pix').replace('dinheiro','Dinheiro').replace('debito','Débito')
         .replace('credito-1x','Crédito 1x').replace(/credito-(\d+)x?/,'Crédito $1x')
         .replace('transferencia','Transferência');
}

async function renderFinanceiro(){
  const histEl = document.getElementById('fin-historico');
  const pendEl = document.getElementById('fin-pendencias');
  histEl.innerHTML = '<div class="empty"><div class="empty-icon">⏳</div><p>Carregando...</p></div>';

  // 1. Buscar planos do paciente
  const { data: planos } = await db.from('planos_tratamento')
    .select('*').eq('paciente_id', pac.id).order('criado_em', { ascending: false });

  // 2. Buscar TODOS os lançamentos financeiros do paciente
  const { data: lancamentos } = await db.from('financeiro')
    .select('*').eq('paciente_id', pac.id).eq('tipo','receita')
    .order('data', { ascending: false });

  const fins = lancamentos || [];
  const planosArr = planos || [];

  // 3. Separar lançamentos: vinculados a plano x legado (sem orcamento_id)
  const finsPorPlano = {};
  const finsLegado = [];
  fins.forEach(l => {
    if(l.categoria === 'Crédito Paciente') return; // créditos exibidos separado
    if (l.orcamento_id) {
      if (!finsPorPlano[l.orcamento_id]) finsPorPlano[l.orcamento_id] = [];
      finsPorPlano[l.orcamento_id].push(l);
    } else {
      finsLegado.push(l);
    }
  });

  // 4. Calcular totais globais
  const finsCredito = fins.filter(l => l.categoria === 'Crédito Paciente' && l.status === 'pendente');
  const finsReceita = fins.filter(l => l.categoria !== 'Crédito Paciente');
  let totalGasto = 0, totalPago = 0, totalPendente = 0, totalCredito = 0;
  finsReceita.forEach(l => {
    const v = parseFloat(l.valor) || 0;
    totalGasto += v;
    if (l.status === 'recebido') totalPago += v;
    else totalPendente += v;
  });
  finsCredito.forEach(l => { totalCredito += parseFloat(l.valor) || 0; });
  // Legado sem financeiro: usar tratamentos_adicionais
  const tratsLeg = pac.tratamentos_adicionais || [];
  if (!fins.length && tratsLeg.length) {
    const porDataLeg = {};
    tratsLeg.forEach(t => {
      const k = t.dataAtendimento || '—';
      if (!porDataLeg[k]) porDataLeg[k] = [];
      porDataLeg[k].push(t);
    });
    Object.keys(porDataLeg).filter(d => d !== '—').forEach(data => {
      const ts = porDataLeg[data];
      const tot = ts.reduce((s,t) => s + (parseFloat(t.valor)||0), 0);
      const st = ts.find(t => t.statusPagamento)?.statusPagamento || 'recebido';
      totalGasto += tot;
      if (st === 'recebido') totalPago += tot; else totalPendente += tot;
    });
  }

  // 5. Stats
  document.getElementById('fin-resumo-stats').innerHTML = `
    <div class="rc"><div class="ri" style="background:var(--verde-c)">💰</div><div><div class="rn">${fmtBRL(totalGasto)}</div><div class="rl">Total gasto</div></div></div>
    <div class="rc"><div class="ri" style="background:var(--verde-c)">✅</div><div><div class="rn">${fmtBRL(totalPago)}</div><div class="rl">Total pago</div></div></div>
    <div class="rc"><div class="ri" style="background:${totalPendente>0?'var(--amarelo-c)':'var(--verde-c)'}">⏳</div><div><div class="rn" style="color:${totalPendente>0?'var(--amarelo)':'var(--verde)'}">${totalPendente>0?fmtBRL(totalPendente):'Quitado'}</div><div class="rl">A receber</div></div></div>
    ${totalCredito>0?`<div class="rc" style="border:2px solid var(--verde);background:var(--verde-c)"><div class="ri" style="background:#fff">💚</div><div><div class="rn" style="color:var(--verde-e)">${fmtBRL(totalCredito)}</div><div class="rl" style="color:var(--verde-e);font-weight:700">Crédito disponível</div></div></div>`:''}
  `;

  // ── Montar HTML de crédito (será prefixado ao histórico) ──
  let htmlCredito = '';
  if(totalCredito > 0){
    htmlCredito = `<div style="background:var(--verde-c);border:2px solid var(--verde);border-radius:12px;padding:14px;margin-bottom:14px">
      <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px">
        <div>
          <div style="font-size:14px;font-weight:700;color:var(--verde-e)">💚 Crédito disponível</div>
          <div style="font-size:12px;color:var(--verde-e);margin-top:2px">Pode ser usado no próximo atendimento</div>
        </div>
        <div style="font-size:20px;font-weight:700;color:var(--verde-e)">${fmtBRL(totalCredito)}</div>
      </div>
      <div style="margin-top:10px;border-top:1px solid rgba(0,0,0,.08);padding-top:8px">
        ${finsCredito.map(l=>`<div style="display:flex;justify-content:space-between;font-size:12px;padding:4px 0;color:var(--verde-e)">
          <span>${escapeHtml(l.descricao||'Crédito')}</span>
          <span style="font-weight:600">${fmtBRL(l.valor)} · ${fDt(l.data)}</span>
        </div>`).join('')}
      </div>
    </div>`;
  }

  // ── Renderizar card de plano ──
  function renderCardPlano(plano, lancsDoPlano) {
    const totalPlano = lancsDoPlano.reduce((s,l) => s + (parseFloat(l.valor)||0), 0);
    const pagosPlano = lancsDoPlano.filter(l => l.status === 'recebido').reduce((s,l) => s + (parseFloat(l.valor)||0), 0);
    const pendPlano = totalPlano - pagosPlano;
    const pct = totalPlano > 0 ? Math.min(100, Math.round((pagosPlano / totalPlano) * 100)) : 0;
    const quitado = totalPlano > 0 && pendPlano <= 0;
    const corBorda = quitado ? 'var(--verde)' : 'var(--amarelo)';
    const desc = plano.obs || 'Atendimento';
    const dataPlano = lancsDoPlano[0]?.data || plano.criado_em?.split('T')[0];

    const linhasLanc = lancsDoPlano.map(l => {
      const pgto = fmtPgto(l.forma_pagamento);
      const recebido = l.status === 'recebido';
      return `<div style="display:flex;align-items:center;justify-content:space-between;padding:8px 10px;border-radius:8px;background:${recebido?'var(--bg)':'var(--amarelo-c)'};margin-top:6px;gap:8px;flex-wrap:wrap">
        <div>
          <div style="font-size:12px;color:var(--ct)">📅 ${fDt(l.data)} ${l.obs?'· <em>'+l.obs+'</em>':''}</div>
          ${pgto?`<span style="font-size:11px;padding:2px 7px;border-radius:20px;background:var(--azul-c);color:var(--azul);font-weight:500;margin-top:3px;display:inline-block">💳 ${pgto}</span>`:''}
        </div>
        <div style="display:flex;align-items:center;gap:8px;flex-shrink:0">
          <span style="font-size:14px;font-weight:700;color:${recebido?'var(--txt)':'#8a6000'}">${fmtBRL(l.valor)}</span>
          ${recebido
            ? `<span style="font-size:11px;padding:2px 8px;border-radius:20px;background:var(--verde-c);color:var(--verde);font-weight:600">✅ Recebido</span>`
            : `<button class="btn sm" style="padding:4px 10px;font-size:11px;background:var(--amarelo);color:white;border-color:var(--amarelo)" onclick="abrirMarcarRecebido('${l.id}',${parseFloat(l.valor)||0})">⏳ Marcar recebido</button>`
          }
        </div>
      </div>`;
    }).join('');

    return `<div style="border:1.5px solid ${corBorda};border-radius:12px;padding:14px;margin-bottom:14px;background:var(--card)">
      <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:8px">
        <div>
          <div style="font-size:13px;font-weight:700;color:var(--txt)">${desc}</div>
          <div style="font-size:12px;color:var(--ct);margin-top:2px">📅 ${fDt(dataPlano)}</div>
        </div>
        <div style="text-align:right;flex-shrink:0">
          <div style="font-size:15px;font-weight:700;color:var(--txt)">${fmtBRL(totalPlano)}</div>
          ${quitado
            ? `<span style="font-size:11px;padding:2px 8px;border-radius:20px;background:var(--verde-c);color:var(--verde);font-weight:600">✅ Quitado</span>`
            : `<span style="font-size:11px;color:#8a6000;font-weight:600">A receber: ${fmtBRL(pendPlano)}</span>`
          }
        </div>
      </div>
      <div style="margin-bottom:8px">
        <div style="display:flex;justify-content:space-between;font-size:11px;color:var(--ct);margin-bottom:3px">
          <span>Progresso de pagamento</span><span>${pct}%</span>
        </div>
        <div style="height:6px;border-radius:4px;background:var(--borda);overflow:hidden">
          <div style="height:100%;width:${pct}%;background:${quitado?'var(--verde)':'var(--amarelo)'};border-radius:4px;transition:width .4s"></div>
        </div>
      </div>
      <div style="border-top:1px solid var(--borda);padding-top:6px">
        <div style="font-size:11px;font-weight:600;color:var(--ct);text-transform:uppercase;letter-spacing:.04em;margin-bottom:2px">Lançamentos</div>
        ${linhasLanc || '<div style="font-size:12px;color:var(--ct);padding:6px 0">Nenhum lançamento</div>'}
        <button class="btn sm" style="margin-top:8px;font-size:12px" onclick="adicionarPagamentoPlano('${plano.id}','${desc.replace(/'/g,"\\'")}')">+ Adicionar pagamento</button>
      </div>
    </div>`;
  }

  // 6. Montar HTML principal
  let html = '';

  if (planosArr.length) {
    html += `<div style="font-size:11px;font-weight:700;color:var(--ct);text-transform:uppercase;letter-spacing:.05em;margin-bottom:10px">📋 POR ATENDIMENTO / ORÇAMENTO</div>`;
    planosArr.forEach(plano => {
      const lancsDoPlano = finsPorPlano[plano.id] || [];
      html += renderCardPlano(plano, lancsDoPlano);
    });
  }

  // 7. Legado: lançamentos sem orcamento_id + tratamentos_adicionais
  const temLegado = finsLegado.length > 0 || (!fins.length && tratsLeg.length);
  if (temLegado) {
    html += `<div style="font-size:11px;font-weight:700;color:var(--ct);text-transform:uppercase;letter-spacing:.05em;margin:${planosArr.length?'1.5rem 0':'0'} 0 10px">📁 HISTÓRICO ANTERIOR</div>`;

    if (finsLegado.length) {
      html += finsLegado.map(l => {
        const pgto = fmtPgto(l.forma_pagamento);
        const recebido = l.status === 'recebido';
        return `<div style="padding:12px 14px;border-radius:10px;background:${recebido?'var(--bg)':'var(--amarelo-c)'};margin-bottom:8px;border:1px solid ${recebido?'var(--borda)':'var(--amarelo)'}">
          <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:6px;flex-wrap:wrap;gap:6px">
            <span style="font-size:13px;font-weight:600;color:var(--verde-e)">📅 ${fDt(l.data)}</span>
            <span style="font-size:15px;font-weight:700;color:${recebido?'var(--txt)':'#8a6000'}">${fmtBRL(l.valor)}</span>
          </div>
          <div style="font-size:13px;color:var(--txt);margin-bottom:6px">${l.descricao||''}</div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;justify-content:space-between">
            <div style="display:flex;gap:6px;flex-wrap:wrap">
              ${pgto?`<span style="font-size:12px;padding:2px 8px;border-radius:20px;background:var(--azul-c);color:var(--azul);font-weight:500">💳 ${pgto}</span>`:''}
              <span style="font-size:12px;padding:2px 8px;border-radius:20px;background:${recebido?'var(--verde-c)':'var(--amarelo-c)'};color:${recebido?'var(--verde)':'var(--amarelo)'};font-weight:500">${recebido?'✅ Recebido':'⏳ A receber'}</span>
            </div>
            ${!recebido?`<button class="btn sm" style="padding:5px 10px;font-size:12px;background:var(--verde);color:white;border-color:var(--verde)" onclick="abrirMarcarRecebido('${l.id}',${parseFloat(l.valor)||0})">✓ Recebido</button>`:''}
          </div>
        </div>`;
      }).join('');
    } else if (!fins.length) {
      // tratamentos_adicionais legado puro
      const porDataLeg = {};
      tratsLeg.forEach(t => { const k=t.dataAtendimento||'—'; if(!porDataLeg[k])porDataLeg[k]=[]; porDataLeg[k].push(t); });
      const datasLeg = Object.keys(porDataLeg).filter(d=>d!=='—').sort((a,b)=>b.localeCompare(a));
      html += datasLeg.map(data => {
        const ts = porDataLeg[data];
        const tot = ts.reduce((s,t)=>s+(parseFloat(t.valor)||0),0);
        const st = ts.find(t=>t.statusPagamento)?.statusPagamento||'recebido';
        const recebido = st === 'recebido';
        return `<div style="padding:12px 14px;border-radius:10px;background:${recebido?'var(--bg)':'var(--amarelo-c)'};margin-bottom:8px;border:1px solid ${recebido?'var(--borda)':'var(--amarelo)'}">
          <div style="display:flex;justify-content:space-between;margin-bottom:4px">
            <span style="font-size:13px;font-weight:600;color:var(--verde-e)">📅 ${fDt(data)}</span>
            <span style="font-size:15px;font-weight:700">${fmtBRL(tot)}</span>
          </div>
          <div style="font-size:13px;color:var(--ct)">${ts.map(t=>t.nome).join(' + ')}</div>
          <div style="margin-top:4px"><span style="font-size:11px;padding:2px 8px;border-radius:20px;background:${recebido?'var(--verde-c)':'var(--amarelo-c)'};color:${recebido?'var(--verde)':'var(--amarelo)'};font-weight:500">${recebido?'✅ Recebido':'⏳ A receber'}</span></div>
        </div>`;
      }).join('');
    }
  }

  if (!html && !htmlCredito) {
    histEl.innerHTML = '<div class="empty"><div class="empty-icon">💰</div><p>Nenhum pagamento registrado.</p></div>';
    document.getElementById('fin-pendencias-card').style.display = 'none';
    return;
  }

  histEl.innerHTML = htmlCredito + html;

  // 8. Pendências globais
  const temPend = totalPendente > 0;
  document.getElementById('fin-pendencias-card').style.display = temPend ? 'block' : 'none';
  if (temPend) {
    const planosPend = planosArr.filter(pl => {
      const lancs = finsPorPlano[pl.id] || [];
      const pago = lancs.filter(l=>l.status==='recebido').reduce((s,l)=>s+(parseFloat(l.valor)||0),0);
      const tot = lancs.reduce((s,l)=>s+(parseFloat(l.valor)||0),0);
      return tot - pago > 0;
    });
    pendEl.innerHTML = planosPend.map(pl => {
      const lancs = finsPorPlano[pl.id] || [];
      const pago = lancs.filter(l=>l.status==='recebido').reduce((s,l)=>s+(parseFloat(l.valor)||0),0);
      const tot = lancs.reduce((s,l)=>s+(parseFloat(l.valor)||0),0);
      const pend = tot - pago;
      const dataP = lancs[0]?.data || pl.criado_em?.split('T')[0];
      return `<div style="display:flex;align-items:center;justify-content:space-between;padding:10px 14px;background:var(--amarelo-c);border-radius:8px;margin-bottom:6px;border-left:4px solid var(--amarelo)">
        <div>
          <div style="font-weight:600;font-size:14px">📅 ${fDt(dataP)}</div>
          <div style="font-size:12px;color:var(--ct);margin-top:2px">${pl.obs||'Atendimento'}</div>
        </div>
        <span style="font-size:16px;font-weight:700;color:#8a6000">${fmtBRL(pend)}</span>
      </div>`;
    }).join('') || '';
  }
}

// ─── ADICIONAR PAGAMENTO A PLANO EXISTENTE ───
async function adicionarPagamentoPlano(planoId, descPlano) {
  // Modal simples inline
  const overlay = document.createElement('div');
  overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.5);z-index:9999;display:flex;align-items:center;justify-content:center;padding:1rem';
  const box = document.createElement('div');
  box.style.cssText = 'background:var(--card);border-radius:16px;padding:1.5rem;max-width:380px;width:100%;box-shadow:var(--sm)';
  box.innerHTML = `
    <div style="font-size:16px;font-weight:700;margin-bottom:4px">💳 Adicionar pagamento</div>
    <div style="font-size:12px;color:var(--ct);margin-bottom:1rem">${descPlano}</div>
    <div class="fg">
      <div class="fgr"><label>Data *</label><input type="date" id="ap-data" value="${new Date().toISOString().split('T')[0]}"/></div>
      <div class="fgr"><label>Valor R$ *</label><input type="number" id="ap-valor" min="0" step="0.01" placeholder="0,00"/></div>
      <div class="fgr full"><label>Forma de pagamento</label>
        <select id="ap-pgto">
          <option value="pix">Pix</option><option value="dinheiro">Dinheiro</option>
          <option value="debito">Débito</option><option value="credito-1x">Crédito 1x</option>
          <option value="credito-2x">Crédito 2x</option><option value="credito-3x">Crédito 3x</option>
          <option value="transferencia">Transferência</option>
        </select>
      </div>
      <div class="fgr full"><label>Observação (opcional)</label><input type="text" id="ap-obs" placeholder="Ex: Restante, entrada..."/></div>
    </div>
    <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:1rem">
      <button class="btn" id="ap-cancel">Cancelar</button>
      <button class="btn pri" id="ap-ok">✓ Salvar</button>
    </div>
  `;
  overlay.appendChild(box);
  document.body.appendChild(overlay);
  document.getElementById('ap-cancel').onclick = () => document.body.removeChild(overlay);
  document.getElementById('ap-ok').onclick = async () => {
    const data = document.getElementById('ap-data').value;
    const valor = parseFloat(document.getElementById('ap-valor').value) || 0;
    const pgto = document.getElementById('ap-pgto').value;
    const obs = document.getElementById('ap-obs').value.trim() || null;
    if (!data || !valor) { toast('Preencha data e valor', 'vermelho'); return; }
    // RPC (SECURITY DEFINER): permite registrar pagamento na ficha do paciente
    // mesmo sem a permissão 'financeiro' — não é um INSERT direto na tabela.
    const { error } = await db.rpc('lancar_financeiro_atendimento', {
      p_tipo: 'receita', p_data: data, p_valor: valor,
      p_descricao: `${descPlano} — ${escapeHtml(pac.nome)}`,
      p_categoria: CATEGORIA_PADRAO(),
      p_forma_pagamento: pgto, p_status: 'recebido',
      p_paciente_id: pac.id, p_orcamento_id: planoId, p_obs: obs
    });
    if (error) { toast('Erro ao salvar', 'vermelho'); return; }
    // Verificar se plano está quitado e atualizar status
    const { data: lancsPlano } = await db.from('financeiro').select('valor,status').eq('orcamento_id', planoId);
    if (lancsPlano) {
      const tot = lancsPlano.reduce((s,l)=>s+(parseFloat(l.valor)||0),0);
      const pago = lancsPlano.filter(l=>l.status==='recebido').reduce((s,l)=>s+(parseFloat(l.valor)||0),0);
      if (pago >= tot){ const{error:ePlQuit}=await db.from('planos_tratamento').update({status:'quitado'}).eq('id', planoId); if(ePlQuit) console.warn('[pl-quit]',ePlQuit); }
    }
    document.body.removeChild(overlay);
    toast('Pagamento registrado ✅', 'verde');
    renderFinanceiro();
  };
}

// ─── MARCAR RECEBIDO NA FICHA (com opção de valor parcial) ───
function abrirMarcarRecebido(lancId, valorPendente) {
  const overlay = document.createElement('div');
  overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.5);z-index:9999;display:flex;align-items:center;justify-content:center;padding:1rem';
  const box = document.createElement('div');
  box.style.cssText = 'background:var(--card);border-radius:16px;padding:1.5rem;max-width:380px;width:100%;box-shadow:var(--sm)';
  box.innerHTML = `
    <div style="font-size:16px;font-weight:700;margin-bottom:4px">✅ Marcar recebido</div>
    <div style="font-size:12px;color:var(--ct);margin-bottom:1rem">Valor pendente: ${fmtBRL(valorPendente)}. Se o valor recebido for menor, o restante continua pendente numa nova entrada.</div>
    <div class="fg">
      <div class="fgr"><label>Valor recebido R$ *</label><input type="number" id="mr-valor" min="0" step="0.01" value="${valorPendente}"/></div>
      <div class="fgr"><label>Data *</label><input type="date" id="mr-data" value="${new Date().toISOString().split('T')[0]}"/></div>
    </div>
    <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:1rem">
      <button class="btn" id="mr-cancel">Cancelar</button>
      <button class="btn pri" id="mr-ok">✓ Confirmar</button>
    </div>
  `;
  overlay.appendChild(box);
  document.body.appendChild(overlay);
  document.getElementById('mr-cancel').onclick = () => document.body.removeChild(overlay);
  document.getElementById('mr-ok').onclick = async () => {
    const valor = parseFloat(document.getElementById('mr-valor').value) || 0;
    const data = document.getElementById('mr-data').value;
    if (!valor || !data) { toast('Preencha valor e data', 'vermelho'); return; }
    document.body.removeChild(overlay);
    await marcarRecebidoPaciente(lancId, valor, data);
  };
}

async function marcarRecebidoPaciente(lancId, valorRecebido, data) {
  if (!lancId) return;
  // RPC (SECURITY DEFINER): permite marcar como recebido na ficha do paciente
  // mesmo sem a permissão 'financeiro' — não é um UPDATE direto na tabela.
  const { error } = await db.rpc('marcar_financeiro_recebido_parcial', {
    p_id: lancId, p_valor_recebido: valorRecebido, p_data: data
  });
  if (error) { toast('Erro ao atualizar', 'vermelho'); return; }
  toast('Pagamento recebido ✅', 'verde');
  renderFinanceiro();
}

// ─── INICIAR ───
iniciar();
