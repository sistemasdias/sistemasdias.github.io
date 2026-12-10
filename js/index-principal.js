// Script principal da tela inicial (index.html). Estava inline no HTML; movido para arquivo para o navegador guardar em cache.
// Roda no mesmo ponto e na mesma ordem de antes (script clássico, sem defer). Depois de editar, rode: node tests/atualizar-versao-js.js
const {createClient}=supabase;
// Usa sessionStorage em vez de localStorage para evitar bloqueio
// do Tracking Prevention do Edge/Safari quando o script vem de CDN
const _noOp={getItem:()=>null,setItem:()=>{},removeItem:()=>{}};
// Cliente único — evita "Multiple GoTrueClient instances"
// JWT injetado via fetch customizado a cada requisição (sempre pega o token mais recente)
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
      // JWT expirado: redireciona para login automaticamente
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
  }
};

let pacs=[],consultas=[],profissionais=[],convenios=[];
async function carregarProfissionais(){
  const{data}=await db.from('usuarios').select('id,nome,comissao_percentual').eq('ativo',true).order('nome');
  profissionais=data||[];
  const opts='<option value="">— Não especificado —</option>'+profissionais.map(u=>`<option value="${u.id}">${u.nome}</option>`).join('');
  const selAg=document.getElementById('ag-prof'); if(selAg) selAg.innerHTML=opts;
  const selFin=document.getElementById('fin-prof'); if(selFin) selFin.innerHTML=opts;
  const selAt=document.getElementById('a-prof'); if(selAt) selAt.innerHTML=opts;
}
async function carregarConvenios(){
  const{data}=await db.from('convenios').select('id,nome').eq('ativo',true).order('nome');
  convenios=data||[];
  const opts='<option value="">Particular (sem convênio)</option>'+convenios.map(c=>`<option value="${c.id}">${escapeHtml(c.nome)}</option>`).join('');
  const selF=document.getElementById('f-convenio'); if(selF) selF.innerHTML=opts;
}
try{const _pacsCache=sessionStorage.getItem('pacs_cache');if(_pacsCache)pacs=JSON.parse(_pacsCache);}catch(e){}
let _pacLimit=30; // paginação da lista de pacientes
let mWppPac=null,mWppTipo='ret',mWppTrat=null;
let agEditando=null,agPacId=null;
let agMes,agDia,filtroAtivo='todos';

const HOJE=new Date();
// Data LOCAL (não UTC): toISOString() dá o dia seguinte a partir das 21h no Brasil, e o sistema
// passava a achar que "hoje" já era amanhã (agenda, cobranças, retornos).
const _dataLocalISO=d=>new Date(d.getTime()-d.getTimezoneOffset()*60000).toISOString().split('T')[0];
const HOJE_STR=_dataLocalISO(HOJE);
const AMANHA=new Date(HOJE); AMANHA.setDate(AMANHA.getDate()+1);
const AMANHA_STR=_dataLocalISO(AMANHA);
const DIAS=['Dom','Seg','Ter','Qua','Qui','Sex','Sáb'];
const MESES_N=['Janeiro','Fevereiro','Março','Abril','Maio','Junho','Julho','Agosto','Setembro','Outubro','Novembro','Dezembro'];

// ── Log de auditoria global ──
async function logAuditoria(acao, descricao, paciente_id=null){
  try{
    // Usa _dbClient direto (sem wrapper de toast) — falha de auditoria é silenciosa
    await _dbClient.from('historico_paciente').insert({
      paciente_id: paciente_id||null,
      acao,
      descricao,
      criado_em: new Date().toISOString()
    });
  }catch(e){ console.warn('[log]',e); }
}

// ── Tela de Auditoria ──
let audOffset=0;
async function renderAuditoria(append=false){
  const el=document.getElementById('aud-lista');
  const elMais=document.getElementById('aud-mais');
  if(!append){audOffset=0;el.innerHTML='<div class="empty"><div class="empty-icon">⏳</div><p>Carregando...</p></div>';}
  const filtroAcao=document.getElementById('aud-filtro-acao')?.value||'';
  const filtroDe=document.getElementById('aud-filtro-de')?.value||'';
  const filtroAte=document.getElementById('aud-filtro-ate')?.value||'';
  let q=db.from('historico_paciente').select('acao,descricao,criado_em,paciente_id,pacientes(nome)').order('criado_em',{ascending:false}).range(audOffset,audOffset+49);
  if(filtroAcao) q=q.ilike('acao','%'+filtroAcao+'%');
  if(filtroDe) q=q.gte('criado_em',filtroDe+'T00:00:00');
  if(filtroAte) q=q.lte('criado_em',filtroAte+'T23:59:59');
  const{data}=await q;
  if(!data||!data.length){el.innerHTML='<div class="empty"><div class="empty-icon">🔍</div><p>Nenhum registro encontrado.</p></div>';elMais.style.display='none';return;}
  const ICONES={'Dados pessoais':'👤','Consulta':'📅','Lançamento':'💰','Documento':'📄','Estoque':'📦','Entrada de estoque':'📦','Produto':'📦','Fornecedor':'🏭','Exportação':'📤','Atendimento':'🩺','Lembrete':'📌','Foto':'📸','Orçamento':'📋','Bloqueio':'🚫'};
  function icone(acao){for(const[k,v] of Object.entries(ICONES)){if(acao.includes(k)) return v;} return '🔍';}
  const rows=data.map(h=>{
    const dt=new Date(h.criado_em);
    const dtStr=dt.toLocaleDateString('pt-BR',{day:'2-digit',month:'2-digit',year:'2-digit',hour:'2-digit',minute:'2-digit'});
    const pacNome=h.pacientes?.nome||'';
    return`<div style="display:flex;gap:10px;padding:8px 10px;border-radius:8px;background:var(--bg);border:1px solid var(--borda);align-items:flex-start">
      <span style="font-size:16px;margin-top:1px">${icone(h.acao||'')}</span>
      <div style="flex:1;min-width:0">
        <div style="font-size:12px;font-weight:700;color:var(--txt)">${escapeHtml(h.acao||'—')}</div>
        <div style="font-size:11px;color:var(--ct);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(h.descricao||'')}</div>
        ${pacNome?`<div style="font-size:11px;color:var(--verde-e);margin-top:2px">👤 ${escapeHtml(pacNome)}</div>`:''}
      </div>
      <div style="font-size:11px;color:var(--ct);white-space:nowrap;flex-shrink:0">${dtStr}</div>
    </div>`;
  }).join('');
  if(append) el.innerHTML+=rows;
  else el.innerHTML=rows;
  elMais.style.display=data.length===50?'block':'none';
  audOffset+=data.length;
}

// ── Badge de agendamentos online pendentes ──
async function atualizarBadgeOnline(){
  try{
    const{data}=await db.from('agenda').select('id',{count:'exact',head:true}).eq('status','aguardando');
    const badge=document.getElementById('badge-online');
    if(!badge) return;
    const n=data?.length||0;
    if(n>0){badge.textContent=n;badge.style.display='inline';}
    else badge.style.display='none';
  }catch(e){}
}

// ── Bloqueio de horário ──
async function desbloquearHorario(id){
  if(!confirm('Remover o bloqueio deste horário?')) return;
  const{error:eDelBloq}=await db.from('agenda').delete().eq('id',id);
  if(eDelBloq){toast('Erro ao remover bloqueio','vermelho');return;}
  toast('Bloqueio removido ✓','verde');
  logAuditoria('Bloqueio removido','Horário desbloqueado');
  carregarAgenda();
}

function toggleBlqFim(){
  const checked=document.getElementById('blq-fechar-agenda').checked;
  document.getElementById('blq-fim').disabled=checked;
  if(checked) document.getElementById('blq-fim').value='';
}

function abrirBloqueioHorario(){
  const data=agDia;
  const [d2,m2,y2]=data.split('-').reverse().map(Number);
  const dataFmt=`${String(d2).padStart(2,'0')}/${String(m2).padStart(2,'0')}/${y2}`;
  const ini=prompt(`🚫 Bloquear horário\nData: ${dataFmt}\n\nHorário de início (HH:MM):`, '12:00');
  if(!ini||!/^\d{2}:\d{2}$/.test(ini)){if(ini!==null)toast('Horário inválido. Use HH:MM','vermelho');return;}
  const fim=prompt(`Horário de fim (HH:MM)\nDeixe vazio para bloquear só ${ini}:`, '');
  if(fim===null) return; // cancelou
  const motivo=prompt('Motivo (opcional):', 'Horário bloqueado')||'Horário bloqueado';
  // Gerar lista de horários
  const horarios=[];
  const [hIni,mIni]=ini.split(':').map(Number);
  if(fim&&/^\d{2}:\d{2}$/.test(fim)){
    const [hFim,mFim]=fim.split(':').map(Number);
    const totalIni=hIni*60+mIni, totalFim=hFim*60+mFim;
    if(totalFim<=totalIni){toast('Fim deve ser após o início','vermelho');return;}
    for(let t=totalIni;t<totalFim;t+=30){
      const h=Math.floor(t/60),m=t%60;
      horarios.push(`${String(h).padStart(2,'0')}:${String(m).padStart(2,'0')}:00`);
    }
  } else {
    horarios.push(ini+':00');
  }
  const payloads=horarios.map(hora=>({nome:motivo,data,hora,status:'bloqueado',procedimento:null,telefone:null,observacao:motivo,paciente_id:null}));
  db.from('agenda').insert(payloads).then(({error})=>{
    if(error){toast('Erro ao bloquear: '+error.message,'vermelho');return;}
    toast(`🚫 ${horarios.length} horário${horarios.length>1?'s':''} bloqueado${horarios.length>1?'s':''}! (${ini}${fim?' até '+fim:''})`, 'verde');
    logAuditoria('Bloqueio de horário',`${data} · ${ini}${fim?' até '+fim:''} — ${motivo}`);
    carregarAgenda();
  });
}

async function confirmarBloqueio(){
  const data=document.getElementById('blq-data').value;
  const ini=document.getElementById('blq-ini').value;
  const fim=document.getElementById('blq-fim').value;
  const fecharAgenda=document.getElementById('blq-fechar-agenda').checked;
  const motivo=document.getElementById('blq-motivo').value.trim()||'Horário bloqueado';
  if(!data||!ini){toast('Informe a data e o horário de início','vermelho');return;}

  // Gerar lista de horários a bloquear
  const horarios=[];
  const [hIni,mIni]=ini.split(':').map(Number);

  if(fecharAgenda){
    // Bloquear do início até 20:00 (fim do expediente padrão)
    for(let h=hIni;h<=20;h++){
      for(let m=(h===hIni?mIni:0);m<60;m+=30){
        horarios.push(`${String(h).padStart(2,'0')}:${String(m).padStart(2,'0')}:00`);
      }
    }
  } else if(fim){
    // Bloquear range início → fim
    const [hFim,mFim]=fim.split(':').map(Number);
    const totalIni=hIni*60+mIni;
    const totalFim=hFim*60+mFim;
    if(totalFim<=totalIni){toast('O horário de fim deve ser após o início','vermelho');return;}
    for(let t=totalIni;t<totalFim;t+=30){
      const h=Math.floor(t/60),m=t%60;
      horarios.push(`${String(h).padStart(2,'0')}:${String(m).padStart(2,'0')}:00`);
    }
  } else {
    // Bloquear só o horário de início
    horarios.push(ini+':00');
  }

  if(!horarios.length){toast('Nenhum horário para bloquear','vermelho');return;}

  const payloads=horarios.map(hora=>({
    nome:motivo,data,hora,status:'bloqueado',
    procedimento:null,telefone:null,observacao:motivo,paciente_id:null
  }));

  const{error}=await db.from('agenda').insert(payloads);
  if(error){toast('Erro ao bloquear: '+error.message,'vermelho');return;}

  document.getElementById('m-bloqueio').style.display='none';
  const desc=fecharAgenda?`A partir de ${ini}`:(fim?`${ini} até ${fim}`:ini);
  toast(`🚫 ${horarios.length} horário${horarios.length>1?'s':''} bloqueado${horarios.length>1?'s':''}! (${desc})`,'verde');
  logAuditoria('Bloqueio de horário',`${data} · ${desc} — ${motivo}`);
  carregarAgenda();
}

agMes=new Date(HOJE.getFullYear(),HOJE.getMonth(),1);
agDia=HOJE_STR;

document.getElementById('dt-hoje').textContent=HOJE.toLocaleDateString('pt-BR',{weekday:'long',day:'numeric',month:'long',year:'numeric'});
document.getElementById('f-data').value=HOJE_STR;

// Modo escuro
function fazerLogout(){
  if(!confirm('Deseja sair do sistema?')) return;
  localStorage.removeItem('clinica_auth');
  sessionStorage.removeItem('clinica_auth');
  window.location.replace('login.html');
}

// ══════════════════════════════════════════════════
// TIMER DE INATIVIDADE — logout automático em 60 min
// ══════════════════════════════════════════════════
(function(){
  const TOTAL_MS   = 60 * 60 * 1000;
  const AVISO_MS   =  2 * 60 * 1000;
  const AMARELO_MS =  5 * 60 * 1000;
  const VERMELHO_MS=  2 * 60 * 1000;
  let _restante = TOTAL_MS;
  let _avisado  = false;
  let _tick;
  const elTimer  = document.getElementById('inatividade-timer');
  const elIcon   = document.getElementById('inatividade-icon');
  const elTempo  = document.getElementById('inatividade-tempo');
  function _reset(){ _restante = TOTAL_MS; _avisado = false; }
  function _fmt(ms){ const t=Math.max(0,Math.ceil(ms/1000)); return String(Math.floor(t/60)).padStart(2,'0')+':'+String(t%60).padStart(2,'0'); }
  function _render(){
    const t = _restante;
    if(elTempo) elTempo.textContent = _fmt(t);
    if(elTimer && elIcon){
      if(t > AMARELO_MS){ elIcon.textContent='🟢'; elTimer.style.background='rgba(255,255,255,.15)'; elTimer.style.borderColor='rgba(255,255,255,.25)'; }
      else if(t > VERMELHO_MS){ elIcon.textContent='🟡'; elTimer.style.background='rgba(239,159,39,.35)'; elTimer.style.borderColor='rgba(239,159,39,.6)'; }
      else { elIcon.textContent='🔴'; elTimer.style.background='rgba(226,75,74,.4)'; elTimer.style.borderColor='rgba(226,75,74,.7)'; }
    }
    if(t <= AVISO_MS && !_avisado){ _avisado=true; toast('⚠️ Inatividade: logout automático em 2 minutos!','vermelho'); }
    if(t <= 0){
      clearInterval(_tick);
      toast('🔒 Sessão encerrada por inatividade.','vermelho');
      setTimeout(()=>{ localStorage.removeItem('clinica_auth'); sessionStorage.removeItem('clinica_auth'); window.location.replace('login.html'); }, 1800);
    }
  }
  _tick = setInterval(()=>{ _restante -= 1000; _render(); }, 1000);
  ['mousemove','mousedown','keydown','touchstart','touchmove','scroll','click','wheel']
    .forEach(ev => document.addEventListener(ev, _reset, { passive: true }));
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
if(savedTheme){
  document.documentElement.setAttribute('data-theme',savedTheme);
  document.getElementById('btn-dark-icon').textContent=savedTheme==='dark'?'☀️':'🌙';
}

function toast(m,t=''){const el=document.getElementById('toast');el.textContent=m;el.className='toast show '+t;setTimeout(()=>el.className='toast',3000);}
function ini(n){return n.split(' ').filter(Boolean).slice(0,2).map(p=>p[0].toUpperCase()).join('');}
function fDt(s){if(!s)return'—';const[y,m,d]=s.split('-');return`${d}/${m}/${y}`;}
// Escapa caracteres HTML perigosos antes de inserir dados de paciente/agenda via innerHTML (previne XSS armazenado)
function escapeHtml(s){if(s===null||s===undefined)return'';return String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
function dias(dr){if(!dr)return null;const h=new Date();h.setHours(0,0,0,0);const r=new Date(dr+'T12:00:00');return Math.ceil((r-h)/86400000);}
function anivHoje(dn){if(!dn)return false;const[,m,d]=dn.split('-');return m===String(HOJE.getMonth()+1).padStart(2,'0')&&d===String(HOJE.getDate()).padStart(2,'0');}
function chamada(p){return p.apelido||p.nome.split(' ')[0];}
function fmtBRL(v){return v?'R$ '+parseFloat(v).toLocaleString('pt-BR',{minimumFractionDigits:2}):'—';}
function J(p){return JSON.stringify(p).replace(/'/g,"&#39;");}

// TRATAMENTOS
const TRLIST=[
  {g:'── Harmonização Orofacial ──'},
  {n:'Botox (toxina botulínica)',m:6},
  {n:'Botox para bruxismo (masseter)',m:6},
  {n:'Botox para sorriso gengival',m:6},
  {n:'Preenchimento labial',m:12},
  {n:'Preenchimento de bigode chinês',m:12},
  {n:'Preenchimento de olheiras',m:12},
  {n:'Preenchimento de mandíbula',m:18},
  {n:'Preenchimento de mento (queixo)',m:18},
  {n:'Preenchimento de têmporas',m:18},
  {n:'Preenchimento de maçãs do rosto',m:12},
  {n:'Radiesse (hidroxiapatita de cálcio)',m:18},
  {n:'Enzima hialuronidase (dissolução)',m:0},
  {n:'Bichectomia',m:0},
  {n:'Rinomodelação',m:12},
  {n:'Lifting com fios de PDO',m:18},
  {n:'Bioestimulador de colágeno',m:6},
  {n:'Skinbooster',m:6},
  {n:'PRP / PRF (plasma rico em plaquetas)',m:6},
  {n:'Lipo de papada (Deoxicolato)',m:0},
  {n:'Harmonização do sorriso',m:12},
  {g:'── Estética Dental ──'},
  {n:'Clareamento dental (consultório)',m:6},
  {n:'Clareamento dental (caseiro)',m:6},
  {n:'Facetas de porcelana',m:24},
  {n:'Facetas de resina',m:12},
  {n:'Lentes de contato dental',m:24},
  {n:'Design de sorriso',m:24},
  {n:'Restauração estética (resina)',m:12},
  {n:'Contorno gengival / Gengivoplastia',m:12},
  {n:'Alongamento de coroa clínica',m:12},
  {n:'Micropigmentação labial',m:18},
  {n:'Fechamento de diastema (resina)',m:12},
  {g:'── Prevenção e Manutenção ──'},
  {n:'Profilaxia (limpeza dental)',m:6},
  {n:'Raspagem e alisamento radicular',m:3},
  {n:'Aplicação de flúor',m:6},
  {n:'Aplicação de selante',m:12},
  {n:'Consulta de manutenção',m:6},
  {n:'Radiografia (RX)',m:0},
  {g:'── Dentística / Restauração ──'},
  {n:'Restauração (resina composta)',m:12},
  {n:'Restauração (amálgama)',m:12},
  {n:'Restauração de urgência',m:0},
  {n:'Tratamento de cárie',m:12},
  {n:'Proteção pulpar',m:0},
  {g:'── Endodontia ──'},
  {n:'Tratamento de canal (unirradicular)',m:0},
  {n:'Tratamento de canal (multirradicular)',m:0},
  {n:'Retratamento de canal',m:0},
  {n:'Apicectomia',m:0},
  {g:'── Próteses ──'},
  {n:'Coroa de porcelana',m:12},
  {n:'Coroa metalocerâmica',m:12},
  {n:'Coroa sobre implante',m:12},
  {n:'Prótese fixa (ponte)',m:12},
  {n:'Prótese parcial removível (PPR)',m:12},
  {n:'Prótese total (dentadura)',m:12},
  {n:'Prótese sobre implante (protocolo)',m:12},
  {n:'Inlay / Onlay',m:12},
  {n:'Núcleo metálico fundido (NMF)',m:12},
  {g:'── Implantes ──'},
  {n:'Implante dentário',m:6},
  {n:'Implante com carga imediata',m:6},
  {n:'Mini implante',m:6},
  {n:'Enxerto ósseo',m:6},
  {n:'Levantamento de seio maxilar',m:6},
  {n:'Regeneração óssea guiada (ROG)',m:6},
  {g:'── Periodontia ──'},
  {n:'Tratamento periodontal',m:3},
  {n:'Cirurgia periodontal',m:3},
  {n:'Manutenção periodontal',m:3},
  {n:'Enxerto gengival',m:6},
  {g:'── Ortodontia ──'},
  {n:'Aparelho ortodôntico (metálico)',m:1},
  {n:'Aparelho ortodôntico (estético)',m:1},
  {n:'Alinhador invisível',m:2},
  {n:'Manutenção ortodôntica',m:1},
  {n:'Contenção ortodôntica',m:6},
  {g:'── Cirurgia Oral ──'},
  {n:'Extração simples',m:0},
  {n:'Extração de siso (terceiro molar)',m:0},
  {n:'Frenectomia',m:0},
  {n:'Cirurgia ortognática',m:0},
  {n:'Osteotomia',m:0},
  {g:'── Outros ──'},
  {n:'Placa de bruxismo (esplinte)',m:12},
  {n:'Placa clareadora',m:6},
  {n:'Consulta / avaliação',m:0},
  {n:'Urgência odontológica',m:0},
  {n:'Outro',m:0},
];
const PRAZOS=[0,1,2,3,6,12,18,24];

// Clínica que não é de harmonização: grupo de Harmonização vai pro fim da lista
function _trlistOrdenada(){
  if(ehClinicaHarmonizacao()) return TRLIST;
  const ini=TRLIST.findIndex(t=>t.g&&/Harmoniza/.test(t.g));
  if(ini<0) return TRLIST;
  let fim=TRLIST.findIndex((t,i)=>i>ini&&t.g);
  if(fim<0) fim=TRLIST.length;
  return [...TRLIST.slice(0,ini),...TRLIST.slice(fim),...TRLIST.slice(ini,fim)];
}
function opsTrat(){return _trlistOrdenada().map(t=>t.g?`<optgroup label="${t.g}"></optgroup>`:`<option value="${t.n}" data-m="${t.m}">${t.n}</option>`).join('');}
function opsPrazo(sel){return PRAZOS.map(m=>`<option value="${m}" ${sel==m?'selected':''}>${m===0?'Sem retorno':m===1?'1 mês':m+' meses'}</option>`).join('');}

function addTrat(lid,nome='',prazo=0,valor=''){
  const el=document.getElementById(lid);
  const d=document.createElement('div');d.className='ti';
  d.innerHTML=`<select onchange="onTS(this)"><option value="">Selecione...</option>${opsTrat()}</select><select onchange="calcDRf(this)">${opsPrazo(prazo)}</select><input type="date" title="Data de retorno (editável)" style="font-size:12px;color:var(--verde-e);background:var(--verde-c);border-color:var(--verde-c);font-weight:500;text-align:center;cursor:pointer" onchange="this.style.background='var(--amarelo-c)';this.style.color='#8a6000'" /><input type="number" placeholder="0,00" min="0" step="0.01" value="${valor}" style="font-size:12px" title="Valor R$"/><button class="btn-rt" aria-label="Remover tratamento" onclick="this.parentElement.remove()" title="Remover tratamento">✕</button>`;
  el.appendChild(d);
  if(nome){const s=d.querySelector('select');const op=Array.from(s.options).find(o=>o.value===nome);if(op)s.value=nome;}
  calcDRf(d.querySelectorAll('select')[1],null);
}

function addTratComData(lid,nome='',prazo=0,valor=''){
  const el=document.getElementById(lid);
  const d=document.createElement('div');d.className='ti';
  d.innerHTML=`<select onchange="onTSa(this)"><option value="">Selecione...</option>${opsTrat()}</select><select onchange="calcDR(this)">${opsPrazo(prazo)}</select><input type="date" title="Data de retorno (editável)" style="font-size:12px;color:var(--verde-e);background:var(--verde-c);border-color:var(--verde-c);font-weight:500;text-align:center;cursor:pointer" onchange="this.style.background='var(--amarelo-c)';this.style.color='#8a6000'" /><input type="number" placeholder="0,00" min="0" step="0.01" value="${valor}" style="font-size:12px" title="Valor R$"/><button class="btn-rt" aria-label="Remover tratamento" onclick="this.parentElement.remove()" title="Remover tratamento">✕</button>`;
  el.appendChild(d);
  if(nome){const s=d.querySelector('select');const op=Array.from(s.options).find(o=>o.value===nome);if(op)s.value=nome;}
  calcDR(d.querySelectorAll('select')[1]);
}

function addTratComDataPreenchido(lid,nome,prazo,valor=''){
  addTratComData(lid,nome,prazo,valor);
}

function onTS(s){const op=s.options[s.selectedIndex];const m=parseInt(op.dataset.m||0);const ps=s.parentElement.querySelectorAll('select')[1];ps.value=m;calcDRf(ps,null);}
function onTSa(s){const op=s.options[s.selectedIndex];const m=parseInt(op.dataset.m||0);const ps=s.parentElement.querySelectorAll('select')[1];ps.value=m;calcDR(ps);}

function calcDRf(prazoSel,data){
  const dt=data||document.getElementById('f-data').value;
  const prazo=parseInt(prazoSel.value);
  const inp=prazoSel.parentElement.querySelector('input[type=date]');
  if(!inp)return;
  if(!dt||prazo===0){inp.value='';inp.style.background='var(--verde-c)';inp.style.color='var(--ct)';return;}
  const d=new Date(dt+'T12:00:00');d.setMonth(d.getMonth()+prazo);
  const iso=d.toISOString().split('T')[0];
  inp.value=iso;inp.style.background='var(--verde-c)';inp.style.color='var(--verde-e)';
}

function calcDR(prazoSel){
  const data=document.getElementById('a-data').value;
  calcDRf(prazoSel,data);
}

document.addEventListener('change',e=>{
  if(e.target.id==='f-data'){document.querySelectorAll('#f-trats .ti').forEach(item=>{const ps=item.querySelectorAll('select')[1];if(ps)calcDRf(ps,null);});}
  if(e.target.id==='a-data'){
    const data=e.target.value;
    const id=document.getElementById('a-id').value;
    const pac=pacs.find(p=>p.id===id);
    const tratsData=(pac?.tratamentos_adicionais||[]).filter(t=>t.dataAtendimento===data);
    const el=document.getElementById('a-trats');el.innerHTML='';
    if(tratsData.length>0)tratsData.forEach(t=>addTratComDataPreenchido('a-trats',t.nome,t.prazo));
    else addTratComData('a-trats');
    document.querySelectorAll('#a-trats .ti').forEach(item=>{const ps=item.querySelectorAll('select')[1];if(ps)calcDR(ps);});
    // Atualizar label verificação
    atualizarVerLabel(data);
    // Valor do atendimento
    const at=pac?.atendimentos?.find(a=>a.data===data);
    const aValor=document.getElementById('a-valor'); // campo removido do formulário; só preenche se existir
    if(aValor) aValor.value=at?.valor||'';
  }
  if(e.target.id==='a-ver-dias'){atualizarVerLabel(document.getElementById('a-data').value);}
});

function calcVerData(){
  const dias=parseInt(document.getElementById('a-ver-dias').value)||0;
  const dataAtend=document.getElementById('a-data').value;
  const inp=document.getElementById('a-ver-data-input');
  if(dias>0&&dataAtend){
    const dt=new Date(dataAtend+'T12:00:00');dt.setDate(dt.getDate()+dias);
    inp.value=dt.toISOString().split('T')[0];
  } else {inp.value='';}
  atualizarDiaSemana('a-ver-data-input','a-ver-diasem');
}


function atualizarDiaSemana(inputId, spanId){
  const dias=['Domingo','Segunda-feira','Terça-feira','Quarta-feira','Quinta-feira','Sexta-feira','Sábado'];
  const val=document.getElementById(inputId)?.value;
  const span=document.getElementById(spanId);
  if(!span)return;
  if(!val){span.textContent='';return;}
  const dt=new Date(val+'T12:00:00');
  span.textContent=dias[dt.getDay()];
}

function sincVerDias(){
  // Quando a data é editada manualmente, não muda o select
  // O valor do select fica como referência de prazo, mas a data salva é a do input
}

function atualizarVerLabel(data){
  // Recalcular data de verificação quando data do atendimento muda
  const dias=parseInt(document.getElementById('a-ver-dias').value)||0;
  const inp=document.getElementById('a-ver-data-input');
  if(!data||!dias){inp.value='';return;}
  const dt=new Date(data+'T12:00:00');dt.setDate(dt.getDate()+dias);
  inp.value=dt.toISOString().split('T')[0];
}

function getTrats(lid){
  return Array.from(document.querySelectorAll(`#${lid} .ti`)).map(item=>{
    const ss=item.querySelectorAll('select');
    const val=item.querySelectorAll('input[type="number"]')[0];
    const dtInp=item.querySelector('input[type="date"]');
    return{nome:ss[0].value,prazo:parseInt(ss[1].value),valor:parseFloat(val?.value)||null,dataRetornoCustom:dtInp?.value||null};
  }).filter(t=>t.nome);
}

function tratsComDatas(trats,dataAtend){
  return trats.map(t=>{
    let dataRetorno=t.dataRetornoCustom||null; // respeitar data editada manualmente
    if(!dataRetorno&&t.prazo>0&&dataAtend){const dt=new Date(dataAtend+'T12:00:00');dt.setMonth(dt.getMonth()+t.prazo);dataRetorno=dt.toISOString().split('T')[0];}
    return{...t,dataRetorno,dataAtendimento:dataAtend||null};
  });
}

// MENSAGENS
function msgRetorno(p){
  const trats=p.tratamentos_adicionais||[];
  const nomeTrat=trats.length>0?trats.map(t=>t.nome).join(', '):(p.tratamento||'procedimento');
  const pr=trats.length>0&&trats[0].prazo>0?`${trats[0].prazo} ${trats[0].prazo===1?'mês':'meses'}`:'algum tempo';
  return `Olá ${chamada(p)}, bom dia, tudo bem com você? 😊\n\nJá faz ${pr} desde o seu procedimento de ${nomeTrat} aqui na clínica da ${CLINICA_CONFIG.nome}.\n\nGostaríamos de te convidar para marcar seu retorno e manter os melhores resultados! 🌿✨\n\nVamos agendar um horário para você?\n\nAguardo seu retorno 💚`;
}
function msgAniv(p){return`Olá, ${chamada(p)}! 🎉🎂\n\nHoje é um dia especial — o seu aniversário!\n\nA equipe da clínica da ${CLINICA_CONFIG.nome} deseja a você um dia incrível, repleto de alegria, saúde e muito amor! 🌸✨\n\nMuitos parabéns! 🥳💚`;}
function linkAgendaAdd(c){
  const d=c.data.replace(/-/g,'');
  const h=c.hora.slice(0,5).replace(':','');
  const base=window.location.href.replace('index.html','').replace(/\?.*$/,'');
  let url=base+'agenda-add.html?d='+d+'&h='+h;
  if(c.procedimento) url+='&p='+encodeURIComponent(c.procedimento);
  url+='&nome='+encodeURIComponent(CLINICA_CONFIG.nome||'');
  url+='&esp='+encodeURIComponent(CLINICA_CONFIG.especialidade||'');
  url+='&reg='+encodeURIComponent(CLINICA_CONFIG.registro||'');
  url+='&tel='+encodeURIComponent(CLINICA_CONFIG.telefone||'');
  url+='&end='+encodeURIComponent(CLINICA_CONFIG.endereco||'');
  return url;
}
function msgConsulta(c){const hora=c.hora.slice(0,5);const nome=c.nome.split(' ')[0];const DIAS_EX=['Domingo','Segunda-feira','Terça-feira','Quarta-feira','Quinta-feira','Sexta-feira','Sábado'];const diaSemana=DIAS_EX[new Date(c.data+'T12:00:00').getDay()];const quando=c.data===HOJE_STR?`hoje às ${hora}h`:c.data===AMANHA_STR?`amanhã às ${hora}h`:`${diaSemana}, dia ${fDt(c.data)} às ${hora}h`;return`Olá, ${nome}! 😊\n\nLembrando que você tem consulta *${quando}* na clínica da ${CLINICA_CONFIG.nome}.\n\n${c.procedimento?`Procedimento: *${escapeHtml(c.procedimento)}*\n\n`:''}Confirma sua presença? ✅\n\n${(CLINICA_CONFIG.whatsappConfirmacao||'off')!=='off'?'Responda *1* para confirmar ou *2* para remarcar.\n\n':''}📆 Salvar na sua agenda:\n${linkAgendaAdd(c)}\n\nTe esperamos! 💚`;}
function msgVerificacao(p,trat){return`Olá, ${chamada(p)}! 😊\n\nPassaram alguns dias desde o seu procedimento de *${trat}* aqui na clínica da ${CLINICA_CONFIG.nome}.\n\nGostaríamos de saber como você está se sentindo com o resultado! Está tudo bem? 🌿✨\n\nQualquer dúvida, pode chamar! 💚`;}
function urlGcal(c){const ini2=c.data.replace(/-/g,'')+`T${c.hora.replace(':','')}00`;const[h,mi]=c.hora.split(':');const fim=c.data.replace(/-/g,'')+`T${String(parseInt(h)+1).padStart(2,'0')}${mi}00`;return`https://calendar.google.com/calendar/render?action=TEMPLATE&text=${encodeURIComponent(c.nome+' - '+(c.procedimento||'Consulta'))}&dates=${ini2}/${fim}&details=${encodeURIComponent(`Paciente: ${escapeHtml(c.nome)}\nTel: ${c.telefone||''}\n${c.procedimento||''}\n${c.observacao||''}`)}`;}

// CARREGAR
// SQL para criar tabela financeiro no Supabase (executar uma vez):
// CREATE TABLE IF NOT EXISTS financeiro (
//   id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
//   tipo TEXT NOT NULL CHECK (tipo IN ('receita','despesa')),
//   data DATE NOT NULL,
//   descricao TEXT NOT NULL,
//   categoria TEXT,
//   valor NUMERIC(10,2) NOT NULL,
//   forma_pagamento TEXT,
//   status TEXT DEFAULT 'recebido',
//   obs TEXT,
//   criado_em TIMESTAMPTZ DEFAULT NOW()
// );
// ALTER TABLE financeiro ENABLE ROW LEVEL SECURITY;
// CREATE POLICY "acesso_total" ON financeiro FOR ALL USING (true) WITH CHECK (true);

// Tela mostrada quando a clínica logada está bloqueada (inadimplência).
// Substitui todo o conteúdo da página por um aviso claro, sem misturar
// com dados ou marca de outra clínica.
function mostrarTelaBloqueada(){
  const slugSalvo = (()=>{ try { return localStorage.getItem('clinica_slug'); } catch(e){ return null; } })();
  const linkLogin = slugSalvo ? `login.html?c=${encodeURIComponent(slugSalvo)}` : 'login.html';
  localStorage.removeItem('clinica_auth');
  sessionStorage.removeItem('clinica_auth');
  document.body.innerHTML = `
    <div style="min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px;font-family:'DM Sans',sans-serif;background:#f5f7fa">
      <div style="max-width:380px;text-align:center;background:#fff;border:1px solid #e5e7eb;border-radius:16px;padding:2rem 1.75rem">
        <div style="font-size:44px;margin-bottom:.75rem">🔒</div>
        <h1 style="font-size:19px;margin-bottom:8px">Acesso temporariamente bloqueado</h1>
        <p style="color:#6b7280;font-size:14px;line-height:1.6">
          O acesso ao sistema desta clínica está suspenso no momento.
          Entre em contato com o suporte para regularizar a situação.
        </p>
        <a href="https://wa.me/5517982113993?text=${encodeURIComponent('Olá! Meu acesso ao sistema está bloqueado, gostaria de regularizar.')}" target="_blank" style="display:inline-block;margin-top:1.25rem;padding:11px 22px;background:#25D366;color:#fff;border-radius:10px;text-decoration:none;font-weight:600;font-size:14px">💬 Falar no WhatsApp</a>
        <br/>
        <a href="${linkLogin}" style="display:inline-block;margin-top:10px;color:#6b7280;text-decoration:underline;font-size:13px">Voltar ao login</a>
      </div>
    </div>`;
}

async function carregar(){
  // A lista de pacientes não depende da configuração da clínica: pede as duas coisas ao mesmo tempo
  // (antes uma esperava a outra terminar, somando as duas esperas na abertura).
  const _pedidoPacs=db.from('pacientes').select('*').order('nome');
  await window.CLINICA_CONFIG_PRONTO;
  if(window.CLINICA_BLOQUEADA){ mostrarTelaBloqueada(); return; }
  document.getElementById('hdr-nome-clinica').firstChild.textContent = CLINICA_CONFIG.nome+' ';
  document.getElementById('hdr-especialidade').textContent = '· '+CLINICA_CONFIG.especialidade;
  document.title = 'Clínica '+CLINICA_CONFIG.nome;
  const msgSuporte = encodeURIComponent(`Olá! Sou da ${CLINICA_CONFIG.nome} e preciso de ajuda com o sistema.`);
  document.getElementById('btn-suporte-wpp').href = `https://wa.me/5517982113993?text=${msgSuporte}`;
  const{data,error}=await _pedidoPacs;
  if(error){toast('Erro ao carregar','vermelho');return;}
  pacs=data||[]; window._pacsOk=true;
  try{sessionStorage.setItem('pacs_cache',JSON.stringify(pacs));}catch(e){}
  // Primeiro o que aparece na tela inicial; o resto (lista completa, relatório, aniversários...) logo depois,
  // sem travar o primeiro desenho da página.
  stats();renderHoje();renderAlertas();
  const _resto=()=>{carregarValoresProc();renderPac();renderRel();try{renderPainelFaltas();}catch(e){}initSelectAnivMes();renderAniversariantesMes();renderRetornosVencidos();renderInativas();};
  if('requestIdleCallback' in window) requestIdleCallback(_resto,{timeout:1200}); else setTimeout(_resto,0);
}

async function carregarAgenda(){
  const{data,error}=await db.from('agenda').select('*').order('hora');
  if(error){
    console.warn('[agenda]',error);
    // Mesmo com erro, renderiza com o que tem em memória
    renderCal();renderConsDia(agDia);renderConsMes();renderHoje();renderAgendaStats();renderLembretesAmanha();
    return;
  }
  consultas=data||[];renderCal();renderConsDia(agDia);renderConsMes();renderHoje();renderAgendaStats();renderLembretesAmanha();renderInativas();try{renderPainelFaltas();}catch(e){}
}

function stats(){
  document.getElementById('st-total').textContent=pacs.length;
  document.getElementById('st-aniv').textContent=pacs.filter(p=>anivHoje(p.data_nascimento)).length;
  const al=pacs.filter(p=>(p.tratamentos_adicionais||[]).some(t=>{const d=dias(t.dataRetorno);return d!==null&&d<=15&&getStatusRetorno(p,t.nome)!=='arquivado'&&!retornoAdiadoAte(p,t.nome);})).length;
  document.getElementById('st-alertas').textContent=al;
  const le=pacs.reduce((a,p)=>a+(p.lembretes||[]).filter(l=>{const d=dias(l.data);return d!==null&&d<=15;}).length,0);
  document.getElementById('st-lembr').textContent=le;
}

// RENDER HOJE
// ── Dados de exemplo (clínica nova) ──
// Clínica sem pacientes reais pode carregar uma demonstração; tudo fica marcado como exemplo
// e some com um clique. Só quem tem acesso a Configurações vê o convite.
let _exemploPerm=null;
async function renderExemplo(){
  const el=document.getElementById('sec-exemplo'); if(!el) return;
  if(_exemploPerm===null){ try{ _exemploPerm=temPermissao(await usuarioAtual(),'configuracoes'); }catch(e){ _exemploPerm=false; } }
  if(!_exemploPerm||!Array.isArray(pacs)||window._pacsOk!==true){ el.style.display='none'; return; }
  const temExemplo=pacs.some(p=>p.exemplo);
  const reais=pacs.filter(p=>!p.exemplo).length;
  if(temExemplo){
    el.style.display='block';
    el.innerHTML=`<div style="background:var(--verde-c);border:1px solid var(--verde);border-radius:12px;padding:.75rem 1rem;display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap">
      <div style="font-size:13px;color:var(--verde-e)"><b>🧪 Você está vendo dados de exemplo</b><br><span style="font-size:12px">Pacientes, consultas e lançamentos marcados como "Exemplo" para você explorar o sistema. Quando quiser começar de verdade, remova.</span></div>
      <button class="btn" style="padding:7px 14px;font-size:13px" onclick="removerExemplo()">🗑️ Remover dados de exemplo</button></div>`;
  } else if(reais===0){
    el.style.display='block';
    el.innerHTML=`<div style="background:var(--verde-c);border:1px solid var(--verde);border-radius:12px;padding:.75rem 1rem;display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap">
      <div style="font-size:13px;color:var(--verde-e)"><b>👋 Clínica nova? Conheça o sistema com dados de exemplo</b><br><span style="font-size:12px">Cria 4 pacientes, consultas e lançamentos de mentirinha (sem telefone, nada é enviado). Você remove tudo com um clique quando quiser.</span></div>
      <button class="btn pri" style="padding:7px 14px;font-size:13px" onclick="carregarExemplo()">✨ Carregar exemplo</button></div>`;
  } else { el.style.display='none'; el.innerHTML=''; }
}
async function carregarExemplo(){
  const{data,error}=await db.rpc('criar_dados_exemplo');
  if(error||!data||!data.ok){
    const m={sem_permissao:'Sem permissão.',ja_existe:'Os dados de exemplo já foram carregados.',clinica_em_uso:'Esta clínica já tem pacientes cadastrados.'};
    toast((data&&m[data.motivo])||'Não consegui carregar o exemplo — tente de novo','vermelho'); return;
  }
  toast('✨ Dados de exemplo carregados!','verde');
  await carregar(); await carregarAgenda(); try{ carregarFinanceiro(); }catch(e){}
}
async function removerExemplo(){
  if(!confirm('Remover todos os dados de exemplo? Pacientes, consultas e lançamentos marcados como "Exemplo" serão apagados (o que é real não é tocado).')) return;
  const{data,error}=await db.rpc('remover_dados_exemplo');
  if(error||!data||!data.ok){ toast('Não consegui remover — tente de novo','vermelho'); return; }
  toast('🗑️ Dados de exemplo removidos','verde');
  await carregar(); await carregarAgenda(); try{ carregarFinanceiro(); }catch(e){}
}

// ── Resposta da paciente à confirmação (WhatsApp) ──
// O webhook (Edge Function) grava agenda.paciente_resposta = 'confirmou' | 'remarcar'.
function badgeRespostaPaciente(c){
  if(c.paciente_resposta==='confirmou') return ' <span style="font-size:10px;color:var(--verde-e);font-weight:700">💬 CONFIRMOU PELO WHATSAPP</span>';
  if(c.paciente_resposta==='remarcar') return ' <span style="font-size:10px;color:#b45309;font-weight:700">🔁 PEDIU PARA REMARCAR</span>';
  return '';
}
function pedidosRemarcar(){
  return consultas.filter(c=>c.paciente_resposta==='remarcar'&&c.data>=HOJE_STR&&c.status!=='cancelado')
    .sort((a,b)=>(a.data+(a.hora||'')).localeCompare(b.data+(b.hora||'')));
}
function renderRemarcar(){
  const el=document.getElementById('sec-remarcar'); if(!el) return;
  const lista=pedidosRemarcar();
  if(!lista.length){ el.style.display='none'; el.innerHTML=''; return; }
  el.style.display='block';
  el.innerHTML=`<div style="background:var(--amarelo-c);border:1px solid var(--amarelo);border-radius:12px;padding:.75rem 1rem">
    <div style="font-size:13px;color:#7a5800;margin-bottom:.5rem"><b>🔁 ${lista.length} paciente${lista.length!==1?'s pediram':' pediu'} para remarcar pelo WhatsApp</b><br><span style="font-size:12px">Nada foi cancelado. Combine o novo horário e edite a consulta — o aviso some sozinho quando você muda o dia ou a hora.</span></div>
    ${lista.map(c=>{
      const tel=c.telefone?numeroWhatsApp(c.telefone):'';
      const msg=`Olá, ${(c.nome||'').split(' ')[0]}! Recebi seu aviso sobre a consulta de ${fDt(c.data)} às ${(c.hora||'').slice(0,5)}h. Vamos encontrar um novo horário? 😊`;
      return `<div style="background:var(--card);border:1px solid var(--borda);border-radius:10px;padding:.55rem .75rem;margin-top:6px;display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap">
        <div style="font-size:13px"><b>${escapeHtml(c.nome)}</b><br><span style="font-size:12px;color:var(--ct)">${fDt(c.data)} às ${(c.hora||'').slice(0,5)}${c.procedimento?' · '+escapeHtml(c.procedimento):''}</span></div>
        <div style="display:flex;gap:6px;flex-wrap:wrap">
          ${tel?`<a href="https://wa.me/${tel}?text=${encodeURIComponent(msg)}" target="_blank" class="btn wpp" style="padding:5px 10px;font-size:12px">📲 Chamar</a>`:''}
          <button class="btn" style="padding:5px 10px;font-size:12px" onclick="resolverRemarcar('${c.id}')">✔ Resolvido</button>
        </div></div>`;}).join('')}
  </div>`;
}
async function resolverRemarcar(id){
  const res=await db.from('agenda').update({paciente_resposta:null,paciente_respondeu_em:null}).eq('id',id).select();
  if(res.error||!res.data||!res.data.length){ toast('Não consegui atualizar — tente de novo','vermelho'); return; }
  const c=consultas.find(x=>x.id===id); if(c){ c.paciente_resposta=null; c.paciente_respondeu_em=null; }
  renderRemarcar(); renderHoje();
}

// ── Fechamento guiado: consultas passadas sem desfecho ──
function consultasSemDesfecho(){
  return consultas.filter(c=>c.data&&c.data<HOJE_STR&&['agendado','pendente','confirmado'].includes(c.status))
    .sort((a,b)=>(b.data+(b.hora||'')).localeCompare(a.data+(a.hora||'')));
}
function renderAgendaAberta(){
  const el=document.getElementById('sec-agenda-aberta'); if(!el) return;
  const lista=consultasSemDesfecho();
  if(!lista.length){ el.style.display='none'; el.innerHTML=''; fecharModalAgendaAberta(true); return; }
  el.style.display='block';
  el.innerHTML=`<div style="background:var(--amarelo-c);border:1px solid var(--amarelo);border-radius:12px;padding:.75rem 1rem;display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap">
    <div style="font-size:13px;color:#7a5800"><b>⏳ ${lista.length} consulta${lista.length!==1?'s':''} passada${lista.length!==1?'s':''} sem resultado</b><br><span style="font-size:12px">Marque se a paciente compareceu, faltou ou se foi cancelada — mantém seus números certos.</span></div>
    <button class="btn pri" style="padding:7px 14px;font-size:13px" onclick="abrirAgendaAberta()">Resolver agora</button></div>`;
  if(document.getElementById('modal-ag-aberta')?.style.display==='flex') renderListaAgendaAberta();
}
function abrirAgendaAberta(){ document.getElementById('modal-ag-aberta').style.display='flex'; renderListaAgendaAberta(); }
function fecharModalAgendaAberta(){ const m=document.getElementById('modal-ag-aberta'); if(m) m.style.display='none'; }
// Seleção em lote: marca várias consultas de uma vez (uma única gravação), com desfazer do último lote.
let _agAbertaSel=new Set(), _agAbertaMax=40, _agAbertaUndo=null;
const _ROTULO_DESFECHO={realizado:'compareceu',faltou:'faltou',cancelado:'cancelada'};
function diasDesde(dataISO){ const h=new Date(); h.setHours(0,0,0,0); return Math.floor((h-new Date(dataISO+'T12:00:00'))/86400000); }
function renderListaAgendaAberta(){
  const lista=consultasSemDesfecho(), box=document.getElementById('ag-aberta-lista');
  const ids=new Set(lista.map(c=>c.id));
  [..._agAbertaSel].forEach(i=>{ if(!ids.has(i)) _agAbertaSel.delete(i); });
  const n=_agAbertaSel.size, mostrar=lista.slice(0,_agAbertaMax);
  document.getElementById('ag-aberta-sub').textContent=lista.length?`${lista.length} pendente${lista.length!==1?'s':''} — das mais recentes para as mais antigas${lista.length>mostrar.length?` (mostrando ${mostrar.length})`:''}`:'Tudo em dia! 🎉';
  const antigas=lista.filter(c=>diasDesde(c.data)>30).length;
  const barra=lista.length?`<div id="ag-aberta-barra" style="position:sticky;top:0;background:var(--card);padding:0 0 8px;z-index:1">
      <label style="display:flex;align-items:center;gap:8px;font-size:13px;font-weight:600;margin-bottom:6px;text-transform:none;letter-spacing:0;color:inherit"><input type="checkbox" id="ag-sel-todas" style="width:22px;height:22px" onchange="agAbertaSelecionar(this.checked?'todas':'nenhuma')" ${n===lista.length?'checked':''}/> Selecionar todas (${lista.length})</label>
      ${antigas?`<button class="btn" style="padding:4px 10px;font-size:12px;margin-bottom:6px" onclick="agAbertaSelecionar('antigas')">📅 Só as com mais de 30 dias (${antigas})</button>`:''}
      <div style="display:flex;gap:6px;flex-wrap:wrap">
        <button class="btn" ${n?'':'disabled'} style="padding:6px 10px;font-size:12px;background:var(--verde);color:white;border-color:var(--verde)" onclick="resolverAgendaAbertaLote('realizado')">✅ Compareceram (${n})</button>
        <button class="btn" ${n?'':'disabled'} style="padding:6px 10px;font-size:12px" onclick="resolverAgendaAbertaLote('faltou')">❌ Faltaram (${n})</button>
        <button class="btn" ${n?'':'disabled'} style="padding:6px 10px;font-size:12px" onclick="resolverAgendaAbertaLote('cancelado')">🚫 Canceladas (${n})</button>
      </div>
      ${_agAbertaUndo?`<button class="btn" style="margin-top:6px;padding:4px 10px;font-size:12px;color:var(--vermelho)" onclick="desfazerLoteAgendaAberta()">↩ Desfazer o último lote (${_agAbertaUndo.ids.length})</button>`:''}
    </div>`:(_agAbertaUndo?`<button class="btn" style="padding:4px 10px;font-size:12px;color:var(--vermelho)" onclick="desfazerLoteAgendaAberta()">↩ Desfazer o último lote (${_agAbertaUndo.ids.length})</button>`:'');
  box.innerHTML=barra+mostrar.map(c=>{
    const [y,m,d]=c.data.split('-');
    return `<div style="border:1px solid var(--borda);border-radius:10px;padding:.6rem .75rem;margin-bottom:8px;display:flex;gap:10px">
      <input type="checkbox" aria-label="Selecionar" style="margin-top:3px;flex-shrink:0;width:22px;height:22px" ${_agAbertaSel.has(c.id)?'checked':''} onchange="agAbertaMarcar('${c.id}',this.checked)"/>
      <div style="flex:1;min-width:0">
      <div style="font-size:13px;font-weight:600">${escapeHtml(c.nome||'(sem nome)')}</div>
      <div style="font-size:12px;color:var(--ct);margin-bottom:6px">${d}/${m}/${y} ${(c.hora||'').slice(0,5)}${c.procedimento?' · '+escapeHtml(c.procedimento):''}</div>
      <div style="display:flex;gap:6px;flex-wrap:wrap">
        <button class="btn" style="padding:5px 10px;font-size:12px;background:var(--verde);color:white;border-color:var(--verde)" onclick="resolverAgendaAberta('${c.id}','realizado')">✅ Compareceu</button>
        <button class="btn" style="padding:5px 10px;font-size:12px" onclick="resolverAgendaAberta('${c.id}','faltou')">❌ Faltou</button>
        <button class="btn" style="padding:5px 10px;font-size:12px" onclick="resolverAgendaAberta('${c.id}','cancelado')">🚫 Cancelada</button>
      </div></div></div>`;
  }).join('')+(lista.length>mostrar.length?`<button class="btn" style="width:100%;margin-bottom:8px" onclick="_agAbertaMax+=40;renderListaAgendaAberta()">Mostrar mais 40</button>`:'');
}
function agAbertaMarcar(id,on){ if(on) _agAbertaSel.add(id); else _agAbertaSel.delete(id); renderListaAgendaAberta(); }
function agAbertaSelecionar(modo){
  const lista=consultasSemDesfecho();
  _agAbertaSel=new Set(modo==='nenhuma'?[]:modo==='antigas'?lista.filter(c=>diasDesde(c.data)>30).map(c=>c.id):lista.map(c=>c.id));
  renderListaAgendaAberta();
}
async function resolverAgendaAbertaLote(status){
  const abertas=new Map(consultasSemDesfecho().map(c=>[c.id,c]));
  const ids=[..._agAbertaSel].filter(id=>abertas.has(id));
  if(!ids.length) return;
  if(!confirm(`Marcar ${ids.length} consulta${ids.length!==1?'s':''} como "${_ROTULO_DESFECHO[status]}"?\n\nVocê poderá desfazer logo em seguida.`)) return;
  const anterior={}; ids.forEach(id=>{ anterior[id]=abertas.get(id).status; });
  const feitos=[];
  for(let i=0;i<ids.length;i+=50){
    const parte=ids.slice(i,i+50);
    const res=await db.from('agenda').update({status}).in('id',parte).select('id');
    if(res.error){ console.warn('[lote-agenda]',res.error); break; }
    (res.data||[]).forEach(r=>feitos.push(r.id));
  }
  feitos.forEach(id=>{ const c=consultas.find(x=>x.id===id); if(c) c.status=status; });
  _agAbertaSel=new Set();
  if(feitos.length){
    _agAbertaUndo={ids:feitos,anterior,status};
    await logAuditoria('Consultas passadas fechadas em lote',`${feitos.length} → ${status}`,null);
  }
  toast(feitos.length===ids.length?`${feitos.length} consulta${feitos.length!==1?'s':''} fechada${feitos.length!==1?'s':''} ✓`:`Fechei ${feitos.length} de ${ids.length} — tente de novo nas restantes`,feitos.length===ids.length?'verde':'vermelho');
  renderAgendaAberta(); renderListaAgendaAberta(); renderHoje(); try{renderCal();renderConsDia(agDia);renderConsMes();renderAgendaStats();}catch(e){}
}
async function desfazerLoteAgendaAberta(){
  const u=_agAbertaUndo; if(!u) return;
  const porStatus={}; u.ids.forEach(id=>{ (porStatus[u.anterior[id]]=porStatus[u.anterior[id]]||[]).push(id); });
  for(const [st,lista] of Object.entries(porStatus)){
    for(let i=0;i<lista.length;i+=50){
      const parte=lista.slice(i,i+50);
      const res=await db.from('agenda').update({status:st}).in('id',parte).select('id');
      if(res.error){ toast('Não consegui desfazer tudo — tente de novo','vermelho'); return; }
      parte.forEach(id=>{ const c=consultas.find(x=>x.id===id); if(c) c.status=st; });
    }
  }
  await logAuditoria('Lote de consultas desfeito',`${u.ids.length} voltaram para pendente`,null);
  _agAbertaUndo=null;
  toast('Lote desfeito ✓','verde');
  renderAgendaAberta(); renderListaAgendaAberta(); renderHoje(); try{renderCal();renderConsDia(agDia);renderConsMes();renderAgendaStats();}catch(e){}
}
async function resolverAgendaAberta(id,status){
  const res=await db.from('agenda').update({status}).eq('id',id).select();
  if(res.error||!res.data||!res.data.length){ toast('Não consegui atualizar — tente de novo','vermelho'); return; }
  const c=consultas.find(x=>x.id===id); if(c) c.status=status;
  await logAuditoria('Consulta passada fechada',`${c?.nome||id} → ${status} · ${c?.data||''} ${(c?.hora||'').slice(0,5)}`,c?.paciente_id||null);
  renderAgendaAberta(); renderHoje(); try{renderCal();renderConsDia(agDia);renderConsMes();renderAgendaStats();}catch(e){}
}

// ── Painel de faltas e retornos por procedimento ──
// Só conta consultas já fechadas (compareceu / faltou). Cancelada não entra na taxa de falta.
function calcularPainelFaltas(cons,dias,hojeISO,hojeDate){
  const corte=new Date(hojeDate); corte.setDate(corte.getDate()-dias);
  const corteISO=_dataLocalISO(corte);
  const fech=cons.filter(c=>c.data&&c.data>=corteISO&&c.data<hojeISO&&(c.status==='realizado'||c.status==='faltou'));
  const faltou=fech.filter(c=>c.status==='faltou').length;
  const agrupa=(chaveFn)=>{ const m={}; fech.forEach(c=>{ const k=chaveFn(c); if(!k) return; (m[k]=m[k]||{total:0,faltas:0}); m[k].total++; if(c.status==='faltou') m[k].faltas++; }); return m; };
  const porProc=agrupa(c=>(c.procedimento||'').trim()||'(sem procedimento)');
  const DIAS=['Domingo','Segunda','Terça','Quarta','Quinta','Sexta','Sábado'];
  const porDia=agrupa(c=>DIAS[new Date(c.data+'T12:00:00').getDay()]);
  const reincidentes={}; fech.filter(c=>c.status==='faltou').forEach(c=>{ const k=c.paciente_id||c.nome; if(!k) return; (reincidentes[k]=reincidentes[k]||{nome:c.nome,id:c.paciente_id,faltas:0}).faltas++; });
  return { total:fech.length, faltou, taxa:fech.length?faltou/fech.length:0, porProc, porDia, reincidentes:Object.values(reincidentes).filter(r=>r.faltas>=2).sort((a,b)=>b.faltas-a.faltas) };
}
function retornosVencidosPorProcedimento(lista){
  const m={};
  (lista||[]).forEach(p=>(p.tratamentos_adicionais||[]).forEach(t=>{
    const d=dias(t.dataRetorno);
    if(d===null||d>=0) return;
    if(getStatusRetorno(p,t.nome)==='arquivado') return;
    m[t.nome]=(m[t.nome]||0)+1;
  }));
  return m;
}
function renderPainelFaltas(){
  const el=document.getElementById('painel-faltas'); if(!el) return;
  const n=parseInt(document.getElementById('pf-periodo')?.value||90);
  const r=calcularPainelFaltas(consultas||[],n,HOJE_STR,new Date());
  const pct=v=>(v*100).toFixed(0)+'%';
  const barra=(ob)=>Object.entries(ob).filter(([,v])=>v.total>=2).sort((a,b)=>b[1].total-a[1].total).slice(0,8).map(([k,v])=>{
    const t=v.faltas/v.total, cor=t>=.25?'var(--vermelho)':t>=.12?'#c2570c':'var(--verde)';
    return `<div style="display:flex;align-items:center;gap:8px;font-size:12.5px;margin-bottom:5px"><div style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(k)}</div><div style="width:90px;height:8px;background:var(--borda);border-radius:4px;overflow:hidden"><div style="width:${Math.min(100,t*100*2)}%;height:100%;background:${cor}"></div></div><div style="width:92px;text-align:right;color:var(--ct)">${pct(t)} <span style="font-size:11px">(${v.faltas}/${v.total})</span></div></div>`;
  }).join('')||'<div style="font-size:12px;color:var(--ct)">Poucos dados no período.</div>';
  const ret=Object.entries(retornosVencidosPorProcedimento(pacs)).sort((a,b)=>b[1]-a[1]).slice(0,8);
  el.innerHTML=r.total?`
    <div style="display:flex;gap:10px;flex-wrap:wrap;margin-bottom:12px">
      <div style="flex:1;min-width:120px;background:var(--bg);border-radius:10px;padding:10px"><div style="font-size:22px;font-weight:700">${pct(r.taxa)}</div><div style="font-size:12px;color:var(--ct)">taxa de falta</div></div>
      <div style="flex:1;min-width:120px;background:var(--bg);border-radius:10px;padding:10px"><div style="font-size:22px;font-weight:700">${r.faltou}</div><div style="font-size:12px;color:var(--ct)">faltas em ${r.total} consultas</div></div>
    </div>
    <div style="font-size:12px;font-weight:700;margin:8px 0 6px">Por procedimento</div>${barra(r.porProc)}
    <div style="font-size:12px;font-weight:700;margin:12px 0 6px">Por dia da semana</div>${barra(r.porDia)}
    ${r.reincidentes.length?`<div style="font-size:12px;font-weight:700;margin:12px 0 6px">Pacientes com 2 ou mais faltas</div>${r.reincidentes.slice(0,8).map(x=>`<div style="font-size:12.5px;margin-bottom:4px">${x.id?`<a href="paciente.html?id=${x.id}">${escapeHtml(x.nome||'')}</a>`:escapeHtml(x.nome||'')} · ${x.faltas} faltas</div>`).join('')}`:''}`
    :'<div style="font-size:12.5px;color:var(--ct)">Nenhuma consulta fechada neste período. Feche as pendentes na tela inicial para ver os números.</div>';
  const mot=Object.entries(contarMotivosDispensa(pacs,HOJE_STR)).sort((a,b)=>b[1]-a[1]);
  el.innerHTML+=mot.length?`<div style="font-size:12px;font-weight:700;margin:12px 0 6px">Retornos dispensados por motivo (12 meses)</div>${mot.map(([k,v])=>`<div style="display:flex;justify-content:space-between;font-size:12.5px;margin-bottom:4px"><span>${escapeHtml(k)}</span><b>${v}</b></div>`).join('')}`:'';
  el.innerHTML+=`<div style="font-size:12px;font-weight:700;margin:12px 0 6px">Retornos vencidos por procedimento</div>${ret.length?ret.map(([k,v])=>`<div style="display:flex;justify-content:space-between;font-size:12.5px;margin-bottom:4px"><span>${escapeHtml(k)}</span><b>${v}</b></div>`).join(''):'<div style="font-size:12px;color:var(--ct)">Nenhum retorno vencido. 🎉</div>'}`;
}

// Faturamento bruto x líquido (descontando a taxa da maquininha, quando configurada).
// Só conta recebimentos já recebidos; lançamentos sem valor_liquido entram pelo valor cheio.
function resumoLiquido(lancs){
  let bruto=0, liquido=0, qtdCartao=0;
  (lancs||[]).forEach(l=>{
    if(l.status!=='recebido') return;
    const v=Number(l.valor)||0;
    bruto+=v;
    if(l.valor_liquido!=null){ liquido+=Number(l.valor_liquido)||0; qtdCartao++; }
    else liquido+=v;
  });
  const arred=n=>Math.round(n*100)/100;
  return { bruto:arred(bruto), liquido:arred(liquido), taxas:arred(bruto-liquido), qtdCartao };
}

function renderHoje(){
  renderAgendaAberta(); renderExemplo(); renderRemarcar();
  // Consultas hoje
  const ch=consultas.filter(c=>c.data===HOJE_STR&&c.status!=='cancelado').sort((a,b)=>a.hora.localeCompare(b.hora));
  const real=ch.filter(c=>c.status==='realizado').length;
  const falt=ch.filter(c=>c.status==='faltou').length;
  const pend=ch.filter(c=>c.status!=='realizado'&&c.status!=='faltou').length;
  document.getElementById('l-cons-hoje').innerHTML=(ch.length===0
    ?`<div class="empty" style="padding:1rem"><div class="empty-icon">📋</div><p>Nenhuma consulta hoje.</p></div>`
    :ch.map(c=>{
      const tel=c.telefone?numeroWhatsApp(c.telefone):'';
      const isReal=c.status==='realizado', isFalt=c.status==='faltou';
      const cls=isReal?'real':isFalt?'faltou':'';
      return`<div class="ci ${cls}" data-cid="${c.id}">
        <div class="ch">${c.hora.slice(0,5)}</div>
        <div style="flex:1">
          <div class="cn">${escapeHtml(c.nome)}${isReal?' <span style="font-size:10px;color:var(--verde-e);font-weight:700">✅ REALIZADO</span>':isFalt?' <span style="font-size:10px;color:var(--ct);font-weight:700">❌ FALTOU</span>':''}${badgeRespostaPaciente(c)}</div>
          <div class="cd">${escapeHtml(c.procedimento)}${c.telefone?' · '+escapeHtml(c.telefone):''}</div>
        </div>
        <div class="ca">
          ${tel&&!isReal&&!isFalt?`<a href="https://wa.me/${tel}?text=${encodeURIComponent(msgConsulta(c))}" target="_blank" class="btn wpp" aria-label="Enviar WhatsApp" title="Enviar WhatsApp">💬</a>`:''}
          ${c.telefone&&(isReal||isFalt)?`<button class="btn" style="padding:5px 8px;font-size:12px;background:#EBF5FB;color:#1565C0;border-color:#90CAF9" title="Informativo pós-procedimento" onclick="posProcCard(this)" data-nome="${encodeURIComponent(c.nome)}" data-tel="${encodeURIComponent(c.telefone||'')}" data-proc="${encodeURIComponent(c.procedimento||'')}">📲</button>`:''}
          ${c.paciente_id?`<a href="paciente.html?id=${c.paciente_id}" class="btn" aria-label="Abrir ficha do paciente" style="padding:5px 8px;font-size:12px;background:var(--verde-c);color:var(--verde-e);border-color:var(--verde)" title="Abrir ficha do paciente">👤</a>`:''}
          ${!isReal&&!isFalt
            ?`<button class="btn" aria-label="Marcar como realizado" style="padding:5px 9px;font-size:12px;background:var(--verde);color:white;border-color:var(--verde)" onclick="marcarStatus('${c.id}','realizado')" title="Marcar como realizado">✅</button><button class="btn" aria-label="Paciente faltou" style="padding:5px 9px;font-size:12px" onclick="marcarStatus('${c.id}','faltou')" title="Paciente faltou">❌</button>`
            :`<button class="btn btn-desfazer" aria-label="Desfazer status — voltar para pendente" style="padding:5px 10px;font-size:12px;font-weight:600;background:var(--amarelo-c);color:#7a5800;border-color:var(--amarelo)" onclick="marcarStatus('${c.id}','pendente')" title="Marcou errado? Clique para voltar a pendente">↩ Desfazer</button>`}
          <button class="btn btn-vincular" aria-label="${c.paciente_id?'Substituir vínculo':'Vincular ao cadastro'}" style="padding:5px 8px;font-size:12px;background:var(--amarelo-c);color:#7a5800;border-color:var(--amarelo)" onclick='abrirVincular(${J(c)})' title="${c.paciente_id?'Substituir vínculo':'Vincular ao cadastro'}">🔗</button>
        </div>
      </div>`;
    }).join('')
  )+(ch.length>0?`<div style="display:flex;gap:8px;align-items:center;padding:8px 4px;font-size:12px;flex-wrap:wrap">
      <span style="color:var(--verde-e);font-weight:600">✅ ${real} realizada${real!==1?'s':''}</span>
      <span style="color:var(--ct)">❌ ${falt} faltou${falt!==1?'s':''}</span>
      <span style="color:var(--ct)">⏳ ${pend} pendente${pend!==1?'s':''}</span>
      ${pend>0?`<button class="btn" aria-label="Marcar todas as pendentes como faltou" style="margin-left:auto;font-size:11px;padding:4px 10px;background:var(--verde-c);color:var(--verde-e);border-color:var(--verde)" onclick="fecharDia()" title="Marcar todas as pendentes como faltou">🔒 Fechar dia</button>`:'<span style="margin-left:auto;font-size:11px;color:var(--verde-e);font-weight:600">✅ Dia encerrado</span>'}
    </div>`:'');

  // Consultas amanhã
  const ca=consultas.filter(c=>c.data===AMANHA_STR&&c.status!=='cancelado').sort((a,b)=>a.hora.localeCompare(b.hora));
  document.getElementById('l-cons-amanha').innerHTML=ca.length===0
    ?`<div class="empty" style="padding:1rem"><div class="empty-icon">📋</div><p>Nenhuma consulta amanhã.</p></div>`
    :ca.map(c=>{const tel=c.telefone?numeroWhatsApp(c.telefone):'';const conf=c.status==='confirmado';return`<div class="ci" data-cid="${c.id}"><div class="ch">${c.hora.slice(0,5)}</div><div style="flex:1"><div class="cn">${escapeHtml(c.nome)}${badgeRespostaPaciente(c)}</div><div class="cd">${escapeHtml(c.procedimento)}${c.telefone?' · '+escapeHtml(c.telefone):''}</div></div><div class="ca">${tel?`<a href="https://wa.me/${tel}?text=${encodeURIComponent(msgConsulta(c))}" target="_blank" class="btn wpp" aria-label="Enviar WhatsApp">💬 Confirmar</a>`:''}<button class="btn" aria-label="${conf?'Confirmada — clique para desfazer':'Marcar como confirmada'}" style="padding:6px 9px;font-size:12px;background:${conf?'var(--verde)':'var(--bg)'};color:${conf?'white':'var(--ct)'};border-color:${conf?'var(--verde)':'var(--borda)'}" onclick="confirmarConsulta('${c.id}')" title="${conf?'Confirmada — clique para desfazer':'Marcar como confirmada'}">${conf?'✅':'⬜'}</button> ${c.paciente_id?`<a href="paciente.html?id=${c.paciente_id}" class="btn" style="padding:6px 9px;font-size:12px;background:var(--verde-c);color:var(--verde-e);border-color:var(--verde);font-weight:600">Ficha</a>`:''}<button class="btn btn-vincular" aria-label="${c.paciente_id?'Substituir vínculo':'Vincular ao cadastro'}" style="padding:6px 9px;font-size:12px;background:var(--amarelo-c);color:#7a5800;border-color:var(--amarelo)" onclick='abrirVincular(${J(c)})' title="${c.paciente_id?'Substituir vínculo':'Vincular ao cadastro'}">🔗</button></div></div>`;}).join('');

  // Verificações
  const vers=[];
  pacs.forEach(p=>(p.atendimentos||[]).forEach(a=>{if(a.verificacaoData){const d=dias(a.verificacaoData);if(d!==null&&d<=3&&d>=-2)vers.push({p,a,d});}}) );
  document.getElementById('l-verificacoes').innerHTML=vers.length===0
    ?`<div class="empty" style="padding:1rem"><div class="empty-icon">🔬</div><p>Nenhuma verificação nos próximos dias.</p></div>`
    :vers.map(({p,a,d})=>{const tel=numeroWhatsApp(p.telefone);const txt=d<0?`${Math.abs(d)}d atrasada`:d===0?'Hoje!':` em ${d}d`;return`<div class="ai ver"><div><div class="an">🔬 ${escapeHtml(p.nome)}</div><div class="ad">${a.trats?.map(t=>t.nome).join(', ')||''} · ${escapeHtml(p.telefone)}</div></div><div class="aa"><span class="ab">${txt}</span><a href="https://wa.me/${tel}?text=${encodeURIComponent(msgVerificacao(p,a.trats?.map(t=>t.nome).join(', ')||'procedimento'))}" target="_blank" class="btn wpp">💬 WhatsApp</a><a href="paciente.html?id=${p.id}" class="btn" aria-label="Abrir ficha do paciente" style="font-size:12px;padding:7px 10px;background:var(--verde-c);color:var(--verde-e);border-color:var(--verde);font-weight:600">👤 Ficha</a></div></div>`;}).join('');

  // Aniversários
  const anivs=pacs.filter(p=>anivHoje(p.data_nascimento));
  document.getElementById('l-aniv').innerHTML=anivs.length===0
    ?`<div class="empty" style="padding:1rem"><div class="empty-icon">🎂</div><p>Nenhum aniversariante hoje.</p></div>`
    :anivs.map(p=>`<div class="ai anv"><div><div class="an">🎂 ${escapeHtml(p.nome)}</div><div class="ad">${escapeHtml(p.telefone)}</div></div><div class="aa"><span class="ab">Aniversário hoje!</span><button class="btn anv" aria-label="Parabenizar aniversário" onclick='abrAniv(${J(p)})'>🎉 Parabenizar</button><a href="paciente.html?id=${p.id}" class="btn" aria-label="Abrir ficha do paciente" style="padding:7px 11px;font-size:12px;background:var(--verde-c);color:var(--verde-e);border-color:var(--verde);font-weight:600">👤 Ficha</a></div></div>`).join('');

  // Lembretes
  const lems=[];pacs.forEach(p=>(p.lembretes||[]).forEach(l=>{const d=dias(l.data);if(d!==null&&d<=15&&(l.recado||l.texto))lems.push({...l,_p:p,_d:d});}));lems.sort((a,b)=>a._d-b._d);
  document.getElementById('l-lembr').innerHTML=lems.length===0
    ?`<div class="empty" style="padding:1rem"><div class="empty-icon">📌</div><p>Nenhum lembrete nos próximos 15 dias.</p></div>`
    :lems.map(l=>{const cls=l._d<=0?'urg':'lem';const txt=l._d<0?`${Math.abs(l._d)}d atrasado`:l._d===0?'Hoje!':`em ${l._d}d`;const icone=l.tipo==='cobranca'?'💰':'📌';const recadoTxt=l.recado||l.texto||'';return`<div class="ai ${cls}"><div style="flex:1"><div class="an">${icone} ${l._p.nome}</div><div class="ad">${recadoTxt}</div></div><div class="aa"><span class="ab">${txt}</span>${l.tipo==='cobranca'?`<button class="btn" style="font-size:12px;padding:7px 10px;background:var(--verde-c);color:var(--verde-e);border-color:var(--verde)" onclick="abrAtend(${J(l._p)})">💰 Ver</button>`:''}<a href="paciente.html?id=${l._p.id}" class="btn" aria-label="Abrir ficha do paciente" style="font-size:12px;padding:7px 10px;background:var(--verde-c);color:var(--verde-e);border-color:var(--verde);font-weight:600">👤 Ficha</a><button class="btn" style="font-size:12px;padding:7px 10px;color:var(--vermelho)" onclick="delLembr('${l._p.id}','${l.id}')">✓ Feito</button></div></div>`;}).join('');

  // Retornos
  const rets=[];pacs.forEach(p=>(p.tratamentos_adicionais||[]).forEach(t=>{const d=dias(t.dataRetorno);if(d!==null&&d<=15&&getStatusRetorno(p,t.nome)!=='arquivado')rets.push({...p,_t:t,_d:d});}));rets.sort((a,b)=>a._d-b._d);
  document.getElementById('l-ret-hoje').innerHTML=rets.length===0
    ?`<div class="empty" style="padding:1rem"><div class="empty-icon">✅</div><p>Nenhum retorno nos próximos 15 dias.</p></div>`
    :rets.map(p=>cardAlerta(p,p._d,p._t.nome)).join('');
}

// ── ENVIAR LEMBRETES DE HOJE VIA WHATSAPP (Evolution API) ──
async function enviarLembretesHojeWhatsApp(){
  const hojeItens=[];
  pacs.forEach(p=>(p.tratamentos_adicionais||[]).forEach(t=>{
    const d=dias(t.dataRetorno);
    if(d===0&&getStatusRetorno(p,t.nome)!=='arquivado') hojeItens.push({p,t});
  }));

  if(!hojeItens.length){toast('Nenhum retorno vence hoje','vermelho');return;}
  if(!confirm(`Enviar lembrete via WhatsApp para ${hojeItens.length} paciente(s) com retorno hoje?`)) return;

  const auth=JSON.parse(localStorage.getItem('clinica_auth')||'{}');
  if(!auth.access_token){toast('Sessão expirada, faça login novamente','vermelho');return;}

  let ok=0,erros=0;
  for(const {p} of hojeItens){
    const tel=(p.telefone||'').replace(/\D/g,'');
    if(!tel){erros++;continue;}
    try{
      const res=await fetch(`${SB_URL}/functions/v1/whatsapp-enviar`,{
        method:'POST',
        headers:{'Content-Type':'application/json','Authorization':`Bearer ${auth.access_token}`,'apikey':SB_KEY},
        body:JSON.stringify({paciente_id:p.id,numero:numeroWhatsApp(tel),texto:msgRetorno(p)})
      });
      if(res.ok) ok++; else erros++;
    }catch(e){erros++;}
    await new Promise(r=>setTimeout(r,1200));
  }

  toast(`${ok} lembrete(s) enviado(s)${erros?`, ${erros} com erro`:''}`,erros&&!ok?'vermelho':'verde');
}

// ── ENVIAR CONFIRMAÇÃO DE CONSULTA (WhatsApp real, com confirmação antes) ──
async function enviarConfirmacaoConsulta(c){
  if(!c.telefone){toast('Paciente sem telefone cadastrado','vermelho');return;}
  if(!confirm(`Enviar confirmação de consulta via WhatsApp pra ${c.nome}?`)) return;

  const auth=JSON.parse(localStorage.getItem('clinica_auth')||'{}');
  if(!auth.access_token){toast('Sessão expirada, faça login novamente','vermelho');return;}

  const tel=numeroWhatsApp(c.telefone);
  try{
    const res=await fetch(`${SB_URL}/functions/v1/whatsapp-enviar`,{
      method:'POST',
      headers:{'Content-Type':'application/json','Authorization':`Bearer ${auth.access_token}`,'apikey':SB_KEY},
      body:JSON.stringify({paciente_id:c.paciente_id||null,numero:tel,texto:msgConsulta(c)})
    });
    const d=await res.json();
    if(!res.ok){toast('Erro ao enviar: '+(d.error||'falha desconhecida'),'vermelho');return;}
    toast('Mensagem enviada ✅','verde');
  }catch(e){
    toast('Erro de conexão ao enviar','vermelho');
  }
}

// ── ENVIAR CONFIRMAÇÃO PRA TODO MUNDO DO DIA (agenda) ──
async function enviarConfirmacoesDoDia(){
  const doDia=consultas.filter(c=>c.data===agDia&&c.status!=='cancelado'&&c.status!=='bloqueado');
  const comTel=doDia.filter(c=>c.telefone);
  if(!comTel.length){toast('Nenhum paciente com telefone nesse dia','vermelho');return;}
  const lbl=document.getElementById('ag-dia-lbl')?.textContent||agDia;
  if(!confirm(`Enviar confirmação de consulta via WhatsApp pra ${comTel.length} paciente(s) de ${lbl}?`)) return;

  const auth=JSON.parse(localStorage.getItem('clinica_auth')||'{}');
  if(!auth.access_token){toast('Sessão expirada, faça login novamente','vermelho');return;}

  let ok=0,erros=0;
  for(const c of comTel){
    const tel=numeroWhatsApp(c.telefone);
    try{
      const res=await fetch(`${SB_URL}/functions/v1/whatsapp-enviar`,{
        method:'POST',
        headers:{'Content-Type':'application/json','Authorization':`Bearer ${auth.access_token}`,'apikey':SB_KEY},
        body:JSON.stringify({paciente_id:c.paciente_id||null,numero:tel,texto:msgConsulta(c)})
      });
      if(res.ok) ok++; else erros++;
    }catch(e){erros++;}
    await new Promise(r=>setTimeout(r,1200));
  }
  toast(`${ok} confirmação(ões) enviada(s)${erros?`, ${erros} com erro`:''}`,erros&&!ok?'vermelho':'verde');
}

setTimeout(injetarBtnFicha,300);
  setTimeout(injetarBtnFicha,1200);
  renderAlertasFinHoje();

// ── ALERTAS FINANCEIROS NA TELA HOJE ──
async function renderAlertasFinHoje(){
  const el=document.getElementById('l-fin-hoje');
  if(!el) return;
  const hoje=new Date();
  const ini=new Date(hoje);ini.setDate(ini.getDate()-3); // 3 dias antes
  const fim=new Date(hoje);fim.setDate(fim.getDate()+7); // 7 dias depois
  const{data}=await db.from('financeiro').select('*')
    .eq('tipo','receita').eq('status','pendente')
    .gte('data',ini.toISOString().split('T')[0])
    .lte('data',fim.toISOString().split('T')[0])
    .order('data',{ascending:true});
  if(!data||!data.length){el.innerHTML='<div class="empty" style="padding:8px"><p>Nenhum valor a receber nos próximos 7 dias.</p></div>';return;}
  el.innerHTML=data.map(l=>{
    const d=dias(l.data);
    const urgente=d<=0;
    return `<div class="ai ${urgente?'urg':'lem'}" style="margin-bottom:6px">
      <div style="flex:1">
        <div class="an">💰 ${escapeHtml(l.descricao)}</div>
        <div class="ad">${urgente?`${Math.abs(d)}d atrasado`:(d===0?'Vence hoje!':`Vence em ${d}d`)} · ${fmtBRL(l.valor)}</div>
      </div>
      <div class="aa">
        <button class="btn" style="padding:6px 10px;font-size:12px;background:var(--amarelo);color:white;border-color:var(--amarelo)" onclick="abrirMarcarRecebido('${l.id}',${parseFloat(l.valor)||0})">⏳ Marcar recebido</button>
        ${l.paciente_id?`<a href="paciente.html?id=${l.paciente_id}" class="btn" aria-label="Abrir ficha do paciente" style="padding:6px 10px;font-size:12px;background:var(--verde-c);color:var(--verde-e);border-color:var(--verde);font-weight:600">👤 Ficha</a>`:''}
      </div>
    </div>`;
  }).join('');
}

// STATUS DE RETORNO
// Adiar um alerta guarda a data em retornos_status["<id>_<tratamento>__ate"]; quando a data chega o alerta volta sozinho.
function retornoAdiadoAte(p,nomeTrat){ const v=(p.retornos_status||{})[`${p.id}_${nomeTrat}__ate`]; return v&&v>HOJE_STR?v:null; }
function getStatusRetorno(p, nomeTrat) {
  const chave = `${p.id}_${nomeTrat}`;
  const status = (p.retornos_status||{})[chave];
  return status || 'pendente';
}

async function setStatusRetorno(pacId, nomeTrat, status) {
  const p = pacs.find(x=>x.id===pacId);
  if(!p) return;
  const rs = {...(p.retornos_status||{})};
  const chave = `${pacId}_${nomeTrat}`;
  if(status === 'confirmado') {
    // Retorno confirmado: limpar dataRetorno do tratamento
    delete rs[chave];
    const trats = (p.tratamentos_adicionais||[]).map(t=>t.nome===nomeTrat?{...t,dataRetorno:null}:t);
    const {error} = await db.from('pacientes').update({retornos_status:rs, tratamentos_adicionais:trats}).eq('id',pacId);
    if(error){toast('Erro','vermelho');return;}
    toast('Retorno confirmado! ✅','verde');
  } else {
    rs[chave] = status;
    const {error} = await db.from('pacientes').update({retornos_status:rs}).eq('id',pacId);
    if(error){toast('Erro','vermelho');return;}
    if(status==='aguardando') toast('Mensagem marcada como enviada 💬','verde');
  }
  carregar();
}


// ── ARQUIVAR ALERTA ──
// ── Adiar / dispensar alerta de retorno ──
const MOTIVOS_DISPENSA=['Paciente não quer mais','Mudou de cidade','Já retornou em outro lugar','Já retornou (não foi registrado)','Sem contato / número errado','Outro'];
let _adiarAlvo=null, _valoresProc=null;
function normProc(n){ return String(n||'').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'').trim().split(/[\s(]+/)[0]||''; }
// valor médio cobrado por procedimento (primeira palavra do nome: "Botox", "Botox (toxina...)" e "botox " contam juntos)
function calcularValoresProc(itens){
  const acc={}; (itens||[]).forEach(i=>{ const k=normProc(i.procedimento), v=Number(i.valor); if(k&&v>0){ (acc[k]=acc[k]||{s:0,n:0}); acc[k].s+=v; acc[k].n++; } });
  const out={}; Object.entries(acc).forEach(([k,a])=>{ out[k]=a.s/a.n; }); return out;
}
function valorMedioProc(nome){ return (_valoresProc&&_valoresProc[normProc(nome)])||0; }
async function carregarValoresProc(){
  const{data,error}=await db.from('plano_itens').select('procedimento,valor').gt('valor',0).limit(1000);
  if(error){ console.warn('[valores-proc]',error); return; }
  _valoresProc=calcularValoresProc(data); try{renderAlertas();}catch(e){}
}
function abrirAdiarAlerta(pacId,nome){
  const p=pacs.find(x=>x.id===pacId); if(!p) return;
  _adiarAlvo={pacId,nome};
  document.getElementById('adiar-titulo').textContent=`${p.nome} · ${nome}`;
  document.getElementById('adiar-motivo').innerHTML='<option value="">Escolha o motivo…</option>'+MOTIVOS_DISPENSA.map(m=>`<option>${m}</option>`).join('');
  document.getElementById('adiar-data').value=''; document.getElementById('adiar-data').min=_dataLocalISO(new Date(Date.now()+86400000));
  document.getElementById('modal-adiar').style.display='flex';
}
function fecharAdiarAlerta(){ document.getElementById('modal-adiar').style.display='none'; _adiarAlvo=null; }
async function gravarRetornoExtra(pacId,mudancas,apagar){
  const p=pacs.find(x=>x.id===pacId); if(!p) return false;
  const rs={...(p.retornos_status||{}),...mudancas}; (apagar||[]).forEach(k=>delete rs[k]);
  const{error}=await db.from('pacientes').update({retornos_status:rs}).eq('id',pacId);
  if(error){ toast('Não consegui salvar — tente de novo','vermelho'); return false; }
  p.retornos_status=rs; return true;
}
async function adiarAlerta(diasAdiar){
  if(!_adiarAlvo) return;
  const{pacId,nome}=_adiarAlvo; const p=pacs.find(x=>x.id===pacId);
  let ate;
  if(diasAdiar){ const d=new Date(); d.setDate(d.getDate()+diasAdiar); ate=_dataLocalISO(d); }
  else { ate=document.getElementById('adiar-data').value; if(!ate||ate<=HOJE_STR){ toast('Escolha uma data futura','vermelho'); return; } }
  const chave=`${pacId}_${nome}`;
  if(!await gravarRetornoExtra(pacId,{[chave+'__ate']:ate,[chave+'__adiado_em']:HOJE_STR})) return;
  await logAuditoria('Retorno adiado',`${p?.nome||pacId} · ${nome} até ${ate}`,pacId);
  fecharAdiarAlerta(); stats(); renderAlertas(); toast(`Alerta adiado até ${fDt(ate)} ⏸`,'verde');
}
async function dispensarAlerta(){
  if(!_adiarAlvo) return;
  const motivo=document.getElementById('adiar-motivo').value;
  if(!motivo){ toast('Escolha o motivo para dispensar','vermelho'); return; }
  const{pacId,nome}=_adiarAlvo; const p=pacs.find(x=>x.id===pacId); const chave=`${pacId}_${nome}`;
  if(!await gravarRetornoExtra(pacId,{[chave]:'arquivado',[chave+'__motivo']:motivo,[chave+'__motivo_em']:HOJE_STR},[chave+'__ate'])) return;
  await logAuditoria('Retorno dispensado',`${p?.nome||pacId} · ${nome} — ${motivo}`,pacId);
  fecharAdiarAlerta(); stats(); renderAlertas(); try{renderPainelFaltas();}catch(e){} toast('Alerta dispensado ✓','verde');
}
async function voltarAlertaAdiado(pacId,nome){
  const chave=`${pacId}_${nome}`;
  if(!await gravarRetornoExtra(pacId,{},[chave+'__ate'])) return;
  stats(); renderAlertas(); toast('Alerta de volta à lista ✓','verde');
}
// quantos retornos foram dispensados em cada motivo (últimos 12 meses)
function contarMotivosDispensa(lista,hojeISO){
  const lim=new Date(hojeISO+'T12:00:00'); lim.setDate(lim.getDate()-365); const limISO=lim.toISOString().split('T')[0];
  const m={}; (lista||[]).forEach(p=>{ const rs=p.retornos_status||{}; Object.keys(rs).forEach(k=>{ if(k.endsWith('__motivo')&&(rs[k.replace('__motivo','__motivo_em')]||'9999')>=limISO) m[rs[k]]=(m[rs[k]]||0)+1; }); });
  return m;
}
async function arquivarAlerta(pacId, nomeTrat){
  if(!confirm('Arquivar este alerta? O paciente não aparecerá mais nos alertas de retorno.')) return;
  const p = pacs.find(x=>x.id===pacId);
  if(!p) return;
  // Marcar o tratamento como arquivado usando retornos_status
  const chave = `${pacId}_${nomeTrat}`;
  const status = p.retornos_status||{};
  status[chave] = 'arquivado';
  const{error:eRetArq}=await db.from('pacientes').update({retornos_status:status}).eq('id',pacId);
  if(eRetArq){toast('Erro ao arquivar alerta','vermelho');return;}
  // Atualizar local
  p.retornos_status = status;
  toast('Alerta arquivado ✓','verde');
  carregar();
}

function cardAlerta(p, d, nomeTrat) {
  const status = getStatusRetorno(p, nomeTrat);
  const cls = status==='aguardando' ? 'agua' : (d<=5||d<0 ? 'urg' : 'ate');
  const txt = d<0 ? `${Math.abs(d)}d atrasado` : d===0 ? 'Hoje!' : `em ${d}d`;
  const statusBadge = status==='aguardando'
    ? `<span class="ab" style="background:var(--azul-c);color:var(--azul)">💬 Msg enviada</span>`
    : `<span class="ab">${txt}</span>`;
 const botoes = status==='aguardando'
    ? `<button class="btn" aria-label="Confirmar" style="padding:7px 11px;font-size:12px;color:var(--verde);border-color:var(--verde)" onclick='setStatusRetorno(${J(p.id)},${J(nomeTrat)},"confirmado")'>✅ Retornou</button>
       <button class="btn" aria-label="Desfazer" style="padding:7px 11px;font-size:12px;color:var(--vermelho)" onclick='setStatusRetorno(${J(p.id)},${J(nomeTrat)},"pendente")'>↩ Reabrir</button>
       <a href="paciente.html?id=${p.id}" class="btn" aria-label="Abrir ficha do paciente" style="padding:7px 11px;font-size:12px;background:var(--verde-c);color:var(--verde-e);border-color:var(--verde);font-weight:600">👤 Ficha</a>`
    : `<button class="btn wpp" aria-label="Lembrete de retorno" onclick='abrRet(${J(p)},${J(nomeTrat)})'>🔔 WhatsApp</button>
       <button class="btn" aria-label="Adiar ou dispensar alerta" style="padding:7px 11px;font-size:12px;color:var(--ct);opacity:.7" onclick='abrirAdiarAlerta(${J(p.id)},${J(nomeTrat)})' title="Adiar ou dispensar">⏸ Adiar</button>
       <a href="paciente.html?id=${p.id}" class="btn" aria-label="Abrir ficha do paciente" style="padding:7px 11px;font-size:12px;background:var(--verde-c);color:var(--verde-e);border-color:var(--verde);font-weight:600">👤 Ficha</a>`;
  const adiado=p._ate?`<span class="ab" style="background:var(--azul-c);color:var(--azul)">⏸ até ${fDt(p._ate)}</span><button class="btn" style="padding:7px 11px;font-size:12px" onclick='voltarAlertaAdiado(${J(p.id)},${J(nomeTrat)})'>↩ Voltar agora</button>`:'';
  const valorTxt=p._valor>0?` · ~R$ ${Math.round(p._valor).toLocaleString('pt-BR')}`:'';
  if(p._ate) return `<div class="ai ${cls}"><div><div class="an">${escapeHtml(p.nome)}</div><div class="ad">${nomeTrat} · ${escapeHtml(p.telefone)}</div></div><div class="aa">${adiado}</div></div>`;
  return `<div class="ai ${cls}">
    <div><div class="an">${escapeHtml(p.nome)}</div><div class="ad">${nomeTrat} · ${escapeHtml(p.telefone)} · Retorno: ${fDt(p.tratamentos_adicionais?.find(t=>t.nome===nomeTrat)?.dataRetorno)}${valorTxt}</div></div>
    <div class="aa">${statusBadge}${botoes}</div>
  </div>`;
}

// FILTRO ALERTAS
function setFiltro(f,btn){
  filtroAtivo=f;_pacLimit=30;
  document.querySelectorAll('.filtro-btn').forEach(b=>b.classList.remove('active'));
  btn.classList.add('active');
  renderAlertas();renderPac();
}

function renderAlertas(){
  const el=document.getElementById('l-alertas');
  const todos=[];
  pacs.forEach(p=>(p.tratamentos_adicionais||[]).forEach(t=>{
    const d=dias(t.dataRetorno);
    const periodoAlert=parseInt(document.getElementById('alerta-periodo')?.value||30);
    if(d!==null&&d<=periodoAlert){
      const status=getStatusRetorno(p,t.nome);
      const ate=retornoAdiadoAte(p,t.nome);
      if(status!=='arquivado'&&(filtroAtivo==='adiado'?!!ate:!ate)) todos.push({...p,_t:t,_d:d,_status:status,_ate:ate,_valor:valorMedioProc(t.nome)});
    }
  }));
  // dentro do mesmo grupo de urgência, o procedimento de maior valor vem primeiro; empate: o mais atrasado
  todos.sort((a,b)=>(b._valor-a._valor)||(a._d-b._d));
  let filtrados=todos;
  if(filtroAtivo==='adiado'){ filtrados=todos.slice().sort((a,b)=>String(a._ate).localeCompare(String(b._ate))); el.innerHTML=filtrados.length?filtrados.map(p=>cardAlerta(p,p._d,p._t.nome)).join(''):'<div class="empty"><div class="empty-icon">⏸</div><p>Nenhum alerta adiado.</p></div>'; return; }
  if(filtroAtivo==='pendente') filtrados=todos.filter(p=>p._status==='pendente'&&p._d>=0);
  if(filtroAtivo==='instagram') filtrados=todos.filter(p=>p.instagram);
  else if(filtroAtivo==='aguardando') filtrados=todos.filter(p=>p._status==='aguardando');
  else if(filtroAtivo==='atrasado') filtrados=todos.filter(p=>p._d<0);
  if(!filtrados.length){el.innerHTML=`<div class="empty"><div class="empty-icon">✅</div><p>Nenhum alerta${filtroAtivo!=='todos'?' nesta categoria':''}.</p></div>`;return;}
  el.innerHTML=htmlAlertasAgrupados(filtrados);
}

// Alertas agrupados por urgência: o que está atrasado aparece primeiro e as listas longas ficam recolhidas.
const ALERTAS_POR_GRUPO=25; let _alertasMax={};
const DIAS_MUITO_ATRASADO=180;
const GRUPOS_ALERTA=[
  {id:'atrasado',titulo:'🔴 Atrasados',cor:'var(--vermelho)',aberto:true, pega:p=>p._d<0&&p._d>=-DIAS_MUITO_ATRASADO},
  {id:'semana',  titulo:'🟠 Esta semana (até 7 dias)',cor:'#c2570c',aberto:true, pega:p=>p._d>=0&&p._d<=7},
  {id:'proximos',titulo:'🟡 Próximos',cor:'#9a7b00',aberto:false, pega:p=>p._d>7},
  // retornos vencidos há mais de 6 meses: raramente voltam; ficam por último e recolhidos para não esconder o que é recuperável
  {id:'antigos',titulo:'⚪ Muito atrasados (mais de 6 meses)',cor:'var(--ct)',aberto:false, pega:p=>p._d<-DIAS_MUITO_ATRASADO},
];
function htmlAlertasAgrupados(lista){
  return GRUPOS_ALERTA.map(g=>{
    const itens=lista.filter(g.pega);
    if(!itens.length) return '';
    const lim=_alertasMax[g.id]||ALERTAS_POR_GRUPO;
    const mais=itens.length>lim?`<button class="btn" style="width:100%;margin:6px 0" onclick="_alertasMax['${g.id}']=(_alertasMax['${g.id}']||${ALERTAS_POR_GRUPO})+${ALERTAS_POR_GRUPO};renderAlertas()">Mostrar mais ${ALERTAS_POR_GRUPO} (faltam ${itens.length-lim})</button>`:'';
    return `<details class="alerta-grupo" ${(_alertaGrupoAberto[g.id]!==undefined?_alertaGrupoAberto[g.id]:g.aberto)?'open':''} ontoggle="_alertaGrupoAberto['${g.id}']=this.open" style="margin-bottom:10px">
      <summary style="cursor:pointer;font-size:13px;font-weight:700;color:${g.cor};padding:6px 2px">${g.titulo} · ${itens.length}</summary>
      ${itens.slice(0,lim).map(p=>cardAlerta(p,p._d,p._t.nome)).join('')}${mais}
    </details>`;
  }).join('');
}
let _alertaGrupoAberto={};


// RENDER PACIENTES
function renderPac(){
  const el=document.getElementById('l-pac');
  const q=(document.getElementById('busca')?.value||'').toLowerCase().trim();
  let lista=q?pacs.filter(p=>p.nome.toLowerCase().includes(q)||(p.apelido&&p.apelido.toLowerCase().includes(q))):[...pacs];
  if(filtroAtivo==='instagram') lista=lista.filter(p=>p.instagram);
  if(!lista.length){el.innerHTML=`<div class="empty"><div class="empty-icon">${q?'🔍':'👤'}</div><p>${q?`Nenhuma paciente para "${q}"`:'Nenhum paciente cadastrado ainda.'}</p></div>`;return;}
  const total=lista.length;
  const listaPag=lista.slice(0,_pacLimit);
  el.innerHTML=listaPag.map(p=>{
    const trats=p.tratamentos_adicionais||[];
    const prox=trats.filter(t=>t.dataRetorno&&getStatusRetorno(p,t.nome)!=='arquivado').map(t=>({...t,d:dias(t.dataRetorno)})).sort((a,b)=>a.d-b.d)[0];
    let bc='sem',bt='Sem retorno';
    if(prox){if(prox.d<0){bc='atra';bt=`Atrasado ${Math.abs(prox.d)}d`;}else if(prox.d<=15){bc='prox';bt=`Retorno em ${prox.d}d`;}else{bc='ret';bt=`Retorno: ${fDt(prox.dataRetorno)}`;}}
    const isAniv=anivHoje(p.data_nascimento);
    const isPend=p.cadastro_pendente===true;
    const tls=isPend?`<span style="color:var(--amarelo);font-weight:500">🔶 Cadastro pendente</span>`:trats.length>0?trats.map(t=>`${escapeHtml(t.nome)} · ${t.prazo>0?t.prazo+' '+(t.prazo===1?'mês':'meses'):'Sem retorno'}${(t.dataAtendimento||p.data_atendimento)?' · '+fDt(t.dataAtendimento||p.data_atendimento):''}${t.valor?` · <span style="color:var(--verde);font-weight:500">${fmtBRL(t.valor)}</span>`:''}`).join('<br>'):'—';
    const tel55=numeroWhatsApp(p.telefone);
    const fatTotal=(p.atendimentos||[]).reduce((s,a)=>s+(parseFloat(a.valor)||0),0);
    return`<div class="pr" style="${isPend?'border-left:3px solid var(--amarelo);padding-left:10px':''}">
      <div class="av" style="${isAniv?'background:var(--rosa-c);color:var(--rosa)':isPend?'background:var(--amarelo-c);color:var(--amarelo)':''}">${isAniv?'🎂':isPend?'🔶':ini(p.nome)}</div>
      <div class="pi">
        <div class="pn">${escapeHtml(p.nome)}${p.apelido?` <span style="font-weight:400;color:var(--ct);font-size:12px">(${escapeHtml(p.apelido)})</span>`:''}</div>
        <div class="ps">${tls}<br><a href="tel:${p.telefone.replace(/\D/g,'')}" style="color:var(--ct);text-decoration:none">📞 ${escapeHtml(p.telefone)}</a>${p.data_nascimento?' · 🎂 '+fDt(p.data_nascimento):''}${p.indicacao?` · 👥 ${escapeHtml(p.indicacao)}`:''}${fatTotal>0?` · 💰 ${fmtBRL(fatTotal)}`:''}
        </div>
        <div class="pa">
        <a href="paciente.html?id=${p.id}" class="btn" aria-label="Abrir ficha do paciente" style="padding:6px 10px;font-size:12px">👤 Ficha</a>
          ${isPend?`<button class="btn" aria-label="Editar" style="padding:6px 10px;color:var(--amarelo);border-color:var(--amarelo);font-weight:600" onclick='completarCad(${J(p)})'>✏️ Completar</button>`:''}
          ${p.link_drive&&!isPend?`<button class="btn" aria-label="Abrir pasta no Drive" style="padding:6px 10px;color:var(--verde-e)" onclick="window.open('${escapeHtml(p.link_drive)}','_blank')" title="Abrir pasta no Drive">📁</button>`:''}
          ${p.instagram&&!isPend?`<a href="https://instagram.com/${encodeURIComponent(p.instagram.replace('@','').trim())}" target="_blank" class="btn" aria-label="Instagram: ${escapeHtml(p.instagram)}" style="padding:6px 10px;background:#E1306C;color:white;border-color:#E1306C" title="Instagram: ${escapeHtml(p.instagram)}">📷</a>`:''}
          ${p.facebook&&!isPend?(()=>{const fb=(p.facebook||'').trim();const url=fb.startsWith('http')?((fb.startsWith('https://')||fb.startsWith('http://'))&&!fb.includes('javascript')?fb:'#'):'https://facebook.com/'+encodeURIComponent(fb);return`<a href="${escapeHtml(url)}" target="_blank" class="btn" aria-label="Facebook: ${escapeHtml(p.facebook)}" style="padding:6px 10px;background:#1877F2;color:white;border-color:#1877F2" title="Facebook: ${escapeHtml(p.facebook)}">👥</a>`})():''}
          <a href="tel:${p.telefone.replace(/\D/g,'')}" class="btn" aria-label="Ligar" style="padding:6px 10px;color:var(--azul)" title="Ligar">📞</a>
          <a href="https://wa.me/${tel55}" target="_blank" class="btn wpp" aria-label="Enviar WhatsApp" style="padding:6px 10px" title="Enviar WhatsApp">💬</a>
          ${prox&&!isPend?`<button class="btn" aria-label="Lembrete de retorno" style="padding:6px 10px;background:var(--amarelo);color:white;border-color:var(--amarelo)" onclick='abrRet(${J(p)},${J(prox.nome)})' title="Lembrete de retorno">🔔</button>`:''}
          ${isAniv?`<button class="btn anv" aria-label="Parabenizar aniversário" style="padding:6px 10px" onclick='abrAniv(${J(p)})' title="Parabenizar aniversário">🎉</button>`:''}
          ${!isPend?`<button class="btn" aria-label="Adicionar lembrete" style="padding:6px 10px;color:var(--azul)" onclick="abrLembr('${p.id}')" title="Adicionar lembrete">📌</button>`:''}
          <button class="btn" aria-label="Editar cadastro" style="padding:6px 10px" onclick='abrEdit(${J(p)})' title="Editar cadastro">✏️</button>
          ${!isPend?`<button class="btn pri" aria-label="Registrar atendimento" style="padding:6px 10px;font-size:12px" onclick='abrAtend(${J(p)})' title="Registrar atendimento">🩺</button>`:''}
        ${!isPend?`<button class="btn" aria-label="Documentos" style="padding:6px 10px;font-size:12px;color:var(--azul);border-color:var(--azul)" onclick='abrDocs(${J(p)})' title="Documentos">📄</button>`:''}
          <button class="btn dan" aria-label="Excluir paciente" onclick="excluir('${p.id}','${p.nome.replace(/'/g,"\\'")}')" title="Excluir paciente">🗑</button>
        </div>
      </div>
      <span class="badge ${isPend?'prox':bc}" style="align-self:flex-start;margin-top:4px">${isPend?'A receber':bt}</span>
    </div>`;
  }).join('');
  // Botão "Carregar mais"
  if(total>_pacLimit){
    el.innerHTML+=`<div style="text-align:center;padding:16px"><button class="btn" onclick="_pacLimit+=30;renderPac()" style="padding:10px 24px;font-size:13px">⬇️ Carregar mais (${total-_pacLimit} restantes)</button></div>`;
  }
}

async function excluir(id,nome){if(!confirm(`Excluir ${nome}?\n\nO cadastro, as fichas e os orçamentos ficam guardados na Lixeira (Gestão → Lixeira) e podem ser restaurados.`))return;const{error}=await db.from('pacientes').delete().eq('id',id);if(error){toast('Erro','vermelho');return;}toast('Excluído');carregar();}

// RELATÓRIO
async function renderRel(){
  const mesesAtras=parseInt(document.getElementById('rel-mes').value);
  const hoje2=new Date();
  const cutoff=mesesAtras===99?null:new Date(hoje2.getFullYear(),hoje2.getMonth()-mesesAtras,1);

  const todosAtends=[];
  pacs.forEach(p=>{
    (p.atendimentos||[]).forEach(a=>{
      const dt=new Date(a.data+'T12:00:00');
      if(!cutoff||dt>=cutoff)todosAtends.push({...a,pac:p});
    });
    // Contar também pelos tratamentos_adicionais para histórico mais completo
    const datasUnicas=[...new Set((p.tratamentos_adicionais||[]).map(t=>t.dataAtendimento).filter(Boolean))];
    datasUnicas.forEach(data=>{
      const dt=new Date(data+'T12:00:00');
      if(!cutoff||dt>=cutoff){
        const jaExiste=todosAtends.find(a=>a.pac.id===p.id&&a.data===data);
        if(!jaExiste)todosAtends.push({data,pac:p,trats:(p.tratamentos_adicionais||[]).filter(t=>t.dataAtendimento===data)});
      }
    });
  });

  const totalAtend=todosAtends.length;
  const totalFat=todosAtends.reduce((s,a)=>s+(a.trats||[]).reduce((ts,t)=>ts+(parseFloat(t.valor)||0),0),0);
  // Buscar faturamento real do financeiro para o período
  let totalFatReal=0, resLiq={bruto:0,liquido:0,taxas:0,qtdCartao:0};
  try{
    const ini=cutoff?cutoff.toISOString().split('T')[0]:'2000-01-01';
    const{data:finData}=await db.from('financeiro').select('valor,status,valor_liquido').eq('tipo','receita').gte('data',ini);
    if(finData){
      resLiq=resumoLiquido(finData);
      totalFatReal=resLiq.bruto;
    }
  }catch(e){}
  const pacAtivos=new Set(todosAtends.map(a=>a.pac.id)).size;

  document.getElementById('rel-stats').innerHTML=`
    <div class="rel-card"><div class="rel-num">${totalAtend}</div><div class="rel-label">Atendimentos</div></div>
    <div class="rel-card"><div class="rel-num">${pacAtivos}</div><div class="rel-label">Pacientes atendidos</div></div>
    <div class="rel-card"><div class="rel-num" style="font-size:20px">${totalAtend>0?fmtBRL(totalFatReal/totalAtend):"—"}</div><div class="rel-label">Ticket médio</div></div>
    <div class="rel-card"><div class="rel-num" style="font-size:20px">${totalFatReal>0?fmtBRL(totalFatReal):totalFat>0?fmtBRL(totalFat):'—'}</div><div class="rel-label">Faturamento ${totalFatReal>0?'real (financeiro)':totalFat>0?'estimado':'—'}</div></div>`
    // Só aparece quando há taxa de cartão configurada e lançamentos de cartão no período
    +(resLiq.taxas>0?`<div class="rel-card"><div class="rel-num" style="font-size:20px">${fmtBRL(resLiq.liquido)}</div><div class="rel-label">Líquido após taxas do cartão<br><span style="font-size:11px">taxas: ${fmtBRL(resLiq.taxas)} em ${resLiq.qtdCartao} recebimento${resLiq.qtdCartao!==1?'s':''}</span></div></div>`:'');

  // Procedimentos
  const procs={};
  todosAtends.forEach(a=>(a.trats||[]).forEach(t=>{procs[t.nome]=(procs[t.nome]||0)+1;}));
  const procsSort=Object.entries(procs).sort((a,b)=>b[1]-a[1]).slice(0,8);
  const maxP=procsSort[0]?.[1]||1;
  document.getElementById('rel-procs').innerHTML=procsSort.length===0?`<div class="empty"><p>Sem dados.</p></div>`:procsSort.map(([n,c])=>`<div class="bar-row"><div class="bar-label">${n}</div><div class="bar-track"><div class="bar-fill" style="width:${(c/maxP)*100}%"></div></div><div class="bar-val">${c}x</div></div>`).join('');

  // Indicações
  const indics={};
  pacs.forEach(p=>{if(p.indicacao)indics[p.indicacao]=(indics[p.indicacao]||0)+1;});
  const indSort=Object.entries(indics).sort((a,b)=>b[1]-a[1]).slice(0,5);
  document.getElementById('rel-indic').innerHTML=indSort.length===0?`<div class="empty"><p>Sem dados de indicação.</p></div>`:indSort.map(([n,c])=>`<div class="bar-row"><div class="bar-label">👥 ${n}</div><div class="bar-track"><div class="bar-fill" style="width:${(c/(indSort[0][1]||1))*100}%"></div></div><div class="bar-val">${c}</div></div>`).join('');

  // Faturamento
  document.getElementById('rel-fat').innerHTML=totalFat===0?`<div class="empty"><p>Adicione valores nos atendimentos para ver o faturamento.</p></div>`:`<div style="font-size:28px;font-weight:600;color:var(--verde);margin-bottom:4px">${fmtBRL(totalFat)}</div><div style="font-size:13px;color:var(--ct)">em ${totalAtend} atendimento${totalAtend>1?'s':''} · média de ${fmtBRL(totalFat/totalAtend)} por atendimento</div>`;
  renderComissoes(cutoff);

  // ── Programa de Indicação — Embaixadoras ──
  // Cruzar p.indicacao com nomes reais de pacientes
  const embaixadoras = {};
  pacs.forEach(p=>{
    if(!p.indicacao) return;
    const nomeInd = p.indicacao.trim().toLowerCase();
    // Buscar paciente correspondente
    const pac = pacs.find(x=>x.nome.toLowerCase().trim()===nomeInd||(x.apelido&&x.apelido.toLowerCase().trim()===nomeInd));
    const key = pac ? pac.id : p.indicacao.trim();
    const label = pac ? pac.nome : p.indicacao.trim();
    if(!embaixadoras[key]) embaixadoras[key]={label, count:0, pacs:[], fatTotal:0, pacObj:pac||null};
    embaixadoras[key].count++;
    embaixadoras[key].pacs.push(p);
    // Somar faturamento dos pacientes indicados
    const fat = (p.tratamentos_adicionais||[]).reduce((s,t)=>s+(parseFloat(t.valor)||0),0);
    embaixadoras[key].fatTotal += fat;
  });
  const embSort = Object.values(embaixadoras).sort((a,b)=>b.count-a.count).slice(0,10);
  const maxEmb = embSort[0]?.count || 1;

  const elEmb = document.getElementById('rel-embaixadoras');
  if(elEmb){
    if(!embSort.length){
      elEmb.innerHTML=`<div class="empty"><p>Nenhuma indicação registrada ainda. Cadastre a indicação nos dados do paciente.</p></div>`;
    } else {
      const totalInds = embSort.reduce((s,e)=>s+e.count,0);
      elEmb.innerHTML=`
        <div style="font-size:12px;color:var(--ct);margin-bottom:12px">${totalInds} paciente${totalInds!==1?'s':''} indicado${totalInds!==1?'s':''} no total</div>
        ${embSort.map((e,i)=>`
          <div style="margin-bottom:12px">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px">
              <div>
                <span style="font-size:13px;font-weight:600">${i===0?'🥇':i===1?'🥈':i===2?'🥉':'👥'} ${e.label}</span>
                ${e.pacObj?`<a href="paciente.html?id=${e.pacObj.id}" style="font-size:11px;color:var(--verde);margin-left:6px">ver ficha →</a>`:''}
              </div>
              <div style="text-align:right">
                <span style="font-weight:700;color:var(--verde-e)">${e.count} indicaç${e.count!==1?'ões':'ão'}</span>
                ${e.fatTotal>0?`<div style="font-size:10px;color:var(--ct)">${fmtBRL(e.fatTotal)} gerado</div>`:''}
              </div>
            </div>
            <div style="background:var(--borda);border-radius:99px;height:7px">
              <div style="background:${i===0?'var(--verde)':'var(--verde-c)'};border:1px solid var(--verde);height:7px;border-radius:99px;width:${Math.round(e.count/maxEmb*100)}%;transition:.3s"></div>
            </div>
            <div style="font-size:11px;color:var(--ct);margin-top:3px">
              ${e.pacs.slice(0,3).map(p=>p.nome.split(' ').slice(0,2).join(' ')).join(', ')}${e.pacs.length>3?` e mais ${e.pacs.length-3}`:''}
            </div>
          </div>`).join('')}`;
    }
  }

  // ── Como conheceu a clínica ──
  const conheceu = {};
  pacs.forEach(p=>{
    const v = (p.como_conheceu||'').trim();
    if(!v) return;
    conheceu[v] = (conheceu[v]||0)+1;
  });
  // Pacientes com indicação mas sem como_conheceu também contam como "Indicação"
  pacs.forEach(p=>{
    if(p.indicacao && !p.como_conheceu) conheceu['Indicação de paciente']=(conheceu['Indicação de paciente']||0)+1;
  });
  const conhSort = Object.entries(conheceu).sort((a,b)=>b[1]-a[1]);
  const totalConh = conhSort.reduce((s,[,v])=>s+v,0);
  const maxConh = conhSort[0]?.[1]||1;

  const elConh = document.getElementById('rel-conheceu');
  if(elConh){
    if(!conhSort.length){
      elConh.innerHTML=`<div class="empty"><p>Sem dados de como as pacientes conheceram a clínica.</p></div>`;
    } else {
      elConh.innerHTML=`
        <div style="font-size:12px;color:var(--ct);margin-bottom:12px">${totalConh} resposta${totalConh!==1?'s':''} registrada${totalConh!==1?'s':''}</div>
        ${conhSort.map(([nome,qtd])=>`
          <div style="margin-bottom:10px">
            <div style="display:flex;justify-content:space-between;font-size:13px;margin-bottom:4px">
              <span>${nome}</span>
              <span style="font-weight:600">${qtd} (${Math.round(qtd/totalConh*100)}%)</span>
            </div>
            <div style="background:var(--borda);border-radius:99px;height:7px">
              <div style="background:var(--verde);height:7px;border-radius:99px;width:${Math.round(qtd/maxConh*100)}%"></div>
            </div>
          </div>`).join('')}`;
    }
  }

  // ── Inadimplência ──
  const elInad=document.getElementById('rel-inadimplencia');
  if(elInad){
    try{
      const iniStr=cutoff?cutoff.toISOString().split('T')[0]:'2000-01-01';
      const hojStr=new Date().toISOString().split('T')[0];
      const{data:inadData}=await db.from('financeiro').select('descricao,valor,data,paciente_id').eq('tipo','receita').eq('status','pendente').lt('data',hojStr).gte('data',iniStr);
      if(!inadData||!inadData.length){
        elInad.innerHTML='<div style="color:var(--verde);font-size:13px">✅ Nenhuma inadimplência no período.</div>';
      } else {
        const totalInad=inadData.reduce((s,l)=>s+(l.valor||0),0);
        elInad.innerHTML=`<div style="color:var(--vermelho);font-weight:700;font-size:15px;margin-bottom:10px">R$ ${fmtBRL(totalInad).replace('R$ ','')} em ${inadData.length} lançamento${inadData.length>1?'s':''} vencido${inadData.length>1?'s':''}</div>`+
          inadData.slice(0,10).map(l=>{
            const[y,m,d]=((l.data||'').split('-'));
            return`<div style="display:flex;justify-content:space-between;font-size:12px;padding:6px 0;border-bottom:1px solid var(--borda)"><span style="flex:1">${escapeHtml(l.pacientes?.nome||l.descricao||'—')}</span><span style="color:var(--vermelho);font-weight:600;white-space:nowrap;margin-left:8px">${d?d+'/'+m+'/'+y:''} · ${fmtBRL(l.valor||0)}</span></div>`;
          }).join('')+(inadData.length>10?`<div style="font-size:12px;color:var(--ct);padding-top:6px">+ ${inadData.length-10} mais...</div>`:'');
      }
    }catch(e){elInad.innerHTML='<div style="font-size:12px;color:var(--ct)">Não foi possível carregar.</div>';}
  }

  // ── Ticket médio por procedimento ──
  const elTicket=document.getElementById('rel-ticket-proc');
  if(elTicket){
    const procValores={};
    todosAtends.forEach(a=>(a.trats||[]).forEach(t=>{
      if(!t.nome||!t.valor) return;
      if(!procValores[t.nome]) procValores[t.nome]={total:0,n:0};
      procValores[t.nome].total+=(parseFloat(t.valor)||0);
      procValores[t.nome].n++;
    }));
    const procList=Object.entries(procValores).map(([nome,{total,n}])=>({nome,media:total/n,n})).sort((a,b)=>b.media-a.media);
    if(!procList.length){elTicket.innerHTML='<div class="empty"><p>Sem dados de valor por procedimento.</p></div>';}
    else{elTicket.innerHTML=procList.slice(0,8).map(p=>`<div style="display:flex;justify-content:space-between;font-size:13px;padding:6px 0;border-bottom:1px solid var(--borda)"><span>${escapeHtml(p.nome)}</span><span style="font-weight:600;color:var(--verde)">${fmtBRL(p.media)} <span style="font-size:11px;font-weight:400;color:var(--ct)">(${p.n}x)</span></span></div>`).join('');}
  }

  // ── Fluxo de caixa projetado (próximos 3 meses) ──
  const elFluxo=document.getElementById('rel-fluxo');
  if(elFluxo){
    try{
      const hoje3=new Date();
      const meses3=[];
      for(let i=0;i<3;i++){
        const d=new Date(hoje3.getFullYear(),hoje3.getMonth()+i,1);
        const fim=new Date(hoje3.getFullYear(),hoje3.getMonth()+i+1,0);
        meses3.push({ini:d.toISOString().split('T')[0],fim:fim.toISOString().split('T')[0],nome:MESES_N[d.getMonth()]+' '+d.getFullYear()});
      }
      const{data:projData,error:projErr}=await db.from('financeiro').select('tipo,valor,status,data').gte('data',meses3[0].ini).lte('data',meses3[2].fim);
      if(projErr) throw projErr;
      const fmt=v=>'R$ '+parseFloat(v||0).toLocaleString('pt-BR',{minimumFractionDigits:2});
      elFluxo.innerHTML=meses3.map(mes=>{
        const recebido=(projData||[]).filter(l=>l.tipo==='receita'&&l.status==='recebido'&&(l.data||'')>=mes.ini&&(l.data||'')<=mes.fim).reduce((s,l)=>s+(parseFloat(l.valor)||0),0);
        const aReceber=(projData||[]).filter(l=>l.tipo==='receita'&&l.status!=='recebido'&&(l.data||'')>=mes.ini&&(l.data||'')<=mes.fim).reduce((s,l)=>s+(parseFloat(l.valor)||0),0);
        const despesas=(projData||[]).filter(l=>l.tipo==='despesa'&&(l.data||'')>=mes.ini&&(l.data||'')<=mes.fim).reduce((s,l)=>s+(parseFloat(l.valor)||0),0);
        const saldo=recebido+aReceber-despesas;
        return`<div style="background:var(--bg);border-radius:8px;padding:12px;margin-bottom:8px">
          <div style="font-size:12px;font-weight:700;color:var(--ct);margin-bottom:8px">${mes.nome}</div>
          <div style="display:flex;gap:12px;flex-wrap:wrap;margin-bottom:4px">
            <span style="font-size:12px;color:var(--verde)">✅ Recebido: <strong>${fmt(recebido)}</strong></span>
            ${aReceber>0?`<span style="font-size:12px;color:#d97706">⏳ A receber: <strong>${fmt(aReceber)}</strong></span>`:''}
            <span style="font-size:12px;color:var(--vermelho)">↓ Despesas: <strong>${fmt(despesas)}</strong></span>
          </div>
          <div style="font-size:13px;font-weight:700;color:${saldo>=0?'var(--verde)':'var(--vermelho)'};padding-top:6px;border-top:1px solid var(--borda)">Saldo projetado: ${saldo>=0?'+':''}${fmt(saldo)}</div>
        </div>`;
      }).join('');
    }catch(e){console.error('[fluxo]',e);elFluxo.innerHTML='<div style="font-size:12px;color:var(--ct)">Não foi possível calcular.</div>';}
  }
}

// ══════════════════════════════════════════
// RELATÓRIO EXECUTIVO MENSAL
// ══════════════════════════════════════════
let _relExecAtivo = false;

function toggleRelExec(btn){
  _relExecAtivo = !_relExecAtivo;
  const el = document.getElementById('rel-executivo');
  el.style.display = _relExecAtivo ? 'block' : 'none';
  btn.style.background = _relExecAtivo ? 'var(--verde)' : '';
  btn.style.color = _relExecAtivo ? 'white' : '';
  btn.style.borderColor = _relExecAtivo ? 'var(--verde)' : '';
  if(_relExecAtivo) renderRelExec();
}

// ── Comissões por profissional (revenue recebido no período × % de comissão) ──
async function renderComissoes(cutoff){
  const card=document.getElementById('rel-comissoes-card');
  const div=document.getElementById('rel-comissoes');
  const comProf=profissionais.filter(p=>p.comissao_percentual!==null&&p.comissao_percentual!==undefined&&parseFloat(p.comissao_percentual)>0);
  if(!comProf.length){ card.style.display='none'; return; }
  card.style.display='block';
  try{
    const ini=cutoff?cutoff.toISOString().split('T')[0]:'2000-01-01';
    const{data:finData}=await db.from('financeiro').select('valor,status,profissional_id').eq('tipo','receita').gte('data',ini);
    const recebidos=(finData||[]).filter(l=>l.status==='recebido'&&l.profissional_id);
    const porProf={};
    recebidos.forEach(l=>{ porProf[l.profissional_id]=(porProf[l.profissional_id]||0)+(l.valor||0); });
    const linhas=comProf.map(p=>{
      const fat=porProf[p.id]||0;
      const com=fat*(parseFloat(p.comissao_percentual)/100);
      return{nome:p.nome,pct:p.comissao_percentual,fat,com};
    }).filter(l=>l.fat>0);
    if(!linhas.length){ div.innerHTML='<div class="empty"><p>Nenhum recebimento vinculado a profissional com comissão configurada neste período.</p></div>'; return; }
    div.innerHTML=linhas.sort((a,b)=>b.com-a.com).map(l=>`
      <div style="display:flex;justify-content:space-between;align-items:center;padding:8px 0;border-bottom:1px solid var(--borda)">
        <div>
          <div style="font-weight:600;font-size:13px">${l.nome}</div>
          <div style="font-size:11px;color:var(--ct)">${fmtBRL(l.fat)} recebido · ${l.pct}% de comissão</div>
        </div>
        <div style="font-weight:700;color:var(--verde-e,#1a6e4a);font-size:15px">${fmtBRL(l.com)}</div>
      </div>`).join('');
  }catch(e){ console.warn('[comissoes]',e); div.innerHTML='<div class="empty"><p>Erro ao calcular comissões.</p></div>'; }
}

async function renderRelExec(){
  const el = document.getElementById('rel-executivo');
  el.innerHTML = '<div style="text-align:center;padding:1rem;color:var(--ct);font-size:13px">Carregando...</div>';

  const mesesAtras = parseInt(document.getElementById('rel-mes').value);
  const hoje2 = new Date();
  const cutoff = mesesAtras===99 ? null : new Date(hoje2.getFullYear(), hoje2.getMonth()-mesesAtras, 1);
  const cutoffStr = cutoff ? cutoff.toISOString().split('T')[0] : '2000-01-01';

  // Mês atual para label
  const mesLabel = mesesAtras===0 ? `${MESES_N[hoje2.getMonth()]} ${hoje2.getFullYear()}`
                 : mesesAtras===1 ? `Mês passado`
                 : mesesAtras===99 ? 'Histórico completo'
                 : `Últimos ${mesesAtras} meses`;

  // ── Atendimentos ──
  const todosAtends = [];
  pacs.forEach(p=>{
    (p.atendimentos||[]).forEach(a=>{
      const dt = new Date(a.data+'T12:00:00');
      if(!cutoff||dt>=cutoff) todosAtends.push({...a,pac:p});
    });
    const datasUnicas = [...new Set((p.tratamentos_adicionais||[]).map(t=>t.dataAtendimento).filter(Boolean))];
    datasUnicas.forEach(data=>{
      const dt = new Date(data+'T12:00:00');
      if(!cutoff||dt>=cutoff){
        if(!todosAtends.find(a=>a.pac.id===p.id&&a.data===data))
          todosAtends.push({data,pac:p,trats:(p.tratamentos_adicionais||[]).filter(t=>t.dataAtendimento===data)});
      }
    });
  });

  const pacAtivos = new Set(todosAtends.map(a=>a.pac.id)).size;

  // ── Novos vs Retorno ──
  const pacIdsNoPeriodo = new Set(todosAtends.map(a=>a.pac.id));
  let novos = 0, retorno = 0;
  pacIdsNoPeriodo.forEach(id=>{
    const p = pacs.find(x=>x.id===id);
    if(!p) return;
    // Verificar se antes do período já tinha atendimentos
    const atendAntes = (p.atendimentos||[]).some(a=>cutoff&&new Date(a.data+'T12:00:00')<cutoff);
    const tratAntes  = (p.tratamentos_adicionais||[]).some(t=>t.dataAtendimento&&cutoff&&new Date(t.dataAtendimento+'T12:00:00')<cutoff);
    if(atendAntes||tratAntes) retorno++; else novos++;
  });
  const pctRetorno = pacAtivos>0 ? Math.round(retorno/pacAtivos*100) : 0;

  // ── Financeiro ──
  let fatReal=0, fatMeta=META_MENSAL*Math.max(1,mesesAtras===0?1:mesesAtras===99?12:mesesAtras);
  let fatPend=0;
  try{
    const{data:finData}=await db.from('financeiro').select('valor,status,tipo').eq('tipo','receita').gte('data',cutoffStr);
    if(finData){
      fatReal = finData.filter(l=>l.status==='recebido').reduce((s,l)=>s+(l.valor||0),0);
      fatPend = finData.filter(l=>l.status==='pendente').reduce((s,l)=>s+(l.valor||0),0);
    }
  }catch(e){}
  const pctMeta = fatMeta>0 ? Math.round(fatReal/fatMeta*100) : 0;

  // ── Agenda ──
  const mesStr = String(hoje2.getMonth()+1).padStart(2,'0');
  const csMes = consultas.filter(c=>mesesAtras===0 ? c.data.startsWith(`${hoje2.getFullYear()}-${mesStr}`) : true);
  const csAtivas = csMes.filter(c=>c.status!=='cancelado');
  const csCanceladas = csMes.filter(c=>c.status==='cancelado');
  const taxaCancel = csMes.length>0 ? Math.round(csCanceladas.length/csMes.length*100) : 0;
  const diasMes = new Date(hoje2.getFullYear(),hoje2.getMonth()+1,0).getDate();
  let diasDisp=0;
  for(let d=1;d<=diasMes;d++){if(new Date(hoje2.getFullYear(),hoje2.getMonth(),d).getDay()!==0)diasDisp++;}
  const diasOcup = new Set(csAtivas.map(c=>c.data)).size;
  const taxaOcup = diasDisp>0 ? Math.round(diasOcup/diasDisp*100) : 0;

  // ── Top procedimento ──
  const procs={};
  todosAtends.forEach(a=>(a.trats||[]).forEach(t=>{if(t.nome)procs[t.nome]=(procs[t.nome]||0)+1;}));
  const topProc = Object.entries(procs).sort((a,b)=>b[1]-a[1])[0];

  // ── Ticket médio ──
  const ticket = todosAtends.length>0&&fatReal>0 ? fatReal/todosAtends.length : 0;

  el.innerHTML = `
  <div style="background:var(--card);border-radius:14px;padding:1.25rem;border:1.5px solid var(--verde);box-shadow:0 2px 12px rgba(0,0,0,.07)">
    <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:1rem;flex-wrap:wrap;gap:8px">
      <div>
        <div style="font-size:16px;font-weight:700">📋 Relatório Executivo</div>
        <div style="font-size:12px;color:var(--ct)">${mesLabel} · ${CLINICA_CONFIG.nome}</div>
      </div>
      <div style="font-size:11px;color:var(--ct)">Gerado em ${fDt(HOJE_STR)}</div>
    </div>

    <!-- Grid principal -->
    <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:10px;margin-bottom:1rem">

      <!-- Faturamento -->
      <div style="background:var(--verde-c);border-radius:10px;padding:12px;border:1px solid var(--verde)">
        <div style="font-size:10px;font-weight:700;color:var(--verde-e);text-transform:uppercase;margin-bottom:4px">💰 Faturamento</div>
        <div style="font-size:20px;font-weight:700;color:var(--verde-e)">${fmtBRL(fatReal)}</div>
        <div style="font-size:11px;color:var(--verde-e);margin-top:2px">${pctMeta}% da meta</div>
        <div style="background:rgba(0,0,0,.1);border-radius:99px;height:4px;margin-top:6px">
          <div style="background:var(--verde);height:4px;border-radius:99px;width:${Math.min(100,pctMeta)}%;transition:.3s"></div>
        </div>
        ${fatPend>0?`<div style="font-size:10px;color:var(--verde-e);margin-top:4px">+ ${fmtBRL(fatPend)} a receber</div>`:''}
      </div>

      <!-- Pacientes -->
      <div style="background:var(--bg);border-radius:10px;padding:12px;border:1px solid var(--borda)">
        <div style="font-size:10px;font-weight:700;color:var(--ct);text-transform:uppercase;margin-bottom:4px">👥 Pacientes</div>
        <div style="font-size:20px;font-weight:700;color:var(--txt)">${pacAtivos}</div>
        <div style="font-size:11px;color:var(--ct);margin-top:2px">
          <span style="color:var(--verde-e);font-weight:600">${novos} novos</span> · ${retorno} retorno
        </div>
        <div style="font-size:10px;color:var(--ct);margin-top:4px">${pctRetorno}% taxa de retorno</div>
      </div>

      <!-- Agenda -->
      <div style="background:var(--bg);border-radius:10px;padding:12px;border:1px solid ${taxaCancel>=20?'var(--vermelho)':'var(--borda)'}">
        <div style="font-size:10px;font-weight:700;color:var(--ct);text-transform:uppercase;margin-bottom:4px">📅 Agenda</div>
        <div style="font-size:20px;font-weight:700;color:var(--txt)">${taxaOcup}%</div>
        <div style="font-size:11px;color:var(--ct);margin-top:2px">ocupação${mesesAtras===0?` (${diasOcup}/${diasDisp} dias)`:''}</div>
        <div style="font-size:10px;color:${taxaCancel>=20?'var(--vermelho)':'var(--ct)'};margin-top:4px">${taxaCancel}% cancelamentos${taxaCancel>=20?' ⚠️':''}</div>
      </div>

    </div>

    <!-- Indicadores secundários -->
    <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-bottom:1rem">
      <div style="text-align:center;padding:8px;background:var(--bg);border-radius:8px;border:1px solid var(--borda)">
        <div style="font-size:10px;color:var(--ct);font-weight:600;text-transform:uppercase">Ticket Médio</div>
        <div style="font-size:15px;font-weight:700;color:var(--txt);margin-top:2px">${ticket>0?fmtBRL(ticket):'—'}</div>
      </div>
      <div style="text-align:center;padding:8px;background:var(--bg);border-radius:8px;border:1px solid var(--borda)">
        <div style="font-size:10px;color:var(--ct);font-weight:600;text-transform:uppercase">Top Procedimento</div>
        <div style="font-size:13px;font-weight:700;color:var(--txt);margin-top:2px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${topProc?topProc[0]:'—'}</div>
        <div style="font-size:10px;color:var(--ct)">${topProc?topProc[1]+'x':''}</div>
      </div>
      <div style="text-align:center;padding:8px;background:var(--bg);border-radius:8px;border:1px solid var(--borda)">
        <div style="font-size:10px;color:var(--ct);font-weight:600;text-transform:uppercase">Atendimentos</div>
        <div style="font-size:15px;font-weight:700;color:var(--txt);margin-top:2px">${todosAtends.length}</div>
      </div>
    </div>

    <!-- Saúde do negócio -->
    <div style="background:var(--bg);border-radius:10px;padding:10px 14px;border:1px solid var(--borda)">
      <div style="font-size:11px;font-weight:700;color:var(--ct);text-transform:uppercase;margin-bottom:8px">🏥 Saúde do negócio</div>
      <div style="display:flex;flex-direction:column;gap:6px">
        ${pctMeta>=80?'<div style="font-size:12px">✅ Faturamento dentro da meta</div>':pctMeta>=50?'<div style="font-size:12px;color:#8a6000">⚠️ Faturamento abaixo da meta ('+pctMeta+'%)</div>':'<div style="font-size:12px;color:var(--vermelho)">🔴 Faturamento muito abaixo da meta ('+pctMeta+'%)</div>'}
        ${taxaCancel<15?'<div style="font-size:12px">✅ Taxa de cancelamento saudável ('+taxaCancel+'%)</div>':'<div style="font-size:12px;color:var(--vermelho)">🔴 Alta taxa de cancelamento ('+taxaCancel+'%) — considere ativar lembretes automáticos</div>'}
        ${pctRetorno>=40?'<div style="font-size:12px">✅ Boa taxa de retorno de pacientes ('+pctRetorno+'%)</div>':novos>0?'<div style="font-size:12px;color:#8a6000">⚠️ Taxa de retorno baixa ('+pctRetorno+'%) — use campanhas de retorno</div>':''}
        ${fatPend>0?'<div style="font-size:12px;color:#8a6000">⏳ '+fmtBRL(fatPend)+' ainda a receber neste período</div>':''}
      </div>
    </div>
  </div>`;
}

// WHATSAPP
function abrRet(p,trat){mWppPac=p;mWppTipo='ret';mWppTrat=trat||null;document.getElementById('m-titulo').textContent='🔔 Lembrete de retorno';document.getElementById('m-tel').textContent=p.telefone;document.getElementById('m-msg').textContent=msgRetorno(p);document.getElementById('m-marcar').style.display='inline-flex';document.getElementById('m-enviar').className='btn wpp';const _mWpp=document.getElementById('m-wpp');_mWpp.dataset.abertoEm=Date.now();_mWpp.classList.add('open');}
function abrAniv(p){mWppPac=p;mWppTipo='aniv';document.getElementById('m-titulo').textContent='🎂 Parabéns';document.getElementById('m-tel').textContent=p.telefone;document.getElementById('m-msg').textContent=msgAniv(p);document.getElementById('m-marcar').style.display='none';document.getElementById('m-enviar').className='btn anv';const _mWpp=document.getElementById('m-wpp');_mWpp.dataset.abertoEm=Date.now();_mWpp.classList.add('open');}
function fchWpp(){document.getElementById('m-wpp').classList.remove('open');}
function abrWpp(){if(!mWppPac)return;const tel=numeroWhatsApp(mWppPac.telefone);const msg=mWppTipo==='aniv'?msgAniv(mWppPac):msgRetorno(mWppPac);window.open(`https://wa.me/${tel}?text=${encodeURIComponent(msg)}`,'_blank');fchWpp();}
async function marcarEnviado(){
  if(!mWppPac||!mWppTrat) return;
  await setStatusRetorno(mWppPac.id, mWppTrat, 'aguardando');
  fchWpp();
}
document.getElementById('m-wpp').addEventListener('click',e=>{
  if(e.target!==e.currentTarget) return;
  const _abEm=parseInt(document.getElementById('m-wpp').dataset.abertoEm||'0');
  if(Date.now()-_abEm<400) return;
  fchWpp();
});

// EDITAR
function abrEdit(p){
  document.getElementById('e-id').value=p.id;document.getElementById('e-nome').value=p.nome;document.getElementById('e-apelido').value=p.apelido||'';document.getElementById('e-tel').value=p.telefone;document.getElementById('e-nasc').value=p.data_nascimento||'';document.getElementById('e-cpf').value=p.cpf||'';document.getElementById('e-rg').value=p.rg||'';document.getElementById('e-sexo').value=p.sexo||'';document.getElementById('e-cep').value=p.cep||'';document.getElementById('e-rua').value=p.rua||p.endereco||'';document.getElementById('e-numero').value=p.numero||'';document.getElementById('e-bairro').value=p.bairro||'';document.getElementById('e-cidade').value=p.cidade||'';document.getElementById('e-data').value=p.data_atendimento||'';document.getElementById('e-obs').value=p.observacoes||'';document.getElementById('e-drive').value=p.link_drive||'';document.getElementById('e-indic').value=p.indicacao||'';if(document.getElementById('e-instagram'))document.getElementById('e-instagram').value=p.instagram||'';if(document.getElementById('e-facebook'))document.getElementById('e-facebook').value=p.facebook||'';
  document.getElementById('m-edit-titulo').textContent='✏️ Editar dados pessoais';
  const _mEdit=document.getElementById('m-edit');_mEdit.dataset.abertoEm=Date.now();_mEdit.classList.add('open');
}
function fchEdit(){document.getElementById('m-edit').classList.remove('open');}
async function salvarEdit(){
  const id=document.getElementById('e-id').value;const nome=document.getElementById('e-nome').value.trim();const tel=document.getElementById('e-tel').value.trim();
  if(!nome||!tel){toast('Preencha nome e telefone!','vermelho');return;}
  const btn=document.getElementById('btn-edit-salvar');btn.disabled=true;btn.textContent='Salvando...';
  const{error}=await db.from('pacientes').update({nome,telefone:tel,apelido:document.getElementById('e-apelido').value.trim()||null,data_nascimento:document.getElementById('e-nasc').value||null,cpf:document.getElementById('e-cpf').value.trim()||null,rg:document.getElementById('e-rg').value.trim()||null,sexo:document.getElementById('e-sexo').value||null,endereco:[ (document.getElementById('e-rua').value.trim()+(document.getElementById('e-numero').value.trim()?' '+document.getElementById('e-numero').value.trim():'')).trim(), document.getElementById('e-bairro').value.trim(), document.getElementById('e-cidade').value.trim() ].filter(Boolean).join(', ')||null,rua:(document.getElementById('e-rua').value.trim()+(document.getElementById('e-numero').value.trim()?' '+document.getElementById('e-numero').value.trim():'')).trim()||null,bairro:document.getElementById('e-bairro').value.trim()||null,cidade:document.getElementById('e-cidade').value.trim()||null,cep:document.getElementById('e-cep').value.trim()||null,data_atendimento:document.getElementById('e-data').value||null,observacoes:document.getElementById('e-obs').value.trim()||null,link_drive:document.getElementById('e-drive').value.trim()||null,indicacao:document.getElementById('e-indic').value.trim()||null,instagram:(document.getElementById('e-instagram')?.value.trim()||null),facebook:(document.getElementById('e-facebook')?.value.trim()||null),cadastro_pendente:false}).eq('id',id);
  btn.disabled=false;btn.innerHTML='✓ Salvar dados';
  if(error){toast('Erro: '+error.message,'vermelho');return;}
  toast(`${nome} atualizado!`,'verde');fchEdit();carregar();
}
document.getElementById('m-edit').addEventListener('click',e=>{
  if(e.target!==e.currentTarget) return;
  const _abEm=parseInt(document.getElementById('m-edit').dataset.abertoEm||'0');
  if(Date.now()-_abEm<400) return;
  fchEdit();
});

function completarCad(p){
  document.getElementById('e-id').value=p.id;document.getElementById('e-nome').value=p.nome;document.getElementById('e-apelido').value='';document.getElementById('e-tel').value=p.telefone;document.getElementById('e-nasc').value='';document.getElementById('e-data').value=HOJE_STR;document.getElementById('e-obs').value='';document.getElementById('e-drive').value='';document.getElementById('e-indic').value='';
  document.getElementById('m-edit-titulo').textContent='✏️ Completar cadastro';
  const _mEdit=document.getElementById('m-edit');_mEdit.dataset.abertoEm=Date.now();_mEdit.classList.add('open');
}

// ATENDIMENTO
function renderHistorico(p){
  const trats=p.tratamentos_adicionais||[];
  const atends=p.atendimentos||[];
  const datas=[...new Set([...trats.map(t=>t.dataAtendimento),...atends.map(a=>a.data)].filter(Boolean))].sort().reverse();
  const el=document.getElementById('a-historico');
  if(!datas.length){el.innerHTML='';return;}
  el.innerHTML=`<div style="font-size:12px;font-weight:600;color:var(--ct);text-transform:uppercase;letter-spacing:.04em;margin-bottom:8px">📋 Atendimentos anteriores</div>`+
  datas.map(data=>{
    const ts=trats.filter(t=>t.dataAtendimento===data);
    const at=atends.find(a=>a.data===data);
    return`<div style="background:var(--bg);border-radius:8px;padding:10px 12px;margin-bottom:8px;border:1px solid var(--borda)">
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:6px">
        <div><span style="font-size:13px;font-weight:600;color:var(--txt)">${fDt(data)}</span>${at?.valor?`<span style="font-size:12px;color:var(--verde);margin-left:8px">💰 ${fmtBRL(at.valor)}</span>`:''}${at?.verificacaoData?`<span class="ver-badge" style="margin-left:6px">🔬 ver. ${fDt(at.verificacaoData)}</span>`:''}</div>
        <div style="display:flex;gap:6px"><button class="btn" aria-label="Editar" style="padding:4px 10px;font-size:12px;color:var(--azul)" onclick="editarAtendData('${data}')">✏️ Editar</button><button class="btn" aria-label="Excluir atendimento" style="padding:4px 10px;font-size:12px;color:var(--vermelho)" onclick="excluirAtendData('${data}')" title="Excluir atendimento">🗑</button></div>
      </div>
      ${ts.map(t=>`<div style="font-size:13px;color:var(--ct);padding:2px 0">• ${escapeHtml(t.nome)} · ${t.prazo>0?t.prazo+' '+(t.prazo===1?'mês':'meses'):'Sem retorno'}${t.dataRetorno?' → '+fDt(t.dataRetorno):''}${t.valor?` · <span style="color:var(--verde);font-weight:500">${fmtBRL(t.valor)}</span>`:''}</div>`).join('')}
    </div>`;
  }).join('');
}

function editarAtendData(data){
  const id=document.getElementById('a-id').value;const pac=pacs.find(p=>p.id===id);
  document.getElementById('a-data').value=data;
  const tratsData=(pac?.tratamentos_adicionais||[]).filter(t=>t.dataAtendimento===data);
  const el=document.getElementById('a-trats');el.innerHTML='';
  tratsData.forEach(t=>addTratComDataPreenchido('a-trats',t.nome,t.prazo,t.valor||''));
  const verDias=tratsData[0]?.verificacaoDias||0;
  document.getElementById('a-ver-dias').value=verDias;
  // Inicializar data de verificação
  const verDataExist=tratsData[0]?.verificacaoData||null;
  const verInp=document.getElementById('a-ver-data-input');
  if(verInp){if(verDataExist)verInp.value=verDataExist;else atualizarVerLabel(data);}
  document.getElementById('a-data').scrollIntoView({behavior:'smooth'});
}

async function excluirAtendData(data){
  if(!confirm(`Excluir atendimento de ${fDt(data)}?`))return;
  const id=document.getElementById('a-id').value;const pacAtual=pacs.find(p=>p.id===id);
  const tratsFinais=(pacAtual?.tratamentos_adicionais||[]).filter(t=>t.dataAtendimento!==data);
  const atends=(pacAtual?.atendimentos||[]).filter(a=>a.data!==data);
  const{error}=await db.from('pacientes').update({tratamentos_adicionais:tratsFinais,atendimentos:atends,tratamento:tratsFinais[tratsFinais.length-1]?.nome||null}).eq('id',id);
  if(error){toast('Erro','vermelho');return;}
  toast('Atendimento excluído ✓','verde');await carregar();
  const pac=pacs.find(p=>p.id===id);if(pac)renderHistorico(pac);
  document.getElementById('a-trats').innerHTML='';addTratComData('a-trats');document.getElementById('a-data').value=HOJE_STR;const aValor=document.getElementById('a-valor');if(aValor)aValor.value='';
}

function abrAtend(p){
  document.getElementById('a-id').value=p.id;
  // Resetar aba documentos
  _atendDocsOpen=false;
  _atendDocsPacId=p.id;
  document.getElementById('atend-docs-section').style.display='none';
  const btnD=document.getElementById('btn-atend-docs');
  if(btnD){btnD.style.background='';btnD.style.color='';}
  document.getElementById('a-pac-nome').textContent=p.nome+(p.apelido?` (${escapeHtml(p.apelido)})`:'');
  document.getElementById('a-pac-tel').textContent=p.telefone;
  document.getElementById('a-data').value=HOJE_STR;
  document.getElementById('a-ver-dias').value=15;
  const _aProf=document.getElementById('a-prof'); if(_aProf) _aProf.value='';
  calcVerData();
  const el=document.getElementById('a-trats');el.innerHTML='';
  const tratsHoje=(p.tratamentos_adicionais||[]).filter(t=>t.dataAtendimento===HOJE_STR);
  if(tratsHoje.length>0)tratsHoje.forEach(t=>addTratComDataPreenchido('a-trats',t.nome,t.prazo,t.valor||''));
  else addTratComData('a-trats');
  renderHistorico(p);
  const _mAtend=document.getElementById('m-atend');_mAtend.dataset.abertoEm=Date.now();_mAtend.classList.add('open');

  // Rascunho automático (protege contra perda de digitação em atendimentos longos)
  window._atendRascunhoChave='atendimento_'+p.id;
  const rascAt=rascunhoDinamicoChecar(window._atendRascunhoChave);
  if(rascAt && tratsHoje.length===0){ // só sobrepõe se não havia atendimento de hoje já salvo
    aplicarRascunhoAtend(rascAt.dados);
    toast('📝 Recuperamos o que você tinha digitado às '+rascunhoFormatarHora(rascAt.quando),'amarelo');
  }
  rascunhoAtendAtivar();
}
function fchAtend(){
  document.getElementById('m-atend').classList.remove('open');
  if(window._atendRascunhoChave) rascunhoLimpar(window._atendRascunhoChave);
}

function coletarRascunhoAtend(){
  const items=Array.from(document.querySelectorAll('#a-trats .ti'));
  const trats=items.map(item=>{const ss=item.querySelectorAll('select');const valInput=item.querySelector('input[type="number"]');return{nome:ss[0]?.value||'',prazo:parseInt(ss[1]?.value)||0,valor:valInput?.value||''};}).filter(t=>t.nome);
  return{
    trats,
    data:document.getElementById('a-data')?.value||'',
    verDias:document.getElementById('a-ver-dias')?.value||''
  };
}

function aplicarRascunhoAtend(dados){
  document.getElementById('a-trats').innerHTML='';
  if(dados.trats&&dados.trats.length) dados.trats.forEach(t=>addTratComData('a-trats',t.nome,t.prazo,t.valor));
  else addTratComData('a-trats');
  if(dados.data) document.getElementById('a-data').value=dados.data;
  if(dados.verDias!=='') document.getElementById('a-ver-dias').value=dados.verDias;
  calcVerData();
}

let _atendRascunhoWired=false;
function rascunhoAtendAtivar(){
  function salvarAtAgora(){
    if(!window._atendRascunhoChave) return;
    rascunhoDinamicoSalvar(window._atendRascunhoChave, coletarRascunhoAtend);
  }
  if(_atendRascunhoWired) return;
  _atendRascunhoWired=true;
  ['a-trats','a-data','a-ver-dias'].forEach(id=>{
    const el=document.getElementById(id);
    if(!el) return;
    el.addEventListener('input',()=>{
      clearTimeout(_RASCUNHO_TIMER['atendimento']);
      _RASCUNHO_TIMER['atendimento']=setTimeout(salvarAtAgora,800);
    });
  });
  const salvarImediatoAt=()=>{clearTimeout(_RASCUNHO_TIMER['atendimento']);salvarAtAgora();};
  window.addEventListener('beforeunload',salvarImediatoAt);
  window.addEventListener('pagehide',salvarImediatoAt);
  document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='hidden')salvarImediatoAt();});
}

async function salvarAtend(){
  const id=document.getElementById('a-id').value;const dataAtend=document.getElementById('a-data').value;
  if(!dataAtend){toast('Informe a data!','vermelho');return;}
  const items=Array.from(document.querySelectorAll('#a-trats .ti'));
  const trats=items.map(item=>{const ss=item.querySelectorAll('select');const valInput=item.querySelector('input[type="number"]');return{nome:ss[0].value,prazo:parseInt(ss[1].value),valor:parseFloat(valInput?.value)||0};}).filter(t=>t.nome);
  if(!trats.length){toast('Adicione ao menos um tratamento!','vermelho');return;}
  const tc=tratsComDatas(trats,dataAtend);
  const pacAtual=pacs.find(p=>p.id===id);
  const tratsAntigos=(pacAtual?.tratamentos_adicionais||[]);
  const tratsOutrasDatas=tratsAntigos.filter(t=>t.dataAtendimento!==dataAtend);
  const tratsFinais=[...tratsOutrasDatas,...tc];
  const valorTotal=tc.reduce((s,t)=>s+(parseFloat(t.valor)||0),0)||null;
  const verDias=parseInt(document.getElementById('a-ver-dias').value)||0;
  const verificacaoData=document.getElementById('a-ver-data-input')?.value||null;
  const atends=(pacAtual?.atendimentos||[]).filter(a=>a.data!==dataAtend);
  atends.push({data:dataAtend,valor:valorTotal,verificacaoDias:verDias,verificacaoData,trats:tc.map(t=>({nome:t.nome,prazo:t.prazo}))});
  const btn=document.getElementById('btn-atend-salvar');btn.disabled=true;btn.textContent='Salvando...';
  // 1. Salvar atendimento no paciente
  const{error}=await db.from('pacientes').update({tratamentos_adicionais:tratsFinais,tratamento:tratsFinais[tratsFinais.length-1]?.nome||null,data_atendimento:dataAtend,atendimentos:atends}).eq('id',id);
  btn.disabled=false;btn.innerHTML='✓ Salvar atendimento';
  if(error){toast('Erro: '+error.message,'vermelho');return;}
  if(window._atendRascunhoChave) rascunhoLimpar(window._atendRascunhoChave);
  // 2. Criar plano_tratamento
  if(valorTotal){
    const descProcedimentos=tc.map(t=>t.nome).join(' + ');
    const pacNome=pacAtual?.nome||'';
    const {data:plano,error:ePlano}=await db.from('planos_tratamento').insert({
      paciente_id:id,status:'ativo',
      obs:descProcedimentos
    }).select().single();
    if(!ePlano&&plano){
      // 3. Criar plano_itens (um por tratamento)
      const itens=tc.map(t=>({
        plano_id:plano.id,paciente_id:id,
        procedimento:t.nome,valor:parseFloat(t.valor)||0,
        status:'pendente',data_realizacao:dataAtend
      }));
      if(itens.length){ const{error:eItIns}=await db.from('plano_itens').insert(itens); if(eItIns) console.warn('[it-ins]',eItIns); }
      // 4. Lançar receita no financeiro vinculada ao plano
      // RPC (SECURITY DEFINER): permite lançar receita de atendimento mesmo
      // sem a permissão 'financeiro' — não é um INSERT direto na tabela.
      const{error:eFinAtend}=await db.rpc('lancar_financeiro_atendimento',{
        p_tipo:'receita',p_data:dataAtend,
        p_descricao:`${descProcedimentos} — ${pacNome}`,
        p_categoria:CATEGORIA_PADRAO(),
        p_valor:valorTotal,
        p_forma_pagamento:'pix',
        p_status:'pendente',
        p_paciente_id:id,
        p_orcamento_id:plano.id,
        p_obs:'Entrada — aguardando pagamento',
        p_profissional_id: document.getElementById('a-prof')?.value||null
      });
    }
  }
  toast('Atendimento salvo! ✓','verde');await carregar();
  renderAtendPendentes();
  const pac=pacs.find(p=>p.id===id);if(pac)renderHistorico(pac);
  document.getElementById('a-trats').innerHTML='';addTratComData('a-trats');document.getElementById('a-data').value=HOJE_STR;document.getElementById('a-ver-dias').value=15;atualizarVerLabel(HOJE_STR);
}
document.getElementById('m-atend').addEventListener('click',e=>{
  if(e.target!==e.currentTarget) return;
  const _abEm=parseInt(document.getElementById('m-atend').dataset.abertoEm||'0');
  if(Date.now()-_abEm<400) return;
  fchAtend();
});

// ── DOCUMENTOS RÁPIDOS ──
const DOCS_TIPOS=[
  {tipo:'anamnese',icon:'📋',label:'Anamnese'},
  {tipo:'termo-botox',icon:'💉',label:'Termo Botox'},
  {tipo:'termo-preenchimento',icon:'💉',label:'Preenchimento'},
  {tipo:'termo-bioestimulador',icon:'💉',label:'Bioestimulador'},
  {tipo:'autorizacao-imagem',icon:'📸',label:'Imagem'},
  {tipo:'orcamento',icon:'💰',label:'Orçamento'},
  {tipo:'planejamento',icon:'📐',label:'Planejamento'},
  {tipo:'odontograma',icon:'🦷',label:'Odontograma'},
  {tipo:'anamnese-odonto',icon:'📝',label:'Anamnese Odonto'},
  {tipo:'receituario',icon:'💊',label:'Receituário Médico'},
  {tipo:'receituario-estetico',icon:'✨',label:'Receituário Estético'},
];


// ── ABRIR FICHA DO PACIENTE PELA AGENDA ──
function abrFichaDaAgenda(pacId, nomeFallback, telFallback){
  let p = pacId ? pacs.find(x=>x.id===pacId) : null;
  if(!p && telFallback){
    const telL=telFallback.replace(/\D/g,'');
    p=pacs.find(x=>x.telefone.replace(/\D/g,'')===telL);
  }
  if(!p && nomeFallback){
    const nL=nomeFallback.toLowerCase().trim();
    p=pacs.find(x=>x.nome.toLowerCase().trim()===nL||(x.apelido&&x.apelido.toLowerCase().trim()===nL));
  }
  if(!p){toast('Paciente não vinculado ao cadastro','vermelho');return;}
  // Ir para a ficha do paciente
  window.location.href=`paciente.html?id=${p.id}`;
}


// ── BOTÃO FICHA RÁPIDA ──
function injetarBtnFicha(){
  document.querySelectorAll('.ci').forEach(ci=>{
    if(ci.dataset.fichaOk) return;
    ci.dataset.fichaOk='1';
    const ca=ci.querySelector('.ca');
    if(!ca) return;
    const nome=(ci.querySelector('.cn')||{}).textContent||'';
    const cd=(ci.querySelector('.cd')||{}).textContent||'';
    const telMatch=cd.match(/1[5-9]\d{8}/);
    const tel=telMatch?telMatch[0]:'';
    let p=pacs.find(x=>x.nome===nome||(x.apelido&&x.apelido===nome));
    if(!p&&tel){const tl=tel.replace(/\D/g,'');p=pacs.find(x=>(x.telefone||'').replace(/\D/g,'').endsWith(tl)||tl.endsWith((x.telefone||'').replace(/\D/g,'')));}
    if(!p&&nome){const nl=nome.toLowerCase().trim();p=pacs.find(x=>x.nome.toLowerCase().trim()===nl||(x.apelido&&x.apelido.toLowerCase().trim()===nl));}
    // Se o card já tem link Ficha explícito (renders com paciente_id), só remove 🔗
    if(ca.querySelector('a[href*="paciente.html"]')){
      ca.querySelectorAll('.btn-vincular').forEach(b=>b.remove());
      return;
    }
    if(!p) return; // sem match — 🔗 do render permanece (se houver)
    // Achou o paciente → remover 🔗 se presente e adicionar 👤 + 🩺
    ca.querySelectorAll('.btn-vincular').forEach(b=>b.remove());
    // Botão 👤 Ficha
    const btn=document.createElement('a');
    btn.className='btn';btn.style.cssText='padding:5px 8px;font-size:13px;flex-shrink:0;text-decoration:none';
    btn.title='Abrir ficha do paciente';btn.textContent='👤';
    btn.href=`paciente.html?id=${p.id}`;
    ca.insertBefore(btn,ca.firstChild);
    // Botão 🩺 Atendimento
    const btnAt=document.createElement('button');
    btnAt.className='btn';btnAt.style.cssText='padding:5px 8px;font-size:13px;flex-shrink:0';
    btnAt.title='Registrar atendimento';btnAt.textContent='🩺';
    btnAt.addEventListener('click',()=>abrAtend(p));
    ca.insertBefore(btnAt,ca.firstChild);
  });
}


// ── DOCUMENTOS NO MODAL DE ATENDIMENTO ──
const DOCS_NOMES={anamnese:'📋 Anamnese','termo-botox':'💉 Termo Botox','termo-preenchimento':'💉 Preenchimento','termo-bioestimulador':'💉 Bioestimuladores','autorizacao-imagem':'📸 Autorização Imagem',orcamento:'💰 Orçamento',planejamento:'📐 Planejamento',odontograma:'🦷 Odontograma','anamnese-odonto':'📝 Anamnese Odonto',receituario:'💊 Receituário Médico','receituario-estetico':'✨ Receituário Estético'};

let _atendDocsPacId=null;
let _atendDocsOpen=false;

function toggleAtendDocs(){
  const sec=document.getElementById('atend-docs-section');
  _atendDocsOpen=!_atendDocsOpen;
  sec.style.display=_atendDocsOpen?'block':'none';
  const btn=document.getElementById('btn-atend-docs');
  btn.style.background=_atendDocsOpen?'var(--verde)':'';
  btn.style.color=_atendDocsOpen?'white':'';
  if(_atendDocsOpen&&_atendDocsPacId) carregarAtendDocs(_atendDocsPacId);
}

async function carregarAtendDocs(pacId){
  _atendDocsPacId=pacId;
  const DOCS_TIPOS2=[
    {tipo:'anamnese',icon:'📋',label:'Anamnese'},
    {tipo:'orcamento',icon:'💰',label:'Orçamento'},
    {tipo:'termo-botox',icon:'💉',label:'Termo Botox'},
    {tipo:'termo-preenchimento',icon:'💉',label:'Preenchimento'},
    {tipo:'termo-bioestimulador',icon:'💉',label:'Bioestimuladores'},
    {tipo:'autorizacao-imagem',icon:'📸',label:'Autorização'},
    {tipo:'planejamento',icon:'📐',label:'Planejamento'},
    {tipo:'odontograma',icon:'🦷',label:'Odontograma'},
    {tipo:'anamnese-odonto',icon:'📝',label:'An. Odonto'},
    {tipo:'receituario',icon:'💊',label:'Receituário'},
    {tipo:'receituario-estetico',icon:'✨',label:'Rec. Estético'},
  ];
  // Botões para criar documentos
  document.getElementById('atend-docs-btns').innerHTML=DOCS_TIPOS2.map(d=>
    `<button class="btn" style="padding:8px 6px;font-size:11px;flex-direction:column;gap:3px;text-align:center;height:60px;justify-content:center" onclick="abrirDocAtend('${d.tipo}','${pacId}')">
      <span style="font-size:18px">${d.icon}</span>${d.label}
    </button>`).join('');
  // Documentos salvos
  const lista=document.getElementById('atend-docs-lista');
  lista.innerHTML='<div style="font-size:12px;color:var(--ct)">Carregando...</div>';
  const{data}=await db.from('documentos').select('*').eq('paciente_id',pacId).order('criado_em',{ascending:false});
  if(!data||!data.length){
    lista.innerHTML='<div style="font-size:12px;color:var(--ct);padding:4px 0">Nenhum documento salvo ainda.</div>';
    return;
  }
  lista.innerHTML=data.map(d=>`
    <div style="display:flex;align-items:center;justify-content:space-between;padding:6px 8px;border:1px solid var(--borda);border-radius:6px;margin-bottom:4px">
      <div>
        <div style="font-size:13px;font-weight:500">${DOCS_NOMES[d.tipo]||d.tipo}</div>
        <div style="font-size:11px;color:var(--ct)">Salvo em ${fDt(d.data_assinatura||d.criado_em?.split('T')[0])}</div>
      </div>
      <a href="documentos.html?pac=${pacId}&ver=${d.id}&doc=${d.tipo}" target="_blank" class="btn" aria-label="Ver documento" style="padding:5px 10px;font-size:12px">👁 Ver</a>
    </div>`).join('');
}

function abrirDocAtend(tipo,pacId){
  window.open('documentos.html?pac='+pacId+'&doc='+tipo,'_blank');
}


// ── INFORMATIVOS PÓS-PROCEDIMENTO ──
const INFORMATIVOS={"botox": {"titulo": "💉 Toxina Botulínica", "texto": "Olá! 😊 Aqui estão os cuidados após sua aplicação de *Toxina Botulínica*. Para melhores resultados, siga as orientações abaixo:\n\n✅ *Nas primeiras 4 horas:*\n• Não deite nem incline a cabeça para baixo\n• Não toque, massageie nem pressione a área tratada\n• Não use capacete, chapéu ou faixas na cabeça\n\n✅ *Nas primeiras 24 horas:*\n• Evite atividades físicas intensas\n• Evite sauna, banho quente e exposição ao sol\n• Evite álcool em excesso\n• Não faça procedimentos faciais (limpeza, peeling, laser)\n\n✅ *Nos primeiros 7 a 14 dias:*\n• O efeito completo aparece gradualmente — aguarde para avaliar o resultado final\n• Use protetor solar diariamente\n\n⚠️ *Em caso de inchaço excessivo, vermelhidão intensa, dor persistente ou sintomas incomuns — entre em contato imediatamente.*\n\nQualquer dúvida, estou à disposição! 💚\n*Dra. Anna Carolina | CRO 82281 | (17) 98211-3940*"}, "preenchimento": {"titulo": "💧 Preenchimento Facial", "texto": "Olá! 😊 Aqui estão os cuidados após seu *Preenchimento Facial*. Para melhores resultados, siga as orientações abaixo:\n\n✅ *Nas primeiras 24 horas:*\n• Evite tocar, pressionar ou massagear a área tratada\n• Evite exposição ao sol e camas de bronzeamento\n• Evite alimentos e bebidas quentes e muito condimentados\n• Compressas frias (envoltas em toalha) ajudam a reduzir o inchaço\n\n✅ *Nas primeiras 48 horas:*\n• Evite atividades físicas vigorosas\n• Use apenas produtos indicados pelo profissional\n\n✅ *Cuidados gerais:*\n• Use protetor solar diariamente\n• Mantenha boa hidratação\n\n⚠️ *Em caso de inchaço excessivo, vermelhidão intensa, dor persistente, calor excessivo ou sintomas incomuns — entre em contato imediatamente.*\n\nQualquer dúvida, estou à disposição! 💚\n*Dra. Anna Carolina | CRO 82281 | (17) 98211-3940*"}, "bioestimulador": {"titulo": "✨ Bioestimuladores de Colágeno", "texto": "Olá! 😊 Aqui estão os cuidados após *Bioestimuladores de Colágeno*. Para melhores resultados, siga as orientações abaixo:\n\n✅ *Massagem essencial:*\n• Massageie a área tratada *5x ao dia, por 5 minutos, durante 5 dias* — fundamental!\n\n✅ *Nas primeiras 48 horas:*\n• Evite atividades físicas vigorosas\n• Não deite de bruços nas primeiras noites\n\n✅ *Nas primeiras 2 semanas:*\n• Evite exposição solar excessiva nas áreas tratadas\n• Use protetor solar de amplo espectro\n\n✅ *Nas primeiras 4 semanas:*\n• Evite peelings, microagulhamento ou laser nas áreas tratadas\n\n✅ *Cuidados gerais:*\n• Beba bastante água — potencializa os resultados\n\n⚠️ *Em caso de inchaço excessivo, vermelhidão intensa ou dor persistente — entre em contato.*\n\nQualquer dúvida, estou à disposição! 💚\n*Dra. Anna Carolina | CRO 82281 | (17) 98211-3940*"}, "skinbooster": {"titulo": "💦 Skinbooster", "texto": "Olá! 😊 Aqui estão os cuidados após seu *Skinbooster*. Para melhores resultados, siga as orientações abaixo:\n\n✅ *Nas primeiras 24 horas:*\n• Não toque nem massageie a área tratada\n• Evite maquiagem e cosméticos\n• Evite sol, sauna e banhos muito quentes\n• Evite atividades físicas intensas\n\n✅ *Nos primeiros dias:*\n• Pequenas marcas e inchaço leve são normais e somem em poucos dias\n• Use protetor solar diariamente\n• Beba bastante água\n\n✅ *Resultado esperado:*\n• Pele progressivamente mais hidratada, luminosa e firme nas semanas seguintes\n\n⚠️ *Em caso de inchaço persistente, vermelhidão intensa ou nódulos — entre em contato.*\n\nQualquer dúvida, estou à disposição! 💚\n*Dra. Anna Carolina | CRO 82281 | (17) 98211-3940*"}, "prp": {"titulo": "🩸 PRP / PRF", "texto": "Olá! 😊 Aqui estão os cuidados após *PRP/PRF (Plasma Rico em Plaquetas)*. Para melhores resultados, siga as orientações abaixo:\n\n✅ *Nas primeiras 24 horas:*\n• Não lave o rosto nem aplique cosméticos\n• Evite toque, pressão ou massagem\n• Evite sol, sauna e calor\n• Não use maquiagem\n\n✅ *Nos primeiros 3 dias:*\n• Higiene suave com sabonete neutro e água fria\n• Evite atividades físicas intensas\n• Não use retinol, ácidos ou esfoliantes\n\n✅ *Na primeira semana:*\n• Use apenas hidratante e protetor solar indicados\n• Vermelhidão e pequenos hematomas são normais\n\n⚠️ *Em caso de dor intensa, febre ou inchaço excessivo — entre em contato imediatamente.*\n\nQualquer dúvida, estou à disposição! 💚\n*Dra. Anna Carolina | CRO 82281 | (17) 98211-3940*"}, "fios-pdo": {"titulo": "🪡 Fios de PDO (Lifting)", "texto": "Olá! 😊 Aqui estão os cuidados após *Lifting com Fios de PDO*. Para melhores resultados, siga as orientações abaixo:\n\n✅ *Nas primeiras 48 horas:*\n• Não toque nem massageie a área tratada\n• Evite expressões faciais exageradas\n• Durma de barriga para cima com a cabeça levemente elevada\n• Compressas frias ajudam a reduzir o inchaço\n• Evite atividades físicas intensas\n\n✅ *Na primeira semana:*\n• Evite maquiagem pesada e sauna\n• Alimentos macios nos primeiros dias\n• Use protetor solar diariamente\n\n✅ *No primeiro mês:*\n• Evite massagens faciais intensas e laser na área\n• O efeito final se desenvolve em 2 a 3 meses\n\n⚠️ *Em caso de assimetria intensa, dor crescente ou nódulos visíveis — entre em contato.*\n\nQualquer dúvida, estou à disposição! 💚\n*Dra. Anna Carolina | CRO 82281 | (17) 98211-3940*"}, "rinomodelacao": {"titulo": "👃 Rinomodelação", "texto": "Olá! 😊 Aqui estão os cuidados após sua *Rinomodelação*. Para melhores resultados, siga as orientações abaixo:\n\n✅ *Nos primeiros 3 dias:*\n• Não toque, aperte nem massageie o nariz\n• Evite óculos apoiados no nariz (prefira lentes de contato)\n• Não pratique atividades físicas intensas\n• Evite exposição ao sol\n\n✅ *Na primeira semana:*\n• Não aplique cosméticos diretamente sobre o nariz\n• Evite ambientes quentes como sauna\n• Use protetor solar nas áreas tratadas\n\n✅ *Resultado:*\n• Pequeno inchaço e hematomas são normais\n• O resultado final aparece após a reabsorção completa do inchaço\n\n⚠️ *Sinal de alerta — entre em contato IMEDIATAMENTE se:*\nDor intensa e crescente, palidez ou roxidão na ponta do nariz, febre ou inchaço excessivo.\n\nQualquer dúvida, estou à disposição! 💚\n*Dra. Anna Carolina | CRO 82281 | (17) 98211-3940*"}, "lipo-papada": {"titulo": "✂️ Lipo de Papada Enzimática", "texto": "Olá! 😊 Aqui estão os cuidados após *Lipo de Papada Enzimática*. Para melhores resultados, siga as orientações abaixo:\n\n✅ *Nas primeiras 48 horas:*\n• Evite tocar, apertar ou massagear a papada sem orientação\n• Durma com a cabeça levemente elevada\n• Compressas frias aliviam o inchaço\n• Evite exercícios intensos\n\n✅ *Nos primeiros 7 dias:*\n• ⚠️ *Não use anti-inflamatórios* sem orientação (interferem no resultado)\n• Evite exposição solar direta — use protetor solar\n• Siga apenas produtos e medicações indicados\n\n✅ *A partir do 4º dia:*\n• Use a faixa compressora conforme orientado\n• Drenagem linfática ajuda a reduzir o inchaço mais rápido\n\n✅ *Resultado:*\n• Inchaço e sensibilidade são normais na primeira semana\n• Resultado definitivo em 4 a 8 semanas\n\n⚠️ *Em caso de dor intensa, febre ou inchaço crescente após 48h — entre em contato imediatamente.*\n\nQualquer dúvida, estou à disposição! 💚\n*Dra. Anna Carolina | CRO 82281 | (17) 98211-3940*"}, "microagulhamento": {"titulo": "🔬 Microagulhamento", "texto": "Olá! 😊 Aqui estão os cuidados após *Microagulhamento*. Para melhores resultados, siga as orientações abaixo:\n\n✅ *Nas primeiras 24 horas:*\n• Lave o rosto com água fria e sabonete neutro — movimentos suaves\n• Não use maquiagem, perfume nem cosméticos comuns\n• Evite sol, sauna e atividades físicas intensas\n• Não toque o rosto desnecessariamente\n\n✅ *Nos primeiros 3 a 5 dias:*\n• Use apenas produtos indicados (hidratante e protetor solar)\n• Evite retinol, ácidos e esfoliantes\n• Protetor solar é obrigatório — reaplicar a cada 2h se exposta ao sol\n\n✅ *Resultado:*\n• Vermelhidão e sensação de calor são normais e passam em 24-48h\n• Resultados progressivos com a renovação do colágeno\n\n⚠️ *Em caso de bolhas, dor crescente ou febre — entre em contato.*\n\nQualquer dúvida, estou à disposição! 💚\n*Dra. Anna Carolina | CRO 82281 | (17) 98211-3940*"}, "peeling": {"titulo": "🧴 Peeling Químico", "texto": "Olá! 😊 Aqui estão os cuidados após *Peeling Químico*. Para melhores resultados, siga as orientações abaixo:\n\n✅ *Nas primeiras 24 horas:*\n• Não lave o rosto até orientação\n• Não toque, coce nem descasque a pele manualmente\n• Evite sol completamente e não use maquiagem\n\n✅ *Durante a descamação (3 a 7 dias):*\n• Deixe a pele descamar naturalmente — nunca arranque a pele solta\n• Use apenas hidratante e protetor solar indicados\n• Beba bastante água\n• Evite calor (sauna, exercícios, banho quente)\n\n✅ *Proteção solar:*\n• Protetor solar todos os dias por pelo menos 30 dias\n• Evite exposição solar prolongada no primeiro mês\n\n⚠️ *Em caso de queimação intensa ou bolhas — entre em contato.*\n\nQualquer dúvida, estou à disposição! 💚\n*Dra. Anna Carolina | CRO 82281 | (17) 98211-3940*"}, "clareamento": {"titulo": "🦷 Clareamento Dental", "texto": "Olá! 😊 Aqui estão os cuidados após seu *Clareamento Dental*. Para melhores resultados, siga as orientações abaixo:\n\n✅ *Nas primeiras 48 horas — dieta branca:*\nEvite alimentos e bebidas que mancham:\n• ☕ Café, chá preto, chá mate\n• 🍷 Vinho tinto e refrigerantes escuros\n• 🍋 Sucos ácidos e frutas muito coloridas\n• 🍝 Molho de tomate, curry, açafrão\n• 🚬 Cigarro\n\n✅ *Sensibilidade:*\n• Sensibilidade nos dentes é normal e passa em 24 a 72h\n• Use o gel dessensibilizante indicado se necessário\n• Evite alimentos muito quentes ou muito frios\n\n✅ *Manutenção:*\n• Escove regularmente e mantenha higiene rigorosa\n• Retorne para avaliação conforme agendado\n\n⚠️ *Em caso de sensibilidade intensa por mais de 3 dias — entre em contato.*\n\nQualquer dúvida, estou à disposição! 💚\n*Dra. Anna Carolina | CRO 82281 | (17) 98211-3940*"}, "extracao": {"titulo": "🦷 Extração Dentária", "texto": "Olá! 😊 Aqui estão os cuidados após sua *Extração Dentária*. Para melhores resultados, siga as orientações abaixo:\n\n✅ *Nas primeiras 2 horas:*\n• Morda o chumaço de gaze firmemente por 30 a 60 minutos\n• Não cuspa com força nem enxágue a boca\n• Aguarde a anestesia passar para comer\n\n✅ *No primeiro dia:*\n• Não fume — prejudica a cicatrização e pode causar alveolite\n• Não beba com canudinho\n• Gelo por fora do rosto: 20 min com, 20 min sem\n• Alimentos frios, macios e pastosos\n• Evite atividades físicas\n\n✅ *Nos primeiros 7 dias:*\n• Escove normalmente os outros dentes, com cuidado na região\n• Bochecho suave com água morna e sal (a partir do 2º dia)\n• Tome os medicamentos prescritos corretamente\n• Evite álcool e alimentos duros\n\n⚠️ *Entre em contato se:*\nSangramento intenso que não para, dor que aumenta após 3 dias, febre ou mau cheiro no local.\n\nQualquer dúvida, estou à disposição! 💚\n*Dra. Anna Carolina | CRO 82281 | (17) 98211-3940*"}, "canal": {"titulo": "🦷 Tratamento de Canal", "texto": "Olá! 😊 Aqui estão os cuidados após seu *Tratamento de Canal*. Para melhores resultados, siga as orientações abaixo:\n\n✅ *Nas primeiras 24 a 48 horas:*\n• Evite mastigar do lado do dente tratado\n• Tome os medicamentos prescritos nos horários indicados\n• Gelo por fora do rosto se houver inchaço (20 min com, 20 min sem)\n• Prefira alimentos macios\n\n✅ *Higiene:*\n• Continue escovando normalmente\n• Use fio dental com cuidado na região\n\n✅ *Importante:*\n• Sensibilidade por alguns dias é normal\n• Retorne na data marcada para continuação\n\n⚠️ *Entre em contato se:*\nDor intensa que não passa, inchaço crescente, febre ou o provisório cair.\n\nQualquer dúvida, estou à disposição! 💚\n*Dra. Anna Carolina | CRO 82281 | (17) 98211-3940*"}, "implante": {"titulo": "🔩 Implante Dentário", "texto": "Olá! 😊 Aqui estão os cuidados após seu *Implante Dentário*. Para melhores resultados, siga as orientações abaixo:\n\n✅ *Nas primeiras 24 horas:*\n• Morda a gaze por 1 hora\n• Gelo por fora: 20 min com, 20 min sem, por 4 horas\n• Não cuspa com força nem enxágue vigorosamente\n• Repouse\n\n✅ *Na primeira semana:*\n• Tome os medicamentos rigorosamente\n• Alimentos macios do lado oposto\n• ⚠️ Não fume — maior risco para a osseointegração\n• Higiene suave na região\n\n✅ *No primeiro mês:*\n• Evite pressão direta sobre o implante\n• Compareça às consultas de acompanhamento\n\n⚠️ *Entre em contato imediatamente se:*\nSangramento intenso, febre, inchaço crescente após 48h, dor crescente ou mobilidade do implante.\n\nQualquer dúvida, estou à disposição! 💚\n*Dra. Anna Carolina | CRO 82281 | (17) 98211-3940*"}, "restauracao": {"titulo": "🦷 Restauração Dental", "texto": "Olá! 😊 Aqui estão os cuidados após sua *Restauração Dental*. Para melhores resultados, siga as orientações abaixo:\n\n✅ *Nas primeiras horas:*\n• Aguarde a anestesia passar antes de comer\n• Evite alimentos muito quentes ou muito frios\n\n✅ *Nos primeiros dias:*\n• Pode haver leve sensibilidade — é normal e passa\n• Mastigue com cuidado no lado restaurado\n• Evite alimentos duros e pegajosos (balas, gelo, caldo de cana)\n\n✅ *Manutenção:*\n• Escove normalmente incluindo a restauração\n• Use fio dental diariamente\n• Se a mordida parecer alta, retorne para ajuste\n\n⚠️ *Entre em contato se:*\nSensibilidade que não melhora em 1 semana ou restauração que lascou.\n\nQualquer dúvida, estou à disposição! 💚\n*Dra. Anna Carolina | CRO 82281 | (17) 98211-3940*"}, "profilaxia": {"titulo": "✨ Limpeza Dental (Profilaxia)", "texto": "Olá! 😊 Aqui estão os cuidados após sua *Limpeza Dental*. Para melhores resultados, siga as orientações abaixo:\n\n✅ *Nas primeiras 24 horas:*\n• Leve sensibilidade ou sangramento gengival é normal\n• Evite alimentos muito quentes, frios ou ácidos se houver sensibilidade\n\n✅ *Manutenção do resultado:*\n• Escove pelo menos 2x ao dia com creme dental com flúor\n• Use fio dental diariamente\n• Retorne para manutenção a cada 6 meses\n\n✅ *Dica:*\n• Uma boa higiene em casa é fundamental para manter o resultado por mais tempo!\n\nQualquer dúvida, estou à disposição! 💚\n*Dra. Anna Carolina | CRO 82281 | (17) 98211-3940*"}, "facetas": {"titulo": "😁 Facetas / Lentes de Contato Dental", "texto": "Olá! 😊 Aqui estão os cuidados com suas *Facetas / Lentes de Contato Dental*. Para melhores resultados, siga as orientações abaixo:\n\n✅ *Alimentação:*\n• Evite morder alimentos duros com os dentes da frente\n• Nas primeiras 48h evite café, chá, vinho e açafrão\n• Não morda unhas, canetas nem objetos duros\n\n✅ *Higiene:*\n• Escova macia e creme dental sem abrasivos\n• Fio dental com cuidado nas margens\n\n✅ *Hábitos a evitar:*\n• Ranger ou apertar os dentes (bruxismo) — informe para indicarmos placa protetora\n• Usar os dentes para abrir embalagens\n\n✅ *Com os devidos cuidados, as facetas duram muitos anos!*\n\n⚠️ *Entre em contato se:*\nFaceta lascar, soltar ou irregularidade ao passar a língua.\n\nQualquer dúvida, estou à disposição! 💚\n*Dra. Anna Carolina | CRO 82281 | (17) 98211-3940*"}, "harmonizacao-sorriso": {"titulo": "😊 Harmonização do Sorriso", "texto": "Olá! 😊 Aqui estão os cuidados após sua *Harmonização do Sorriso*. Para melhores resultados, siga as orientações abaixo:\n\n✅ *Nas primeiras 48 horas:*\n• Evite café, vinho tinto, refrigerante escuro e molho de tomate\n• Prefira alimentos macios\n• Não fume\n\n✅ *Higiene oral:*\n• Escova macia pelo menos 3x ao dia\n• Fio dental e enxaguante conforme indicado\n• Hidrate os lábios com vaselina se necessário\n\n✅ *Manutenção:*\n• Retorne nas datas agendadas\n• Use a placa de bruxismo se indicada\n\n⚠️ *Entre em contato se:*\nDor persistente, sensibilidade intensa, sangramento ou irregularidade.\n\nQualquer dúvida, estou à disposição! 💚\n*Dra. Anna Carolina | CRO 82281 | (17) 98211-3940*"}};
const MAPA_INFORMATIVO={"Botox (toxina botulínica)": "botox", "Botox para bruxismo (masseter)": "botox", "Botox para sorriso gengival": "botox", "Preenchimento labial": "preenchimento", "Preenchimento de bigode chinês": "preenchimento", "Preenchimento de olheiras": "preenchimento", "Preenchimento de mandíbula": "preenchimento", "Preenchimento de mento (queixo)": "preenchimento", "Preenchimento de têmporas": "preenchimento", "Preenchimento de maçãs do rosto": "preenchimento", "Radiesse (hidroxiapatita de cálcio)": "preenchimento", "Enzima hialuronidase (dissolução)": "preenchimento", "Bioestimulador de colágeno": "bioestimulador", "Skinbooster": "skinbooster", "PRP / PRF (plasma rico em plaquetas)": "prp", "Lifting com fios de PDO": "fios-pdo", "Rinomodelação": "rinomodelacao", "Lipo de papada (Deoxicolato)": "lipo-papada", "Microagulhamento": "microagulhamento", "Peeling Químico": "peeling", "Clareamento dental (consultório)": "clareamento", "Clareamento dental (caseiro)": "clareamento", "Extração simples": "extracao", "Extração de siso (terceiro molar)": "extracao", "Frenectomia": "extracao", "Tratamento de canal (unirradicular)": "canal", "Tratamento de canal (birradicular)": "canal", "Tratamento de canal (multirradicular)": "canal", "Retratamento de canal": "canal", "Implante dentário": "implante", "Coroa sobre implante": "implante", "Enxerto ósseo": "implante", "Restauração estética (resina)": "restauracao", "Restauração (resina composta)": "restauracao", "Facetas de porcelana": "facetas", "Facetas de resina": "facetas", "Lentes de contato dental": "facetas", "Profilaxia (limpeza dental)": "profilaxia", "Raspagem e alisamento radicular": "profilaxia", "Harmonização do sorriso": "harmonizacao-sorriso"};

function getInformativosSugeridos(trats){
  const vistos=new Set();const res=[];
  trats.forEach(nome=>{const k=MAPA_INFORMATIVO[nome];if(k&&!vistos.has(k)&&INFORMATIVOS[k]){vistos.add(k);res.push(k);}});
  return res;
}

function abrirInformativosAtend(){
  const p=pacs.find(x=>x.id===document.getElementById('a-id').value);
  if(!p)return;
  const trats=getTrats('a-trats').map(t=>t.nome);
  abrirModalInformativos(p.nome,p.telefone,trats);
}

function abrirInformativosConsulta(nomePac,tel,tratamento){
  abrirModalInformativos(nomePac,tel,[tratamento]);
}

function abrirModalInformativos(nomePac,tel,trats){
  const sugeridosKeys=getInformativosSugeridos(trats);
  const sugeridosSet=new Set(sugeridosKeys);
  const modal=document.getElementById('modal-inf');
  document.getElementById('modal-inf-pac').textContent=nomePac+' · '+tel;
  let html='';
  if(sugeridosKeys.length>0){
    html+='<div style="font-size:11px;font-weight:700;color:var(--verde-e);text-transform:uppercase;letter-spacing:.04em;margin-bottom:8px">✅ Sugeridos para o atendimento de hoje</div>';
    sugeridosKeys.forEach(k=>{
      const info=INFORMATIVOS[k];
      html+=`<button onclick="enviarInformativo('${encodeURIComponent(tel)}','${k}')" style="display:flex;align-items:center;gap:10px;width:100%;padding:10px 12px;border:1.5px solid var(--verde);border-radius:8px;background:var(--verde-c);margin-bottom:6px;cursor:pointer;text-align:left"><span style="font-size:22px">📲</span><span style="font-size:13px;font-weight:600;color:var(--verde-e)">${info.titulo}</span></button>`;
    });
  }
  const outros=Object.keys(INFORMATIVOS).filter(k=>!sugeridosSet.has(k));
  if(outros.length>0){
    html+='<div style="font-size:11px;font-weight:700;color:var(--ct);text-transform:uppercase;letter-spacing:.04em;margin:'+(sugeridosKeys.length>0?'12px':'0')+'px 0 8px">📋 Todos os informativos</div>';
    outros.forEach(k=>{
      const info=INFORMATIVOS[k];
      html+=`<button onclick="enviarInformativo('${encodeURIComponent(tel)}','${k}')" style="display:flex;align-items:center;gap:10px;width:100%;padding:8px 12px;border:1.5px solid var(--borda);border-radius:8px;background:var(--bg);margin-bottom:5px;cursor:pointer;text-align:left"><span style="font-size:18px">📄</span><span style="font-size:12px;font-weight:500">${info.titulo}</span></button>`;
    });
  }
  document.getElementById('modal-inf-lista').innerHTML=html;
  modal.style.display='flex';
}

function fecharModalInformativos(){
  document.getElementById('modal-inf').style.display='none';
}

function posProcCard(btn){
  const nome=decodeURIComponent(btn.dataset.nome||'');
  const tel=decodeURIComponent(btn.dataset.tel||'');
  const proc=decodeURIComponent(btn.dataset.proc||'');
  abrirInformativosConsulta(nome,tel,proc);
}

function enviarInformativo(telEnc,chave){
  const tel=decodeURIComponent(telEnc);
  const info=INFORMATIVOS[chave];
  if(!info||!tel)return;
  const num=numeroWhatsApp(tel);
  const assinaturaDinamica='*'+CLINICA_CONFIG.nome+(CLINICA_CONFIG.registro?' | '+CLINICA_CONFIG.registro:'')+(CLINICA_CONFIG.telefone?' | '+CLINICA_CONFIG.telefone:'')+'*';
  const texto=info.texto.replace('*Dra. Anna Carolina | CRO 82281 | (17) 98211-3940*',assinaturaDinamica);
  window.open('https://wa.me/'+num+'?text='+encodeURIComponent(texto),'_blank');
  fecharModalInformativos();
}


// ══════════════════════════════════════════
// MÓDULO FINANCEIRO
// ══════════════════════════════════════════

const CAT_RECEITA = [
  'Harmonização Orofacial','Odontologia','Consulta / Avaliação',
  'Pacote de Tratamento','Produto Vendido','Outros Recebimentos'
];
const CAT_DESPESA = [
  'Produtos / Insumos','Aluguel / Espaço','Equipamentos',
  'Cursos / Capacitação','Marketing / Publicidade','Impostos / Taxas',
  'Salários / Honorários','Manutenção','Softwares / Assinaturas','Outros'
];
const MESES = ['Janeiro','Fevereiro','Março','Abril','Maio','Junho',
               'Julho','Agosto','Setembro','Outubro','Novembro','Dezembro'];
let META_MENSAL = parseFloat(localStorage.getItem('meta_mensal')||'15000');

function abrirConfMeta(){
  const nova = prompt('Meta mensal (R$):', META_MENSAL);
  if(nova && !isNaN(parseFloat(nova))){
    META_MENSAL = parseFloat(nova);
    localStorage.setItem('meta_mensal', META_MENSAL);
    renderFinDashboard();
    toast('Meta atualizada: '+fmtBRL(META_MENSAL),'verde');
  }
}

let _finTab = 'receitas';
let _finLancs = [];
let _finPendFuturos = [];
let _finLancsPrev = [];


// ── ALERTAS FINANCEIROS ──
async function carregarAlertasFin(){
  const hoje = new Date();
  const ini = hoje.toISOString().split('T')[0];
  const fim7 = new Date(hoje);fim7.setDate(fim7.getDate()+7);
  const fim7str = fim7.toISOString().split('T')[0];
  
  const{data} = await db.from('financeiro').select('*')
    .eq('tipo','receita').eq('status','pendente')
    .lte('data', fim7str).order('data',{ascending:true});
  
  if(!data||!data.length) return;
  
  // Mostrar alerta no dashboard
  const vencidos = data.filter(l=>l.data < ini);
  const vencendo = data.filter(l=>l.data >= ini);
  
  const el = document.getElementById('fin-alertas');
  if(!el) return;
  
  let html = '';
  if(vencidos.length){
    html += `<div style="background:#fff0f0;border:1.5px solid var(--vermelho,#e24b4a);border-radius:10px;padding:12px;margin-bottom:8px">
      <div style="font-size:12px;font-weight:700;color:var(--vermelho,#e24b4a);margin-bottom:8px">⚠️ ${vencidos.length} pagamento${vencidos.length>1?'s':''} em atraso</div>
      ${vencidos.map(l=>`<div style="display:flex;justify-content:space-between;align-items:center;padding:6px 0;border-bottom:1px solid rgba(0,0,0,.05)">
        <div><div style="font-size:13px;font-weight:500">${escapeHtml(l.descricao)}</div><div style="font-size:11px;color:var(--ct)">Venceu em ${fDt(l.data)}</div></div>
        <span style="font-weight:700;color:var(--vermelho,#e24b4a)">${fmtBRL(l.valor)}</span>
      </div>`).join('')}
    </div>`;
  }
  if(vencendo.length){
    html += `<div style="background:var(--amarelo-c,#fffbea);border:1.5px solid var(--amarelo,#ef9f27);border-radius:10px;padding:12px;margin-bottom:8px">
      <div style="font-size:12px;font-weight:700;color:#8a6000;margin-bottom:8px">📅 ${vencendo.length} pagamento${vencendo.length>1?'s':''} vencendo em até 7 dias</div>
      ${vencendo.map(l=>`<div style="display:flex;justify-content:space-between;align-items:center;padding:6px 0;border-bottom:1px solid rgba(0,0,0,.05)">
        <div><div style="font-size:13px;font-weight:500">${escapeHtml(l.descricao)}</div><div style="font-size:11px;color:var(--ct)">${fDt(l.data)}</div></div>
        <div style="display:flex;gap:6px;align-items:center">
          <span style="font-weight:700;color:#8a6000">${fmtBRL(l.valor)}</span>
          <button class="btn" style="padding:4px 8px;font-size:11px;background:var(--amarelo);color:white;border-color:var(--amarelo)" onclick="abrirMarcarRecebido('${l.id}',${parseFloat(l.valor)||0})">⏳ Marcar recebido</button>
        </div>
      </div>`).join('')}
    </div>`;
  }
  el.innerHTML = html;
}

// ── Marcar recebido com regime de CAIXA (atualiza data para data do pagamento) ──
// Aceita recebimento parcial: se o valor digitado for menor que o pendente,
// o lançamento atual fica com o valor recebido e uma nova entrada pendente
// nasce com o restante.
let _mrecId = null;

function abrirMarcarRecebido(id, valorPendente){
  _mrecId = id;
  document.getElementById('mrec-data').value = HOJE_STR;
  document.getElementById('mrec-valor').value = valorPendente || '';
  document.getElementById('modal-mrec').style.display = 'flex';
  setTimeout(()=>document.getElementById('mrec-data').focus(),100);
}

function fecharMarcarRecebido(){
  document.getElementById('modal-mrec').style.display = 'none';
  _mrecId = null;
}

async function confirmarMarcarRecebido(){
  if(!_mrecId) return;
  const valorRec = parseFloat(document.getElementById('mrec-valor').value) || 0;
  if(!valorRec){ toast('Informe o valor recebido','vermelho'); return; }
  const btn = document.getElementById('mrec-btn');
  btn.disabled = true; btn.textContent = 'Salvando...';
  const dataRec = document.getElementById('mrec-data').value || HOJE_STR;
  const{error} = await db.rpc('marcar_financeiro_recebido_parcial', {
    p_id: _mrecId, p_valor_recebido: valorRec, p_data: dataRec
  });
  btn.disabled = false; btn.textContent = '✅ Confirmar recebimento';
  if(error){ toast('Erro ao atualizar: '+error.message,'vermelho'); return; }
  toast('✅ Recebido!','verde');
  fecharMarcarRecebido();
  if(document.getElementById('p-cobrancas')?.classList.contains('active')) renderCobrancas();
  await carregarFinanceiro();
  carregarAlertasFin();
  // Atualizar carteira se estiver aberta
  const modalCart = document.getElementById('modal-carteira');
  if(modalCart && modalCart.style.display !== 'none') abrirCarteiraReceber();
}

// Manter compatibilidade (antigos chamadores)
async function marcarRecebidoFin(id){ abrirMarcarRecebido(id); }


// ── IMPORTAR HISTÓRICO DE ATENDIMENTOS ──
async function importarHistorico(){
  const mes=parseInt(document.getElementById('fin-mes')?.value||new Date().getMonth()+1);
  const ano=parseInt(document.getElementById('fin-ano')?.value||new Date().getFullYear());
  const ini=`${ano}-${String(mes).padStart(2,'0')}-01`;
  const fim=`${ano}-${String(mes).padStart(2,'0')}-${new Date(ano,mes,0).getDate()}`;
  
  if(!confirm(`Importar atendimentos de ${MESES[mes-1]}/${ano} para o financeiro?\nSó serão importados atendimentos que ainda não existem no financeiro.`)) return;
  
  // Buscar lançamentos já existentes para evitar duplicatas
  const{data:existentes}=await db.from('financeiro').select('descricao,data').eq('tipo','receita').gte('data',ini).lte('data',fim);
  const chaves=new Set((existentes||[]).map(l=>l.data+'|'+l.descricao));
  
  const inserir=[];
  pacs.forEach(p=>{
    (p.atendimentos||[]).forEach(a=>{
      if(!a.data||a.data<ini||a.data>fim) return;
      const valor=(a.trats||[]).reduce((s,t)=>s+(parseFloat(t.valor)||0),0)||(a.valor||0);
      if(!valor) return;
      const desc=(a.trats||[]).map(t=>t.nome).join(' + ')+' — '+p.nome;
      const chave=a.data+'|'+desc;
      if(chaves.has(chave)) return;
      inserir.push({tipo:'receita',data:a.data,descricao:desc,categoria:CATEGORIA_PADRAO(),valor,forma_pagamento:'pix',status:'recebido',obs:'Importado do histórico de atendimentos'});
    });
    // Também verificar tratamentos_adicionais
    const datasUnicas=[...new Set((p.tratamentos_adicionais||[]).map(t=>t.dataAtendimento).filter(Boolean))];
    datasUnicas.forEach(data=>{
      if(!data||data<ini||data>fim) return;
      const jaTemAtend=(p.atendimentos||[]).find(a=>a.data===data);
      if(jaTemAtend) return; // Já foi processado acima
      const trats=(p.tratamentos_adicionais||[]).filter(t=>t.dataAtendimento===data);
      const valor=trats.reduce((s,t)=>s+(parseFloat(t.valor)||0),0);
      if(!valor) return;
      const desc=trats.map(t=>t.nome).join(' + ')+' — '+p.nome;
      const chave=data+'|'+desc;
      if(chaves.has(chave)) return;
      inserir.push({tipo:'receita',data,descricao:desc,categoria:CATEGORIA_PADRAO(),valor,forma_pagamento:'pix',status:'recebido',obs:'Importado do histórico de atendimentos'});
    });
  });
  
  if(!inserir.length){toast('Nenhum atendimento novo para importar neste mês','verde');return;}
  
  const{error}=await db.from('financeiro').insert(inserir);
  if(error){toast('Erro ao importar: '+error.message,'vermelho');return;}
  toast(`${inserir.length} atendimento${inserir.length>1?'s':''} importado${inserir.length>1?'s':''}! ✓`,'verde');
  carregarFinanceiro();
}

// ── Inicializar selects de mês/ano ──
function initFinFiltros(){
  const hoje = new Date();
  const mes = document.getElementById('fin-mes');
  const ano = document.getElementById('fin-ano');
  if(!mes||!ano) return;
  mes.innerHTML = MESES.map((m,i)=>`<option value="${i+1}" ${i===hoje.getMonth()?'selected':''}>${m}</option>`).join('');
  const anoAtual = hoje.getFullYear();
  ano.innerHTML = [anoAtual-1,anoAtual,anoAtual+1].map(a=>`<option value="${a}" ${a===anoAtual?'selected':''}>${a}</option>`).join('');
}

// ── Trocar tab ──
function finTab(tab, btn){
  _finTab = tab;
  document.querySelectorAll('.fin-tab').forEach(b=>{
    b.style.color='var(--ct)';b.style.borderBottom='none';b.style.fontWeight='500';
  });
  btn.style.color='var(--verde-e)';btn.style.borderBottom='2px solid var(--verde)';btn.style.fontWeight='600';
  document.getElementById('fin-receitas').style.display=tab==='receitas'?'':'none';
  document.getElementById('fin-despesas').style.display=tab==='despesas'?'':'none';
  document.getElementById('fin-fluxo').style.display=tab==='fluxo'?'':'none';
  document.getElementById('fin-procs').style.display=tab==='procs'?'':'none';
  document.getElementById('fin-inadimplencia').style.display=tab==='inadimplencia'?'':'none';
  renderFinAtual();
}

// ── Carregar lançamentos do Supabase ──
async function carregarFinanceiro(){
  const mes = parseInt(document.getElementById('fin-mes')?.value||new Date().getMonth()+1);
  const ano = parseInt(document.getElementById('fin-ano')?.value||new Date().getFullYear());
  const ini = `${ano}-${String(mes).padStart(2,'0')}-01`;
  const fim = `${ano}-${String(mes).padStart(2,'0')}-${new Date(ano,mes,0).getDate()}`;
  // Lançamentos do mês
  const {data,error} = await db.from('financeiro').select('*')
    .gte('data',ini).lte('data',fim).order('data',{ascending:false});
  if(error){console.error('Financeiro:',error);return;}
  // Todos os pendentes — carteira geral a receber (sem filtro de data)
  const {data:pend} = await db.from('financeiro').select('*')
    .eq('tipo','receita').eq('status','pendente')
    .order('data',{ascending:true});
  // Mês anterior para comparativo
  const prevD = new Date(ano, mes-2, 1);
  const prevAno = prevD.getFullYear(), prevMes = prevD.getMonth()+1;
  const prevIni = `${prevAno}-${String(prevMes).padStart(2,'0')}-01`;
  const prevFim = `${prevAno}-${String(prevMes).padStart(2,'0')}-${new Date(prevAno,prevMes,0).getDate()}`;
  const {data:prevData} = await db.from('financeiro').select('valor,tipo,status')
    .gte('data',prevIni).lte('data',prevFim);
  _finLancs = data||[];
  _finPendFuturos = pend||[];
  _finLancsPrev = prevData||[];
  _finLimit={}; // resetar paginação ao trocar de mês/ano
  renderFinDashboard();
  renderFinAtual();
  carregarConferenciaCartao();
}

// ── Cartão a conferir ──
// Recebimentos no cartão ficam "pendentes de conferência" até alguém comparar com o extrato
// da operadora: "Bateu" confirma; "Não bateu" informa quanto caiu e o banco lança a diferença.
let _confCartao=[], _confAberto=false, _confId=null;
async function carregarConferenciaCartao(){
  const el=document.getElementById('fin-conferir'); if(!el) return;
  const{data,error}=await db.from('financeiro').select('id,data,descricao,forma_pagamento,valor,valor_liquido,taxa_cartao_pct')
    .eq('tipo','receita').eq('status','recebido').eq('conferencia','pendente').order('data',{ascending:true}).limit(200);
  if(error){ el.style.display='none'; return; }
  _confCartao=data||[]; renderConferenciaCartao();
}
function renderConferenciaCartao(){
  const el=document.getElementById('fin-conferir'); if(!el) return;
  if(!_confCartao.length){ el.style.display='none'; el.innerHTML=''; return; }
  const esperado=c=>c.valor_liquido!=null?c.valor_liquido:c.valor;
  const total=_confCartao.reduce((s,c)=>s+esperado(c),0);
  el.style.display='block';
  el.innerHTML=`<div style="background:var(--amarelo-c);border:1px solid var(--amarelo);border-radius:12px;padding:.75rem 1rem">
    <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;cursor:pointer" onclick="_confAberto=!_confAberto;renderConferenciaCartao()">
      <div style="font-size:13px;color:#7a5800"><b>💳 ${_confCartao.length} recebimento${_confCartao.length!==1?'s':''} no cartão a conferir</b><br><span style="font-size:12px">Esperado na conta: ${fmtBRL(total)} — compare com o extrato da operadora.</span></div>
      <span style="font-size:12px;font-weight:600;color:#7a5800">${_confAberto?'Fechar ▲':'Conferir ▼'}</span>
    </div>
    ${_confAberto?`<div style="margin-top:.75rem">`+_confCartao.slice(0,60).map(c=>`
      <div style="background:var(--card);border:1px solid var(--borda);border-radius:10px;padding:.6rem .75rem;margin-bottom:6px">
        <div style="font-size:13px;font-weight:600">${escapeHtml(c.descricao||'')}</div>
        <div style="font-size:12px;color:var(--ct);margin-bottom:6px">${fDt(c.data)} · ${escapeHtml((c.forma_pagamento||'').replace('credito-','Crédito ').replace('debito','Débito'))} · lançado ${fmtBRL(c.valor)}${c.valor_liquido!=null?` · <b>esperado ${fmtBRL(c.valor_liquido)}</b> (taxa ${String(c.taxa_cartao_pct).replace('.',',')}%)`:' · sem taxa configurada'}</div>
        <div style="display:flex;gap:6px;flex-wrap:wrap">
          <button class="btn" style="padding:5px 10px;font-size:12px;background:var(--verde);color:white;border-color:var(--verde)" onclick="conferirCartao('${c.id}')">✅ Bateu</button>
          <button class="btn" style="padding:5px 10px;font-size:12px" onclick="abrirNaoBateu('${c.id}')">✏️ Não bateu</button>
        </div></div>`).join('')+(_confCartao.length>60?`<div style="font-size:12px;color:var(--ct)">Mostrando 60 de ${_confCartao.length} — confira estes e os demais aparecem.</div>`:'')+`</div>`:''}
  </div>`;
}
async function conferirCartao(id,recebido){
  const{data,error}=await db.rpc('conferir_cartao',{p_id:id,p_recebido:recebido===undefined?null:recebido});
  if(error||!data||!data.ok){
    const m={sem_permissao:'Sem permissão para conferir.',ja_conferido:'Este lançamento já foi conferido.',nao_encontrado:'Lançamento não encontrado.',valor_invalido:'Valor inválido.'};
    toast((data&&m[data.motivo])||'Erro ao conferir — tente de novo','vermelho');
    if(data&&data.motivo==='ja_conferido') carregarFinanceiro();
    return false;
  }
  const dif=Number(data.diferenca)||0;
  toast(dif===0?'✅ Conferido — bateu!':`Conferido — diferença de ${fmtBRL(Math.abs(dif))} lançada como ${dif>0?'despesa':'receita'} (ajuste de cartão)`,'verde');
  try{ await logAuditoria('Cartão conferido',`${(_confCartao.find(c=>c.id===id)||{}).descricao||id} · esperado ${fmtBRL(data.esperado)} · caiu ${fmtBRL(data.recebido)}`,null); }catch(e){}
  await carregarFinanceiro();
  return true;
}
function abrirNaoBateu(id){
  const c=_confCartao.find(x=>x.id===id); if(!c) return;
  _confId=id;
  const esp=c.valor_liquido!=null?c.valor_liquido:c.valor;
  document.getElementById('nb-sub').textContent=`${c.descricao||''} — esperado ${fmtBRL(esp)}`;
  document.getElementById('nb-valor').value='';
  document.getElementById('modal-nao-bateu').style.display='flex';
  setTimeout(()=>document.getElementById('nb-valor').focus(),50);
}
async function salvarNaoBateu(){
  const v=parseFloat(String(document.getElementById('nb-valor').value).replace(',','.'));
  if(!isFinite(v)||v<0){ toast('Informe quanto caiu de verdade na conta','vermelho'); return; }
  document.getElementById('modal-nao-bateu').style.display='none';
  await conferirCartao(_confId,v);
}

// ── Dashboard cards ──
function renderFinDashboard(){
  const receitas = _finLancs.filter(l=>l.tipo==='receita');
  const despesas = _finLancs.filter(l=>l.tipo==='despesa');
  const recebidas = receitas.filter(l=>l.status==='recebido');
  const totalRec = receitas.reduce((s,l)=>s+(l.valor||0),0);
  const totalRecebido = recebidas.reduce((s,l)=>s+(l.valor||0),0);
  const totalDes = despesas.reduce((s,l)=>s+(l.valor||0),0);
  const saldo = totalRecebido - totalDes;
  // Pendentes
  const pendMes = receitas.filter(l=>l.status==='pendente');
  const todosPend = [...pendMes,...(_finPendFuturos||[])];
  // Remover duplicatas (pendentes do mês já estão em _finPendFuturos)
  const pendIds = new Set();
  const pendUnicos = todosPend.filter(l=>{ if(pendIds.has(l.id)) return false; pendIds.add(l.id); return true; });
  const recPend = pendUnicos.reduce((s,l)=>s+(l.valor||0),0);
  const pct = META_MENSAL>0?Math.min(100,Math.round(totalRecebido/META_MENSAL*100)):0;
  // Comparativo mês anterior
  const prevRec = (_finLancsPrev||[]).filter(l=>l.tipo==='receita'&&l.status==='recebido').reduce((s,l)=>s+(l.valor||0),0);
  const diffPct = prevRec>0?Math.round((totalRecebido-prevRec)/prevRec*100):null;
  const diffStr = diffPct!==null?`<span style="color:${diffPct>=0?'var(--verde-e)':'var(--vermelho)'};font-size:11px">${diffPct>=0?'↑':'↓'} ${Math.abs(diffPct)}% vs mês ant.</span>`:'';
  // Ticket médio
  const ticketMedio = recebidas.length>0?(totalRecebido/recebidas.length):0;
  // Taxa de recebimento
  const taxaRec = totalRec>0?Math.round(totalRecebido/totalRec*100):100;
  // Vencidos
  const hoje = new Date().toISOString().split('T')[0];
  const vencidos = pendUnicos.filter(l=>l.data<hoje);
  
  document.getElementById('fin-cards').innerHTML = `
    <div style="background:var(--verde-c);border-radius:12px;padding:14px;border:1.5px solid var(--verde)">
      <div style="font-size:11px;color:var(--verde-e);font-weight:600;text-transform:uppercase;letter-spacing:.04em">💚 Receitas do Mês</div>
      <div style="font-size:22px;font-weight:700;color:var(--verde-e);margin:4px 0">${fmtBRL(totalRecebido)}</div>
      <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:4px">
        <div style="font-size:11px;color:var(--verde-e)">Meta: ${fmtBRL(META_MENSAL)} · ${pct}% <button onclick="abrirConfMeta()" style="background:none;border:none;cursor:pointer;font-size:11px;color:var(--verde-e);text-decoration:underline">✏️</button></div>
        ${diffStr}
      </div>
      <div style="background:rgba(0,0,0,.1);border-radius:99px;height:6px;margin-top:6px">
        <div style="background:var(--verde);height:6px;border-radius:99px;width:${pct}%;transition:.3s"></div>
      </div>
    </div>
    <div style="background:var(--vermelho-c,#fff0f0);border-radius:12px;padding:14px;border:1.5px solid var(--vermelho,#e24b4a)">
      <div style="font-size:11px;color:var(--vermelho,#e24b4a);font-weight:600;text-transform:uppercase;letter-spacing:.04em">🔴 Despesas do Mês</div>
      <div style="font-size:22px;font-weight:700;color:var(--vermelho,#e24b4a);margin:4px 0">${fmtBRL(totalDes)}</div>
      <div style="font-size:11px;color:var(--ct)">${despesas.length} lançamento${despesas.length!==1?'s':''}</div>
    </div>
    <div style="background:${saldo>=0?'var(--verde-c)':'var(--vermelho-c,#fff0f0)'};border-radius:12px;padding:14px;border:1.5px solid ${saldo>=0?'var(--verde)':'var(--vermelho,#e24b4a)'}">
      <div style="font-size:11px;color:var(--ct);font-weight:600;text-transform:uppercase;letter-spacing:.04em">💰 Saldo do Mês</div>
      <div style="font-size:22px;font-weight:700;color:${saldo>=0?'var(--verde-e)':'var(--vermelho,#e24b4a)'};margin:4px 0">${fmtBRL(saldo)}</div>
      <div style="display:flex;justify-content:space-between;font-size:11px;color:var(--ct)">
        <span>Recebido − Despesas</span>
        <span>Ticket médio: ${fmtBRL(ticketMedio)}</span>
      </div>
    </div>
    <div style="background:var(--amarelo-c,#fffbea);border-radius:12px;padding:14px;border:1.5px solid var(--amarelo,#ef9f27);cursor:pointer" onclick="abrirCarteiraReceber()">
      <div style="font-size:11px;color:#8a6000;font-weight:600;text-transform:uppercase;letter-spacing:.04em">⏳ A Receber</div>
      <div style="font-size:22px;font-weight:700;color:#8a6000;margin:4px 0">${fmtBRL(recPend)}</div>
      <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:4px;margin-top:2px">
        <span style="font-size:11px;color:var(--ct)">${pendUnicos.length} pgto${pendUnicos.length!==1?'s':''}${vencidos.length?` · <span style="color:var(--vermelho);font-weight:600">${vencidos.length} vencido${vencidos.length!==1?'s':''}</span>`:''}</span>
        <span style="font-size:11px;color:#8a6000;font-weight:600">Ver detalhes →</span>
      </div>
      ${taxaRec<100&&totalRec>0?`<div style="font-size:10px;color:#8a6000;margin-top:4px">Taxa recebimento: ${taxaRec}%</div>`:''}
    </div>`;
}


// ══════════════════════════════════════════
// INADIMPLÊNCIA
// ══════════════════════════════════════════
async function renderInadimplencia(){
  const el = document.getElementById('fin-inadimplencia');
  if(!el) return;
  el.innerHTML = '<div style="font-size:13px;color:var(--ct);padding:1rem 0">⏳ Carregando...</div>';

  const hoje = new Date();
  const hojeStr = hoje.toISOString().split('T')[0];

  // Buscar TODOS os pendentes vencidos (sem filtro de mês)
  const {data, error} = await db.from('financeiro')
    .select('*')
    .eq('tipo','receita')
    .eq('status','pendente')
    .lt('data', hojeStr)
    .order('data', {ascending:true});

  if(error){el.innerHTML='<div style="color:var(--ct);font-size:13px">Erro ao carregar.</div>';return;}
  if(!data||!data.length){
    el.innerHTML='<div style="background:var(--verde-c);border-radius:10px;padding:1.25rem;text-align:center"><div style="font-size:24px">✅</div><div style="font-weight:600;color:var(--verde-e);margin-top:4px">Nenhuma inadimplência!</div><div style="font-size:13px;color:var(--ct);margin-top:4px">Todos os pagamentos estão em dia.</div></div>';
    return;
  }

  const totalInad = data.reduce((s,l)=>s+(parseFloat(l.valor)||0),0);
  const maxDias = Math.max(...data.map(l=>Math.floor((hoje-new Date(l.data+'T12:00:00'))/(1000*60*60*24))));

  // Agrupar por paciente (via descrição)
  const porPac = {};
  data.forEach(l=>{
    const key = l.paciente_id || l.descricao || 'sem-id';
    if(!porPac[key]) porPac[key] = {nome: l.descricao?.split(' — ')[1] || l.descricao || '—', paciente_id: l.paciente_id, itens:[]};
    porPac[key].itens.push(l);
  });

  // Ordenar por total devedor (maior primeiro)
  const grupos = Object.values(porPac).sort((a,b)=>{
    const ta = a.itens.reduce((s,i)=>s+(parseFloat(i.valor)||0),0);
    const tb = b.itens.reduce((s,i)=>s+(parseFloat(i.valor)||0),0);
    return tb-ta;
  });

  // Buscar nomes reais dos pacientes se tiver paciente_id
  const ids = [...new Set(grupos.filter(g=>g.paciente_id).map(g=>g.paciente_id))];
  let nomesMap = {};
  if(ids.length){
    const {data:pData} = await db.from('pacientes').select('id,nome,telefone').in('id',ids);
    (pData||[]).forEach(p=>{ nomesMap[p.id]={nome:p.nome,telefone:p.telefone}; });
  }

  let html = '';

  // Cards de resumo
  html += `<div style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-bottom:1rem">
    <div style="background:var(--vermelho-c);border-radius:10px;padding:12px;border:1px solid #f7c1c1">
      <div style="font-size:10px;font-weight:700;color:#791F1F;text-transform:uppercase;letter-spacing:.04em">Total vencido</div>
      <div style="font-size:20px;font-weight:700;color:#791F1F;margin:4px 0">${fmtBRL(totalInad)}</div>
      <div style="font-size:11px;color:#791F1F">${data.length} lançamento${data.length>1?'s':''}</div>
    </div>
    <div style="background:var(--amarelo-c);border-radius:10px;padding:12px;border:1px solid #fac775">
      <div style="font-size:10px;font-weight:700;color:#633806;text-transform:uppercase;letter-spacing:.04em">Pacientes</div>
      <div style="font-size:20px;font-weight:700;color:#633806;margin:4px 0">${grupos.length}</div>
      <div style="font-size:11px;color:#633806">com débito em aberto</div>
    </div>
    <div style="background:#F0F9FF;border-radius:10px;padding:12px;border:1px solid #BAE6FD">
      <div style="font-size:10px;font-weight:700;color:#0369A1;text-transform:uppercase;letter-spacing:.04em">Maior atraso</div>
      <div style="font-size:20px;font-weight:700;color:#0369A1;margin:4px 0">${maxDias}d</div>
      <div style="font-size:11px;color:#0369A1">de vencimento</div>
    </div>
  </div>`;

  // Lista por paciente
  html += '<div style="display:flex;flex-direction:column;gap:8px">';
  grupos.forEach(g=>{
    const info = nomesMap[g.paciente_id] || {};
    const nome = info.nome || g.nome || '—';
    const tel = (info.telefone||'').replace(/\D/g,'');
    const totalPac = g.itens.reduce((s,i)=>s+(parseFloat(i.valor)||0),0);
    const maiorAtraso = Math.max(...g.itens.map(i=>Math.floor((hoje-new Date(i.data+'T12:00:00'))/(1000*60*60*24))));
    const corAtraso = maiorAtraso>60?'var(--vermelho)':maiorAtraso>30?'#d97706':'#8a6000';

    const msgWA = encodeURIComponent(`Olá ${nome.split(' ')[0]}! Identificamos um pagamento pendente no valor de ${fmtBRL(totalPac)}. Poderia entrar em contato conosco para regularizarmos? 😊`);
    const linkWA = tel ? `https://wa.me/${numeroWhatsApp(tel)}?text=${msgWA}` : '';
    const linkFicha = g.paciente_id ? `paciente.html?id=${g.paciente_id}` : '';

    html += `<div style="background:var(--card);border-radius:10px;border:1px solid var(--borda);padding:14px;box-shadow:0 1px 3px rgba(0,0,0,.04)">
      <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:10px;margin-bottom:10px;flex-wrap:wrap">
        <div>
          <div style="font-weight:700;font-size:14px;color:var(--txt)">${escapeHtml(nome)}</div>
          <div style="font-size:12px;color:${corAtraso};font-weight:600;margin-top:2px">⏰ ${maiorAtraso} dia${maiorAtraso>1?'s':''} de atraso</div>
        </div>
        <div style="text-align:right;flex-shrink:0">
          <div style="font-size:18px;font-weight:700;color:var(--vermelho)">${fmtBRL(totalPac)}</div>
          <div style="font-size:11px;color:var(--ct)">${g.itens.length} parcela${g.itens.length>1?'s':''}</div>
        </div>
      </div>
      <div style="margin-bottom:10px">
        ${g.itens.map(i=>{
          const dias=Math.floor((hoje-new Date(i.data+'T12:00:00'))/(1000*60*60*24));
          const desc=(i.descricao||'').split(' — ')[0];
          return`<div style="display:flex;justify-content:space-between;font-size:12px;padding:4px 0;border-bottom:1px solid var(--borda)">
            <span style="color:var(--ct);flex:1">${escapeHtml(desc)}</span>
            <span style="color:var(--ct);margin:0 8px">${fDt(i.data)}</span>
            <span style="font-weight:600;color:var(--vermelho);white-space:nowrap">${fmtBRL(i.valor||0)}</span>
          </div>`;
        }).join('')}
      </div>
      <div style="display:flex;gap:6px;flex-wrap:wrap">
        ${linkWA?`<a href="${linkWA}" target="_blank" style="display:inline-flex;align-items:center;gap:5px;padding:6px 12px;background:#25D366;color:white;border-radius:7px;font-size:12px;font-weight:600;text-decoration:none">📲 Cobrar WhatsApp</a>`:''}
        ${linkFicha?`<a href="${linkFicha}" style="display:inline-flex;align-items:center;gap:5px;padding:6px 12px;background:var(--verde-c);color:var(--verde-e);border-radius:7px;font-size:12px;font-weight:600;text-decoration:none;border:1px solid var(--verde)">👤 Ver ficha</a>`:''}
        <button onclick="marcarPagoInad('${g.itens.map(i=>i.id).join(',')}')" style="display:inline-flex;align-items:center;gap:5px;padding:6px 12px;background:var(--bg);color:var(--txt);border:1px solid var(--borda);border-radius:7px;font-size:12px;font-weight:600;cursor:pointer">✅ Marcar como pago</button>
      </div>
    </div>`;
  });
  html += '</div>';

  el.innerHTML = html;
}

async function marcarPagoInad(idsStr){
  const ids = idsStr.split(',').filter(Boolean);
  if(!ids.length) return;
  if(!confirm('Marcar ' + ids.length + ' lançamento(s) como recebido?')) return;
  await Promise.all(ids.map(id=>db.from('financeiro').update({status:'recebido'}).eq('id',id)));
  toast('Marcado como recebido ✓','verde');
  renderInadimplencia();
  carregarFinanceiro();
}

// ── Renderizar lista atual ──
function renderFinAtual(){
  if(_finTab==='receitas') renderFinLista('receita','fin-receitas');
  else if(_finTab==='despesas') renderFinLista('despesa','fin-despesas');
  else if(_finTab==='procs') renderTopProcedimentos();
  else if(_finTab==='inadimplencia') renderInadimplencia();
  else renderFluxo();
}

let _finLimit={}; // paginação por elId (fin-lista-receitas / fin-lista-despesas): quantos dias mostrar
function renderFinLista(tipo, elId){
  const el = document.getElementById(elId);
  const busca = (document.getElementById('fin-busca')?.value||'').toLowerCase().trim();
  const lista = _finLancs.filter(l=>l.tipo===tipo&&
    (!busca||(l.descricao||'').toLowerCase().includes(busca)||(l.obs||'').toLowerCase().includes(busca)||(l.categoria||'').toLowerCase().includes(busca)));
  if(!lista.length){
    el.innerHTML=`<div class="empty"><div class="empty-icon">${tipo==='receita'?'💚':'🔴'}</div><p>Nenhum${tipo==='receita'?'a':''} ${tipo==='receita'?'receita':'despesa'} lançad${tipo==='receita'?'a':'a'} neste mês.</p></div>`;
    return;
  }
  // Agrupar por data
  const grupos = {};
  lista.forEach(l=>{if(!grupos[l.data])grupos[l.data]=[];grupos[l.data].push(l);});
  const pgtos = {pix:'💠 Pix',dinheiro:'💵 Dinheiro',debito:'💳 Débito',
    'credito-1x':'💳 Crédito 1x','credito-2x':'💳 2x','credito-3x':'💳 3x',
    'credito-4x':'💳 4x','credito-5x':'💳 5x','credito-6x':'💳 6x',
    'credito-10x':'💳 10x','credito-12x':'💳 12x',
    transferencia:'🏦 Transferência',cheque:'📄 Cheque',outro:'Outro'};

  const datasOrdenadas=Object.keys(grupos).sort((a,b)=>b.localeCompare(a));
  if(_finLimit[elId]===undefined) _finLimit[elId]=20;
  const limite=_finLimit[elId];
  const totalDias=datasOrdenadas.length;
  const datasPag=datasOrdenadas.slice(0,limite);

  el.innerHTML = datasPag
    .map(data=>{const items=grupos[data];return`
      <div style="margin-bottom:1rem">
        <div style="font-size:11px;font-weight:700;color:var(--ct);text-transform:uppercase;letter-spacing:.04em;padding:4px 0;border-bottom:1px solid var(--borda);margin-bottom:6px">${fDt(data)}</div>
        ${items.map(l=>`
          <div style="display:flex;align-items:center;gap:10px;padding:10px 12px;border:1.5px solid var(--borda);border-radius:10px;margin-bottom:6px;background:var(--card)">
            <div style="flex:1;min-width:0">
              <div style="font-size:14px;font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${escapeHtml(l.descricao)}</div>
              <div style="font-size:11px;color:var(--ct);margin-top:2px">${l.categoria||''}${l.forma_pagamento?' · '+(pgtos[l.forma_pagamento]||l.forma_pagamento):''}${l.obs?' · '+l.obs:''}</div>
            </div>
            <div style="text-align:right;flex-shrink:0">
              <div style="font-size:15px;font-weight:700;color:${tipo==='receita'?'var(--verde-e)':'var(--vermelho,#e24b4a)'}">${fmtBRL(l.valor)}</div>
              ${l.valor_liquido!=null?`<div style="font-size:11px;color:var(--ct);margin-top:1px" title="Taxa da maquininha: ${l.taxa_cartao_pct}%">líquido ${fmtBRL(l.valor_liquido)}</div>`:''}
              <div style="font-size:11px;margin-top:2px">
                <span style="background:${l.status==='recebido'?'var(--verde-c)':'var(--amarelo-c,#fffbea)'};color:${l.status==='recebido'?'var(--verde-e)':'#8a6000'};padding:2px 7px;border-radius:99px;font-weight:600">${l.status==='recebido'?'✅ Recebido':'⏳ A receber'}</span>
              </div>
            </div>
            <div style="display:flex;flex-direction:column;gap:4px;flex-shrink:0">
              ${l.status==='pendente'?`<button class="btn" style="padding:4px 8px;font-size:11px;background:var(--amarelo);color:white;border-color:var(--amarelo)" onclick="abrirMarcarRecebido('${l.id}',${parseFloat(l.valor)||0})">⏳ Marcar recebido</button>`:''}
              <button class="btn" aria-label="Editar: ${escapeHtml(l.descricao)}" style="padding:4px 8px;font-size:11px" onclick="editarLancamento('${l.id}')" title="Editar: ${escapeHtml(l.descricao)}">✏️</button>
              <button class="btn dan" aria-label="Excluir: ${escapeHtml(l.descricao)}" style="padding:4px 8px;font-size:11px" onclick="excluirLancamento('${l.id}')" title="Excluir: ${escapeHtml(l.descricao)}">🗑</button>
            </div>
          </div>`).join('')}
      </div>`;}).join('');

  if(totalDias>limite){
    el.innerHTML+=`<div style="text-align:center;padding:12px"><button class="btn" onclick="_finLimit['${elId}']+=20;renderFinLista('${tipo}','${elId}')" style="padding:8px 20px;font-size:12px">⬇️ Carregar mais dias (${totalDias-limite} restantes)</button></div>`;
  }

  // Total no rodapé (sempre soma TUDO, não só a página visível)
  const total = lista.reduce((s,l)=>s+(l.valor||0),0);
  const totalRecebido = lista.filter(l=>l.status==='recebido').reduce((s,l)=>s+(l.valor||0),0);
  el.innerHTML += `<div style="display:flex;justify-content:space-between;padding:12px;background:var(--card);border:2px solid var(--borda);border-radius:10px;font-weight:700">
    <span>Total ${tipo==='receita'?'Recebido':'Pago'}</span>
    <span style="color:${tipo==='receita'?'var(--verde-e)':'var(--vermelho,#e24b4a)'}">${fmtBRL(tipo==='receita'?totalRecebido:total)}${tipo==='receita'&&totalRecebido<total?' <span style="font-size:12px;color:var(--ct)">(+'+fmtBRL(total-totalRecebido)+' pendente)</span>':''}</span>
  </div>`;
}

// ── Fluxo de Caixa ──
function renderFluxo(){
  const el = document.getElementById('fin-fluxo');
  const mes = parseInt(document.getElementById('fin-mes')?.value||new Date().getMonth()+1);
  const ano = parseInt(document.getElementById('fin-ano')?.value||new Date().getFullYear());
  const diasMes = new Date(ano,mes,0).getDate();
  
  // Agrupar por dia
  const porDia = {};
  for(let d=1;d<=diasMes;d++) porDia[d]={rec:0,des:0};
  _finLancs.forEach(l=>{
    if(l.status==='pendente') return; // Fluxo de caixa só considera lançamentos efetivados
    const dia = parseInt(l.data.split('-')[2]);
    if(l.tipo==='receita') porDia[dia].rec+=l.valor||0;
    else porDia[dia].des+=l.valor||0;
  });
  
  // Calcular saldo acumulado
  let acum = 0;
  const linhas = Object.entries(porDia)
    .filter(([,v])=>v.rec>0||v.des>0)
    .map(([dia,v])=>{
      acum += v.rec - v.des;
      return {dia,rec:v.rec,des:v.des,acum};
    });
  
  if(!linhas.length){
    el.innerHTML='<div class="empty"><div class="empty-icon">📊</div><p>Nenhum lançamento neste mês.</p></div>';
    return;
  }
  
  el.innerHTML = `
    <div style="overflow-x:auto">
      <table style="width:100%;border-collapse:collapse;font-size:13px">
        <thead>
          <tr style="background:var(--bg)">
            <th style="padding:8px 12px;text-align:left;border-bottom:2px solid var(--borda)">Data</th>
            <th style="padding:8px 12px;text-align:right;border-bottom:2px solid var(--borda);color:var(--verde-e)">💚 Receitas</th>
            <th style="padding:8px 12px;text-align:right;border-bottom:2px solid var(--borda);color:var(--vermelho,#e24b4a)">🔴 Despesas</th>
            <th style="padding:8px 12px;text-align:right;border-bottom:2px solid var(--borda)">Saldo do Dia</th>
            <th style="padding:8px 12px;text-align:right;border-bottom:2px solid var(--borda)">Acumulado</th>
          </tr>
        </thead>
        <tbody>
          ${linhas.map(l=>`
            <tr style="border-bottom:1px solid var(--borda)">
              <td style="padding:8px 12px">${String(l.dia).padStart(2,'0')}/${String(mes).padStart(2,'0')}</td>
              <td style="padding:8px 12px;text-align:right;color:var(--verde-e)">${l.rec>0?fmtBRL(l.rec):'-'}</td>
              <td style="padding:8px 12px;text-align:right;color:var(--vermelho,#e24b4a)">${l.des>0?fmtBRL(l.des):'-'}</td>
              <td style="padding:8px 12px;text-align:right;font-weight:500;color:${(l.rec-l.des)>=0?'var(--verde-e)':'var(--vermelho,#e24b4a)'}">${fmtBRL(l.rec-l.des)}</td>
              <td style="padding:8px 12px;text-align:right;font-weight:700;color:${l.acum>=0?'var(--verde-e)':'var(--vermelho,#e24b4a)'}">${fmtBRL(l.acum)}</td>
            </tr>`).join('')}
        </tbody>
        <tfoot>
          <tr style="background:var(--bg);font-weight:700">
            <td style="padding:10px 12px">TOTAL</td>
            <td style="padding:10px 12px;text-align:right;color:var(--verde-e)">${fmtBRL(linhas.reduce((s,l)=>s+l.rec,0))}</td>
            <td style="padding:10px 12px;text-align:right;color:var(--vermelho,#e24b4a)">${fmtBRL(linhas.reduce((s,l)=>s+l.des,0))}</td>
            <td style="padding:10px 12px;text-align:right"></td>
            <td style="padding:10px 12px;text-align:right;color:${linhas[linhas.length-1]?.acum>=0?'var(--verde-e)':'var(--vermelho,#e24b4a)'}">${fmtBRL(linhas[linhas.length-1]?.acum||0)}</td>
          </tr>
        </tfoot>
      </table>
    </div>`;
}

// ── Top Procedimentos + KPIs ──
function renderTopProcedimentos(){
  const el = document.getElementById('fin-procs');
  const mes = parseInt(document.getElementById('fin-mes')?.value||new Date().getMonth()+1);
  const recebidas = _finLancs.filter(l=>l.tipo==='receita'&&l.status==='recebido');
  const todasRec = _finLancs.filter(l=>l.tipo==='receita');
  
  // Agrupar por procedimento (extrai da descrição: "Procedimento — Paciente")
  const byProc = {};
  recebidas.forEach(l=>{
    const proc = (l.descricao||'').split('—')[0].trim() || l.categoria || 'Outros';
    if(!byProc[proc]) byProc[proc]={total:0,count:0};
    byProc[proc].total += l.valor||0;
    byProc[proc].count++;
  });
  
  const sorted = Object.entries(byProc).sort((a,b)=>b[1].total-a[1].total).slice(0,10);
  const max = sorted[0]?.[1].total || 1;
  const totalGeral = recebidas.reduce((s,l)=>s+(l.valor||0),0);
  const ticketMedio = recebidas.length>0?(totalGeral/recebidas.length):0;
  const totalFaturado = todasRec.reduce((s,l)=>s+(l.valor||0),0);
  const taxaRec = totalFaturado>0?Math.round(totalGeral/totalFaturado*100):100;
  
  // Agrupar por paciente para ticket médio por paciente
  const byPac = {};
  recebidas.forEach(l=>{
    const pac = (l.descricao||'').split('—')[1]?.trim() || 'Outro';
    if(!byPac[pac]) byPac[pac]=0;
    byPac[pac] += l.valor||0;
  });
  const ticketPorPac = Object.keys(byPac).length>0?(totalGeral/Object.keys(byPac).length):0;
  
  if(!sorted.length){
    el.innerHTML=`<div class="empty"><div class="empty-icon">🏆</div><p>Nenhuma receita recebida neste mês.</p></div>`;
    return;
  }
  
  el.innerHTML = `
    <!-- KPIs -->
    <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-bottom:1.2rem">
      <div style="background:var(--verde-c);border-radius:10px;padding:10px;text-align:center;border:1px solid var(--verde)">
        <div style="font-size:10px;color:var(--verde-e);font-weight:700;text-transform:uppercase">Ticket / Lançamento</div>
        <div style="font-size:16px;font-weight:700;color:var(--verde-e);margin-top:2px">${fmtBRL(ticketMedio)}</div>
      </div>
      <div style="background:var(--verde-c);border-radius:10px;padding:10px;text-align:center;border:1px solid var(--verde)">
        <div style="font-size:10px;color:var(--verde-e);font-weight:700;text-transform:uppercase">Ticket / Paciente</div>
        <div style="font-size:16px;font-weight:700;color:var(--verde-e);margin-top:2px">${fmtBRL(ticketPorPac)}</div>
      </div>
      <div style="background:${taxaRec>=80?'var(--verde-c)':'var(--amarelo-c)'};border-radius:10px;padding:10px;text-align:center;border:1px solid ${taxaRec>=80?'var(--verde)':'var(--amarelo)'}">
        <div style="font-size:10px;color:${taxaRec>=80?'var(--verde-e)':'#8a6000'};font-weight:700;text-transform:uppercase">Taxa recebimento</div>
        <div style="font-size:16px;font-weight:700;color:${taxaRec>=80?'var(--verde-e)':'#8a6000'};margin-top:2px">${taxaRec}%</div>
      </div>
    </div>
    
    <!-- Ranking de procedimentos -->
    <div style="font-size:12px;font-weight:700;color:var(--ct);text-transform:uppercase;letter-spacing:.04em;margin-bottom:10px">
      🏆 Top procedimentos por receita — ${MESES[mes-1]}
    </div>
    ${sorted.map(([proc,data],i)=>`
      <div style="margin-bottom:10px">
        <div style="display:flex;justify-content:space-between;align-items:center;font-size:13px;margin-bottom:4px">
          <span style="font-weight:${i===0?'700':'500'};overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1">${i===0?'🥇':i===1?'🥈':i===2?'🥉':i+1+'.'} ${proc}</span>
          <span style="flex-shrink:0;margin-left:8px;font-weight:600;color:var(--verde-e)">${fmtBRL(data.total)} <span style="font-weight:400;color:var(--ct);font-size:11px">(${data.count}x)</span></span>
        </div>
        <div style="background:var(--borda);border-radius:99px;height:8px">
          <div style="background:${i===0?'var(--verde)':i===1?'#4CAF50':i===2?'#81C784':'var(--verde-c)'};height:8px;border-radius:99px;width:${Math.round(data.total/max*100)}%;transition:.3s"></div>
        </div>
        <div style="font-size:11px;color:var(--ct);margin-top:2px">${Math.round(data.total/totalGeral*100)}% do total recebido</div>
      </div>`).join('')}`;
}

// ── Modal lançamento ──
const _CAMPOS_FIN=['fin-data','fin-desc','fin-valor','fin-cat','fin-pgto','fin-status','fin-obs'];

function abrirLancamento(tipo, dados=null){
  document.getElementById('fin-edit-id').value = dados?.id||'';
  document.getElementById('fin-tipo').value = tipo;
  document.getElementById('fin-modal-titulo').textContent = dados ? '✏️ Editar lançamento' : (tipo==='receita'?'+ Nova Receita':'− Nova Despesa');
  document.getElementById('fin-data').value = dados?.data||HOJE_STR;
  document.getElementById('fin-desc').value = dados?.descricao||'';
  document.getElementById('fin-valor').value = dados?.valor||'';
  document.getElementById('fin-obs').value = dados?.obs||'';
  document.getElementById('fin-status').value = dados?.status||'recebido';
  document.getElementById('fin-prof').value = dados?.profissional_id||'';
  
  // Categorias
  const cats = tipo==='receita'?CAT_RECEITA:CAT_DESPESA;
  document.getElementById('fin-cat').innerHTML = cats.map(c=>`<option value="${c}" ${c===(dados?.categoria||'')?'selected':''}>${c}</option>`).join('');
  
  // Descrições sugeridas (procedimentos)
  const sugs = tipo==='receita' ? [...new Set(_finLancs.filter(l=>l.tipo==='receita').map(l=>l.descricao))] : [];
  document.getElementById('fin-desc-list').innerHTML = sugs.map(s=>`<option value="${s}">`).join('');
  
  document.getElementById('fin-pgto').value = dados?.forma_pagamento||'pix';
  atualizarInfoParcelas();
  
  document.getElementById('modal-fin').style.display='flex';

  const _finChave = dados?.id ? 'financeiro_edit_'+dados.id : 'financeiro_novo_'+tipo;
  const quandoFin=rascunhoChecar(_finChave,_CAMPOS_FIN);
  if(quandoFin) toast('📝 Recuperamos o que você tinha digitado às '+rascunhoFormatarHora(quandoFin),'amarelo');
  rascunhoAtivar(_finChave,_CAMPOS_FIN);
}

function fecharModalFin(){
  document.getElementById('modal-fin').style.display='none';
  const idFin=document.getElementById('fin-edit-id').value;
  const tipoFin=document.getElementById('fin-tipo').value;
  rascunhoLimpar(idFin?'financeiro_edit_'+idFin:'financeiro_novo_'+tipoFin);
}

function atualizarInfoParcelas(){
  const pgto = document.getElementById('fin-pgto')?.value||'';
  const info = document.getElementById('fin-parcelas-info');
  if(info) info.style.display = pgto.startsWith('credito-') && pgto!=='credito-1x' ? '' : 'none';
  atualizarInfoLiquido();
}

// Taxas da maquininha da clínica (Configurações) — só para mostrar a prévia do líquido;
// o valor oficial é calculado pelo banco ao gravar.
let _taxasCartao=undefined;
async function taxasCartaoClinica(){
  if(_taxasCartao!==undefined) return _taxasCartao;
  try{
    const{data}=await db.from('config_clinica').select('taxas_cartao').limit(1);
    _taxasCartao=(data&&data[0]&&data[0].taxas_cartao)||null;
  }catch(e){ _taxasCartao=null; }
  return _taxasCartao;
}
async function atualizarInfoLiquido(){
  const el=document.getElementById('fin-liquido-info'); if(!el) return;
  const tipo=document.getElementById('fin-tipo')?.value;
  const pgto=document.getElementById('fin-pgto')?.value||'';
  const valor=parseFloat(document.getElementById('fin-valor')?.value)||0;
  const ehCartao=tipo==='receita'&&(pgto==='debito'||pgto.startsWith('credito-'));
  if(!ehCartao||!valor){ el.style.display='none'; return; }
  const t=await taxasCartaoClinica();
  const pct=t&&t[pgto];
  if(pct===undefined||pct===null){ el.style.display='none'; return; }
  el.textContent=`💳 Taxa da maquininha ${String(pct).replace('.',',')}% — líquido estimado: ${fmtBRL(Math.round(valor*(1-pct/100)*100)/100)}`;
  el.style.display='';
}

async function salvarLancamento(){
  const id = document.getElementById('fin-edit-id').value;
  const tipo = document.getElementById('fin-tipo').value;
  const data = document.getElementById('fin-data').value;
  const desc = document.getElementById('fin-desc').value.trim();
  const valor = parseFloat(document.getElementById('fin-valor').value)||0;
  if(!data||!desc||!valor){toast('Preencha data, descrição e valor!','vermelho');return;}
  
  const pgto = document.getElementById('fin-pgto').value;
  const obj = {
    tipo, data, descricao:desc,
    categoria: document.getElementById('fin-cat').value,
    valor, forma_pagamento: pgto,
    status: document.getElementById('fin-status').value,
    obs: document.getElementById('fin-obs').value.trim()||null,
    profissional_id: document.getElementById('fin-prof').value||null,
  };
  
  const btn = document.getElementById('fin-btn-salvar');
  btn.disabled=true; btn.textContent='Salvando...';
  
  let error;
  if(id){
    ({error} = await db.from('financeiro').update(obj).eq('id',id));
  } else {
    ({error} = await db.from('financeiro').insert(obj));
    // Se parcelado, criar parcelas futuras
    if(!error && pgto.startsWith('credito-') && pgto!=='credito-1x'){
      const parcelas = parseInt(pgto.split('-')[1]);
      const valorParc = Math.round((valor/parcelas)*100)/100;
      const extras = [];
      for(let i=1;i<parcelas;i++){
        const dt = new Date(data+'T12:00:00');
        dt.setMonth(dt.getMonth()+i);
        extras.push({...obj,data:dt.toISOString().split('T')[0],valor:valorParc,
          descricao:`${desc} (${i+1}/${parcelas})`,status:'pendente'});
      }
      if(extras.length){ const{error:eExtras}=await db.from('financeiro').insert(extras); if(eExtras) console.warn('[extras]',eExtras); }
    }
  }
  
  btn.disabled=false; btn.textContent='✓ Salvar';
  if(error){toast('Erro: '+error.message,'vermelho');return;}
  fecharModalFin();
  toast(id?'Atualizado! ✓':'Lançamento salvo! ✓','verde');
  await logAuditoria(id?'Lançamento financeiro editado':'Lançamento financeiro criado', `${desc} · R$ ${valor.toFixed(2).replace('.',',')} · ${tipo}`);
  carregarFinanceiro();
}

// marcarRecebido agora usa abrirMarcarRecebido (regime de caixa)
async function marcarRecebido(id){ abrirMarcarRecebido(id); }

async function editarLancamento(id){
  const lanc = _finLancs.find(l=>l.id===id);
  if(lanc) abrirLancamento(lanc.tipo,lanc);
}

async function excluirLancamento(id){
  if(!confirm('Excluir este lançamento?')) return;
  const{error:eFinExcl}=await db.from('financeiro').delete().eq('id',id);
  if(eFinExcl){toast('Erro ao excluir lançamento','vermelho');return;}
  toast('Excluído ✓','verde');
  await logAuditoria('Lançamento financeiro excluído', `ID: ${id}`);
  carregarFinanceiro();
}

// ── Exportar Excel ──
async function exportarFinanceiro(){
  const mes = parseInt(document.getElementById('fin-mes')?.value||new Date().getMonth()+1);
  const ano = parseInt(document.getElementById('fin-ano')?.value||new Date().getFullYear());
  const nomeMes = MESES[mes-1];
  
  const linhas = [['Data','Tipo','Descrição','Categoria','Valor','Forma de Pagamento','Status','Observações']];
  _finLancs.sort((a,b)=>a.data.localeCompare(b.data)).forEach(l=>{
    linhas.push([fDt(l.data),l.tipo==='receita'?'Receita':'Despesa',l.descricao,l.categoria||'',
      l.valor,l.forma_pagamento||'',l.status==='recebido'?'Recebido':'A receber',l.obs||'']);
  });
  
  // Totais
  const totalRec = _finLancs.filter(l=>l.tipo==='receita').reduce((s,l)=>s+(l.valor||0),0);
  const totalDes = _finLancs.filter(l=>l.tipo==='despesa').reduce((s,l)=>s+(l.valor||0),0);
  linhas.push([]);
  linhas.push(['','','','TOTAL RECEITAS',totalRec,'','','']);
  linhas.push(['','','','TOTAL DESPESAS',totalDes,'','','']);
  linhas.push(['','','','SALDO',totalRec-totalDes,'','','']);
  
  // Converter para CSV
  const csv = linhas.map(row=>row.map(cell=>`"${String(cell).replace(/"/g,'""')}"`).join(',')).join('\n');
  const blob = new Blob(['\uFEFF'+csv],{type:'text/csv;charset=utf-8'});
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href=url; a.download=`Financeiro_${nomeMes}_${ano}.csv`;
  a.click(); URL.revokeObjectURL(url);
  toast('Excel exportado! ✓','verde');
}

// ── Lançamento automático ao salvar atendimento ──
async function lancarReceitaAtendimento(pacNome, trats, dataAtend){
  const valorTotal = trats.reduce((s,t)=>s+(parseFloat(t.valor)||0),0);
  if(!valorTotal) return;
  const desc = trats.map(t=>t.nome).join(' + ');
  const{error:eFinRap}=await db.from('financeiro').insert({
    tipo:'receita', data:dataAtend,
    descricao:`${desc} - ${pacNome}`,
    categoria:CATEGORIA_PADRAO(),
    valor:valorTotal, forma_pagamento:'pix',
    status:'pendente', obs:'Lançado automaticamente ao registrar atendimento'
  });
}


async function abrDocs(p){
  document.getElementById('docs-pac-nome').textContent=p.nome+(p.apelido?` (${escapeHtml(p.apelido)})`:'');
  document.getElementById('docs-pac-tel').textContent=p.telefone;
  document.getElementById('docs-modal-btns').innerHTML=DOCS_TIPOS.map(d=>`
    <button class="btn" style="padding:8px 6px;font-size:11px;flex-direction:column;gap:3px;text-align:center;height:60px;justify-content:center"
      onclick="abrirDocRapido('${d.tipo}','${p.id}')">
      <span style="font-size:18px">${d.icon}</span>${d.label}
    </button>`).join('');
  const{data}=await db.from('documentos').select('*').eq('paciente_id',p.id).order('criado_em',{ascending:false});
  const nomes={anamnese:'📋 Anamnese','termo-botox':'💉 Termo Botox','termo-preenchimento':'💉 Preenchimento Facial','termo-bioestimulador':'💉 Bioestimuladores','autorizacao-imagem':'📸 Autorização Imagem',orcamento:'💰 Orçamento',planejamento:'📐 Planejamento',odontograma:'🦷 Odontograma','anamnese-odonto':'📝 Anamnese Odonto'};
  const el=document.getElementById('docs-modal-lista');
  if(!data||!data.length){
    el.innerHTML='<div style="font-size:13px;color:var(--ct);padding:8px 0">Nenhum documento salvo ainda.</div>';
  } else {
    el.innerHTML=data.map(d=>`<div style="display:flex;align-items:center;justify-content:space-between;padding:8px 12px;background:var(--bg);border-radius:8px;margin-bottom:5px;border:1px solid var(--borda)">
      <div><div style="font-size:13px;font-weight:500">${nomes[d.tipo]||d.tipo}</div><div style="font-size:11px;color:var(--ct)">${d.data_assinatura||d.criado_em?.split('T')[0]||''}</div></div>
      <a href="documentos.html?pac=${p.id}" class="btn" aria-label="Ver documento" style="padding:5px 10px;font-size:12px">👁 Ver</a>
    </div>`).join('');
  }
  const _mDocs=document.getElementById('m-docs');_mDocs.dataset.abertoEm=Date.now();_mDocs.classList.add('open');
}
function fchDocs(){document.getElementById('m-docs').classList.remove('open');}
function abrirDocRapido(tipo,pacId){fchDocs();window.location.href=`documentos.html?pac=${pacId}&doc=${tipo}`;}
document.getElementById('m-docs').addEventListener('click',e=>{
  if(e.target!==e.currentTarget) return;
  const _abEm=parseInt(document.getElementById('m-docs').dataset.abertoEm||'0');
  if(Date.now()-_abEm<400) return;
  fchDocs();
});

// LEMBRETE
const _CAMPOS_LEMBRETE_IDX=['l-recado','l-prazo','l-data'];
function abrLembr(pid){
  document.getElementById('l-pid').value=pid;document.getElementById('l-recado').value='';document.getElementById('l-prazo').value='90';document.getElementById('l-data-g').style.display='none';const _mLembr=document.getElementById('m-lembr');_mLembr.dataset.abertoEm=Date.now();_mLembr.classList.add('open');
  const quandoLIdx=rascunhoChecar('lembrete_novo_'+pid,_CAMPOS_LEMBRETE_IDX);
  if(quandoLIdx) toast('📝 Recuperamos o que você tinha digitado às '+rascunhoFormatarHora(quandoLIdx),'amarelo');
  rascunhoAtivar('lembrete_novo_'+pid,_CAMPOS_LEMBRETE_IDX);
}
function fchLembr(){
  document.getElementById('m-lembr').classList.remove('open');
  const pidFch=document.getElementById('l-pid').value;
  if(pidFch) rascunhoLimpar('lembrete_novo_'+pidFch);
}
async function salvarLembr(){
  const pid=document.getElementById('l-pid').value;const recado=document.getElementById('l-recado').value.trim();const prazo=document.getElementById('l-prazo').value;let dt=document.getElementById('l-data').value;
  if(!recado){toast('Digite o recado!','vermelho');return;}
  if(prazo!=='0'){const d=new Date();d.setDate(d.getDate()+parseInt(prazo));dt=d.toISOString().split('T')[0];}
  if(!dt){toast('Informe a data!','vermelho');return;}
  const p=pacs.find(x=>x.id===pid);const lems=p.lembretes||[];lems.push({id:Date.now().toString(),recado,data:dt,criado:HOJE_STR});
  const{error}=await db.from('pacientes').update({lembretes:lems}).eq('id',pid);
  if(error){toast('Erro','vermelho');return;}rascunhoLimpar('lembrete_novo_'+pid);toast('Lembrete salvo!','verde');fchLembr();carregar();
}
async function delLembr(pid,lid){
  const p=pacs.find(x=>x.id===pid);const lems=(p.lembretes||[]).filter(l=>l.id!==lid);
  const{error}=await db.from('pacientes').update({lembretes:lems}).eq('id',pid);
  if(error){toast('Erro','vermelho');return;}toast('Lembrete concluído ✓','verde');carregar();
}
document.getElementById('m-lembr').addEventListener('click',e=>{
  if(e.target!==e.currentTarget) return;
  const _abEm=parseInt(document.getElementById('m-lembr').dataset.abertoEm||'0');
  if(Date.now()-_abEm<400) return;
  fchLembr();
});

// SALVAR PACIENTE
const _CAMPOS_NOVO_PACIENTE=['f-nome','f-apelido','f-tel','f-resp','f-nasc','f-cpf','f-rg','f-sexo','f-rua','f-numero','f-bairro','f-cidade','f-cep','f-obs','f-drive','f-indic','f-conheceu','f-instagram','f-facebook'];

function limpar(){
  ['f-nome','f-apelido','f-tel','f-resp','f-nasc','f-cpf','f-rg','f-rua','f-numero','f-bairro','f-cidade','f-cep','f-obs','f-drive','f-indic','f-instagram','f-facebook'].forEach(id=>{const el=document.getElementById(id);if(el)el.value='';});
  document.getElementById('f-resp-id').value='';document.getElementById('f-resp-sug').innerHTML='';
  document.getElementById('f-sexo').value='';
  document.getElementById('f-data').value=HOJE_STR;document.getElementById('f-trats').innerHTML='';addTrat('f-trats');
  const _selConv=document.getElementById('f-convenio'); if(_selConv) _selConv.value='';
  rascunhoLimpar('novo_paciente');
}

// ── BUSCA CEP ──
// ── Máscaras de formatação automática ──
function mascaraTel(i){
  let v=i.value.replace(/\D/g,'').slice(0,11);
  if(v.length>10) i.value=`(${v.slice(0,2)}) ${v.slice(2,7)}-${v.slice(7)}`;
  else if(v.length>6) i.value=`(${v.slice(0,2)}) ${v.slice(2,6)}-${v.slice(6)}`;
  else if(v.length>2) i.value=`(${v.slice(0,2)}) ${v.slice(2)}`;
  else i.value=v;
}
function mascaraCPF(i){
  let v=i.value.replace(/\D/g,'').slice(0,11);
  if(v.length>9) i.value=`${v.slice(0,3)}.${v.slice(3,6)}.${v.slice(6,9)}-${v.slice(9)}`;
  else if(v.length>6) i.value=`${v.slice(0,3)}.${v.slice(3,6)}.${v.slice(6)}`;
  else if(v.length>3) i.value=`${v.slice(0,3)}.${v.slice(3)}`;
  else i.value=v;
}
function mascaraRG(i){
  let v=i.value.replace(/\D/g,'').slice(0,9);
  if(v.length>8) i.value=`${v.slice(0,2)}.${v.slice(2,5)}.${v.slice(5,8)}-${v.slice(8)}`;
  else if(v.length>5) i.value=`${v.slice(0,2)}.${v.slice(2,5)}.${v.slice(5)}`;
  else if(v.length>2) i.value=`${v.slice(0,2)}.${v.slice(2)}`;
  else i.value=v;
}

async function buscarCepEdit(input){
  const cep=input.value.replace(/\D/g,'');
  if(cep.length===8) input.value=cep.slice(0,5)+'-'+cep.slice(5);
  if(cep.length!==8) return;
  try{
    const r=await fetch('https://viacep.com.br/ws/'+cep+'/json/');
    const d=await r.json();
    if(d.erro){toast('CEP não encontrado','vermelho');return;}
    const rua=document.getElementById('e-rua');
    const bairro=document.getElementById('e-bairro');
    const cidade=document.getElementById('e-cidade');
    if(rua) rua.value=d.logradouro||rua.value;
    if(bairro) bairro.value=d.bairro||bairro.value;
    if(cidade) cidade.value=d.localidade||cidade.value;
    document.getElementById('e-numero')?.focus();
    toast('Endereço preenchido ✓','verde');
  }catch(e){}
}

async function buscarCep(input){
  const cep=input.value.replace(/\D/g,'');
  // Formatar CEP automaticamente
  if(cep.length===8) input.value=cep.slice(0,5)+'-'+cep.slice(5);
  if(cep.length!==8) return;
  try{
    const r=await fetch('https://viacep.com.br/ws/'+cep+'/json/');
    const d=await r.json();
    if(d.erro) return;
    const rua=document.getElementById('f-rua');
    const bairro=document.getElementById('f-bairro');
    const cidade=document.getElementById('f-cidade');
    if(rua) rua.value=d.logradouro||rua.value;
    if(bairro) bairro.value=d.bairro||bairro.value;
    if(cidade) cidade.value=d.localidade||cidade.value;
    document.getElementById('f-numero')?.focus(); // cursor vai direto para o número
    toast('Endereço preenchido ✓','verde');
  }catch(e){}
}

// ─── BUSCA REVERSA: RUA + CIDADE → CEP (usada nos dois formulários, f- e e-) ───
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

// ── VERIFICAÇÃO DE DUPLICADOS ──
function normNome(s){return (s||'').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g,'').replace(/\s+/g,' ').trim();}

var _dupNomeTimer=null;
function verificarDupNome(val){
  const lista=document.getElementById('dup-nome-lista');
  const itens=document.getElementById('dup-nome-itens');
  clearTimeout(_dupNomeTimer);
  if(!val||val.length<3){lista.style.display='none';return;}
  _dupNomeTimer=setTimeout(function(){
    const q=normNome(val);
    // busca palavras do nome digitado nos pacientes já carregados
    const palavras=q.split(' ').filter(p=>p.length>2);
    const similares=pacs.map(p=>{
      const pnPalavras=normNome(p.nome).split(' ').filter(Boolean);
      // conta quantas palavras digitadas batem com o INÍCIO de alguma palavra do nome cadastrado
      // (evita falso positivo tipo "alves" casando dentro de "goncalves")
      const score=palavras.filter(w=>pnPalavras.some(pw=>pw.startsWith(w))).length;
      return {p,score};
    }).filter(x=>x.score>0)
      .sort((a,b)=>b.score-a.score)
      .slice(0,5)
      .map(x=>x.p);
    if(!similares.length){lista.style.display='none';return;}
    itens.innerHTML=similares.map(p=>
      `<div style="display:flex;align-items:center;justify-content:space-between;padding:5px 0;border-bottom:1px solid rgba(0,0,0,.08);font-size:13px">
        <div>
          <span style="font-weight:600;color:var(--txt)">${p.nome}</span>
          <span style="color:var(--ct);font-size:12px"> · ${p.telefone||'sem tel'}</span>
        </div>
        <a href="paciente.html?id=${p.id}" target="_blank" style="font-size:11px;color:var(--azul);font-weight:600;white-space:nowrap;padding:2px 8px;background:var(--azul-c);border-radius:6px;text-decoration:none">Ver ficha →</a>
      </div>`
    ).join('');
    lista.style.display='block';
  },350);
}

function verificarDupTel(val){
  const aviso=document.getElementById('dup-tel-aviso');
  const tel=val.replace(/\D/g,'');
  if(tel.length<10){aviso.style.display='none';return;}
  const dup=pacs.find(p=>p.telefone&&p.telefone.replace(/\D/g,'')===tel);
  if(dup){
    window._dupPac=dup;
    aviso.style.display='block';
    aviso.innerHTML='<span style="font-size:12px">⚠️ Número já usado por: <strong>'+escapeHtml(dup.nome)+'</strong> — <a href="paciente.html?id='+dup.id+'" target="_blank" style="color:#7a5800;font-weight:700">Ver ficha →</a></span><br>'
      +'<button id="btn-usar-resp" style="margin-top:6px;padding:5px 12px;background:var(--amarelo);border:none;border-radius:6px;font-size:12px;font-weight:600;cursor:pointer;color:#fff">👤 Usar como responsável e copiar endereço</button>';
    document.getElementById('btn-usar-resp').onclick=function(e){e.stopPropagation();usarComoResponsavel(window._dupPac);};
  } else {
    aviso.style.display='none';
  }
}
function usarComoResponsavel(p){
  // Preenche responsável
  document.getElementById('f-resp').value=p.nome+(p.apelido?` (${p.apelido})`:'');
  document.getElementById('f-resp-id').value=p.id;
  // Copia endereço — tenta campos separados primeiro, depois campo concatenado
  const temSeparado=p.rua||p.bairro||p.cidade;
  if(temSeparado){
    if(p.rua) document.getElementById('f-rua').value=p.rua;
    if(p.numero) document.getElementById('f-numero').value=p.numero;
    if(p.bairro) document.getElementById('f-bairro').value=p.bairro;
    if(p.cidade) document.getElementById('f-cidade').value=p.cidade;
    if(p.cep) document.getElementById('f-cep').value=p.cep;
    toast('✅ Responsável e endereço preenchidos — altere se necessário','verde');
  } else if(p.endereco){
    // Endereço cadastrado no formato antigo (campo único) — coloca na rua
    document.getElementById('f-rua').value=p.endereco;
    toast('✅ Responsável preenchido. Endereço copiado no campo Rua — confira os campos separados.','verde');
  } else {
    toast('✅ Responsável preenchido. Sem endereço cadastrado para copiar.','verde');
  }
  // Atualiza aviso
  const aviso=document.getElementById('dup-tel-aviso');
  aviso.innerHTML=`✅ Responsável: <strong>${escapeHtml(p.nome)}</strong>. <a href="paciente.html?id=${p.id}" target="_blank" style="color:#7a5800;font-weight:700">Ver ficha →</a>`;
}

async function salvar(){
  const nome=document.getElementById('f-nome').value.trim();const tel=document.getElementById('f-tel').value.trim();const trats=getTrats('f-trats');
  if(!nome||!tel||!trats.length){toast('Preencha nome, telefone e ao menos um tratamento!','vermelho');return;}
  // Aviso telefone duplicado (não bloqueia)
  const telNum=tel.replace(/\D/g,'');
  const dupTel=pacs.find(p=>p.telefone&&p.telefone.replace(/\D/g,'')===telNum);
  if(dupTel) toast('⚠️ Telefone já usado por: '+dupTel.nome+' — prosseguindo','amarelo');
  const dataAtend=document.getElementById('f-data').value;const tc=tratsComDatas(trats,dataAtend);
  const btn=document.getElementById('btn-salvar');btn.disabled=true;btn.textContent='Salvando...';
  const{error}=await db.from('pacientes').insert({nome,telefone:tel,apelido:document.getElementById('f-apelido').value.trim()||null,data_nascimento:document.getElementById('f-nasc').value||null,cpf:document.getElementById('f-cpf').value.trim()||null,rg:document.getElementById('f-rg').value.trim()||null,sexo:document.getElementById('f-sexo').value||null,endereco:[document.getElementById('f-rua').value.trim()+(document.getElementById('f-numero').value.trim()?' '+document.getElementById('f-numero').value.trim():''),document.getElementById('f-bairro').value.trim(),document.getElementById('f-cidade').value.trim()].filter(Boolean).join(', ')||null,rua:(document.getElementById('f-rua').value.trim()+(document.getElementById('f-numero').value.trim()?' '+document.getElementById('f-numero').value.trim():'')).trim()||null,bairro:document.getElementById('f-bairro').value.trim()||null,cidade:document.getElementById('f-cidade').value.trim()||null,cep:document.getElementById('f-cep').value.trim()||null,data_atendimento:dataAtend||null,observacoes:document.getElementById('f-obs').value.trim()||null,link_drive:document.getElementById('f-drive').value.trim()||null,indicacao:document.getElementById('f-indic').value.trim()||null,como_conheceu:document.getElementById('f-conheceu').value||null,instagram:document.getElementById('f-instagram').value.trim()||null,facebook:document.getElementById('f-facebook').value.trim()||null,tratamentos_adicionais:tc,tratamento:tc[0]?.nome||null,responsavel:document.getElementById('f-resp').value.trim()||null,responsavel_id:document.getElementById('f-resp-id').value||null,convenio_id:document.getElementById('f-convenio').value||null});
  btn.disabled=false;btn.innerHTML='✓ Salvar paciente';
  if(error){toast('Erro: '+error.message,'vermelho');return;}
  toast(`${nome} cadastrado!`,'verde');limpar();await carregar();aba('hoje',document.querySelector('.tb'));
}

// AGENDA
function renderCal(){
  const ano=agMes.getFullYear(),mes=agMes.getMonth();
  document.getElementById('ag-mes').textContent=`${MESES_N[mes]} ${ano}`;
  const grid=document.getElementById('ag-grid');
  let h=DIAS.map(d=>`<div class="ag-dlbl">${d}</div>`).join('');
  const pd=new Date(ano,mes,1).getDay(),ud=new Date(ano,mes+1,0).getDate(),da=new Date(ano,mes,0).getDate();
  for(let i=pd-1;i>=0;i--)h+=`<div class="ag-dia om"><div class="dn">${da-i}</div></div>`;
  for(let d=1;d<=ud;d++){
    const ds=`${ano}-${String(mes+1).padStart(2,'0')}-${String(d).padStart(2,'0')}`;
    const cs=consultas.filter(c=>c.data===ds&&c.status!=='cancelado');
    const isH=ds===HOJE_STR,isS=ds===agDia;
    h+=`<div class="ag-dia${isH?' hj':''}${isS?' sel':''}" onclick="selDia('${ds}')"><div class="dn">${d}</div>${cs.length?`<div class="dp">${cs.slice(0,4).map(()=>'<span></span>').join('')}</div>`:''}</div>`;
  }
  const resto=(pd+ud)%7===0?0:7-(pd+ud)%7;
  for(let i=1;i<=resto;i++)h+=`<div class="ag-dia om"><div class="dn">${i}</div></div>`;
  grid.innerHTML=h;
}

function selDia(ds){agDia=ds;renderCal();renderConsDia(ds);}

// ── Dashboard de Ocupação da Agenda ──
function renderAgendaStats(){
  const el=document.getElementById('ag-stats');
  if(!el||!consultas) return;
  const ano=agMes.getFullYear(), mes=agMes.getMonth()+1;
  const mesStr=String(mes).padStart(2,'0');
  const csMes=consultas.filter(c=>c.data.startsWith(`${ano}-${mesStr}`));
  const csAtivas=csMes.filter(c=>c.status!=='cancelado');
  const csCanceladas=csMes.filter(c=>c.status==='cancelado');

  // Dias disponíveis (excluindo domingos)
  const diasMes=new Date(ano,mes,0).getDate();
  let diasDisp=0;
  for(let d=1;d<=diasMes;d++){if(new Date(ano,mes-1,d).getDay()!==0)diasDisp++;}

  // Dias com consulta
  const diasComCons=new Set(csAtivas.map(c=>c.data)).size;
  const taxaOcup=diasDisp>0?Math.round(diasComCons/diasDisp*100):0;

  // Horário mais popular
  const porHora={};
  csAtivas.forEach(c=>{const h=c.hora.slice(0,5);porHora[h]=(porHora[h]||0)+1;});
  const topHora=Object.entries(porHora).sort((a,b)=>b[1]-a[1])[0];

  // Dia da semana mais movimentado
  const DIAS_SEM=['Dom','Seg','Ter','Qua','Qui','Sex','Sáb'];
  const porDow={};
  csAtivas.forEach(c=>{const dow=new Date(c.data+'T12:00:00').getDay();porDow[dow]=(porDow[dow]||0)+1;});
  const topDow=Object.entries(porDow).sort((a,b)=>b[1]-a[1])[0];

  if(!csAtivas.length){el.innerHTML='';return;}

  el.innerHTML=`
    <div style="background:var(--card);border-radius:12px;padding:12px;border:1px solid var(--borda);margin-bottom:2px">
      <div style="font-size:11px;font-weight:700;color:var(--ct);text-transform:uppercase;letter-spacing:.04em;margin-bottom:10px">📅 Ocupação da Agenda — ${MESES_N[mes-1]} ${ano}</div>
      <div class="ag-stats-grid" style="display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin-bottom:8px">
        <div style="background:var(--verde-c);border-radius:10px;padding:10px;text-align:center;border:1px solid var(--verde)">
          <div style="font-size:10px;color:var(--verde-e);font-weight:700;text-transform:uppercase">Consultas</div>
          <div style="font-size:24px;font-weight:700;color:var(--verde-e)">${csAtivas.length}</div>
          <div style="font-size:10px;color:var(--verde-e)">no mês</div>
        </div>
        <div style="background:var(--bg);border-radius:10px;padding:10px;text-align:center;border:1px solid var(--borda)">
          <div style="font-size:10px;color:var(--ct);font-weight:700;text-transform:uppercase">Ocupação</div>
          <div style="font-size:24px;font-weight:700;color:${taxaOcup>=70?'var(--verde-e)':taxaOcup>=40?'#8a6000':'var(--vermelho)'}">${taxaOcup}%</div>
          <div style="font-size:10px;color:var(--ct)">${diasComCons} de ${diasDisp} dias</div>
        </div>
        <div style="background:var(--bg);border-radius:10px;padding:10px;text-align:center;border:1px solid var(--borda)">
          <div style="font-size:10px;color:var(--ct);font-weight:700;text-transform:uppercase">Top horário</div>
          <div style="font-size:20px;font-weight:700;color:var(--txt)">${topHora?topHora[0]:'—'}</div>
          <div style="font-size:10px;color:var(--ct)">${topHora?topHora[1]+' vez'+( topHora[1]!==1?'es':''):''}</div>
        </div>
        <div style="background:${csCanceladas.length>0?'var(--vermelho-c)':'var(--bg)'};border-radius:10px;padding:10px;text-align:center;border:1px solid ${csCanceladas.length>0?'var(--vermelho)':'var(--borda)'}">
          <div style="font-size:10px;color:${csCanceladas.length>0?'var(--vermelho)':'var(--ct)'};font-weight:700;text-transform:uppercase">Cancelam.</div>
          <div style="font-size:24px;font-weight:700;color:${csCanceladas.length>0?'var(--vermelho)':'var(--txt)'}">${csCanceladas.length}</div>
          <div style="font-size:10px;color:var(--ct)">${csCanceladas.length>0?Math.round(csCanceladas.length/csMes.length*100)+'% do total':'nenhum'}</div>
        </div>
      </div>
      ${topDow&&topDow[1]>0?`<div style="font-size:11px;color:var(--ct);text-align:center">📊 Dia mais movimentado: <strong style="color:var(--txt)">${DIAS_SEM[topDow[0]]}</strong> (${topDow[1]} consulta${topDow[1]!==1?'s':''})</div>`:''}
    </div>`;
}
function mvMes(dir){agMes.setMonth(agMes.getMonth()+dir);_agMesLimit=15;renderCal();renderConsMes();renderAgendaStats();}

let agView='lista'; // 'lista' | 'timeline' | 'semana'

function setAgView(v){
  agView=v;
  document.querySelectorAll('.ag-view-tab').forEach(t=>t.classList.remove('active'));
  document.getElementById('ag-tab-'+v)?.classList.add('active');
  renderConsDia(agDia);
}

function renderConsDia(ds){
  const[y,m,d]=ds.split('-');
  document.getElementById('ag-dia-lbl').textContent=`${DIAS[new Date(ds+'T12:00:00').getDay()]}, ${d}/${m}/${y}`;
  if(agView==='timeline') return renderTimeline(ds);
  if(agView==='semana') return renderSemana(ds);
  // LISTA (padrão)
  const el=document.getElementById('ag-cons');
  const cs=consultas.filter(c=>c.data===ds).sort((a,b)=>a.hora.localeCompare(b.hora));
  if(!cs.length){el.innerHTML=`<div class="empty" style="padding:1.5rem"><div class="empty-icon">📋</div><p>Nenhuma consulta. Clique em "+ Agendar".</p></div>`;renderConsMes();return;}
  el.innerHTML=cs.map(c=>{
    // Horário bloqueado — visual especial, sem ações
    if(c.status==='bloqueado'){return`<div class="ci" style="opacity:.6;background:#f3f4f6;border-left:3px solid #9ca3af"><div class="ch" style="color:#6b7280">${c.hora.slice(0,5)}</div><div style="flex:1"><div class="cn" style="color:#6b7280">🚫 ${escapeHtml(c.nome||'Horário bloqueado')}</div></div><div class="ca"><button class="btn" aria-label="Desbloquear horário" style="padding:5px 9px;font-size:11px;color:var(--vermelho)" onclick="desbloquearHorario('${c.id}')" title="Desbloquear">✕ Remover</button></div></div>`;}
    const tel=c.telefone?numeroWhatsApp(c.telefone):'';const cls=c.status==='cancelado'?'can':c.status==='pendente'?'pen':c.status==='aguardando'?'online':'';return`<div class="ci ${cls}" data-cid="${c.id}"><div class="ch">${c.hora.slice(0,5)}</div><div style="flex:1"><div class="cn">${escapeHtml(c.nome)}${c.status==='cancelado'?' <span style="font-size:11px;color:var(--vermelho)">(cancelado)</span>':''}${c.origem==='online'?'<span class="badge-online">📱 Online</span>':''}</div><div class="cd">${escapeHtml(c.procedimento)||'Sem procedimento'}${c.telefone?' · '+escapeHtml(c.telefone):''}${c.observacao?' · '+escapeHtml(c.observacao):''}</div></div><div class="ca">${tel?`<button class="btn wpp" aria-label="Enviar confirmação de consulta" title="Enviar confirmação de consulta (mensagem pronta)" onclick='enviarConfirmacaoConsulta(${J(c)})'>💬</button>`:''}${tel?`<a href="https://wa.me/${tel}" target="_blank" class="btn" aria-label="Abrir WhatsApp Web" title="Abrir WhatsApp Web (escrever mensagem própria)" style="padding:6px 9px;font-size:12px">✍️</a>`:''}<a href="${urlGcal(c)}" target="_blank" class="btn gcal" aria-label="Adicionar ao Google Agenda" title="Adicionar ao Google Agenda">📆</a><button class="btn" aria-label="Editar consulta" style="padding:6px 9px;font-size:12px" onclick='editCons(${J(c)})' title="Editar consulta">✏️</button>${c.telefone?`<button class="btn" style="padding:6px 9px;font-size:12px;background:#EBF5FB;color:#1565C0;border-color:#90CAF9" title="Informativo pós-procedimento" onclick="posProcCard(this)" data-nome="${encodeURIComponent(c.nome)}" data-tel="${encodeURIComponent(c.telefone||'')}" data-proc="${encodeURIComponent(c.procedimento||'')}">📲</button>`:''}${c.paciente_id?`<a href="paciente.html?id=${c.paciente_id}" class="btn" aria-label="Abrir ficha do paciente" style="padding:6px 9px;font-size:12px;background:var(--verde-c);color:var(--verde-e);border-color:var(--verde);font-weight:600" title="Abrir ficha do paciente">Ficha</a>`:''}<button class="btn btn-vincular" aria-label="${c.paciente_id?'Substituir vínculo':'Vincular ao cadastro'}" style="padding:6px 9px;font-size:12px;background:var(--amarelo-c);color:#7a5800;border-color:var(--amarelo)" onclick='abrirVincular(${J(c)})' title="${c.paciente_id?'Substituir vínculo':'Vincular ao cadastro'}">🔗</button></div></div>`;}).join('');
  renderConsMes();
  setTimeout(injetarBtnFicha,300);
  setTimeout(injetarBtnFicha,1200);
}

function renderTimeline(ds){
  const el=document.getElementById('ag-cons');
  const cs=consultas.filter(c=>c.data===ds).sort((a,b)=>a.hora.localeCompare(b.hora));
  const horas=[];
  for(let h=7;h<=20;h++) horas.push(h);
  let html=`<div class="ag-timeline">`;
  horas.forEach(h=>{
    const hStr=String(h).padStart(2,'0');
    const evs=cs.filter(c=>parseInt(c.hora.split(':')[0])===h);
    html+=`<div class="ag-tl-hora">
      <div class="ag-tl-lbl">${hStr}:00</div>
      <div class="ag-tl-slot" onclick="abrAg('${ds}');document.getElementById('ag-hora').value='${hStr}:00'">
        ${evs.map(c=>{
          const tel=c.telefone?numeroWhatsApp(c.telefone):'';
          const cls=c.status==='cancelado'?'can':'';
          return`<div class="ag-tl-evento ${cls}" style="background:var(--verde-c)" onclick="event.stopPropagation();editCons(${J(c)})">
            <div class="ev-hora">🕐 ${c.hora.slice(0,5)}${c.status==='cancelado'?' · CANCELADO':''}</div>
            <div class="ev-nome">${escapeHtml(c.nome)}</div>
            ${c.procedimento?`<div class="ev-proc">${escapeHtml(c.procedimento)}</div>`:''}
            <div class="ev-acoes">
              ${tel?`<a href="https://wa.me/${tel}?text=${encodeURIComponent(msgConsulta(c))}" target="_blank" class="btn wpp" aria-label="Enviar WhatsApp" style="padding:4px 8px;font-size:11px" onclick="event.stopPropagation()">💬 WhatsApp</a>`:''}
              ${c.paciente_id?`<a href="paciente.html?id=${c.paciente_id}" class="btn" aria-label="Abrir ficha do paciente" style="padding:4px 8px;font-size:11px;background:var(--verde-c);color:var(--verde-e);border-color:var(--verde);font-weight:600" onclick="event.stopPropagation()">👤 Ficha</a>`:''}<button class="btn btn-vincular" aria-label="${c.paciente_id?'Substituir vínculo':'Vincular ao cadastro'}" style="padding:4px 8px;font-size:11px;background:var(--amarelo-c);color:#7a5800;border-color:var(--amarelo)" onclick="event.stopPropagation();abrirVincular(${J(c)})" title="${c.paciente_id?'Substituir vínculo':'Vincular ao cadastro'}">🔗</button>
              <button class="btn" aria-label="Editar" style="padding:4px 8px;font-size:11px" onclick="event.stopPropagation();editCons(${J(c)})">✏️ Editar</button>
            </div>
          </div>`;
        }).join('')}
      </div>
    </div>`;
  });
  html+=`</div>`;
  el.innerHTML=html;
  if(!cs.length){
    el.innerHTML+=`<div style="text-align:center;padding:1rem;font-size:13px;color:var(--ct)">Nenhuma consulta — clique em um horário para agendar</div>`;
  }
  renderConsMes();
}

function renderSemana(ds){
  const el=document.getElementById('ag-cons');
  // Calcular início da semana (domingo)
  const data=new Date(ds+'T12:00:00');
  const diaSemana=data.getDay();
  const inicio=new Date(data); inicio.setDate(data.getDate()-diaSemana);
  const dias=[];
  for(let i=0;i<7;i++){
    const d=new Date(inicio); d.setDate(inicio.getDate()+i);
    dias.push(d.toISOString().split('T')[0]);
  }
  const horas=[];
  for(let h=7;h<=20;h++) horas.push(h);
  let html=`<div class="ag-semana-wrap"><div class="ag-semana">`;
  // Cabeçalho
  html+=`<div class="ag-sem-cab"></div>`;
  dias.forEach(d=>{
    const[y,m,dd]=d.split('-');
    const dObj=new Date(d+'T12:00:00');
    const isHj=d===HOJE_STR; const isSel=d===ds;
    html+=`<div class="ag-sem-cab${isHj?' hj':isSel?' sel':''}" onclick="selDia('${d}')" style="cursor:pointer">
      <div>${DIAS[dObj.getDay()].slice(0,3)}</div>
      <div style="font-size:15px;font-weight:700">${dd}</div>
    </div>`;
  });
  // Linhas de hora
  horas.forEach(h=>{
    const hStr=String(h).padStart(2,'0');
    html+=`<div class="ag-sem-hora">${hStr}h</div>`;
    dias.forEach(d=>{
      const isHj=d===HOJE_STR;
      const evs=consultas.filter(c=>c.data===d&&parseInt(c.hora.split(':')[0])===h).sort((a,b)=>a.hora.localeCompare(b.hora));
      html+=`<div class="ag-sem-slot${isHj?' hj-col':''}" onclick="selDia('${d}');setAgView('timeline');document.getElementById('ag-hora').value='${hStr}:00'">
        ${evs.map(c=>`<span class="ag-sem-ev${c.status==='cancelado'?' can':''}" style="background:var(--verde-c);color:var(--verde-e)" onclick="event.stopPropagation();selDia('${d}');setAgView('timeline')" title="${escapeHtml(c.nome)} — ${c.hora.slice(0,5)}${c.procedimento?' — '+c.procedimento:''}">${c.hora.slice(0,5)} ${escapeHtml(c.nome)}</span>`).join('')}
      </div>`;
    });
  });
  html+=`</div></div>`;
  el.innerHTML=html;
  renderConsMes();
}

let _agMesLimit=15; // paginação: quantos DIAS (grupos) mostrar por vez
function renderConsMes(){
  const ano=agMes.getFullYear(),mes=agMes.getMonth();const mesStr=String(mes+1).padStart(2,'0');
  const el=document.getElementById('ag-mes-lista');if(!el)return;
  const cs=consultas.filter(c=>c.data.startsWith(`${ano}-${mesStr}`)&&c.status!=='cancelado').sort((a,b)=>a.data.localeCompare(b.data)||a.hora.localeCompare(b.hora));
  if(!cs.length){el.innerHTML=`<div class="empty" style="padding:1rem"><div class="empty-icon">📋</div><p>Nenhuma consulta em ${MESES_N[mes]}.</p></div>`;return;}
  const grupos={};cs.forEach(c=>{if(!grupos[c.data])grupos[c.data]=[];grupos[c.data].push(c);});
  const datasOrdenadas=Object.keys(grupos);
  const totalDias=datasOrdenadas.length;
  const datasPag=datasOrdenadas.slice(0,_agMesLimit);
  el.innerHTML=datasPag.map(data=>{const cons=grupos[data];const[y,m,d]=data.split('-');const isH=data===HOJE_STR;return`<div style="margin-bottom:12px"><div style="font-size:12px;font-weight:600;color:${isH?'var(--verde-e)':'var(--ct)'};text-transform:uppercase;letter-spacing:.04em;margin-bottom:6px;cursor:pointer" onclick="selDia('${data}')">${DIAS[new Date(data+'T12:00:00').getDay()]}, ${d}/${m}/${y}${isH?' · hoje':''}</div>${cons.map(c=>{const tel=c.telefone?numeroWhatsApp(c.telefone):'';return`<div class="ci" data-cid="${c.id}" style="margin-bottom:5px"><div class="ch">${c.hora.slice(0,5)}</div><div style="flex:1"><div class="cn">${escapeHtml(c.nome)}${badgeRespostaPaciente(c)}</div><div class="cd">${escapeHtml(c.procedimento)}${c.telefone?' · '+escapeHtml(c.telefone):''}</div></div><div class="ca">${tel?`<a href="https://wa.me/${tel}?text=${encodeURIComponent(msgConsulta(c))}" target="_blank" class="btn wpp" aria-label="Enviar WhatsApp" style="padding:6px 9px" title="Enviar WhatsApp">💬</a>`:''}<button class="btn" aria-label="Editar consulta" style="padding:6px 9px;font-size:12px" onclick='editCons(${J(c)})' title="Editar consulta">✏️</button>${c.telefone?`<button class="btn" style="padding:6px 9px;font-size:12px;background:#EBF5FB;color:#1565C0;border-color:#90CAF9" title="Informativo pós-procedimento" onclick="posProcCard(this)" data-nome="${encodeURIComponent(c.nome)}" data-tel="${encodeURIComponent(c.telefone||'')}" data-proc="${encodeURIComponent(c.procedimento||'')}">📲</button>`:''}${c.paciente_id?`<a href="paciente.html?id=${c.paciente_id}" class="btn" aria-label="Abrir ficha do paciente" style="padding:6px 9px;font-size:12px;background:var(--verde-c);color:var(--verde-e);border-color:var(--verde);font-weight:600" title="Abrir ficha do paciente">Ficha</a>`:''}<button class="btn btn-vincular" aria-label="${c.paciente_id?'Substituir vínculo':'Vincular ao cadastro'}" style="padding:6px 9px;font-size:12px;background:var(--amarelo-c);color:#7a5800;border-color:var(--amarelo)" onclick='abrirVincular(${J(c)})' title="${c.paciente_id?'Substituir vínculo':'Vincular ao cadastro'}">🔗</button></div></div>`;}).join('')}</div>`;}).join('');
  if(totalDias>_agMesLimit){
    el.innerHTML+=`<div style="text-align:center;padding:12px"><button class="btn" onclick="_agMesLimit+=15;renderConsMes()" style="padding:8px 20px;font-size:12px">⬇️ Carregar mais dias (${totalDias-_agMesLimit} restantes)</button></div>`;
  }
}

function toggleRecQtd(){
  const freq=document.getElementById('ag-rec-freq').value;
  document.getElementById('ag-rec-qtd-bloco').style.display=freq?'flex':'none';
}
// Opções do campo "Procedimento" da agenda conforme a especialidade da clínica
(async()=>{
  try{
    if(window.CLINICA_CONFIG_PRONTO) await window.CLINICA_CONFIG_PRONTO;
    if(ehClinicaHarmonizacao()) return;
    const sel=document.getElementById('ag-proc'); if(!sel) return;
    const ops=['Consulta / avaliação','Profilaxia (limpeza dental)','Restauração (resina composta)',
      'Tratamento de canal','Retratamento de canal','Manutenção ortodôntica','Instalação de aparelho ortodôntico',
      'Documentação ortodôntica','Extração','Clareamento dental','Urgência odontológica','Outro'];
    sel.innerHTML='<option value="">Selecione...</option>'+ops.map(o=>`<option>${o}</option>`).join('');
  }catch(e){}
})();
const _CAMPOS_AGENDA=['ag-nome','ag-tel','ag-proc','ag-data','ag-hora','ag-obs'];

function abrAg(data){
  // Trava de segurança: garante que o modal de config. online não fica preso por trás
  const mOnline=document.getElementById('m-ag-online');
  if(mOnline){mOnline.classList.remove('open');mOnline.style.display='';}
  agEditando=null;agPacId=null;ocultarPacoteAgenda();
  desvincularPacAg();
  document.getElementById('ag-titulo').textContent='📅 Nova consulta';document.getElementById('ag-id').value='';document.getElementById('ag-nome').value='';document.getElementById('ag-tel').value='';document.getElementById('ag-proc').value='';document.getElementById('ag-data').value=data||agDia;document.getElementById('ag-hora').value='09:00';document.getElementById('ag-obs').value='';document.getElementById('ag-sug').innerHTML='';document.getElementById('ag-tel-sug').innerHTML='';document.getElementById('ag-canc-btn').style.display='none';document.getElementById('ag-prof').value='';
  document.getElementById('ag-canc-serie-btn').style.display='none';
  document.getElementById('ag-rec-freq').value='';document.getElementById('ag-rec-qtd-bloco').style.display='none';document.getElementById('ag-rec-bloco').style.display='block';
  const mAg=document.getElementById('m-ag');
  mAg.dataset.abertoEm=Date.now();
  mAg.classList.add('open');
  const quandoAg=rascunhoChecar('agenda_novo',_CAMPOS_AGENDA);
  if(quandoAg) toast('📝 Recuperamos o que você tinha digitado às '+rascunhoFormatarHora(quandoAg),'amarelo');
  rascunhoAtivar('agenda_novo',_CAMPOS_AGENDA);
}
function fchAg(){
  document.getElementById('m-ag').classList.remove('open');document.getElementById('ag-sug').innerHTML='';
  rascunhoLimpar(agEditando?'agenda_edit_'+agEditando.id:'agenda_novo');
}
function editCons(c){
  // Trava de segurança: garante que o modal de config. online não fica preso por trás
  const mOnline2=document.getElementById('m-ag-online');
  if(mOnline2){mOnline2.classList.remove('open');mOnline2.style.display='';}
  agEditando=c;agPacId=null;
  desvincularPacAg();
  document.getElementById('ag-titulo').textContent='✏️ Editar consulta';document.getElementById('ag-id').value=c.id;document.getElementById('ag-nome').value=c.nome;document.getElementById('ag-tel').value=c.telefone||'';(()=>{const sp=document.getElementById('ag-proc');const v=c.procedimento||'';if(v&&![...sp.options].some(o=>o.value===v)){const o=document.createElement('option');o.textContent=v;sp.appendChild(o);}sp.value=v;})();document.getElementById('ag-data').value=c.data;document.getElementById('ag-hora').value=c.hora.slice(0,5);document.getElementById('ag-obs').value=c.observacao||'';document.getElementById('ag-sug').innerHTML='';document.getElementById('ag-tel-sug').innerHTML='';document.getElementById('ag-canc-btn').style.display=c.status!=='cancelado'?'inline-flex':'none';document.getElementById('ag-prof').value=c.profissional_id||'';
  document.getElementById('ag-canc-serie-btn').style.display=(c.serie_id&&c.status!=='cancelado')?'inline-flex':'none';
  document.getElementById('ag-rec-bloco').style.display='none';
  const mAgE=document.getElementById('m-ag');
  mAgE.dataset.abertoEm=Date.now();
  mAgE.classList.add('open');
  const quandoEd=rascunhoChecar('agenda_edit_'+c.id,_CAMPOS_AGENDA);
  if(quandoEd) toast('📝 Recuperamos o que você tinha digitado às '+rascunhoFormatarHora(quandoEd),'amarelo');
  rascunhoAtivar('agenda_edit_'+c.id,_CAMPOS_AGENDA);
  if(c.paciente_id){const p=pacs.find(x=>x.id===c.paciente_id);if(p){agPacId=p.id;mostrarVinculado(p);}}
}
async function cancConsulta(){if(!agEditando||!confirm('Cancelar esta consulta?'))return;const{error}=await db.from('agenda').update({status:'cancelado'}).eq('id',agEditando.id);if(error){toast('Erro','vermelho');return;}toast('Consulta cancelada');await logAuditoria('Consulta cancelada',`${agEditando.nome} · ${agEditando.data} ${agEditando.hora.slice(0,5)}`,agEditando.paciente_id||null);fchAg();carregarAgenda();}
async function cancSerie(){
  if(!agEditando||!agEditando.serie_id) return;
  const{data:serieConsultas}=await db.from('agenda').select('id,data,hora').eq('serie_id',agEditando.serie_id).neq('status','cancelado');
  const qtd=serieConsultas?.length||0;
  if(qtd===0){toast('Nenhuma consulta ativa nesta série','vermelho');return;}
  if(!confirm(`Cancelar TODAS as ${qtd} consultas desta série recorrente?\n\nIsso vai cancelar ${agEditando.nome} em todas as datas da série, não só esta.`))return;
  const{error}=await db.from('agenda').update({status:'cancelado'}).eq('serie_id',agEditando.serie_id).neq('status','cancelado');
  if(error){toast('Erro: '+error.message,'vermelho');return;}
  toast(`✓ ${qtd} consultas da série canceladas`,'verde');
  await logAuditoria('Série de consultas cancelada',`${agEditando.nome} · ${qtd} consultas · série ${agEditando.serie_id}`,agEditando.paciente_id||null);
  fchAg();carregarAgenda();
}
// Acha a paciente certa pra uma consulta digitada só com nome/telefone, SEM chutar:
// só devolve alguém quando há exatamente uma correspondência (telefone, ou nome
// exato). Telefone repartido entre várias pacientes (mãe/filha) ou nome comum
// → null (fica sem ligação em vez de ligar na pessoa errada).
function _ult9(t){ const d=String(t||'').replace(/\D/g,''); return d.length>=9 ? d.slice(-9) : ''; }
function resolverPacienteDaConsulta(nome, tel){
  const lista = (typeof pacs!=='undefined' && Array.isArray(pacs)) ? pacs : [];
  const nomeN = String(nome||'').toLowerCase().trim();
  const t9 = _ult9(tel);
  if(t9){
    const porTel = lista.filter(p=>_ult9(p.telefone)===t9);
    if(porTel.length===1) return { id: porTel[0].id, motivo:'telefone' };
    if(porTel.length>1){
      const porTelENome = porTel.filter(p=>(p.nome||'').toLowerCase().trim()===nomeN || (p.apelido||'').toLowerCase().trim()===nomeN);
      if(porTelENome.length===1) return { id: porTelENome[0].id, motivo:'telefone+nome' };
      return { id:null, ambiguo:true };
    }
  }
  if(nomeN){
    const porNome = lista.filter(p=>(p.nome||'').toLowerCase().trim()===nomeN || (p.apelido||'').toLowerCase().trim()===nomeN);
    if(porNome.length===1) return { id: porNome[0].id, motivo:'nome' };
    if(porNome.length>1) return { id:null, ambiguo:true };
  }
  return { id:null };
}

async function salvarConsulta(){
  const nome=document.getElementById('ag-nome').value.trim();const data=document.getElementById('ag-data').value;const hora = document.getElementById('ag-hora').value || '09:00';const tel=document.getElementById('ag-tel').value.trim();
  if(!nome||!data||!hora){toast('Preencha nome, data e horário!','vermelho');return;}
  const aid=document.getElementById('ag-id').value;
  // Sem o procedimento, o painel de faltas e os relatórios não sabem do que se trata (83% das consultas antigas estavam assim).
  // Só exige ao CRIAR; editar uma consulta antiga continua livre. "Outro" serve quando não há procedimento.
  if(!aid && !document.getElementById('ag-proc').value){ toast('Escolha o procedimento (ou "Outro")','vermelho'); document.getElementById('ag-proc').focus(); return; }
  // Verificar conflito de horário
  const{data:conflitos}=await db.from('agenda').select('id,nome,status').eq('data',data).eq('hora',hora).neq('status','cancelado');
  // BUG FIX: usar String() em ambos para evitar falha quando id é integer vs string
  const conflitoReal=conflitos?.filter(c=>String(c.id)!==String(aid)&&c.status!=='bloqueado');
  if(conflitoReal&&conflitoReal.length>0){
    const nomeConflito=conflitoReal[0].nome;
    if(!confirm(`⚠️ Já existe uma consulta neste horário (${nomeConflito}). Deseja agendar mesmo assim?`))return;
  }
  // Recorrência: ler config antes de montar o payload principal
  const recFreq=parseInt(document.getElementById('ag-rec-freq')?.value||'0');
  const recQtd=parseInt(document.getElementById('ag-rec-qtd')?.value||'2');
  const ehRecorrente=!aid && recFreq>0 && recQtd>1;
  const serieId=ehRecorrente?(crypto.randomUUID?crypto.randomUUID():'serie-'+Date.now()+'-'+Math.random().toString(36).slice(2)):null;
  // BUG FIX: ao editar (aid existe), não sobrescrever status nem serie_id
  // Manter status e serie_id originais para não resetar consultas confirmadas/em série
  // Liga a consulta a uma paciente: a escolhida na tela, senão a que corresponder
  // com certeza (telefone/nome únicos); se for gente nova com telefone, cria o
  // cadastro pendente e já liga. Sem telefone e sem correspondência = compromisso
  // pessoal, fica sem ligação de propósito.
  let pacIdFinal=agPacId||null;
  if(!pacIdFinal){
    const r=resolverPacienteDaConsulta(nome,tel);
    if(r.id) pacIdFinal=r.id;
    else if(!r.ambiguo && tel && !aid){
      const telL=tel.replace(/\D/g,'');
      const jaExiste=pacs.find(p=>String(p.telefone||'').replace(/\D/g,'')===telL||String(p.nome||'').toLowerCase().trim()===nome.toLowerCase().trim());
      if(!jaExiste){
        const{data:novaPac}=await db.from('pacientes').insert({nome,telefone:tel,tratamento:document.getElementById('ag-proc').value||null,cadastro_pendente:true}).select('id').single();
        if(novaPac?.id){ pacIdFinal=novaPac.id; await carregar(); }
      }
    }
  }

  const payloadBase={nome,telefone:tel||null,procedimento:document.getElementById('ag-proc').value||null,data,hora,observacao:document.getElementById('ag-obs').value.trim()||null,paciente_id:pacIdFinal||null,profissional_id:document.getElementById('ag-prof').value||null};
  // Pacote: só mexe no vínculo quando o seletor está visível (paciente com pacote); senão preserva o que já existe
  if(document.getElementById('ag-pacote-wrap').style.display!=='none') payloadBase.pacote_id=document.getElementById('ag-pacote').value||null;
  // Remarcou (mudou dia ou hora)? A resposta da paciente era sobre o horário antigo: limpa o pedido de
  // remarcação / a confirmação dela e, se ela tinha confirmado pelo WhatsApp, volta a "agendado".
  const remarcou=!!(aid&&agEditando&&(agEditando.data!==data||String(agEditando.hora||'').slice(0,5)!==String(hora).slice(0,5)));
  const limpaResposta=remarcou&&agEditando.paciente_resposta
    ? {paciente_resposta:null,paciente_respondeu_em:null,...(agEditando.paciente_resposta==='confirmou'&&agEditando.status==='confirmado'?{status:'agendado'}:{})}
    : {};
  const payload=aid
    ? {...payloadBase,...limpaResposta}  // edição: não altera status nem serie_id (exceto ao limpar a resposta de quem remarcou)
    : {...payloadBase,status:'agendado',serie_id:serieId};  // novo: define status e serie_id
  const btn=document.getElementById('ag-salvar-btn');btn.disabled=true;btn.textContent='Salvando...';
  let error;
  if(aid){
    // .select() retorna as linhas afetadas — array vazio = RLS bloqueou silenciosamente
    const res=await db.from('agenda').update(payload).eq('id',aid).select();
    error=res.error;
    if(!error&&(!res.data||res.data.length===0)){
      btn.disabled=false;btn.innerHTML='✓ Salvar';
      const a=JSON.parse(localStorage.getItem('clinica_auth')||'{}');
      console.warn('[agenda.update] 0 linhas afetadas. aid=',aid,'temJWT=',!!a.access_token,'expires=',a.expires,'agora=',Date.now());
      toast(a.access_token?'Sem permissão para editar. Tente sair e entrar novamente.':'Sessão expirada — faça login novamente.','vermelho');
      return;
    }
  } else {
    const res=await db.from('agenda').insert(payload);
    error=res.error;
  }
  btn.disabled=false;btn.innerHTML='✓ Salvar';
  if(error){toast('Erro: '+error.message,'vermelho');return;}
  rascunhoLimpar(aid?'agenda_edit_'+aid:'agenda_novo');
  // Recorrência: criar consultas repetidas
  if(ehRecorrente){
    const DIAS_EX=['Domingo','Segunda-feira','Terça-feira','Quarta-feira','Quinta-feira','Sexta-feira','Sábado'];
    const recPayloads=[];
    const idxFds=[]; // índices dos payloads que caem em fim de semana
    for(let i=1;i<recQtd;i++){
      const dt=new Date(data+'T12:00:00');
      if(recFreq===30) dt.setMonth(dt.getMonth()+i);
      else dt.setDate(dt.getDate()+recFreq*i);
      const dtStr=dt.toISOString().split('T')[0];
      const diaSem=dt.getDay();
      if(diaSem===0||diaSem===6) idxFds.push({idx:recPayloads.length,dtStr,diaSem});
      recPayloads.push({...payload,data:dtStr,serie_id:serieId});
    }
    // Se há datas em fim de semana, mostrar modal de ajuste
    if(idxFds.length>0){
      // Guardar estado para as funções do modal usarem
      window._fdsPayloads=recPayloads;
      window._fdsPayloadPrincipal={...payload};
      window._fdsQtd=recQtd;
      window._fdsNome=nome;window._fdsHora=hora;window._fdsProcedimento=payload.procedimento;window._fdsPacId=payload.paciente_id;
      // Montar lista de inputs no modal
      const lista=document.getElementById('fds-lista');
      lista.innerHTML=idxFds.map(({idx,dtStr,diaSem})=>{
        const[y,m,d2]=dtStr.split('-');
        return`<div style="display:flex;align-items:center;gap:10px;background:var(--amarelo-c);border-radius:8px;padding:10px 12px">
          <span style="font-size:18px">${diaSem===0?'☀️':'🌅'}</span>
          <div style="flex:1">
            <div style="font-size:12px;font-weight:700;color:#7a5800">${DIAS_EX[diaSem]}, ${d2}/${m}/${y}</div>
            <div style="font-size:11px;color:var(--ct)">Ajuste a data se necessário</div>
          </div>
          <input type="date" data-idx="${idx}" value="${dtStr}" style="font-size:13px;padding:6px 8px;border-radius:8px;border:1.5px solid var(--borda);background:white"/>
        </div>`;
      }).join('');
      // Reabilitar botão e abrir modal
      btn.disabled=false;btn.innerHTML='✓ Salvar';
      document.getElementById('m-fds').classList.add('open');
      return; // aguarda ação do usuário no modal
    }
    const{error:eAgRec}=await db.from('agenda').insert(recPayloads);
    if(eAgRec){toast('Erro ao salvar consultas recorrentes','vermelho');return;}
    toast(`Consulta salva! ✓ (+ ${recQtd-1} repetição${recQtd-1>1?'ões':''} criadas)`,'verde');
  } else {
    toast(`Consulta salva! ✓`,'verde');
  }
  agDia=data;fchAg();carregarAgenda();
  await logAuditoria(aid?'Consulta editada':'Consulta criada', `${nome} · ${data} ${hora}${payload.procedimento?' · '+payload.procedimento:''}${recFreq>0&&!aid?' · recorrente x'+recQtd:''}`, payload.paciente_id||null);
}

// ── Funções do modal de ajuste de fim de semana ──
async function fdsSalvarAjustadas(){
  // Ler datas ajustadas dos inputs
  document.querySelectorAll('#fds-lista input[type="date"]').forEach(inp=>{
    const idx=parseInt(inp.dataset.idx);
    if(window._fdsPayloads[idx]) window._fdsPayloads[idx].data=inp.value;
  });
  await _fdsGravarEFechar();
}
async function fdsManterTodas(){
  await _fdsGravarEFechar();
}
async function _fdsGravarEFechar(){
  document.getElementById('m-fds').classList.remove('open');
  const qtd=window._fdsQtd||2;
  const{error:eAgFds}=await db.from('agenda').insert(window._fdsPayloads);
  if(eAgFds){toast('Erro ao salvar consultas','vermelho');return;}
  toast(`Consulta salva! ✓ (+ ${qtd-1} repetição${qtd-1>1?'ões':''} criadas)`,'verde');
  const data=window._fdsPayloadPrincipal?.data||agDia;
  agDia=data;fchAg();carregarAgenda();
  await logAuditoria('Consulta criada (recorrente)',`${window._fdsNome||''} · ${data} ${window._fdsHora||''} · x${qtd}`,window._fdsPacId||null);
  window._fdsPayloads=null;
}
function mostrarVinculado(p){
  agPacId=p.id;
  const banner=document.getElementById('ag-pac-vinculado');
  document.getElementById('ag-pac-vinculado-nome').textContent=p.nome+(p.apelido?` (${escapeHtml(p.apelido)})`:'');
  // Convênio — só informativo (não afeta cálculo/gravação da consulta)
  const elConv=document.getElementById('ag-pac-vinculado-convenio');
  const conv=p.convenio_id?convenios.find(c=>c.id===p.convenio_id):null;
  if(elConv){
    if(conv){ elConv.textContent='💳 Convênio: '+conv.nome; elConv.style.display='block'; }
    else { elConv.textContent=''; elConv.style.display='none'; }
  }
  banner.style.display='flex';
  carregarPacotesAgenda(p.id, agEditando&&agEditando.pacote_id);
}

// ── Pacotes de sessões na agenda ──
// Mostra "Descontar de pacote" só quando a paciente vinculada tem pacote ativo (ou já está nele).
function ocultarPacoteAgenda(){
  const w=document.getElementById('ag-pacote-wrap'); if(w) w.style.display='none';
  const s=document.getElementById('ag-pacote'); if(s) s.innerHTML='<option value="">Não — consulta avulsa</option>';
}
async function carregarPacotesAgenda(pacId,selecionadoId){
  const w=document.getElementById('ag-pacote-wrap'), s=document.getElementById('ag-pacote');
  if(!w||!s) return;
  ocultarPacoteAgenda();
  if(!pacId) return;
  const{data,error}=await db.from('pacotes_sessoes').select('id,procedimento,total_sessoes,sessoes_realizadas,status').eq('paciente_id',pacId).order('criado_em',{ascending:false});
  if(error||!data) return;
  // só os ativos — mais o pacote desta consulta, se ela já estiver ligada a um (mesmo concluído)
  const lista=data.filter(p=>p.status==='ativo'||p.id===selecionadoId);
  if(!lista.length) return;
  s.innerHTML='<option value="">Não — consulta avulsa</option>'+lista.map(p=>
    `<option value="${p.id}" ${p.id===selecionadoId?'selected':''}>${escapeHtml(p.procedimento)} — ${p.sessoes_realizadas} de ${p.total_sessoes} sessões${p.status!=='ativo'?' ('+p.status+')':''}</option>`).join('');
  w.style.display='';
}

function desvincularPacAg(){
  ocultarPacoteAgenda();
  agPacId=null;
  document.getElementById('ag-pac-vinculado').style.display='none';
  document.getElementById('ag-pac-vinculado-nome').textContent='';
  const elConv=document.getElementById('ag-pac-vinculado-convenio');
  if(elConv){ elConv.textContent=''; elConv.style.display='none'; }
}

function sugPacAg(){
  const q=document.getElementById('ag-nome').value.toLowerCase().trim();
  const box=document.getElementById('ag-sug');
  if(q.length<2){box.innerHTML='';return;}
  const r=pacs.filter(p=>p.nome.toLowerCase().includes(q)||(p.apelido&&p.apelido.toLowerCase().includes(q))).slice(0,6);
  if(!r.length){box.innerHTML='';return;}
  box.innerHTML=`<div class="sug">${r.map(p=>`<div class="sug-item" onclick='selPacAg(${J(p)})'><strong>${escapeHtml(p.nome)}</strong>${p.apelido?` (${escapeHtml(p.apelido)})`:''}<br><span style="font-size:12px;color:var(--ct)">${p.telefone||''}</span></div>`).join('')}</div>`;
}

// Mantém compatibilidade com chamadas antigas
function sugPac(){ sugPacAg(); }
// ── Autocomplete Responsável (cadastro) ──
let _respIdSel=null;
function sugResp(){
  const val=document.getElementById('f-resp').value.trim();
  const box=document.getElementById('f-resp-sug');
  document.getElementById('f-resp-id').value=''; _respIdSel=null;
  if(val.length<2){box.innerHTML='';return;}
  const vl=val.toLowerCase();
  const r=pacs.filter(p=>p.nome.toLowerCase().includes(vl)||(p.apelido&&p.apelido.toLowerCase().includes(vl))).slice(0,6);
  if(!r.length){box.innerHTML='';return;}
  box.innerHTML=`<div class="sug">${r.map(p=>`<div class="sug-item" onclick='selResp(${J(p)})'><strong>${escapeHtml(p.nome)}</strong>${p.apelido?` (${escapeHtml(p.apelido)})`:''}<br><span style="font-size:12px;color:var(--ct)">${p.telefone||''}</span></div>`).join('')}</div>`;
}
function selResp(p){
  document.getElementById('f-resp').value=p.nome+(p.apelido?` (${escapeHtml(p.apelido)})`:'');
  document.getElementById('f-resp-id').value=p.id;
  document.getElementById('f-resp-sug').innerHTML='';
  _respIdSel=p.id;
  // Oferecer cópia de endereço via botão se o responsável tiver endereço
  if(p.rua&&!document.getElementById('f-rua').value){
    const aviso=document.getElementById('dup-tel-aviso');
    window._dupResponsavel = p;
    aviso.innerHTML=`<button id="btn-usar-resp" style="padding:5px 12px;background:var(--amarelo);border:none;border-radius:6px;font-size:12px;font-weight:600;cursor:pointer;color:#fff">📍 Copiar endereço de ${escapeHtml(p.nome)}?</button>`;
    aviso.style.display='block';
    document.getElementById('btn-usar-resp').addEventListener('click',function(){usarComoResponsavel(p);});
    aviso.style.display='block';
  }
}


function buscarPacPorTel(){
  const tel=document.getElementById('ag-tel').value.replace(/\D/g,'');
  const box=document.getElementById('ag-tel-sug');
  if(tel.length<8){box.innerHTML='';return;}
  const r=pacs.filter(p=>(p.telefone||'').replace(/\D/g,'').includes(tel)).slice(0,4);
  if(!r.length){box.innerHTML='';return;}
  box.innerHTML=`<div class="sug">${r.map(p=>`<div class="sug-item" onclick='selPacAg(${J(p)})' style="background:var(--amarelo-c);border-left:3px solid var(--amarelo)">⚠️ <strong>Já cadastrada:</strong> ${escapeHtml(p.nome)}<br><span style="font-size:12px;color:var(--ct)">${p.telefone||''}</span></div>`).join('')}</div>`;
}

function selPacAg(p){
  document.getElementById('ag-nome').value=p.nome;
  document.getElementById('ag-tel').value=p.telefone||'';
  document.getElementById('ag-sug').innerHTML='';
  document.getElementById('ag-tel-sug').innerHTML='';
  mostrarVinculado(p);
}

document.getElementById('m-ag').addEventListener('click',e=>{
  if(e.target!==e.currentTarget) return;
  // Ignora cliques nos primeiros 400ms após abertura (evita fechar pelo mesmo clique que abriu)
  const abertoEm=parseInt(document.getElementById('m-ag').dataset.abertoEm||'0');
  if(Date.now()-abertoEm<400) return;
  fchAg();
});
document.addEventListener('click',e=>{
  if(!e.target.closest('#ag-nome')&&!e.target.closest('#ag-sug')) document.getElementById('ag-sug').innerHTML='';
  if(!e.target.closest('#f-resp')&&!e.target.closest('#f-resp-sug')) document.getElementById('f-resp-sug').innerHTML='';
  if(!e.target.closest('#ag-tel')&&!e.target.closest('#ag-tel-sug')) document.getElementById('ag-tel-sug').innerHTML='';
});

// TABS
const _SECOES_RESTRITAS_ABA = ['financeiro','relatorio','auditoria','cobrancas'];
async function aba(id,btn){
  if(_SECOES_RESTRITAS_ABA.includes(id)){
    const _u = await usuarioAtual();
    if(!temPermissao(_u,id==='cobrancas'?'financeiro':id)){
      toast('Sem permissão para acessar esta seção','vermelho');
      return;
    }
  }
  document.querySelectorAll('.tb').forEach(b=>b.classList.remove('active'));
  document.querySelectorAll('.panel').forEach(p=>p.classList.remove('active'));
  btn.classList.add('active');document.getElementById('p-'+id).classList.add('active');
  if(id==='hoje')renderHoje();
  if(id==='financeiro'){initFinFiltros();carregarFinanceiro();carregarAlertasFin();}
  if(id==='agenda')carregarAgenda();
  if(id==='cobrancas')renderCobrancas();
  if(id==='alertas')renderAlertas();
  if(id==='pacientes')renderPac();
  if(id==='relatorio')renderRel();
  if(id==='auditoria')renderAuditoria();
  if(id==='cadastro'){
    const quandoCad=rascunhoChecar('novo_paciente',_CAMPOS_NOVO_PACIENTE);
    if(quandoCad) toast('📝 Recuperamos o que você tinha digitado às '+rascunhoFormatarHora(quandoCad),'amarelo');
    rascunhoAtivar('novo_paciente',_CAMPOS_NOVO_PACIENTE);
  }
}

// ══════════════════════════════════════════════════════════════
// COBRANÇAS — lista de valores em aberto, por estágio. Nada é enviado
// sozinho: a pessoa decide caso a caso (quem já combinou outra data,
// quem não deve ser cobrado, etc).
// ══════════════════════════════════════════════════════════════
let _cobrDados = [];
let _cobrAtual = null;

function _cobrDias(dataStr){ return Math.round((new Date(dataStr+'T12:00:00') - new Date(HOJE_STR+'T12:00:00'))/864e5); }
function _cobrDesc(l){ return (l.descricao||'').split(' — ')[0].trim() || 'tratamento'; }
function _cobrNome(l){ return l.pacientes?.nome || (l.descricao?.split(' — ')[1]||'Paciente').replace(/\s*\(restante\)\s*$/,'').trim(); }
function _cobrPrimeiroNome(l){ return l.pacientes?.apelido || _cobrNome(l).split(' ')[0]; }

function classificarCobranca(l, envios){
  const dias = _cobrDias(l.data);
  let grupo;
  if(l.nao_cobrar) grupo = 'silenciado';
  else if(l.nao_cobrar_ate && l.nao_cobrar_ate >= HOJE_STR) grupo = 'combinado';
  else if(dias < 0) grupo = 'atrasado';
  else if(dias === 0) grupo = 'hoje';
  else if(dias <= 7) grupo = 'breve';
  else grupo = 'futuro';
  const jaAtraso = (envios||[]).some(e=>e.estagio==='atraso'||e.estagio==='atraso2');
  const estagio = grupo==='breve' ? 'lembrete' : grupo==='hoje' ? 'aviso' : (jaAtraso ? 'atraso2' : 'atraso');
  return { dias, grupo, estagio };
}

const _COBR_ROTULO = { lembrete:'Lembrete', aviso:'Aviso de vencimento', atraso:'Aviso de atraso', atraso2:'Segundo aviso' };

function _cobrLinhaPix(){
  const chave = (CLINICA_CONFIG.pixChave||'').trim();
  if(!chave) return '';
  const titular = (CLINICA_CONFIG.pixTitular||'').trim();
  return `\n\nSe preferir, pode pagar por Pix:\n${chave}${titular ? `\n(${titular})` : ''}`;
}

function mensagemCobranca(l, estagio, dias){
  const nome = _cobrPrimeiroNome(l), valor = fmtBRL(l.valor), desc = _cobrDesc(l), data = fDt(l.data), clin = CLINICA_CONFIG.nome||'';
  const ass = _cobrLinhaPix() + (clin ? `\n\n${clin}` : '');
  if(estagio==='lembrete') return `Olá, ${nome}! Tudo bem? 😊\n\nPassando só pra lembrar que o valor de ${valor} (${desc}) vence em ${data}.\n\nQualquer dúvida, é só me chamar. 💚${ass}`;
  if(estagio==='aviso') return `Olá, ${nome}! Tudo bem? 😊\n\nHoje vence o valor de ${valor} (${desc}).\n\nSe já realizou o pagamento, pode desconsiderar. Qualquer dúvida, estou à disposição! 💚${ass}`;
  if(estagio==='atraso') return `Olá, ${nome}! Tudo bem?\n\nNotei que o valor de ${valor} (${desc}), que venceu em ${data}, ainda consta em aberto. Se já pagou, me avise por aqui que eu atualizo! Se precisar combinar uma nova data, é só falar. 💚${ass}`;
  return `Olá, ${nome}! Passando novamente sobre o valor de ${valor} (${desc}), vencido em ${data} (${Math.abs(dias)} dias).\n\nPodemos resolver essa semana? Se preferir, combinamos uma nova data ou outra forma de pagamento. Fico no aguardo. 🙏${ass}`;
}

async function carregarCobrancas(){
  // financeiro não tem chave estrangeira pra pacientes — busca as pacientes à parte
  const{data,error} = await db.from('financeiro')
    .select('id,valor,data,descricao,paciente_id,nao_cobrar,nao_cobrar_ate')
    .eq('tipo','receita').eq('status','pendente').order('data',{ascending:true});
  if(error){ toast('Erro ao carregar cobranças: '+error.message,'vermelho'); return false; }
  const pacIds = [...new Set((data||[]).map(l=>l.paciente_id).filter(Boolean))];
  const pacPorId = {};
  for(let i=0;i<pacIds.length;i+=80){
    const rp = await db.from('pacientes').select('id,nome,apelido,telefone').in('id',pacIds.slice(i,i+80));
    if(rp.error){ toast('Erro ao carregar pacientes: '+rp.error.message,'vermelho'); return false; }
    (rp.data||[]).forEach(p=>{ pacPorId[p.id]=p; });
  }
  (data||[]).forEach(l=>{ l.pacientes = pacPorId[l.paciente_id] || null; });
  const ids = (data||[]).map(l=>l.id);
  let envios = [];
  if(ids.length){
    const r = await db.from('cobranca_envios').select('financeiro_id,estagio,canal,criado_em').in('financeiro_id',ids).order('criado_em',{ascending:false});
    if(!r.error) envios = r.data||[];
  }
  _cobrDados = (data||[]).map(l=>{
    const es = envios.filter(e=>e.financeiro_id===l.id);
    return { l, envios: es, ...classificarCobranca(l, es) };
  });
  atualizarBadgeCobrancas();
  return true;
}

function atualizarBadgeCobrancas(){
  const n = _cobrDados.filter(x=>x.grupo==='atrasado').length;
  const b = document.getElementById('badge-cobr');
  if(!b) return;
  b.textContent = n; b.style.display = n ? 'inline' : 'none';
}

async function renderCobrancas(){
  document.getElementById('cobr-lista').innerHTML = '<div class="loading">Carregando...</div>';
  if(await carregarCobrancas()) renderCobrancasLista();
}

function renderCobrancasLista(){
  const q = (document.getElementById('cobr-busca')?.value||'').toLowerCase().trim();
  const itens = _cobrDados.filter(x=>!q || _cobrNome(x.l).toLowerCase().includes(q));
  const soma = g => _cobrDados.filter(x=>g.includes(x.grupo)).reduce((s,x)=>s+(parseFloat(x.l.valor)||0),0);
  const qtd = g => _cobrDados.filter(x=>g.includes(x.grupo)).length;
  const card = (t,v,s,cor)=>`<div class="sc" style="flex-direction:column;align-items:flex-start;gap:2px"><div class="sl" style="margin:0">${t}</div><div class="sn" style="font-size:20px;color:${cor||'var(--txt)'}">${fmtBRL(v)||'R$ 0,00'}</div><div class="sl" style="margin:0">${s}</div></div>`;
  const todosAbertos = ['atrasado','hoje','breve','combinado','silenciado','futuro'];
  document.getElementById('cobr-resumo').innerHTML =
    card('Atrasado', soma(['atrasado']), qtd(['atrasado'])+' cobrança(s)', 'var(--vermelho)') +
    card('A vencer', soma(['hoje','breve','futuro']), qtd(['hoje','breve','futuro'])+' cobrança(s)') +
    card('Combinado p/ depois', soma(['combinado']), qtd(['combinado'])+' cobrança(s)') +
    card('Total em aberto', soma(todosAbertos), qtd(todosAbertos)+' no total');

  const faixas = [
    ['atrasado','⚠️ Atrasados','var(--vermelho)'],
    ['hoje','📅 Vencem hoje','#8a6000'],
    ['breve','⏳ Vencem nos próximos 7 dias','var(--ct)'],
    ['futuro','🗓️ A vencer (depois de 7 dias)','var(--ct)'],
    ['combinado','🤝 Combinado para depois','var(--verde-e)'],
    ['silenciado','🔕 Não cobrar','var(--ct)']
  ];
  const linha = x=>{
    const l = x.l, ult = x.envios[0];
    const rot = x.grupo==='atrasado' ? `<span style="color:var(--vermelho);font-weight:600">${Math.abs(x.dias)}d em atraso</span>` : x.grupo==='hoje' ? '<span style="color:#8a6000;font-weight:600">vence hoje</span>' : (x.grupo==='breve'||x.grupo==='futuro') ? `vence em ${x.dias}d` : x.grupo==='combinado' ? `não cobrar até ${fDt(l.nao_cobrar_ate)}` : '';
    const ultTxt = ult ? `📤 ${_COBR_ROTULO[ult.estagio]||ult.estagio} em ${new Date(ult.criado_em).toLocaleDateString('pt-BR')}${x.envios.length>1?` (+${x.envios.length-1} antes)`:''}` : '';
    const tel = numeroWhatsApp(l.pacientes?.telefone||'');
    const btnEnviar = x.grupo==='futuro' ? '<span style="font-size:11px;color:var(--ct)">lembrete libera 7 dias antes</span>' : (x.grupo==='silenciado'||x.grupo==='combinado') ? '' :
      `<button class="btn" style="padding:6px 10px;font-size:12px;background:#25D366;color:white;border-color:#25D366" ${tel?'':'disabled title="Paciente sem telefone"'} onclick="abrirEnvioCobranca('${l.id}')">📲 ${_COBR_ROTULO[x.estagio]}</button>`;
    const btnNaoCobrar = x.grupo==='silenciado'
      ? `<button class="btn" style="padding:6px 10px;font-size:12px" onclick="definirNaoCobrar('${l.id}',false)">↩ Voltar a cobrar</button>`
      : `<button class="btn" style="padding:6px 10px;font-size:12px" title="Não cobrar" onclick="definirNaoCobrar('${l.id}',true)">🔕</button>`;
    return `<div class="ci" style="flex-wrap:wrap;gap:8px"><div style="flex:1;min-width:190px"><div class="cn">${escapeHtml(_cobrNome(l))} · <b>${fmtBRL(l.valor)}</b></div><div class="cd">${escapeHtml(_cobrDesc(l))} · venc. ${fDt(l.data)} · ${rot}</div>${ultTxt?`<div class="cd" style="color:var(--azul)">${ultTxt}</div>`:''}</div><div class="ca" style="flex-wrap:wrap">${btnEnviar}<button class="btn" style="padding:6px 10px;font-size:12px;background:var(--verde);color:white;border-color:var(--verde)" onclick="abrirMarcarRecebido('${l.id}',${parseFloat(l.valor)||0})">✅ Já pagou</button><button class="btn" style="padding:6px 10px;font-size:12px" onclick="abrirCombinado('${l.id}')">📅 Combinou outra data</button>${btnNaoCobrar}</div></div>`;
  };
  let html = '';
  faixas.forEach(([g,tit,cor])=>{
    const gi = itens.filter(x=>x.grupo===g);
    if(!gi.length) return;
    html += `<div class="sl2" style="color:${cor}">${tit} (${gi.length})</div>` + gi.map(linha).join('');
  });
  if(!html) html = `<div class="empty" style="padding:1.5rem"><div class="empty-icon">🎉</div><p>${q?'Nenhum resultado.':'Nada a cobrar agora.'}</p></div>`;
  document.getElementById('cobr-lista').innerHTML = html;
}

function _cobrBuscar(id){ return _cobrDados.find(x=>x.l.id===id); }

function abrirEnvioCobranca(id){
  const x = _cobrBuscar(id); if(!x) return;
  _cobrAtual = x;
  document.getElementById('cobr-env-titulo').textContent = `${_COBR_ROTULO[x.estagio]} — ${_cobrNome(x.l)}`;
  document.getElementById('cobr-env-sub').textContent = `${fmtBRL(x.l.valor)} · venc. ${fDt(x.l.data)}` + (x.envios[0] ? ` · último envio: ${_COBR_ROTULO[x.envios[0].estagio]||''} em ${new Date(x.envios[0].criado_em).toLocaleDateString('pt-BR')}` : '');
  document.getElementById('cobr-env-texto').value = mensagemCobranca(x.l, x.estagio, x.dias);
  document.getElementById('modal-cobr-envio').style.display = 'flex';
}
function fecharEnvioCobranca(){ document.getElementById('modal-cobr-envio').style.display='none'; _cobrAtual=null; }

async function enviarCobranca(canal){
  const x = _cobrAtual; if(!x) return;
  const texto = document.getElementById('cobr-env-texto').value.trim();
  if(!texto){ toast('Escreva a mensagem','vermelho'); return; }
  const tel = numeroWhatsApp(x.l.pacientes?.telefone||'');
  if(!tel){ toast('Paciente sem telefone cadastrado','vermelho'); return; }
  if(canal==='wa'){
    window.open(`https://wa.me/${tel}?text=${encodeURIComponent(texto)}`,'_blank');
  } else {
    const auth = JSON.parse(localStorage.getItem('clinica_auth')||'{}');
    if(!auth.access_token){ toast('Sessão expirada, faça login novamente','vermelho'); return; }
    const btn = document.getElementById('cobr-env-sistema'); btn.disabled = true; btn.textContent = 'Enviando...';
    try{
      const res = await fetch(`${SB_URL}/functions/v1/whatsapp-enviar`,{method:'POST',headers:{'Content-Type':'application/json','Authorization':`Bearer ${auth.access_token}`,'apikey':SB_KEY},body:JSON.stringify({paciente_id:x.l.paciente_id||null,numero:tel,texto})});
      const d = await res.json().catch(()=>({}));
      if(!res.ok){ toast('Erro ao enviar: '+(d.error||'falha desconhecida')+' — tente "Abrir no WhatsApp"','vermelho'); btn.disabled=false; btn.textContent='📲 Enviar pelo sistema'; return; }
    }catch(e){ toast('Erro de conexão ao enviar','vermelho'); btn.disabled=false; btn.textContent='📲 Enviar pelo sistema'; return; }
    btn.disabled=false; btn.textContent='📲 Enviar pelo sistema';
  }
  const{error} = await db.from('cobranca_envios').insert({ financeiro_id:x.l.id, estagio:x.estagio, mensagem:texto, canal: canal==='wa'?'whatsapp_manual':'sistema' });
  if(error) toast('Mensagem enviada, mas não consegui registrar o envio: '+error.message,'vermelho');
  else toast(canal==='wa'?'Aberto no WhatsApp — registrado ✓':'Mensagem enviada e registrada ✅','verde');
  fecharEnvioCobranca();
  renderCobrancas();
}

function abrirCombinado(id){
  const x = _cobrBuscar(id); if(!x) return;
  _cobrAtual = x;
  document.getElementById('cobr-data-sub').textContent = `${_cobrNome(x.l)} · ${fmtBRL(x.l.valor)}`;
  const d = new Date(); d.setDate(d.getDate()+7);
  document.getElementById('cobr-data-input').value = x.l.nao_cobrar_ate || d.toISOString().split('T')[0];
  document.getElementById('modal-cobr-data').style.display = 'flex';
}
async function salvarCombinado(){
  const x = _cobrAtual; if(!x) return;
  const dt = document.getElementById('cobr-data-input').value;
  if(!dt || dt <= HOJE_STR){ toast('Escolha uma data futura','vermelho'); return; }
  const{error} = await db.from('financeiro').update({ nao_cobrar_ate: dt }).eq('id', x.l.id);
  if(error){ toast('Erro ao salvar: '+error.message,'vermelho'); return; }
  document.getElementById('modal-cobr-data').style.display = 'none';
  toast(`Combinado: sem cobrar até ${fDt(dt)} ✓`,'verde');
  _cobrAtual = null;
  renderCobrancas();
}
async function definirNaoCobrar(id, valor){
  if(valor && !confirm('Marcar como "Não cobrar"? Sai das listas de cobrança (você pode voltar a cobrar depois).')) return;
  const{error} = await db.from('financeiro').update({ nao_cobrar: valor, nao_cobrar_ate: null }).eq('id', id);
  if(error){ toast('Erro ao salvar: '+error.message,'vermelho'); return; }
  toast(valor ? '🔕 Marcado como não cobrar' : 'Voltou para a lista de cobrança','verde');
  renderCobrancas();
}

// Mostra a aba só pra quem tem permissão de Financeiro; badge de atrasados.
(async function iniciarCobrancas(){
  try{
    const u = await usuarioAtual();
    if(!u || !temPermissao(u,'financeiro')) return;
    const tb = document.getElementById('tb-cobrancas'); if(tb) tb.style.display = '';
    await carregarCobrancas();
  }catch(e){ console.warn('[cobranças]',e); }
})();

// ── CARTEIRA A RECEBER ──
function abrirCarteiraReceber(){
  const todos = _finPendFuturos || [];
  if(!todos.length){ toast('Nenhum valor a receber no momento','verde'); return; }

  const HOJE = new Date(); HOJE.setHours(0,0,0,0);

  // Agrupar por paciente
  const porPac = {};
  todos.forEach(l => {
    const nome = l.pacientes?.nome || l.descricao?.split('—')[1]?.trim() || 'Paciente';
    if(!porPac[nome]) porPac[nome] = [];
    porPac[nome].push(l);
  });

  // Separar vencidos / este mês / futuros
  const mesAtual = new Date().getMonth();
  const anoAtual = new Date().getFullYear();
  const vencidos = todos.filter(l => new Date(l.data+'T12:00:00') < HOJE);
  const esteMes = todos.filter(l => { const d=new Date(l.data+'T12:00:00'); return d >= HOJE && d.getMonth()===mesAtual && d.getFullYear()===anoAtual; });
  const futuros = todos.filter(l => { const d=new Date(l.data+'T12:00:00'); return d >= HOJE && !(d.getMonth()===mesAtual && d.getFullYear()===anoAtual); });

  const totalVenc = vencidos.reduce((s,l)=>s+(l.valor||0),0);
  const totalMes = esteMes.reduce((s,l)=>s+(l.valor||0),0);
  const totalFut = futuros.reduce((s,l)=>s+(l.valor||0),0);
  const totalGeral = todos.reduce((s,l)=>s+(l.valor||0),0);

  function renderGrupo(lista, titulo, cor){
    if(!lista.length) return '';
    return `<div style="margin-bottom:1rem">
      <div style="font-size:11px;font-weight:700;color:${cor};text-transform:uppercase;letter-spacing:.04em;margin-bottom:6px">${titulo} — ${fmtBRL(lista.reduce((s,l)=>s+(l.valor||0),0))}</div>
      ${lista.map(l => {
        const nome = l.descricao?.split('—')[1]?.trim() || '';
        const desc = l.descricao?.split('—')[0]?.trim() || '';
        return `<div style="display:flex;align-items:center;justify-content:space-between;padding:10px 12px;border-radius:8px;background:var(--bg);margin-bottom:6px;gap:8px;flex-wrap:wrap">
          <div style="flex:1;min-width:0">
            <div style="font-size:13px;font-weight:600;color:var(--txt);white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${nome}</div>
            <div style="font-size:11px;color:var(--ct);margin-top:2px">📅 ${fDt(l.data)} · ${desc}</div>
          </div>
          <div style="display:flex;align-items:center;gap:8px;flex-shrink:0">
            <span style="font-size:15px;font-weight:700;color:#8a6000">${fmtBRL(l.valor)}</span>
            <button class="btn sm" style="font-size:11px;padding:4px 8px;background:var(--amarelo);color:white;border-color:var(--amarelo)" onclick="abrirMarcarRecebido('${l.id}',${parseFloat(l.valor)||0})">⏳ Marcar recebido</button>
          </div>
        </div>`;
      }).join('')}
    </div>`;
  }

  const html = `
    <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-bottom:1.2rem">
      <div style="background:var(--vermelho-c);border-radius:10px;padding:10px;text-align:center;border:1px solid var(--vermelho)">
        <div style="font-size:10px;color:var(--vermelho);font-weight:700;text-transform:uppercase">Vencido</div>
        <div style="font-size:16px;font-weight:700;color:var(--vermelho)">${fmtBRL(totalVenc)}</div>
      </div>
      <div style="background:var(--amarelo-c);border-radius:10px;padding:10px;text-align:center;border:1px solid var(--amarelo)">
        <div style="font-size:10px;color:#8a6000;font-weight:700;text-transform:uppercase">Este mês</div>
        <div style="font-size:16px;font-weight:700;color:#8a6000">${fmtBRL(totalMes)}</div>
      </div>
      <div style="background:var(--azul-c);border-radius:10px;padding:10px;text-align:center;border:1px solid var(--azul)">
        <div style="font-size:10px;color:var(--azul);font-weight:700;text-transform:uppercase">Próximos</div>
        <div style="font-size:16px;font-weight:700;color:var(--azul)">${fmtBRL(totalFut)}</div>
      </div>
    </div>
    ${renderGrupo(vencidos,'🔴 Vencidos','var(--vermelho)')}
    ${renderGrupo(esteMes,'🟡 Este mês','#8a6000')}
    ${renderGrupo(futuros,'🔵 Próximos meses','var(--azul)')}
  `;

  // Abrir modal
  let modal = document.getElementById('modal-carteira');
  if(!modal){
    modal = document.createElement('div');
    modal.id = 'modal-carteira';
    modal.style.cssText = 'display:none;position:fixed;inset:0;background:rgba(0,0,0,.55);z-index:3000;align-items:center;justify-content:center;padding:1rem';
    modal.innerHTML = `<div style="background:var(--card);border-radius:16px;width:100%;max-width:520px;max-height:88vh;display:flex;flex-direction:column;box-shadow:var(--sm)">
      <div style="display:flex;justify-content:space-between;align-items:center;padding:1.2rem 1.2rem .8rem;flex-shrink:0;border-bottom:1px solid var(--borda)">
        <div>
          <div style="font-size:16px;font-weight:700">💰 Carteira a Receber</div>
          <div id="cart-total" style="font-size:13px;color:var(--ct);margin-top:2px"></div>
        </div>
        <button onclick="document.getElementById('modal-carteira').style.display='none'" style="background:none;border:none;font-size:22px;cursor:pointer;color:var(--ct)">✕</button>
      </div>
      <div id="cart-body" style="overflow-y:auto;padding:1.2rem;flex:1"></div>
    </div>`;
    document.body.appendChild(modal);
    modal.addEventListener('click', e => { if(e.target===modal) modal.style.display='none'; });
  }

  document.getElementById('cart-total').textContent = `Total geral: ${fmtBRL(totalGeral)} · ${todos.length} pagamento${todos.length!==1?'s':''}`;
  document.getElementById('cart-body').innerHTML = html;
  modal.style.display = 'flex';
}

// marcarRecebidoCarteira unificado com regime de caixa
async function marcarRecebidoCarteira(id){ abrirMarcarRecebido(id); }

// ══════════════════════════════════════════════════════
// MÓDULO CAMPANHAS DE RETORNO VIA WHATSAPP
// ══════════════════════════════════════════════════════
let _campPacs = [];      // pacientes filtrados
let _campSel  = new Set(); // IDs selecionados
let _campIdx  = 0;       // índice atual no disparo

// ── Templates de mensagem ──
const CAMP_TEMPLATES = {
  retorno: p => `Olá ${chamada(p)}, bom dia, tudo bem com você? 😊

Já faz um tempo desde o seu último procedimento aqui na clínica da ${CLINICA_CONFIG.nome}.

Gostaríamos de te convidar para marcar seu retorno e manter os melhores resultados! 🌿✨

Vamos agendar um horário para você?

Aguardo seu retorno 💚
*${CLINICA_CONFIG.nome}${CLINICA_CONFIG.registro?' | '+CLINICA_CONFIG.registro:''}${CLINICA_CONFIG.telefone?' | '+CLINICA_CONFIG.telefone:''}*`,
  botox: p => `Olá ${chamada(p)}! 😊

Passou o prazo do seu *Botox / Toxina Botulínica* e é hora de manter os resultados em alta! 💉✨

Aproveite para agendar seu retorno antes que o efeito diminua.

Te esperamos! 💚
*${CLINICA_CONFIG.nome}${CLINICA_CONFIG.registro?' | '+CLINICA_CONFIG.registro:''}${CLINICA_CONFIG.telefone?' | '+CLINICA_CONFIG.telefone:''}*`,
  preenchimento: p => `Olá ${chamada(p)}! 😊

Já passou o prazo do seu *Preenchimento Facial* e é hora de renovar seus resultados! 💧✨

Agende seu retorno e mantenha a beleza em dia!

Te esperamos! 💚
*${CLINICA_CONFIG.nome}${CLINICA_CONFIG.registro?' | '+CLINICA_CONFIG.registro:''}${CLINICA_CONFIG.telefone?' | '+CLINICA_CONFIG.telefone:''}*`,
  aniversario: p => `Olá ${chamada(p)}! 😊

Estamos com saudades e gostaríamos de te ver por aqui! 🌸

Que tal agendar um horário para cuidar ainda mais de você?

Te esperamos com muito carinho! 💚
*${CLINICA_CONFIG.nome}${CLINICA_CONFIG.registro?' | '+CLINICA_CONFIG.registro:''}${CLINICA_CONFIG.telefone?' | '+CLINICA_CONFIG.telefone:''}*`,
  custom: p => '',
};

function abrirCampanha(){
  // Esconder lista de alertas, mostrar campanha
  document.getElementById('l-alertas').style.display='none';
  document.getElementById('sec-campanha').style.display='block';
  document.getElementById('camp-step1').style.display='block';
  document.getElementById('camp-step2').style.display='none';
  document.getElementById('camp-step3').style.display='none';
  // Preencher procedimentos únicos
  const procs = new Set();
  pacs.forEach(p=>(p.tratamentos_adicionais||[]).forEach(t=>{ if(t.nome) procs.add(t.nome); }));
  const sel = document.getElementById('camp-proc');
  sel.innerHTML = '<option value="">Todos os procedimentos</option>' +
    [...procs].sort().map(p=>`<option value="${p}">${p}</option>`).join('');
  renderCampanha();
}

function fecharCampanha(){
  document.getElementById('l-alertas').style.display='block';
  document.getElementById('sec-campanha').style.display='none';
  _campPacs=[];_campSel=new Set();_campIdx=0;
}

function renderCampanha(){
  const proc  = document.getElementById('camp-proc')?.value||'';
  const prazo = document.getElementById('camp-prazo')?.value||'todos';
  const hoje  = new Date(); hoje.setHours(0,0,0,0);

  // Coletar todos os alvos (1 entrada por tratamento por paciente)
  const alvos = [];
  pacs.forEach(p=>{
    if(!p.telefone) return;
    const trats = (p.tratamentos_adicionais||[]).filter(t=>t.dataRetorno);
    trats.forEach(t=>{
      if(proc && t.nome !== proc) return;
      const dtRet = new Date(t.dataRetorno+'T12:00:00');
      const diffDias = Math.round((dtRet - hoje)/(1000*60*60*24));
      if(prazo==='vencido'  && diffDias >= 0) return;
      if(prazo==='15'       && (diffDias < 0 || diffDias > 15)) return;
      if(prazo==='30'       && (diffDias < 0 || diffDias > 30)) return;
      if(prazo==='60'       && (diffDias < 0 || diffDias > 60)) return;
      if(prazo==='90'       && (diffDias < 0 || diffDias > 90)) return;
      alvos.push({ p, t, diffDias });
    });
  });

  // Remover duplicatas de paciente (manter o mais urgente)
  const porPac = {};
  alvos.forEach(a=>{
    if(!porPac[a.p.id] || a.diffDias < porPac[a.p.id].diffDias) porPac[a.p.id] = a;
  });
  _campPacs = Object.values(porPac).sort((a,b)=>a.diffDias-b.diffDias);

  const lista = document.getElementById('camp-lista');
  const count = document.getElementById('camp-count');
  if(!_campPacs.length){
    lista.innerHTML='<div style="padding:16px;text-align:center;color:var(--ct);font-size:13px">Nenhuma paciente encontrada com esses filtros.</div>';
    count.textContent='0 pacientes encontradas';
    return;
  }
  count.textContent=`${_campPacs.length} paciente${_campPacs.length!==1?'s':''} encontrada${_campPacs.length!==1?'s':''}`;

  lista.innerHTML = _campPacs.map((a,i)=>{
    const atrasado = a.diffDias < 0;
    const cor = atrasado ? 'var(--vermelho)' : a.diffDias<=15 ? '#8a6000' : 'var(--ct)';
    const txt = atrasado ? `${Math.abs(a.diffDias)}d atrasada` : a.diffDias===0 ? 'Hoje!' : `em ${a.diffDias}d`;
    const chk = _campSel.has(a.p.id) ? 'checked' : '';
    return `<label style="display:flex;align-items:center;gap:10px;padding:10px 12px;border-bottom:1px solid var(--borda);cursor:pointer">
      <input type="checkbox" ${chk} data-id="${a.p.id}" style="width:17px;height:17px;cursor:pointer;accent-color:var(--verde)" onchange="toggleCampSel('${a.p.id}',this)"/>
      <div style="flex:1">
        <div style="font-size:13px;font-weight:600">${a.p.nome}</div>
        <div style="font-size:11px;color:var(--ct)">${a.t.nome} · ${a.p.telefone}</div>
      </div>
      <span style="font-size:11px;font-weight:600;color:${cor};white-space:nowrap">⏰ ${txt}</span>
    </label>`;
  }).join('');
}

function toggleCampSel(id, cb){
  // Usa o estado real do checkbox — sem duplo-disparo
  if(cb.checked){ _campSel.add(id); }
  else { _campSel.delete(id); }
  atualizarContadorSel();
}

function atualizarContadorSel(){
  const el = document.getElementById('camp-count');
  const total = _campPacs.length;
  const sel = _campSel.size;
  el.textContent = `${total} encontrada${total!==1?'s':''} · ${sel} selecionada${sel!==1?'s':''}`;
}

function selecionarTodosCamp(){
  const todos = _campPacs.every(a=>_campSel.has(a.p.id));
  if(todos){
    _campSel.clear();
    document.getElementById('camp-lista').querySelectorAll('input[type=checkbox]').forEach(cb=>cb.checked=false);
  } else {
    _campPacs.forEach(a=>_campSel.add(a.p.id));
    document.getElementById('camp-lista').querySelectorAll('input[type=checkbox]').forEach(cb=>cb.checked=true);
  }
  atualizarContadorSel();
}

function irParaStep2(){
  if(!_campSel.size){ toast('Selecione ao menos uma paciente','vermelho'); return; }
  document.getElementById('camp-step1').style.display='none';
  document.getElementById('camp-step2').style.display='block';
  // Definir template padrão
  atualizarMsgTemplate();
  atualizarPreview();
}

function voltarStep1(){
  document.getElementById('camp-step2').style.display='none';
  document.getElementById('camp-step1').style.display='block';
}

function atualizarMsgTemplate(){
  const tmpl = document.getElementById('camp-template').value;
  const priPac = _campPacs.find(a=>_campSel.has(a.p.id));
  if(!priPac) return;
  if(tmpl !== 'custom'){
    const fn = CAMP_TEMPLATES[tmpl];
    document.getElementById('camp-msg').value = fn ? fn(priPac.p) : '';
  }
}

function atualizarPreview(){
  const tmpl = document.getElementById('camp-template').value;
  const priPac = _campPacs.find(a=>_campSel.has(a.p.id));
  if(!priPac){ document.getElementById('camp-preview').textContent='—'; return; }
  if(tmpl !== 'custom') atualizarMsgTemplate();
  const msg = document.getElementById('camp-msg').value
    .replace(/{nome}/g, chamada(priPac.p))
    .replace(/{procedimento}/g, priPac.t.nome);
  document.getElementById('camp-preview').textContent = msg;
}

function irParaStep3(){
  const msg = document.getElementById('camp-msg').value.trim();
  if(!msg){ toast('Digite uma mensagem','vermelho'); return; }
  document.getElementById('camp-step2').style.display='none';
  document.getElementById('camp-step3').style.display='block';

  _campIdx = 0;
  const selecionadas = _campPacs.filter(a=>_campSel.has(a.p.id));

  // Resumo
  document.getElementById('camp-resumo').innerHTML =
    `<strong>${selecionadas.length} pacientes</strong> selecionadas para receber mensagem de retorno.<br>
     <span style="font-size:12px;color:var(--ct)">Clique em "📲 Enviar próximo" para abrir o WhatsApp de cada uma em sequência.</span>`;

  // Contador
  document.getElementById('camp-contador-num').textContent='0';
  document.getElementById('camp-contador-txt').textContent=`de ${selecionadas.length} enviadas`;
  document.getElementById('camp-barra').style.width='0%';

  // Lista completa
  document.getElementById('camp-lista-step3').innerHTML = selecionadas.map((a,i)=>
    `<div id="camp-item-${i}" style="display:flex;align-items:center;gap:8px;padding:8px 10px;border-bottom:1px solid var(--borda);font-size:12px;opacity:.5">
      <span id="camp-status-${i}">⬜</span>
      <div style="flex:1"><strong>${a.p.nome}</strong> · ${a.t.nome}</div>
      <span style="color:var(--ct)">${a.p.telefone}</span>
    </div>`).join('');

  mostrarAtualCamp(selecionadas, 0);
}

function voltarStep2(){
  document.getElementById('camp-step3').style.display='none';
  document.getElementById('camp-step2').style.display='block';
  _campIdx=0;
}

function mostrarAtualCamp(selecionadas, idx){
  const el = document.getElementById('camp-atual');
  if(idx >= selecionadas.length){
    el.style.display='none';
    document.getElementById('camp-btn-enviar').disabled=true;
    document.getElementById('camp-btn-enviar').textContent='✅ Campanha concluída!';
    toast('Campanha concluída! ✅','verde');
    return;
  }
  const a = selecionadas[idx];
  const msg = document.getElementById('camp-msg').value
    .replace(/{nome}/g, chamada(a.p))
    .replace(/{procedimento}/g, a.t.nome);
  el.style.display='block';
  document.getElementById('camp-atual-nome').textContent=a.p.nome;
  document.getElementById('camp-atual-tel').textContent=a.t.nome+' · '+a.p.telefone;
  document.getElementById('camp-atual-msg').textContent=msg;
}

function enviarProximoCamp(){
  const selecionadas = _campPacs.filter(a=>_campSel.has(a.p.id));
  if(_campIdx >= selecionadas.length) return;

  const a = selecionadas[_campIdx];
  const msg = document.getElementById('camp-msg').value
    .replace(/{nome}/g, chamada(a.p))
    .replace(/{procedimento}/g, a.t.nome);
  const tel = numeroWhatsApp(a.p.telefone);
  window.open(`https://wa.me/${tel}?text=${encodeURIComponent(msg)}`,'_blank');

  // Marcar como enviado
  const statusEl = document.getElementById(`camp-status-${_campIdx}`);
  if(statusEl) statusEl.textContent='✅';
  const itemEl = document.getElementById(`camp-item-${_campIdx}`);
  if(itemEl){ itemEl.style.opacity='1'; itemEl.style.background='var(--verde-c)'; }

  _campIdx++;
  const pct = Math.round(_campIdx/selecionadas.length*100);
  document.getElementById('camp-contador-num').textContent=_campIdx;
  document.getElementById('camp-barra').style.width=pct+'%';

  mostrarAtualCamp(selecionadas, _campIdx);
}

// ══════════════════════════════════════════════════
// LEMBRETES AUTOMÁTICOS PRÉ-CONSULTA
// ══════════════════════════════════════════════════
let _lembIdx = 0;
let _lembPacs = [];

function renderLembretesAmanha(){
  const el = document.getElementById('sec-lembretes-amanha');
  if(!el) return;
  const amanha = new Date(HOJE); amanha.setDate(amanha.getDate()+1);
  const amanhaStr = amanha.toISOString().split('T')[0];
  const cs = consultas.filter(c=>c.data===amanhaStr&&c.status!=='cancelado'&&c.telefone);
  if(!cs.length){el.innerHTML=''; return;}
  const naoConf = cs.filter(c=>c.status!=='confirmado');

  el.innerHTML=`
    <div class="card" style="border:1.5px solid var(--verde);background:var(--verde-c)">
      <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;margin-bottom:10px">
        <div>
          <div style="font-size:13px;font-weight:700;color:var(--verde-e)">🔔 Lembretes de Amanhã</div>
          <div style="font-size:11px;color:var(--ct)">${cs.length} consulta${cs.length!==1?'s':''} · ${naoConf.length} sem confirmação</div>
        </div>
        ${naoConf.length>0?`<button class="btn" style="background:var(--verde);color:white;border-color:var(--verde);font-size:12px;padding:6px 14px" onclick="abrirDisparoLembretes()">📲 Disparar lembretes (${naoConf.length})</button>`:'<span style="font-size:12px;color:var(--verde-e);font-weight:600">✅ Todas confirmadas</span>'}
      </div>
      <div style="display:flex;flex-direction:column;gap:6px">
        ${cs.map(c=>`
          <div style="display:flex;align-items:center;gap:8px;background:var(--card);border-radius:8px;padding:8px 10px;border:1px solid var(--borda)">
            <span style="font-size:13px;font-weight:700;color:var(--ct);width:40px;flex-shrink:0">${c.hora.slice(0,5)}</span>
            <div style="flex:1;min-width:0">
              <div style="font-size:13px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(c.nome)}</div>
              <div style="font-size:11px;color:var(--ct)">${c.procedimento||''}</div>
            </div>
            <span style="font-size:11px;font-weight:600;padding:2px 8px;border-radius:20px;background:${c.status==='confirmado'?'var(--verde-c)':'var(--amarelo-c)'};color:${c.status==='confirmado'?'var(--verde-e)':'#8a6000'};flex-shrink:0">${c.paciente_resposta==='confirmou'?'💬 Confirmou pelo WhatsApp':c.paciente_resposta==='remarcar'?'🔁 Pediu remarcar':(c.status==='confirmado'?'✅ Confirmada':'⏳ Pendente')}</span>
          </div>`).join('')}
      </div>
    </div>`;
}

// Modal disparo lembretes
let _lembConsultas = [];

function abrirDisparoLembretes(){
  const amanha = new Date(HOJE); amanha.setDate(amanha.getDate()+1);
  const amanhaStr = amanha.toISOString().split('T')[0];
  _lembConsultas = consultas.filter(c=>c.data===amanhaStr&&c.status!=='cancelado'&&c.status!=='confirmado'&&c.telefone);
  if(!_lembConsultas.length){ toast('Todas as consultas já estão confirmadas!','verde'); return; }
  _lembIdx = 0;
  const _elLemb=document.getElementById('m-lembretes');_elLemb.dataset.abertoEm=Date.now();_elLemb.classList.add('open');
  renderLembretesModal();
}

function renderLembretesModal(){
  const total = _lembConsultas.length;
  document.getElementById('lemb-total').textContent = `${total} consulta${total!==1?'s':''} para confirmar`;
  document.getElementById('lemb-contador-num').textContent = _lembIdx;
  document.getElementById('lemb-contador-total').textContent = total;
  document.getElementById('lemb-barra').style.width = total>0?Math.round(_lembIdx/total*100)+'%':'0%';

  if(_lembIdx >= total){
    document.getElementById('lemb-atual').style.display='none';
    document.getElementById('lemb-btn').disabled=true;
    document.getElementById('lemb-btn').textContent='✅ Todos os lembretes enviados!';
    toast('Lembretes enviados! ✅','verde');
    return;
  }
  const c = _lembConsultas[_lembIdx];
  document.getElementById('lemb-atual').style.display='block';
  document.getElementById('lemb-atual-nome').textContent = c.nome;
  document.getElementById('lemb-atual-tel').textContent  = c.hora.slice(0,5)+' · '+(c.procedimento||'Consulta');
  document.getElementById('lemb-atual-msg').textContent  = msgLembrete(c);
}

function msgLembrete(c){
  const amanha = new Date(HOJE); amanha.setDate(amanha.getDate()+1);
  const DIAS_EX=['Domingo','Segunda-feira','Terça-feira','Quarta-feira','Quinta-feira','Sexta-feira','Sábado'];
  const diaStr  = DIAS_EX[amanha.getDay()];
  const [y,m,d] = c.data.split('-');
  return `Olá ${c.nome.split(' ')[0]}! 😊

Passando para confirmar sua consulta com a ${CLINICA_CONFIG.nome}:

📅 ${diaStr}, ${d}/${m}/${y} às ${c.hora.slice(0,5)}${c.procedimento?' — '+c.procedimento:''}
📍 ${CLINICA_CONFIG.endereco||''}

📆 Salvar na sua agenda:
${linkAgendaAdd(c)}

Por favor, confirme sua presença respondendo esta mensagem! 🙏

${CLINICA_CONFIG.nome}${CLINICA_CONFIG.registro?' — '+CLINICA_CONFIG.registro:''}${CLINICA_CONFIG.telefone?' | '+CLINICA_CONFIG.telefone:''}`;
}

function enviarProximoLembrete(){
  if(_lembIdx >= _lembConsultas.length) return;
  const c = _lembConsultas[_lembIdx];
  const tel = numeroWhatsApp(c.telefone);
  window.open(`https://wa.me/${tel}?text=${encodeURIComponent(msgLembrete(c))}`,'_blank');
  _lembIdx++;
  renderLembretesModal();
}

// ── Confirmação e status de consultas ──
async function confirmarConsulta(id){
  const cons=consultas.find(x=>x.id===id);
  const novo=cons?.status==='confirmado'?'pendente':'confirmado';
  const{error}=await db.from('agenda').update({status:novo}).eq('id',id);
  if(error){toast('Erro ao atualizar','vermelho');return;}
  toast(novo==='confirmado'?'✅ Consulta confirmada!':'↩ Confirmação desfeita','verde');
  await carregarAgenda();
}

async function marcarStatus(id, status){
  const res=await db.from('agenda').update({status}).eq('id',id).select();
  if(res.error){toast('Erro ao atualizar','vermelho');return;}
  if(!res.data||res.data.length===0){
    const a=JSON.parse(localStorage.getItem('clinica_auth')||'{}');
    console.warn('[agenda.marcarStatus] 0 linhas afetadas. temJWT=',!!a.access_token,'expires=',a.expires,'agora=',Date.now());
    toast(a.access_token?'Sem permissão para atualizar.':'Sessão expirada — faça login novamente.','vermelho');
    return;
  }
  const consultaAtualizada=res.data[0];
  const msgs={realizado:'✅ Marcado como realizado!',faltou:'❌ Marcado como faltou',pendente:'↩ Status revertido'};
  toast(msgs[status]||'Atualizado','verde');
  // Atualiza localmente na memória ANTES de rebuscar, garante que a tela
  // mostre o estado novo mesmo que o fetch de recarga venha com dado cacheado
  const idx=consultas.findIndex(c=>c.id===id);
  if(idx>=0) consultas[idx].status=status;
  renderHoje();
  const cLog=consultas.find(c=>c.id===id);
  await logAuditoria('Status de consulta alterado',`${cLog?.nome||id} → ${status} · ${cLog?.data||''} ${(cLog?.hora||'').slice(0,5)}`,cLog?.paciente_id||null);
  // Baixa de estoque NÃO acontece mais por aqui — passou a ser feita pelo
  // Orçamento (botão "Confirmar e registrar"), que é o fluxo que a clínica
  // realmente usa para fechar atendimentos com valor e ficha técnica.
  await carregarAgenda(); // SW corrigido — já não retorna cache do Supabase
}

async function baixarEstoquePorProcedimento(consulta){
  if(!consulta.procedimento) return;
  // RPC (SECURITY DEFINER): faz a busca na Ficha Técnica e a baixa de estoque
  // inteira no banco — permite que qualquer funcionário conclua um atendimento
  // mesmo sem a permissão 'estoque'/'ficha_tecnica', e evita condição de corrida
  // entre ler a quantidade atual e gravar a nova.
  const{data:res,error:eBaixa}=await db.rpc('baixar_estoque_por_procedimento',{
    p_agenda_id:consulta.id,
    p_procedimento:consulta.procedimento,
    p_paciente_nome:consulta.nome||null,
    p_data_str:consulta.data||null
  });
  if(eBaixa){ console.error('[baixarEstoquePorProcedimento]',eBaixa); toast('Erro ao baixar estoque: '+eBaixa.message,'vermelho'); return; }
  if(!res?.ok){
    if(res?.motivo==='sem_ficha_tecnica') toast(`⚠️ Sem Ficha Técnica para "${consulta.procedimento}" — estoque não foi baixado`,'amarelo');
    else if(res?.motivo==='ficha_vazia') toast(`Ficha Técnica de "${consulta.procedimento}" está vazia — nada para baixar`,'amarelo');
    return;
  }
  toast(`📦 Estoque baixado automaticamente (${res.itens} item${res.itens!==1?'s':''})${res.negativo?' — atenção: algum produto ficou negativo':''}`, res.negativo?'amarelo':'verde');
}

async function reverterBaixaEstoque(consulta){
  // RPC (SECURITY DEFINER): estorna as movimentações de saída ligadas a esta
  // consulta e limpa a flag baixa_estoque_feita, tudo no banco.
  const{error:eRev}=await db.rpc('reverter_baixa_estoque',{p_agenda_id:consulta.id});
  if(eRev){ console.error('[reverterBaixaEstoque]',eRev); toast('Erro ao reverter estoque: '+eRev.message,'vermelho'); return; }
  toast('↩ Baixa de estoque revertida','amarelo');
}

async function fecharDia(){
  const pend=consultas.filter(c=>c.data===HOJE_STR&&c.status!=='cancelado'&&c.status!=='realizado'&&c.status!=='faltou');
  if(!pend.length){toast('Nenhuma consulta pendente — dia já encerrado!','verde');return;}
  if(!confirm(`Marcar ${pend.length} consulta${pend.length!==1?'s':''} pendente${pend.length!==1?'s':''} como "faltou"?`)) return;
  for(const c of pend){
    const{error:eFaltou}=await db.from('agenda').update({status:'faltou'}).eq('id',c.id);
    if(eFaltou) console.warn('[faltou]',eFaltou);
  }
  toast(`${pend.length} consulta${pend.length!==1?'s':''} marcada${pend.length!==1?'s':''} como faltou`,'verde');
  await carregarAgenda();
}

// ══════════════════════════════════════════════════
// AGENDAMENTO ONLINE — CONFIGURAÇÃO E APROVAÇÃO
// ══════════════════════════════════════════════════

// ── Carregar pedidos aguardando aprovação ──
async function renderPedidosOnline(){
  const elHoje = document.getElementById('sec-pedidos-online');
  const elAg   = document.getElementById('ag-pedidos-online');
  const{data}=await db.from('agenda').select('*').eq('status','aguardando').order('data').order('hora');
  const pend = data||[];
  // Atualizar badge da aba Agenda
  const badge=document.getElementById('badge-online');
  if(badge){if(pend.length>0){badge.textContent=pend.length;badge.style.display='inline';}else badge.style.display='none';}

  // Painel Hoje
  if(elHoje){
    if(!pend.length){elHoje.style.display='none';return;}
    elHoje.style.display='block';
    elHoje.innerHTML=`
      <div style="background:#f5f3ff;border:1.5px solid #7c3aed;border-radius:12px;padding:12px 14px">
        <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:10px;flex-wrap:wrap;gap:6px">
          <div style="font-size:13px;font-weight:700;color:#5b21b6">📱 ${pend.length} pedido${pend.length!==1?'s':''} de agendamento online</div>
        </div>
        ${pend.map(c=>`
          <div style="background:white;border-radius:8px;padding:10px;margin-bottom:6px;border:1px solid #e9d5ff;display:flex;align-items:center;gap:10px;flex-wrap:wrap">
            <div style="flex:1;min-width:150px">
              <div style="font-size:13px;font-weight:600">${escapeHtml(c.nome)}</div>
              <div style="font-size:11px;color:var(--ct)">${c.data.split('-').reverse().join('/')} às ${c.hora.slice(0,5)}${c.procedimento?' · '+c.procedimento:''}</div>
              ${c.telefone?`<div style="font-size:11px;color:var(--ct)">${escapeHtml(c.telefone)}</div>`:''}
            </div>
            <div style="display:flex;gap:6px;flex-shrink:0">
              <button class="btn" aria-label="Confirmar" style="padding:5px 12px;font-size:12px;background:var(--verde);color:white;border-color:var(--verde)" onclick="aprovarPedido('${c.id}')">✅ Aprovar</button>
              <button class="btn" aria-label="Recusar" style="padding:5px 12px;font-size:12px;background:var(--vermelho-c);color:var(--vermelho);border-color:var(--vermelho)" onclick="rejeitarPedido('${c.id}','${c.telefone||''}','${escapeHtml(c.nome)}')">❌ Recusar</button>
            </div>
          </div>`).join('')}
      </div>`;
  }
  // Painel Agenda
  if(elAg){
    elAg.innerHTML = pend.length ? elHoje?.innerHTML||'' : '';
  }
}



// ── Perguntas da anamnese (espelho do anamnese-link.html) ──
const AN_PERGUNTAS=[
  {id:'trat-estetico',label:'Já fez algum tipo de tratamento estético?'},
  {id:'medicamento',label:'Faz uso de algum medicamento?'},
  {id:'alergia',label:'Tem alguma alergia (medicamentos, anestesia, etc)?'},
  {id:'acidos',label:'Usa ou já usou ácidos na pele?'},
  {id:'cuidado-diario',label:'Faz algum tipo de cuidado diário estético facial ou corporal?'},
  {id:'trat-medico',label:'Está sob algum tipo de tratamento médico?'},
  {id:'cirurgia',label:'Já fez alguma cirurgia ou procedimento estético/odontológico?'},
  {id:'patologia-derm',label:'Alguma patologia dermatológica?'},
  {id:'alteracao-vasc',label:'Tem alguma alteração vascular? (petéquias, cianose, eritema, etc)'},
];
const AN_CHECKS=[
  'É lactante?','Possui alergia a ovo?','Possui alergia a picada de abelha?',
  'Já teve ou tem herpes?','É ou já foi fumante?','Possui muita exposição ao sol?',
  'É gestante?','Pratica algum exercício físico?','Tem uma alimentação balanceada?',
  'Método anticoncepcional?','Ciclo menstrual regular?','Reposição Hormonal?',
  'Tem alguma prótese?','Hereditariedade de acne?','Tem hematomas com facilidade?',
  'Tem varizes e/ou varicose?','Possui manchas na pele?','Tem alguma formação sólida na pele?',
  'Tem alguma doença infectocontagiosa?','Tem alguma doença nos órgãos essenciais?',
  'Já sofreu algum desmaio ou convulsão?','Já sofreu algum trauma na face?',
  'Tem alguma doença cardiovascular?','Tem ou já teve algum distúrbio respiratório?',
  'Faz uso de bebida alcoólica com frequência?','Perdeu ou ganhou peso ultimamente?',
  'Tem diabetes?','Faz uso de roacutan?','Possui predisposição para queloides?',
];

// ── Visualizar anamnese preenchida ──
let _anamLinkId=null;
async function verAnamnese(linkId, nomePac){
  _anamLinkId=linkId;
  const modal=document.getElementById('m-ver-anamnese');
  document.getElementById('m-ver-anamnese-nome').textContent=nomePac||'Paciente';
  document.getElementById('m-ver-anamnese-body').innerHTML='<div style="text-align:center;padding:2rem;color:var(--ct)">Carregando...</div>';
  modal.dataset.abertoEm=Date.now();
  modal.classList.add('open');
  const{data,error}=await db.from('anamnese_links').select('dados,preenchido_em,paciente_id').eq('id',linkId).single();
  if(error||!data){document.getElementById('m-ver-anamnese-body').innerHTML='<div style="color:var(--vermelho);padding:1rem">Erro ao carregar anamnese.</div>';return;}
  const d=data.dados||{};
  const dt=data.preenchido_em?new Date(data.preenchido_em).toLocaleString('pt-BR',{day:'2-digit',month:'2-digit',year:'numeric',hour:'2-digit',minute:'2-digit'}):'';
  let html=`<div style="font-size:11px;color:var(--ct);margin-bottom:1rem">Preenchida em ${dt}</div>`;
  // Dados pessoais
  if(d.nasc||d.sexo||d.cpf||d.rg||d.endereco){
    html+='<div style="font-weight:700;font-size:13px;margin-bottom:6px;color:var(--verde-e)">📋 Dados Pessoais</div>';
    html+='<div style="background:var(--bg);border-radius:8px;padding:10px;margin-bottom:12px;font-size:12px;line-height:1.8">';
    if(d.nasc) html+=`<div><strong>Nasc.:</strong> ${d.nasc.split('-').reverse().join('/')}</div>`;
    if(d.sexo) html+=`<div><strong>Sexo:</strong> ${d.sexo}</div>`;
    if(d.cpf) html+=`<div><strong>CPF:</strong> ${d.cpf}</div>`;
    if(d.rg) html+=`<div><strong>RG:</strong> ${d.rg}</div>`;
    if(d.endereco) html+=`<div><strong>Endereço:</strong> ${escapeHtml(d.endereco)}</div>`;
    html+='</div>';
  }
  // Perguntas
  html+='<div style="font-weight:700;font-size:13px;margin-bottom:6px;color:var(--verde-e)">❓ Saúde & Histórico</div>';
  html+='<div style="margin-bottom:12px">';
  (AN_PERGUNTAS||[]).forEach(q=>{
    const r=(d.respostas||{})[q.id]||{v:'nao',qual:''};
    const sim=r.v==='sim';
    html+=`<div style="display:flex;align-items:flex-start;gap:8px;padding:6px 0;border-bottom:1px solid var(--borda);font-size:12px">
      <span style="min-width:36px;font-weight:700;color:${sim?'var(--verde-e)':'var(--ct)'}">${sim?'✅ Sim':'❌ Não'}</span>
      <div><div>${escapeHtml(q.label)}</div>${sim&&r.qual?`<div style="color:var(--ct);font-size:11px;margin-top:2px">→ ${escapeHtml(r.qual)}</div>`:''}</div>
    </div>`;
  });
  html+='</div>';
  // Checks marcados
  const checksSim=(AN_CHECKS||[]).filter((_,i)=>(d.checks||{})[i]);
  if(checksSim.length){
    html+='<div style="font-weight:700;font-size:13px;margin-bottom:6px;color:var(--verde-e)">✅ Condições marcadas</div>';
    html+='<div style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:12px">';
    checksSim.forEach(lbl=>{html+=`<span style="background:var(--amarelo-c);color:#7a5800;border-radius:20px;padding:3px 10px;font-size:11px;font-weight:600">${escapeHtml(lbl)}</span>`;});
    html+='</div>';
  }
  // Observações
  if(d.obs){
    html+='<div style="font-weight:700;font-size:13px;margin-bottom:6px;color:var(--verde-e)">📝 Observações</div>';
    html+=`<div style="background:var(--bg);border-radius:8px;padding:10px;font-size:12px;white-space:pre-wrap">${escapeHtml(d.obs)}</div>`;
  }
  document.getElementById('m-ver-anamnese-body').innerHTML=html;
}

async function marcarAnamnesesRevisada(){
  if(!_anamLinkId) return;
  await db.from('anamnese_links').update({status:'revisado'}).eq('id',_anamLinkId);
  document.getElementById('m-ver-anamnese').classList.remove('open');
  _anamLinkId=null;
  renderAnamnesesOnline();
  toast('✅ Anamnese marcada como revisada','verde');
}

// ── Alertas de anamnese preenchida ──
async function renderAtendPendentes(){
  const el=document.getElementById('sec-atend-pendentes');
  if(!el) return;
  // Sem "pacientes(...)" embutido: plano_itens não tem chave estrangeira para pacientes, então a consulta
  // inteira dava erro 400 e o card nunca aparecia. O nome vem da lista de pacientes já carregada.
  const{data,error}=await db.from('plano_itens')
    .select('id,procedimento,valor,data_realizacao,paciente_id')
    .eq('status','pendente')
    .order('data_realizacao',{ascending:false});
  if(error){ console.warn('[atend-pendentes]',error); el.style.display='none'; return; }
  const pend=(data||[]).map(i=>({...i,pacientes:(pacs||[]).find(p=>p.id===i.paciente_id)||null}));
  if(!pend.length){el.style.display='none';return;}
  const porPaciente={};
  pend.forEach(item=>{
    const pid=item.paciente_id;
    if(!porPaciente[pid]) porPaciente[pid]={paciente:item.pacientes,itens:[]};
    porPaciente[pid].itens.push(item);
  });
  const grupos=Object.entries(porPaciente);
  el.style.display='block';
  el.innerHTML=`
    <div style="background:#fffbea;border:1.5px solid var(--amarelo);border-radius:12px;padding:12px 14px">
      <div style="font-size:13px;font-weight:700;color:#7a5800;margin-bottom:10px">⏳ ${grupos.length} atendimento${grupos.length!==1?'s':''} aguardando confirmação de pagamento</div>
      ${grupos.map(([pid,g])=>{
        const nomes=g.itens.map(i=>i.procedimento).join(', ');
        const total=g.itens.reduce((s,i)=>s+(parseFloat(i.valor)||0),0);
        const dataStr=g.itens[0].data_realizacao?fDt(g.itens[0].data_realizacao):'';
        return `<div style="background:white;border-radius:8px;padding:10px;margin-bottom:6px;border:1px solid #fde68a;display:flex;align-items:center;gap:10px;flex-wrap:wrap">
          <div style="flex:1;min-width:150px">
            <div style="font-size:13px;font-weight:600">${escapeHtml(g.paciente?.nome||'Paciente')}</div>
            <div style="font-size:11px;color:var(--ct)">${escapeHtml(nomes)} · ${dataStr}${total?' · R$ '+total.toLocaleString('pt-BR',{minimumFractionDigits:2}):''}</div>
          </div>
          <div style="display:flex;gap:6px;flex-shrink:0">
            <a href="documentos.html?pac=${pid}&doc=orcamento" class="btn" style="padding:5px 12px;font-size:12px;background:var(--amarelo);color:white;border-color:var(--amarelo)">💰 Confirmar</a>
          </div>
        </div>`;
      }).join('')}
    </div>`;
}

async function renderAnamnesesOnline(){
  const el=document.getElementById('sec-anamneses-online');
  if(!el) return;
  const{data}=await db.from('anamnese_links')
    .select('id,paciente_id,preenchido_em,pacientes(nome,telefone)')
    .eq('status','preenchido')
    .order('preenchido_em',{ascending:false});
  const pend=data||[];
  if(!pend.length){el.style.display='none';return;}
  el.style.display='block';
  el.innerHTML=`
    <div style="background:#f0fdf4;border:1.5px solid var(--verde);border-radius:12px;padding:12px 14px">
      <div style="font-size:13px;font-weight:700;color:var(--verde-e);margin-bottom:10px">📋 ${pend.length} anamnese${pend.length!==1?'s':''} preenchida${pend.length!==1?'s':''} — aguardando revisão</div>
      ${pend.map(l=>{
        const pac=l.pacientes||{};
        const dt=l.preenchido_em?new Date(l.preenchido_em).toLocaleString('pt-BR',{day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'}):'';
        return `<div style="background:white;border-radius:8px;padding:10px;margin-bottom:6px;border:1px solid #bbf7d0;display:flex;align-items:center;gap:10px;flex-wrap:wrap">
          <div style="flex:1;min-width:150px">
            <div style="font-size:13px;font-weight:600">${escapeHtml(pac.nome||'Paciente')}</div>
            <div style="font-size:11px;color:var(--ct)">Preenchida em ${dt}${pac.telefone?' · '+escapeHtml(pac.telefone):''}</div>
          </div>
          <div style="display:flex;gap:6px;flex-shrink:0">
            <button class="btn" onclick="verAnamnese('${l.id}','${escapeHtml(pac.nome||'Paciente')}')" style="padding:5px 12px;font-size:12px;background:var(--verde);color:white;border-color:var(--verde)">📋 Ver anamnese</button>
            ${l.paciente_id?`<a href="paciente.html?id=${l.paciente_id}" class="btn" style="padding:5px 12px;font-size:12px;background:var(--verde-c);color:var(--verde-e);border-color:var(--verde)">👤 Abrir ficha</a>`:''}
          </div>
        </div>`;
      }).join('')}
    </div>`;
}

async function dispensarAnamnese(id){
  await db.from('anamnese_links').update({status:'revisado'}).eq('id',id);
  renderAnamnesesOnline();
}

async function aprovarPedido(id){
  // Ao aprovar, liga o pedido a uma paciente: a que corresponder com certeza
  // (telefone/nome únicos) ou, se for gente nova, cria o cadastro pendente.
  const upd={status:'agendado'};
  try{
    const{data:ped}=await db.from('agenda').select('nome,telefone,procedimento,paciente_id').eq('id',id).single();
    if(ped && !ped.paciente_id){
      const r=resolverPacienteDaConsulta(ped.nome,ped.telefone);
      if(r.id) upd.paciente_id=r.id;
      else if(!r.ambiguo && ped.telefone){
        const{data:nova}=await db.from('pacientes').insert({nome:ped.nome,telefone:ped.telefone,tratamento:ped.procedimento||null,cadastro_pendente:true}).select('id').single();
        if(nova?.id){ upd.paciente_id=nova.id; await carregar(); }
      }
    }
  }catch(e){ console.warn('[aprovarPedido] não consegui ligar à paciente',e); }
  const{error:eAprova}=await db.from('agenda').update(upd).eq('id',id);
  if(eAprova){toast('Erro ao aprovar pedido','vermelho');return;}
  toast('✅ Pedido aprovado! Paciente pode ser notificada.','verde');
  await carregarAgenda();
  renderPedidosOnline();
}

async function rejeitarPedido(id, tel, nome){
  if(!confirm(`Recusar o pedido de ${nome}?`)) return;
  const{error:eRejeita}=await db.from('agenda').update({status:'cancelado'}).eq('id',id);
  if(eRejeita){toast('Erro ao rejeitar pedido','vermelho');return;}
  if(tel){
    const telF=numeroWhatsApp(tel);
    const msg=`Olá ${nome.split(' ')[0]}! 😊\n\nInfelizmente o horário solicitado não está mais disponível.\n\nPor favor, acesse o link de agendamento para escolher outro horário, ou entre em contato diretamente.\n\n${CLINICA_CONFIG.nome}${CLINICA_CONFIG.telefone?' — '+CLINICA_CONFIG.telefone:''}`;
    if(confirm('Abrir WhatsApp para notificar a paciente?'))
      window.open(`https://wa.me/${telF}?text=${encodeURIComponent(msg)}`,'_blank');
  }
  toast('❌ Pedido recusado','vermelho');
  await carregarAgenda();
  renderPedidosOnline();
}

// ── Modal de configuração do agendamento online ──
function abrirConfAgOnline(){
  // Trava de segurança: garante que o modal Nova Consulta não fica preso por trás
  const mAg=document.getElementById('m-ag');
  if(mAg) mAg.classList.remove('open');
  const m=document.getElementById('m-ag-online');
  if(!m){console.error('[confAgOnline] não encontrado');return;}
  m.dataset.abertoEm=Date.now();m.classList.add('open');
  const conf=JSON.parse(localStorage.getItem('conf_ag_online')||'{}');
  if(document.getElementById('cao-ativo')) document.getElementById('cao-ativo').checked = conf.ativo !== false;
  if(document.getElementById('cao-hora-ini')) document.getElementById('cao-hora-ini').value = conf.hora_ini||'09:00';
  if(document.getElementById('cao-hora-fim')) document.getElementById('cao-hora-fim').value = conf.hora_fim||'18:00';
  if(document.getElementById('cao-duracao')) document.getElementById('cao-duracao').value  = conf.duracao||60;
  if(document.getElementById('cao-max-dias')) document.getElementById('cao-max-dias').value = conf.max_dias||30;
  const dias = conf.dias||[1,2,3,4,5,6];
  document.querySelectorAll('[name="cao-dia"]').forEach(cb=>{
    cb.checked = dias.includes(parseInt(cb.value));
  });
  const link = window.location.href.replace('index.html','').replace(/\?.*$/,'')+'agenda-online.html';
  if(document.getElementById('cao-link')) document.getElementById('cao-link').value = link;
}

function salvarConfAgOnline(){
  const dias=[];
  document.querySelectorAll('[name="cao-dia"]:checked').forEach(cb=>dias.push(parseInt(cb.value)));
  const conf={
    ativo:    document.getElementById('cao-ativo').checked,
    hora_ini: document.getElementById('cao-hora-ini').value,
    hora_fim: document.getElementById('cao-hora-fim').value,
    duracao:  parseInt(document.getElementById('cao-duracao').value),
    max_dias: parseInt(document.getElementById('cao-max-dias').value),
    dias,
  };
  localStorage.setItem('conf_ag_online', JSON.stringify(conf));
  document.getElementById('m-ag-online').classList.remove('open');
  document.getElementById('m-ag-online').style.display='';
  toast('Configurações salvas ✅','verde');
}

function copiarLinkAgOnline(){
  const v=document.getElementById('cao-link').value;
  navigator.clipboard.writeText(v).then(()=>toast('Link copiado! ✅','verde')).catch(()=>{
    const t=document.createElement('textarea');t.value=v;document.body.appendChild(t);t.select();document.execCommand('copy');document.body.removeChild(t);toast('Link copiado! ✅','verde');
  });
}

function compartilharWppAgOnline(){
  const link=document.getElementById('cao-link').value;
  const msg=`Olá! 😊 Para agendar sua consulta com a ${CLINICA_CONFIG.nome}, acesse o link abaixo e escolha o melhor horário:\n${link}\n\n${CLINICA_CONFIG.nome}${CLINICA_CONFIG.registro?' — '+CLINICA_CONFIG.registro:''}${CLINICA_CONFIG.telefone?' | '+CLINICA_CONFIG.telefone:''}`;
  window.open(`https://wa.me/?text=${encodeURIComponent(msg)}`,'_blank');
}

// Chamar no carregar inicial
setTimeout(renderAnamnesesOnline, 2000);
setInterval(renderAnamnesesOnline, 2 * 60 * 1000);
setTimeout(renderAtendPendentes, 2200);
setInterval(renderAtendPendentes, 2 * 60 * 1000);
setTimeout(renderPedidosOnline, 1500);
// Atualiza pedidos online a cada 2 minutos (detecta novos sem precisar recarregar)
setInterval(renderPedidosOnline, 2 * 60 * 1000);

// ══════════════════════════════════════════
// ITEM 5 — RELATÓRIO ANUAL
// ══════════════════════════════════════════
let _relAnualAtivo = false;

function toggleRelAnual(btn){
  _relAnualAtivo = !_relAnualAtivo;
  const el = document.getElementById('rel-anual');
  el.style.display = _relAnualAtivo ? 'block' : 'none';
  btn.style.background = _relAnualAtivo ? 'var(--verde)' : '';
  btn.style.color = _relAnualAtivo ? 'white' : '';
  btn.style.borderColor = _relAnualAtivo ? 'var(--verde)' : '';
  if(_relAnualAtivo) renderRelAnual();
}

async function renderRelAnual(){
  const el = document.getElementById('rel-anual');
  el.innerHTML = '<div style="text-align:center;padding:1rem;color:var(--ct);font-size:13px">Carregando...</div>';
  const ano = new Date().getFullYear();
  const {data:fin} = await db.from('financeiro').select('data,valor,tipo,status').gte('data',`${ano}-01-01`).lte('data',`${ano}-12-31`);
  const finAnual = fin||[];
  const MESES_AB=['Jan','Fev','Mar','Abr','Mai','Jun','Jul','Ago','Set','Out','Nov','Dez'];
  // Receita por mês
  const recMes=Array(12).fill(0);
  finAnual.filter(l=>l.tipo==='receita'&&l.status==='recebido').forEach(l=>{
    const m=parseInt(l.data.split('-')[1])-1;
    recMes[m]+=(l.valor||0);
  });
  // Novos pacientes por mês
  const novMes=Array(12).fill(0);
  pacs.forEach(p=>{
    const dt=p.data_atendimento||p.criado_em?.split('T')[0];
    if(dt&&dt.startsWith(ano+'')){const m=parseInt(dt.split('-')[1])-1;novMes[m]++;}
  });
  const maxRec=Math.max(...recMes,1);
  const hoje=new Date();
  el.innerHTML=`
    <div style="background:var(--card);border-radius:14px;padding:1.25rem;border:1.5px solid var(--borda);box-shadow:0 2px 8px rgba(0,0,0,.05)">
      <div style="font-size:16px;font-weight:700;margin-bottom:4px">📊 Visão Anual — ${ano}</div>
      <div style="font-size:12px;color:var(--ct);margin-bottom:1.25rem">Receita recebida + novos pacientes por mês</div>
      <!-- Receita por mês -->
      <div style="font-size:11px;font-weight:700;color:var(--ct);text-transform:uppercase;margin-bottom:8px">💰 Receita mensal</div>
      <div style="display:flex;flex-direction:column;gap:6px;margin-bottom:1.25rem">
        ${recMes.map((v,i)=>{
          const futuro=i>hoje.getMonth()&&ano===hoje.getFullYear();
          const pct=Math.round(v/maxRec*100);
          return `<div style="display:flex;align-items:center;gap:8px">
            <span style="font-size:11px;font-weight:600;color:var(--ct);width:28px;flex-shrink:0">${MESES_AB[i]}</span>
            <div style="flex:1;background:var(--borda);border-radius:99px;height:14px;position:relative">
              <div style="background:${futuro?'var(--borda)':'var(--verde)'};height:14px;border-radius:99px;width:${pct}%;transition:.3s"></div>
            </div>
            <span style="font-size:11px;font-weight:600;color:${v>0?'var(--verde-e)':'var(--ct)'};width:80px;flex-shrink:0;text-align:right">${v>0?fmtBRL(v):'—'}</span>
          </div>`;
        }).join('')}
      </div>
      <!-- Novos pacientes por mês -->
      <div style="font-size:11px;font-weight:700;color:var(--ct);text-transform:uppercase;margin-bottom:8px">👥 Novos pacientes por mês</div>
      <div style="display:flex;gap:6px;flex-wrap:wrap">
        ${novMes.map((v,i)=>`
          <div style="text-align:center;flex:1;min-width:40px">
            <div style="font-size:13px;font-weight:700;color:${v>0?'var(--verde-e)':'var(--ct)'}">${v||'—'}</div>
            <div style="font-size:10px;color:var(--ct)">${MESES_AB[i]}</div>
          </div>`).join('')}
      </div>
      <!-- Totais do ano -->
      <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-top:1.25rem;padding-top:1rem;border-top:1px solid var(--borda)">
        <div style="text-align:center">
          <div style="font-size:18px;font-weight:700;color:var(--verde-e)">${fmtBRL(recMes.reduce((s,v)=>s+v,0))}</div>
          <div style="font-size:11px;color:var(--ct)">Total recebido</div>
        </div>
        <div style="text-align:center">
          <div style="font-size:18px;font-weight:700;color:var(--txt)">${novMes.reduce((s,v)=>s+v,0)}</div>
          <div style="font-size:11px;color:var(--ct)">Novos pacientes</div>
        </div>
        <div style="text-align:center">
          <div style="font-size:18px;font-weight:700;color:var(--txt)">${recMes.filter(v=>v>0).length}</div>
          <div style="font-size:11px;color:var(--ct)">Meses com receita</div>
        </div>
      </div>
    </div>`;
}

// ══════════════════════════════════════════
// ITEM 6 — EXPORTAR PACIENTES CSV
// ══════════════════════════════════════════

// ══════════════════════════════════════════
// ANIVERSARIANTES DO MÊS
// ══════════════════════════════════════════
const MESES_NOMES=['Janeiro','Fevereiro','Março','Abril','Maio','Junho','Julho','Agosto','Setembro','Outubro','Novembro','Dezembro'];

function initSelectAnivMes(){
  const sel=document.getElementById('rel-aniv-mes');
  if(!sel||sel.options.length>0) return;
  const mesAtual=new Date().getMonth();
  MESES_NOMES.forEach((m,i)=>{
    const opt=document.createElement('option');
    opt.value=i+1;opt.textContent=m;
    if(i===mesAtual) opt.selected=true;
    sel.appendChild(opt);
  });
}

function renderAniversariantesMes(){
  const el=document.getElementById('rel-aniversariantes');
  if(!el) return;
  const sel=document.getElementById('rel-aniv-mes');
  const mes=parseInt(sel?.value||new Date().getMonth()+1);
  const mesStr=String(mes).padStart(2,'0');

  const anivs=pacs.filter(p=>{
    if(!p.data_nascimento) return false;
    const [,m]=p.data_nascimento.split('-');
    return m===mesStr;
  }).sort((a,b)=>{
    const da=parseInt(a.data_nascimento.split('-')[2]);
    const db=parseInt(b.data_nascimento.split('-')[2]);
    return da-db;
  });

  if(!anivs.length){
    el.innerHTML=`<div style="color:var(--ct);font-size:13px;padding:.5rem 0">Nenhum aniversariante em ${MESES_NOMES[mes-1]}.</div>`;
    return;
  }

  const hoje=new Date();
  const diaHoje=hoje.getDate();
  const mesHoje=hoje.getMonth()+1;

  el.innerHTML=`<div style="margin-bottom:8px;font-size:12px;color:var(--ct)">${anivs.length} aniversariante${anivs.length>1?'s':''} em ${MESES_NOMES[mes-1]}</div>`+
    anivs.map(p=>{
      const [ano,,dia]=p.data_nascimento.split('-');
      const diaNum=parseInt(dia);
      const isHoje=diaNum===diaHoje&&mes===mesHoje;
      const passou=mes===mesHoje&&diaNum<diaHoje;
      const idade=hoje.getFullYear()-parseInt(ano);
      const tel=(p.telefone||'').replace(/\D/g,'');
      const msg=encodeURIComponent(`Olá ${(p.apelido||p.nome).split(' ')[0]}! 🎉🎂 Hoje é um dia especial — o seu aniversário!

A equipe da ${CLINICA_CONFIG.nome} deseja a você um dia incrível, repleto de alegria, saúde e muito amor! 🌸✨

Muitos parabéns! 🥳💚`);
      return`<div style="display:flex;align-items:center;justify-content:space-between;padding:9px 0;border-bottom:1px solid var(--borda);gap:10px;flex-wrap:wrap">
        <div style="display:flex;align-items:center;gap:10px">
          <div style="width:36px;height:36px;border-radius:50%;background:${isHoje?'var(--rosa)':passou?'var(--bg)':'var(--rosa-c)'};color:${isHoje?'#fff':passou?'var(--ct)':'var(--rosa)'};display:flex;align-items:center;justify-content:center;font-weight:700;font-size:13px;flex-shrink:0">${dia}</div>
          <div>
            <div style="font-weight:600;font-size:13px;color:${passou?'var(--ct)':'var(--txt)'}">${escapeHtml(p.nome)}${isHoje?' 🎂':''}</div>
            <div style="font-size:11px;color:var(--ct)">${idade} anos · ${escapeHtml(p.telefone||'—')}</div>
          </div>
        </div>
        <div style="display:flex;gap:6px;align-items:center">
          ${isHoje?`<span style="font-size:11px;font-weight:700;padding:2px 8px;border-radius:20px;background:var(--rosa-c);color:var(--rosa)">Hoje!</span>`:''}
          ${tel?`<a href="https://wa.me/${numeroWhatsApp(tel)}?text=${msg}" target="_blank" style="padding:5px 10px;background:#25D366;color:white;border-radius:7px;font-size:11px;font-weight:600;text-decoration:none">🎉 Parabenizar</a>`:''}
          <a href="paciente.html?id=${p.id}" style="padding:5px 10px;background:var(--verde-c);color:var(--verde-e);border-radius:7px;font-size:11px;font-weight:600;text-decoration:none;border:1px solid var(--verde)">👤 Ficha</a>
        </div>
      </div>`;
    }).join('');
}

// ══════════════════════════════════════════
// RETORNOS VENCIDOS
// ══════════════════════════════════════════
// cache dos vencidos para o arquivar em massa
var _retVencidosCache=[];

async function arquivarEmMassa(){
  if(!_retVencidosCache.length){toast('Nenhum retorno para arquivar','vermelho');return;}
  const filtro=parseInt(document.getElementById('ret-venc-filtro')?.value||0);
  const lista=filtro>0?_retVencidosCache.filter(v=>v.diasAtraso>=filtro):_retVencidosCache;
  if(!lista.length){toast('Nenhum retorno no filtro selecionado','vermelho');return;}
  const label=filtro>0?`com mais de ${filtro} dias`:'todos';
  if(!confirm(`Arquivar ${lista.length} retorno(s) ${label}? Eles não aparecerão mais nesta lista.`)) return;

  // Agrupar por paciente para fazer 1 update por paciente
  const porPac={};
  lista.forEach(v=>{
    if(!porPac[v.pac.id]) porPac[v.pac.id]={pac:v.pac,chaves:[]};
    porPac[v.pac.id].chaves.push(v.chave);
  });

  let ok=0,erros=0;
  await Promise.all(Object.values(porPac).map(async g=>{
    const rs={...(g.pac.retornos_status||{})};
    g.chaves.forEach(c=>{rs[c]='arquivado';});
    const{error}=await db.from('pacientes').update({retornos_status:rs}).eq('id',g.pac.id);
    if(error) erros++;
    else{
      g.pac.retornos_status=rs;
      ok++;
    }
  }));

  toast(`${lista.length} retorno(s) arquivados ✓`,'verde');
  renderRetornosVencidos();
  renderAlertas();
}

function renderRetornosVencidos(){
  const el=document.getElementById('rel-retornos-vencidos');
  if(!el) return;

  const hoje=new Date();
  const hojeStr=hoje.toISOString().split('T')[0];

  // Coletar todos os tratamentos com retorno vencido
  const vencidos=[];
  pacs.forEach(p=>{
    const trats=p.tratamentos_adicionais||[];
    trats.forEach(t=>{
      if(!t.dataRetorno||t.dataRetorno>=hojeStr) return;
      // Verificar se não foi arquivado
      const chave=`${t.nome}_${t.dataAtendimento||''}`;
      const status=(p.retornos_status||{})[chave];
      if(status==='retornou'||status==='arquivado') return;
      const diasAtraso=Math.floor((hoje-new Date(t.dataRetorno+'T12:00:00'))/(1000*60*60*24));
      if(diasAtraso<1) return;
      vencidos.push({pac:p,trat:t,diasAtraso,chave});
    });
  });

  // Salvar cache completo antes de filtrar
  vencidos.sort((a,b)=>b.diasAtraso-a.diasAtraso);
  _retVencidosCache=[...vencidos];

  // Aplicar filtro de período
  const filtroMin=parseInt(document.getElementById('ret-venc-filtro')?.value||0);
  const vencidosFiltrados=filtroMin>0?vencidos.filter(v=>v.diasAtraso>=filtroMin):vencidos;

  if(!vencidosFiltrados.length){
    el.innerHTML=`<div style="color:var(--verde);font-size:13px;padding:.5rem 0">✅ ${filtroMin>0?'Nenhum retorno com mais de '+filtroMin+' dias.':'Nenhum retorno vencido sem reagendamento!'}</div>`;
    return;
  }

  // Agrupar por paciente (um paciente pode ter múltiplos tratamentos vencidos)
  const porPac={};
  vencidosFiltrados.forEach(v=>{
    if(!porPac[v.pac.id]) porPac[v.pac.id]={pac:v.pac,itens:[]};
    porPac[v.pac.id].itens.push(v);
  });

  const grupos=Object.values(porPac).sort((a,b)=>
    Math.max(...b.itens.map(i=>i.diasAtraso))-Math.max(...a.itens.map(i=>i.diasAtraso))
  );

  const totalFiltrado=vencidosFiltrados.length;
  const totalGeral=_retVencidosCache.length;
  const labelFiltro=filtroMin>0?` (filtrando +${filtroMin}d — ${totalGeral} no total)`:' ';
  el.innerHTML=`<div style="font-size:12px;color:var(--ct);margin-bottom:10px">${totalFiltrado} retorno${totalFiltrado>1?'s':''} vencido${totalFiltrado>1?'s':''} em ${grupos.length} paciente${grupos.length>1?'s':''}${labelFiltro}</div>`+
    grupos.map(g=>{
      const p=g.pac;
      const tel=(p.telefone||'').replace(/\D/g,'');
      const maiorAtraso=Math.max(...g.itens.map(i=>i.diasAtraso));
      const cor=maiorAtraso>90?'var(--vermelho)':maiorAtraso>30?'#d97706':'#8a6000';
      const msgTrats=g.itens.map(i=>i.trat.nome).join(', ');
      const msg=encodeURIComponent(`Olá ${(p.apelido||p.nome).split(' ')[0]}, bom dia! 😊

Já faz um tempo desde o seu procedimento de ${msgTrats} aqui na clínica da ${CLINICA_CONFIG.nome}.

Gostaríamos de te convidar para marcar seu retorno e manter os melhores resultados! 🌿✨

Vamos agendar um horário para você?`);
      return`<div style="background:var(--card);border-radius:10px;border:1px solid var(--borda);padding:12px;margin-bottom:8px">
        <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:10px;flex-wrap:wrap">
          <div>
            <div style="font-weight:700;font-size:13px">${escapeHtml(p.nome)}</div>
            <div style="font-size:11px;color:${cor};font-weight:600;margin-top:2px">⏰ ${maiorAtraso} dia${maiorAtraso>1?'s':''} de atraso</div>
          </div>
          <div style="display:flex;gap:6px;flex-wrap:wrap">
            ${tel?`<a href="https://wa.me/${numeroWhatsApp(tel)}?text=${msg}" target="_blank" style="padding:5px 10px;background:#25D366;color:white;border-radius:7px;font-size:11px;font-weight:600;text-decoration:none">📲 WhatsApp</a>`:''}
            <a href="paciente.html?id=${p.id}" style="padding:5px 10px;background:var(--verde-c);color:var(--verde-e);border-radius:7px;font-size:11px;font-weight:600;text-decoration:none;border:1px solid var(--verde)">👤 Ficha</a>
          </div>
        </div>
        ${g.itens.map(i=>{const corI=i.diasAtraso>90?'var(--vermelho)':i.diasAtraso>30?'#d97706':'var(--ct)';return`<div style="font-size:12px;color:var(--ct);padding:4px 0;border-top:1px solid var(--borda);margin-top:6px">
          ${escapeHtml(i.trat.nome)} · retorno previsto: ${fDt(i.trat.dataRetorno)} · <span style="color:${corI};font-weight:600">${i.diasAtraso}d atrasado</span>
        </div>`;}).join('')}
      </div>`;
    }).join('');
}

// ── Reativação: pacientes sem voltar há X meses ──
function _ultimaVisita(p){
  const datas=[p.data_atendimento];
  (p.tratamentos_adicionais||[]).forEach(t=>datas.push(t.dataAtendimento));
  consultas.forEach(c=>{ if(c.paciente_id===p.id&&c.status!=='cancelado'&&c.status!=='aguardando') datas.push(c.data); });
  const v=datas.filter(d=>d&&/^\d{4}-\d{2}-\d{2}/.test(d)).map(d=>d.slice(0,10)).sort();
  return v.length?v[v.length-1]:(p.criado_em||'').slice(0,10)||null;
}
function listaInativas(meses){
  const lim=new Date(HOJE_STR+'T12:00:00'); lim.setMonth(lim.getMonth()-meses);
  const limStr=lim.toISOString().slice(0,10);
  const rec=new Date(HOJE_STR+'T12:00:00'); rec.setDate(rec.getDate()-60);
  const recStr=rec.toISOString().slice(0,10);
  return pacs.map(p=>({p,ult:_ultimaVisita(p)}))
    .filter(({p,ult})=>ult&&ult<limStr
      &&(p.telefone||'').replace(/\D/g,'').length>=10
      &&!p.cadastro_pendente
      &&!consultas.some(c=>c.paciente_id===p.id&&c.data>=HOJE_STR&&c.status!=='cancelado')
      &&!(((p.retornos_status||{}).__reativacao||'')>recStr))
    .sort((a,b)=>b.ult.localeCompare(a.ult));
}
function msgReativacao(p){
  return `Olá ${chamada(p)}, tudo bem? 😊\n\nAqui é da clínica da ${CLINICA_CONFIG.nome}. Estamos com saudade de você por aqui!\n\nQue tal agendar uma avaliação para cuidarmos de você? 🌿✨\n\nSe quiser, é só me responder por aqui que encontramos um horário bom para você 💚`;
}
// Quem foi chamada (últimos 120 dias) e já voltou: marcou consulta depois do contato (criada
// depois da chamada, sem cancelar) ou teve atendimento registrado desde então.
function resultadoReativacao(){
  const lim=new Date(HOJE_STR+'T12:00:00'); lim.setDate(lim.getDate()-120);
  const limStr=lim.toISOString().slice(0,10);
  const chamadas=pacs.filter(p=>{const d=(p.retornos_status||{}).__reativacao_chamada; return d&&d>=limStr;});
  const voltaram=chamadas.filter(p=>{
    const d=p.retornos_status.__reativacao_chamada;
    return consultas.some(c=>c.paciente_id===p.id&&c.status!=='cancelado'&&c.status!=='aguardando'&&(c.criado_em||'').slice(0,10)>=d)
      || (p.data_atendimento&&p.data_atendimento.slice(0,10)>d);
  });
  return {chamadas,voltaram};
}
function renderInativas(){
  const el=document.getElementById('rel-inativas'); if(!el) return;
  const res=resultadoReativacao();
  const elRes=document.getElementById('rel-inativas-resultado');
  if(elRes){
    if(!res.chamadas.length) elRes.innerHTML='';
    else{
      const pct=Math.round(100*res.voltaram.length/res.chamadas.length);
      elRes.innerHTML=`<div style="background:var(--verde-c);border-radius:10px;padding:.6rem .85rem;font-size:12.5px;color:var(--verde-e);margin-bottom:10px">
        📊 <b>Resultado (últimos 120 dias):</b> ${res.chamadas.length} chamada${res.chamadas.length!==1?'s':''} · <b>${res.voltaram.length} voltaram a agendar (${pct}%)</b>${res.voltaram.length?`<br><span style="font-size:12px">${res.voltaram.slice(0,8).map(p=>escapeHtml(p.nome)).join(', ')}${res.voltaram.length>8?'…':''}</span>`:''}</div>`;
    }
  }
  const meses=parseInt(document.getElementById('inat-filtro')?.value||12);
  const lista=listaInativas(meses), MAX=50;
  if(!lista.length){ el.innerHTML='<div style="color:var(--verde);font-size:13px;padding:.5rem 0">✅ Ninguém nessa situação (ou já contatadas nos últimos 60 dias).</div>'; return; }
  el.innerHTML=`<div style="font-size:12px;color:var(--ct);margin-bottom:10px">${lista.length} paciente${lista.length!==1?'s':''}${lista.length>MAX?` (mostrando ${MAX})`:''}</div>`+
    lista.slice(0,MAX).map(({p,ult})=>{
      const tel=numeroWhatsApp(p.telefone);
      const m=Math.max(1,Math.floor((new Date(HOJE_STR+'T12:00:00')-new Date(ult+'T12:00:00'))/(1000*60*60*24*30.4)));
      return `<div style="background:var(--card);border-radius:10px;border:1px solid var(--borda);padding:10px 12px;margin-bottom:8px;display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap">
        <div><div style="font-weight:700;font-size:13px">${escapeHtml(p.nome)}</div>
        <div style="font-size:11px;color:var(--ct);margin-top:2px">Última visita: ${fDt(ult)} · há ${m} meses${p.tratamento?' · '+escapeHtml(p.tratamento):''}</div></div>
        <div style="display:flex;gap:6px;flex-wrap:wrap">
          <a href="https://wa.me/${tel}?text=${encodeURIComponent(msgReativacao(p))}" target="_blank" onclick="marcarReativacao('${p.id}')" style="padding:5px 10px;background:#25D366;color:white;border-radius:7px;font-size:11px;font-weight:600;text-decoration:none">📲 Chamar</a>
          <button onclick="marcarReativacao('${p.id}',true)" style="padding:5px 10px;background:var(--bg);color:var(--ct);border:1px solid var(--borda);border-radius:7px;font-size:11px;font-weight:600;cursor:pointer;font-family:inherit" title="Esconde por 60 dias, sem enviar mensagem">Agora não</button>
          <a href="paciente.html?id=${p.id}" style="padding:5px 10px;background:var(--verde-c);color:var(--verde-e);border-radius:7px;font-size:11px;font-weight:600;text-decoration:none;border:1px solid var(--verde)">👤 Ficha</a>
        </div></div>`;
    }).join('');
}
async function marcarReativacao(id,rerender){
  const p=pacs.find(x=>x.id===id); if(!p) return;
  // __reativacao esconde a paciente por 60 dias (vale para "Chamar" e "Agora não");
  // __reativacao_chamada só é gravada quando houve contato — base da medição de retorno.
  const rs={...(p.retornos_status||{}),__reativacao:HOJE_STR};
  if(!rerender) rs.__reativacao_chamada=HOJE_STR;
  const{error}=await db.from('pacientes').update({retornos_status:rs}).eq('id',id);
  if(error){ toast('Erro ao registrar contato','vermelho'); return; }
  p.retornos_status=rs;
  try{ await logAuditoria('Reativação de paciente',`${p.nome} · ${rerender?'adiada 60 dias':'contato iniciado por WhatsApp'}`,id); }catch(e){}
  if(rerender) renderInativas(); else setTimeout(renderInativas,300);
}

function exportarPacientesCSV(){
  if(!pacs.length){toast('Nenhum paciente para exportar','vermelho');return;}
  const headers=['Nome','Apelido','Telefone','CPF','RG','Nascimento','Sexo','Endereço','Instagram','Facebook','Como Conheceu','Indicação','Procedimento','Cadastro'];
  const rows=pacs.map(p=>[
    p.nome||'',p.apelido||'',p.telefone||'',p.cpf||'',p.rg||'',
    p.data_nascimento||'',p.sexo||'',
    [p.rua,p.numero,p.bairro,p.cidade].filter(Boolean).join(', ')||p.endereco||'',
    p.instagram||'',p.facebook||'',p.como_conheceu||'',p.indicacao||'',
    p.tratamento||'',
    (p.data_atendimento||p.criado_em||'').split('T')[0]
  ]);
  const csv=[headers,...rows].map(r=>r.map(v=>'"'+(v||'').replace(/"/g,'""')+'"').join(',')).join('\n');
  const blob=new Blob(['\uFEFF'+csv],{type:'text/csv;charset=utf-8'});
  const url=URL.createObjectURL(blob);
  const a=document.createElement('a');
  a.href=url;a.download='pacientes_'+HOJE_STR+'.csv';
  document.body.appendChild(a);a.click();
  document.body.removeChild(a);URL.revokeObjectURL(url);
  toast(pacs.length+' pacientes exportados ✅','verde');
}

// ══════════════════════════════════════════
// ITEM 7 — EDITOR DE TEMPLATES WHATSAPP
// ══════════════════════════════════════════
const CAMP_TMPL_KEYS=[
  {key:'retorno',label:'🔔 Lembrete de retorno'},
  {key:'botox',label:'💉 Botox / Toxina'},
  {key:'preenchimento',label:'💧 Preenchimento'},
  {key:'aniversario',label:'🎉 Mensagem especial'},
];

function abrirEditorTemplates(){
  const modal=document.getElementById('m-templates');
  CAMP_TMPL_KEYS.forEach(({key,label})=>{
    const ta=document.getElementById('tmpl-'+key);
    if(!ta)return;
    const saved=localStorage.getItem('camp_tmpl_'+key);
    const dflt=CAMP_TEMPLATES[key]?.({nome:'[Nome]',apelido:'[Nome]'})||'';
    ta.value=saved||dflt;
  });
  modal.classList.add('open');
}

function salvarTemplates(){
  CAMP_TMPL_KEYS.forEach(({key})=>{
    const ta=document.getElementById('tmpl-'+key);
    if(ta) localStorage.setItem('camp_tmpl_'+key,ta.value);
  });
  // Sobrescrever CAMP_TEMPLATES com versões customizadas
  CAMP_TMPL_KEYS.forEach(({key})=>{
    const val=localStorage.getItem('camp_tmpl_'+key);
    if(val){
      const template=val;
      CAMP_TEMPLATES[key]=p=>template.replace(/\{nome\}/g,chamada(p)).replace(/\{procedimento\}/g,'');
    }
  });
  document.getElementById('m-templates').classList.remove('open');
  toast('Templates salvos ✅','verde');
}

// Aplicar templates customizados no carregamento
(function(){
  CAMP_TMPL_KEYS.forEach(({key})=>{
    const saved=localStorage.getItem('camp_tmpl_'+key);
    if(saved) CAMP_TEMPLATES[key]=p=>saved.replace(/\{nome\}/g,chamada(p)).replace(/\{procedimento\}/g,'');
  });
})();

// ══════════════════════════════════════════
// ITEM 8 — BUSCA GLOBAL
// ══════════════════════════════════════════
function abrirBuscaGlobal(){
  const _elBG=document.getElementById('m-busca-global');_elBG.dataset.abertoEm=Date.now();_elBG.classList.add('open');
  const inp=document.getElementById('bg-input');
  inp.value='';
  document.getElementById('bg-resultados').innerHTML='<div style="text-align:center;padding:1rem;color:var(--ct);font-size:13px">Digite para buscar...</div>';
  setTimeout(()=>inp.focus(),100);
}

function buscarGlobal(){
  const q=(document.getElementById('bg-input').value||'').toLowerCase().trim();
  const el=document.getElementById('bg-resultados');
  if(q.length<2){el.innerHTML='<div style="text-align:center;padding:1rem;color:var(--ct);font-size:13px">Digite pelo menos 2 caracteres...</div>';return;}

  // Pacientes
  const rPacs=pacs.filter(p=>
    p.nome.toLowerCase().includes(q)||(p.apelido||'').toLowerCase().includes(q)||(p.telefone||'').includes(q)
  ).slice(0,5);

  // Consultas
  const rCons=consultas.filter(c=>
    c.nome.toLowerCase().includes(q)||(c.procedimento||'').toLowerCase().includes(q)
  ).slice(0,5);

  if(!rPacs.length&&!rCons.length){
    el.innerHTML='<div style="text-align:center;padding:1rem;color:var(--ct);font-size:13px">Nenhum resultado encontrado.</div>';
    return;
  }

  let html='';
  if(rPacs.length){
    html+=`<div style="font-size:11px;font-weight:700;color:var(--ct);text-transform:uppercase;padding:8px 12px 4px">👥 Pacientes</div>`;
    html+=rPacs.map(p=>`
      <a href="paciente.html?id=${p.id}" onclick="document.getElementById('m-busca-global').classList.remove('open')"
        style="display:flex;align-items:center;gap:10px;padding:10px 12px;border-bottom:1px solid var(--borda);text-decoration:none;color:var(--txt)" class="bg-item">
        <div style="width:34px;height:34px;border-radius:50%;background:var(--verde-c);display:flex;align-items:center;justify-content:center;font-size:13px;font-weight:700;color:var(--verde-e);flex-shrink:0">${ini(p.nome)}</div>
        <div><div style="font-size:13px;font-weight:600">${escapeHtml(p.nome)}</div><div style="font-size:11px;color:var(--ct)">${p.telefone||''}${p.data_nascimento?' · '+fDt(p.data_nascimento):''}</div></div>
      </a>`).join('');
  }
  if(rCons.length){
    html+=`<div style="font-size:11px;font-weight:700;color:var(--ct);text-transform:uppercase;padding:8px 12px 4px">📅 Consultas</div>`;
    html+=rCons.map(c=>`
      <div onclick="aba('agenda',document.getElementById('tb-agenda'));setTimeout(()=>{selDia('${c.data}');},400);document.getElementById('m-busca-global').classList.remove('open')"
        style="display:flex;align-items:center;gap:10px;padding:10px 12px;border-bottom:1px solid var(--borda);cursor:pointer;color:var(--txt)" class="bg-item">
        <div style="font-size:20px">📅</div>
        <div><div style="font-size:13px;font-weight:600">${escapeHtml(c.nome)}</div><div style="font-size:11px;color:var(--ct)">${c.data.split('-').reverse().join('/')} às ${c.hora.slice(0,5)}${c.procedimento?' · '+c.procedimento:''}</div></div>
      </div>`).join('');
  }
  el.innerHTML=html;
}

// Atalho Ctrl+K
document.addEventListener('keydown',e=>{if((e.ctrlKey||e.metaKey)&&e.key==='k'){e.preventDefault();abrirBuscaGlobal();}});

// ── PWA: registrar service worker ──
if('serviceWorker' in navigator){
  window.addEventListener('load',()=>{
    navigator.serviceWorker.register('sw.js', {updateViaCache: 'none'}).then(reg=>{
      // Notificar SW para atualizar cache quando há nova versão
      reg.addEventListener('updatefound',()=>{
        const newSW = reg.installing;
        newSW.addEventListener('statechange',()=>{
          if(newSW.state==='installed'&&navigator.serviceWorker.controller){
            // Nova versão disponível — recarregar silenciosamente
            newSW.postMessage({type:'SKIP_WAITING'});
            window.location.reload();
          }
        });
      });
      // Força uma checagem de atualização assim que a página carrega,
      // em vez de esperar o navegador decidir sozinho quando checar.
      reg.update();
    });
  });
}

// ── PWA: banner de instalação personalizado ──
let _deferredPrompt = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  _deferredPrompt = e;
  // Mostrar botão de instalar no header se não foi instalado
  const jaInstalado = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone;
  if(!jaInstalado && !localStorage.getItem('pwa_instalado')){
    const btnInstall = document.getElementById('btn-instalar-pwa');
    if(btnInstall) btnInstall.style.display = 'flex';
  }
});
window.addEventListener('appinstalled', () => {
  localStorage.setItem('pwa_instalado','1');
  const btnInstall = document.getElementById('btn-instalar-pwa');
  if(btnInstall) btnInstall.style.display = 'none';
  _deferredPrompt = null;
  toast('✅ App instalado com sucesso!','verde');
});
async function instalarPWA(){
  if(!_deferredPrompt) return;
  _deferredPrompt.prompt();
  const {outcome} = await _deferredPrompt.userChoice;
  _deferredPrompt = null;
}

// ── PWA shortcuts: abrir aba via URL param ──
(function(){
  const params = new URLSearchParams(window.location.search);
  const abaParam = params.get('aba');
  if(abaParam){
    window.addEventListener('_app_ready', ()=>{
      const btn = document.getElementById('tb-'+abaParam);
      if(btn) setTimeout(()=>btn.click(), 500);
    });
  }
})();

// INICIAR
addTrat('f-trats');
carregar();
carregarAgenda();
carregarProfissionais();
carregarConvenios();

// Verificar se veio de redirect de módulo de gestão
(function(){
  var dest = sessionStorage.getItem('aba_destino');
  if(dest){
    sessionStorage.removeItem('aba_destino');
    var btn = document.getElementById('tb-' + dest);
    if(btn){
      setTimeout(function(){ btn.click(); }, 800);
    }
  }
  // Disparar evento de app pronto (para shortcuts PWA)
  window.dispatchEvent(new Event('_app_ready'));
})();
