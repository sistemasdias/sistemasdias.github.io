// Script principal de estoque.html. Estava inline no HTML; movido para arquivo para o navegador guardar em cache.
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
  }
};
let _produtos=[], _fornecedores=[], _movimentos=[], _pacientes=[];
let _tabAtual='dashboard';

// ── UTILS ──
function toast(msg,tipo=''){
  const t=document.getElementById('toast');
  t.textContent=msg;t.className='toast '+(tipo||'');
  t.classList.add('show');
  setTimeout(()=>t.classList.remove('show'),3000);
}

// ── Log de auditoria ──
async function logAuditoria(acao, descricao){
  try{
    await db.from('historico_paciente').insert({
      paciente_id: null,
      acao,
      descricao,
      criado_em: new Date().toISOString()
    });
  }catch(e){ console.warn('[log]',e); }
}

function fDt(d){if(!d)return'—';const[y,m,dd]=(d+'').split('T')[0].split('-');return`${dd}/${m}/${y}`;}
// Escapa caracteres HTML perigosos antes de inserir dados de produto/fornecedor via innerHTML (previne XSS armazenado)
function escapeHtml(s){if(s===null||s===undefined)return'';return String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
function hoje(){return new Date().toISOString().split('T')[0];}
function diasParaVencer(d){if(!d)return null;const diff=Math.round((new Date(d+'T12:00:00')-new Date())/(1000*60*60*24));return diff;}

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
function toggleTheme(){const h=document.documentElement;h.dataset.theme=h.dataset.theme==='dark'?'light':'dark';}
function fecharModal(id){document.getElementById(id).classList.remove('open');}
function abrirModal(id){document.getElementById(id).classList.add('open');}

// ── TABS ──
function setTab(tab){
  _tabAtual=tab;
  ['dashboard','produtos','movimentos','fornecedores'].forEach(t=>{
    document.getElementById('sec-'+t).style.display=t===tab?'block':'none';
    document.getElementById('tab-'+t).classList.toggle('on',t===tab);
  });
  if(tab==='produtos') renderProdutos();
  if(tab==='movimentos') renderMovimentos();
  if(tab==='fornecedores') renderFornecedores();
  if(tab==='dashboard') renderDashboard();
}

// ── CARREGAR DADOS ──
async function carregar(){
  await window.CLINICA_CONFIG_PRONTO;
  document.getElementById('hdr-clinica-nome').textContent = CLINICA_CONFIG.nome;
  document.title = 'Estoque — ' + CLINICA_CONFIG.nome;
  const[{data:p},{data:f},{data:m},{data:pac}]=await Promise.all([
    db.from('produtos').select('*').order('nome'),
    db.from('fornecedores').select('*').order('nome'),
    db.from('estoque_movimentos').select('*').order('criado_em',{ascending:false}).limit(200),
    db.from('pacientes').select('id,nome').order('nome')
  ]);
  _produtos=p||[];_fornecedores=f||[];_movimentos=m||[];_pacientes=pac||[];
  renderStats();
  renderDashboard();
  popularSelects();
}

// ── STATS ──
function renderStats(){
  const criticos=_produtos.filter(p=>p.estoque_minimo>0&&p.quantidade<=p.estoque_minimo).length;
  const hoje30=new Date();hoje30.setDate(hoje30.getDate()+30);
  // Vencendo: produtos com validade_atual nos próximos 30 dias
  const vencendo=_produtos.filter(p=>{
    if(!p.validade_atual||p.quantidade<=0)return false;
    const d=new Date(p.validade_atual+'T12:00:00');
    return d>=new Date()&&d<=hoje30;
  }).length;
  document.getElementById('st-produtos').textContent=_produtos.length;
  document.getElementById('st-criticos').textContent=criticos;
  document.getElementById('st-vencendo').textContent=vencendo;
  document.getElementById('st-fornecedores').textContent=_fornecedores.length;
}

// ── DASHBOARD ──
function renderDashboard(){
  const cont=document.getElementById('alertas-container');
  const lista=document.getElementById('dashboard-lista');

  // Alertas
  let alertas='';
  const criticos=_produtos.filter(p=>p.estoque_minimo>0&&p.quantidade<=p.estoque_minimo);
  if(criticos.length){
    alertas+=`<div class="alerta verm">🚨 <strong>${criticos.length} produto${criticos.length>1?'s':''} com estoque crítico:</strong> ${criticos.map(p=>p.nome).join(', ')}</div>`;
  }
  // Validades próximas — baseado em validade_atual do produto
  const hoje=new Date();
  const hoje30=new Date();hoje30.setDate(hoje30.getDate()+30);
  const vencendo=_produtos.filter(p=>{
    if(!p.validade_atual||p.quantidade<=0)return false;
    const d=new Date(p.validade_atual+'T12:00:00');
    return d>=hoje&&d<=hoje30;
  });
  if(vencendo.length){
    alertas+=`<div class="alerta amar">⏰ <strong>${vencendo.length} produto${vencendo.length>1?'s':''} vencendo em 30 dias:</strong> ${vencendo.map(p=>`${escapeHtml(p.nome)} (val: ${new Date(p.validade_atual+'T12:00:00').toLocaleDateString('pt-BR')})`).join(', ')}</div>`;
  }
  // Vencidos — produtos com estoque e validade passada
  const vencidos=_produtos.filter(p=>{
    if(!p.validade_atual||p.quantidade<=0)return false;
    return new Date(p.validade_atual+'T12:00:00')<hoje;
  });
  if(vencidos.length){
    alertas+=`<div class="alerta verm">❌ <strong>${vencidos.length} produto${vencidos.length>1?'s':''} vencido${vencidos.length>1?'s':''}:</strong> ${vencidos.map(p=>p.nome).join(', ')} — descarte imediato!</div>`;
  }
  cont.innerHTML=alertas||'';

  // Lista de produtos com barra de estoque
  if(!_produtos.length){
    lista.innerHTML='<div class="empty"><div class="empty-icon">📦</div><p>Nenhum produto cadastrado ainda.</p><br><button class="btn pri" onclick="setTab(\'produtos\')">+ Cadastrar produto</button></div>';
    return;
  }

  // Ordenar: críticos primeiro
  const sorted=[..._produtos].sort((a,b)=>{
    const ac=a.estoque_minimo>0&&a.quantidade<=a.estoque_minimo;
    const bc=b.estoque_minimo>0&&b.quantidade<=b.estoque_minimo;
    return bc-ac||a.nome.localeCompare(b.nome);
  });

  lista.innerHTML=`<table class="tbl">
    <thead><tr><th>Produto</th><th>Categoria</th><th>Estoque</th><th>Progresso</th><th>Último lote</th><th>Ações</th></tr></thead>
    <tbody>${sorted.map(p=>{
      const forn=_fornecedores.find(f=>f.id===p.fornecedor_id);
      const critico=p.estoque_minimo>0&&p.quantidade<=p.estoque_minimo;
      const pct=p.estoque_minimo>0?Math.min(100,Math.round((p.quantidade/p.estoque_minimo)*100)):100;
      const cor=critico?'var(--vermelho)':pct<150?'var(--amarelo)':'var(--verde)';
      // Último movimento de entrada com lote/validade
      const ultEnt=_movimentos.find(m=>m.produto_id===p.id&&m.lote);
      return`<tr>
        <td><div style="font-weight:600">${escapeHtml(p.nome)}</div>${forn?`<div style="font-size:11px;color:var(--ct)">${escapeHtml(forn.nome)}</div>`:''}</td>
        <td><span class="badge azul">${escapeHtml(p.categoria)||'—'}</span></td>
        <td><div style="font-weight:700;color:${critico?'var(--vermelho)':'var(--txt)'}">${p.quantidade} ${p.unidade||''}</div>${p.estoque_minimo>0?`<div style="font-size:11px;color:var(--ct)">Mín: ${p.estoque_minimo}</div>`:''}</td>
        <td style="min-width:100px">${p.estoque_minimo>0?`<div class="prog-bar"><div class="prog-fill" style="width:${Math.min(100,pct)}%;background:${cor}"></div></div><div style="font-size:10px;color:var(--ct);margin-top:2px">${pct}%</div>`:'<span style="font-size:11px;color:var(--ct)">Sem mín.</span>'}</td>
        <td>${ultEnt?`<div style="font-size:12px">Lote: <strong>${escapeHtml(ultEnt.lote)}</strong></div><div style="font-size:11px;color:var(--ct)">Val: ${fDt(ultEnt.validade)}</div>`:'<span style="font-size:11px;color:var(--ct)">—</span>'}</td>
        <td><button class="btn sm pri" aria-label="Registrar entrada" data-prod-id="${escapeHtml(p.id)}" data-prod-nome="${escapeHtml(p.nome)}" onclick="abrirEntradaRapida(this.dataset.prodId,this.dataset.prodNome)">📥 Entrada</button></td>
      </tr>`;
    }).join('')}</tbody>
  </table>`;
}

// ── PRODUTOS ──
function filtrarProdutos(){
  const q=(document.getElementById('busca-produto').value||'').toLowerCase();
  const cat=document.getElementById('filtro-cat').value;
  const filtrados=_produtos.filter(p=>
    (!q||p.nome.toLowerCase().includes(q))&&
    (!cat||p.categoria===cat)
  );
  renderTblProdutos(filtrados);
}

function renderProdutos(){renderTblProdutos(_produtos);}

function renderTblProdutos(lista){
  const tb=document.getElementById('tbl-produtos');
  if(!lista.length){
    tb.innerHTML=`<tr><td colspan="7"><div class="empty"><div class="empty-icon">📦</div><p>Nenhum produto encontrado.</p></div></td></tr>`;
    return;
  }
  tb.innerHTML=lista.map(p=>{
    const forn=_fornecedores.find(f=>f.id===p.fornecedor_id);
    const critico=p.estoque_minimo>0&&p.quantidade<=p.estoque_minimo;
    const ok=!critico;
    return`<tr>
      <td><div style="font-weight:600">${escapeHtml(p.nome)}</div>${p.codigo?`<div style="font-size:11px;color:var(--ct)">Cód: ${escapeHtml(p.codigo)}${p.anvisa?' · ANVISA: '+escapeHtml(p.anvisa):''}</div>`:''} ${p.fabricante?`<div style="font-size:11px;color:var(--ct)">${escapeHtml(p.fabricante)}</div>`:''}</td>
      <td><span class="badge azul">${escapeHtml(p.categoria)||'—'}</span></td>
      <td style="font-weight:700;color:${critico?'var(--vermelho)':'var(--txt)'}">${p.quantidade} <span style="font-size:11px;font-weight:400;color:var(--ct)">${p.unidade||''}</span></td>
      <td style="color:var(--ct)">${p.estoque_minimo||'—'}</td>
      <td>${critico?'<span class="badge vermelho">🚨 Crítico</span>':ok?'<span class="badge verde">✅ OK</span>':'<span class="badge amarelo">⚠️ Baixo</span>'}</td>
      <td style="font-size:12px;color:var(--ct)">${forn?escapeHtml(forn.nome):'—'}</td>
      <td style="display:flex;gap:6px;flex-wrap:wrap">
        <button class="btn sm" aria-label="Registrar entrada: ${escapeHtml(p.nome)}" data-prod-id="${escapeHtml(p.id)}" data-prod-nome="${escapeHtml(p.nome)}" onclick="abrirEntradaRapida(this.dataset.prodId,this.dataset.prodNome)" title="Registrar entrada: ${escapeHtml(p.nome)}">📥</button>
        <button class="btn sm" aria-label="Editar: ${escapeHtml(p.nome)}" onclick="editarProduto('${p.id}')" title="Editar: ${escapeHtml(p.nome)}">✏️</button>
        <button class="btn sm dan" aria-label="Excluir: ${escapeHtml(p.nome)}" onclick="excluirProduto('${p.id}')" title="Excluir: ${escapeHtml(p.nome)}">🗑</button>
      </td>
    </tr>`;
  }).join('');
}

const _CAMPOS_PRODUTO=['prod-nome','prod-cat','prod-unidade','prod-qtd','prod-min','prod-custo','prod-codigo','prod-anvisa','prod-fabricante','prod-lote-atual','prod-fabricacao-atual','prod-validade-atual','prod-obs'];

function abrirModalProduto(id){
  document.getElementById('modal-produto-titulo').textContent=id?'✏️ Editar produto':'📦 Novo produto';
  document.getElementById('prod-id').value='';
  document.getElementById('prod-nome').value='';
  document.getElementById('prod-cat').value='';
  document.getElementById('prod-unidade').value='unidade';
  document.getElementById('prod-qtd').value='';
  document.getElementById('prod-min').value='';
  document.getElementById('prod-custo').value='';
  document.getElementById('prod-codigo').value='';
  document.getElementById('prod-anvisa').value='';
  document.getElementById('prod-fabricante').value='';
  document.getElementById('prod-lote-atual').value='';
  document.getElementById('prod-fabricacao-atual').value='';
  document.getElementById('prod-validade-atual').value='';
  document.getElementById('prod-obs').value='';
  // Popular fornecedores
  const sel=document.getElementById('prod-forn');
  sel.innerHTML='<option value="">Sem fornecedor</option>'+_fornecedores.map(f=>`<option value="${f.id}">${escapeHtml(f.nome)}</option>`).join('');
  abrirModal('modal-produto');
  const quandoProd=rascunhoChecar('produto_novo',_CAMPOS_PRODUTO);
  if(quandoProd) toast('📝 Recuperamos o que você tinha digitado às '+rascunhoFormatarHora(quandoProd),'amarelo');
  rascunhoAtivar('produto_novo',_CAMPOS_PRODUTO);
}

function editarProduto(id){
  const p=_produtos.find(x=>x.id===id);if(!p)return;
  document.getElementById('modal-produto-titulo').textContent='✏️ Editar produto';
  document.getElementById('prod-id').value=p.id;
  document.getElementById('prod-nome').value=p.nome;
  document.getElementById('prod-cat').value=p.categoria||'';
  document.getElementById('prod-unidade').value=p.unidade||'unidade';
  document.getElementById('prod-qtd').value=p.quantidade||0;
  document.getElementById('prod-min').value=p.estoque_minimo||0;
  document.getElementById('prod-custo').value=p.custo_unitario||'';
  document.getElementById('prod-codigo').value=p.codigo||'';
  document.getElementById('prod-anvisa').value=p.anvisa||'';
  document.getElementById('prod-fabricante').value=p.fabricante||'';
  document.getElementById('prod-lote-atual').value=p.lote_atual||'';
  document.getElementById('prod-fabricacao-atual').value=p.fabricacao_atual||'';
  document.getElementById('prod-validade-atual').value=p.validade_atual||'';
  document.getElementById('prod-obs').value=p.obs||'';
  const sel=document.getElementById('prod-forn');
  sel.innerHTML='<option value="">Sem fornecedor</option>'+_fornecedores.map(f=>`<option value="${f.id}"${f.id===p.fornecedor_id?' selected':''}>${escapeHtml(f.nome)}</option>`).join('');
  abrirModal('modal-produto');
  const quandoEdProd=rascunhoChecar('produto_edit_'+p.id,_CAMPOS_PRODUTO);
  if(quandoEdProd) toast('📝 Recuperamos o que você tinha digitado às '+rascunhoFormatarHora(quandoEdProd),'amarelo');
  rascunhoAtivar('produto_edit_'+p.id,_CAMPOS_PRODUTO);
}

function fecharModalProduto(){
  const pid=document.getElementById('prod-id').value;
  rascunhoLimpar(pid?'produto_edit_'+pid:'produto_novo');
  fecharModal('modal-produto');
}

async function salvarProduto(){
  const id=document.getElementById('prod-id').value;
  const nome=document.getElementById('prod-nome').value.trim();
  if(!nome){toast('Informe o nome do produto','vermelho');return;}
  const qtdNova=parseFloat(document.getElementById('prod-qtd').value)||0;
  const lote=document.getElementById('prod-lote-atual').value.trim()||null;
  const fabricacao=document.getElementById('prod-fabricacao-atual').value||null;
  const validade=document.getElementById('prod-validade-atual').value||null;
  const obj={
    nome,
    categoria:document.getElementById('prod-cat').value||null,
    unidade:document.getElementById('prod-unidade').value,
    quantidade:qtdNova,
    estoque_minimo:parseFloat(document.getElementById('prod-min').value)||0,
    custo_unitario:parseFloat(document.getElementById('prod-custo').value)||null,
    fornecedor_id:document.getElementById('prod-forn').value||null,
    codigo:document.getElementById('prod-codigo').value.trim()||null,
    anvisa:document.getElementById('prod-anvisa').value.trim()||null,
    fabricante:document.getElementById('prod-fabricante').value.trim()||null,
    lote_atual:lote,
    fabricacao_atual:fabricacao,
    validade_atual:validade,
    obs:document.getElementById('prod-obs').value.trim()||null
  };
  if(id){
    // Edição — verificar se quantidade mudou
    const prodAnterior=_produtos.find(p=>p.id===id);
    const qtdAnterior=prodAnterior?.quantidade||0;
    const{error}=await db.from('produtos').update(obj).eq('id',id);
    if(error){toast('Erro ao salvar: '+error.message,'vermelho');return;}
    // Lançar ajuste se quantidade foi alterada manualmente
    if(qtdNova!==qtdAnterior){
      const diff=qtdNova-qtdAnterior;
      const{error:eMovAj}=await db.from('estoque_movimentos').insert({
        produto_id:id,
        tipo:'ajuste',
        quantidade:Math.abs(diff),
        lote,fabricacao,validade,
        obs:`Ajuste manual: ${diff>0?'+':''}${diff} unidade(s)`
      });
    }
  } else {
    // Novo produto
    const{data,error}=await db.from('produtos').insert(obj).select().single();
    if(error){toast('Erro ao salvar: '+error.message,'vermelho');return;}
    // Lançar entrada inicial se quantidade > 0
    if(qtdNova>0&&data?.id){
      const{error:eMovEnt}=await db.from('estoque_movimentos').insert({
        produto_id:data.id,
        tipo:'entrada',
        quantidade:qtdNova,
        lote,fabricacao,validade,
        obs:'Estoque inicial'
      });
    }
  }
  toast(id?'Produto atualizado ✓':'Produto cadastrado ✓','verde');
  await logAuditoria(id?'Produto atualizado':'Produto cadastrado', `${nome}`);
  rascunhoLimpar(id?'produto_edit_'+id:'produto_novo');
  fecharModal('modal-produto');
  await carregar();
  if(_tabAtual==='produtos')renderProdutos();
  else if(_tabAtual==='movimentos')renderMovimentos();
}

async function excluirProduto(id){
  if(!confirm('Excluir este produto?'))return;
  const{error}=await db.from('produtos').delete().eq('id',id);
  if(error){toast('Erro ao excluir','vermelho');return;}
  toast('Produto excluído');
  const pExcl=_produtos.find(p=>p.id===id);
  await logAuditoria('Produto excluído', pExcl?.nome||id);
  await carregar();
  if(_tabAtual==='produtos')renderProdutos();
}

// ── ENTRADA RÁPIDA ──
function abrirEntradaRapida(prodId,prodNome){
  document.getElementById('er-produto-id').value=prodId;
  document.getElementById('er-produto-nome').textContent='📦 '+prodNome;
  document.getElementById('er-qtd').value='';
  document.getElementById('er-lote').value='';
  document.getElementById('er-fabricacao').value='';
  document.getElementById('er-validade').value='';
  document.getElementById('er-obs').value='';
  const sel=document.getElementById('er-forn');
  sel.innerHTML='<option value="">Sem vínculo</option>'+_fornecedores.map(f=>`<option value="${f.id}">${escapeHtml(f.nome)}</option>`).join('');
  abrirModal('modal-entrada-rapida');
}

async function salvarEntradaRapida(){
  const prodId=document.getElementById('er-produto-id').value;
  const qtd=parseFloat(document.getElementById('er-qtd').value)||0;
  if(!qtd){toast('Informe a quantidade','vermelho');return;}
  const lote=document.getElementById('er-lote').value.trim()||null;
  const fabricacao=document.getElementById('er-fabricacao').value||null;
  const validade=document.getElementById('er-validade').value||null;
  const obs=document.getElementById('er-obs').value.trim()||null;
  // Registrar movimento
  const{error:eM}=await db.from('estoque_movimentos').insert({
    produto_id:prodId,tipo:'entrada',quantidade:qtd,lote,fabricacao,validade,obs
  });
  if(eM){toast('Erro ao registrar','vermelho');return;}
  // Atualizar quantidade + lote atual se fornecido
  const prod=_produtos.find(p=>p.id===prodId);
  const novaQtd=(prod?.quantidade||0)+qtd;
  const atualizacao={quantidade:novaQtd};
  if(lote) atualizacao.lote_atual=lote;
  if(fabricacao) atualizacao.fabricacao_atual=fabricacao;
  if(validade) atualizacao.validade_atual=validade;
  const{error:eProdEnt}=await db.from('produtos').update(atualizacao).eq('id',prodId);
  if(eProdEnt){toast('Erro ao registrar entrada','vermelho');return;}
  toast('Entrada registrada ✅','verde');
  const pEnt=_produtos.find(p=>p.id===prodId);
  await logAuditoria('Entrada de estoque', `${pEnt?.nome||prodId} · +${qtd} ${pEnt?.unidade||'un'}${lote?' · Lote: '+lote:''}`);
  fecharModal('modal-entrada-rapida');
  await carregar();
  if(_tabAtual==='produtos')renderProdutos();
  if(_tabAtual==='dashboard')renderDashboard();
}

// ── MOVIMENTOS ──
function abrirModalMovimento(tipo){
  document.getElementById('modal-mov-titulo').textContent=tipo==='entrada'?'📥 Registrar entrada':'📤 Registrar saída';
  document.getElementById('mov-tipo').value=tipo;
  document.getElementById('mov-qtd').value='';
  document.getElementById('mov-lote').value='';
  document.getElementById('mov-fabricacao').value='';
  document.getElementById('mov-validade').value='';
  document.getElementById('mov-obs').value='';
  const sel=document.getElementById('mov-produto');
  sel.innerHTML='<option value="">Selecione um produto...</option>'+_produtos.map(p=>`<option value="${p.id}">${escapeHtml(p.nome)}</option>`).join('');
  const selPac=document.getElementById('mov-paciente');
  selPac.innerHTML='<option value="">Sem vínculo</option>'+_pacientes.map(p=>`<option value="${p.id}">${escapeHtml(p.nome)}</option>`).join('');
  // Mostrar campo paciente só para uso
  document.getElementById('mov-tipo').addEventListener('change',function(){
    document.getElementById('mov-paciente-row').style.display=this.value==='uso'?'flex':'none';
  });
  document.getElementById('mov-paciente-row').style.display=tipo==='uso'?'flex':'none';
  abrirModal('modal-movimento');
}

async function salvarMovimento(){
  const prodId=document.getElementById('mov-produto').value;
  const tipo=document.getElementById('mov-tipo').value;
  const qtd=parseFloat(document.getElementById('mov-qtd').value)||0;
  if(!prodId){toast('Selecione um produto','vermelho');return;}
  if(!qtd){toast('Informe a quantidade','vermelho');return;}
  const lote=document.getElementById('mov-lote').value.trim()||null;
  const fabricacao=document.getElementById('mov-fabricacao').value||null;
  const validade=document.getElementById('mov-validade').value||null;
  const pacId=document.getElementById('mov-paciente').value||null;
  const obs=document.getElementById('mov-obs').value.trim()||null;
  const{error:eM}=await db.from('estoque_movimentos').insert({
    produto_id:prodId,tipo,quantidade:qtd,lote,fabricacao,validade,paciente_id:pacId,obs
  });
  if(eM){toast('Erro: '+eM.message,'vermelho');return;}
  // Atualizar quantidade do produto + lote atual se entrada
  const prod=_produtos.find(p=>p.id===prodId);
  const delta=tipo==='entrada'?qtd:-qtd;
  const novaQtd=Math.max(0,(prod?.quantidade||0)+delta);
  const atualizacaoMov={quantidade:novaQtd};
  if(tipo==='entrada'&&lote) atualizacaoMov.lote_atual=lote;
  if(tipo==='entrada'&&fabricacao) atualizacaoMov.fabricacao_atual=fabricacao;
  if(tipo==='entrada'&&validade) atualizacaoMov.validade_atual=validade;
  const{error:eProdMov}=await db.from('produtos').update(atualizacaoMov).eq('id',prodId);
  if(eProdMov){toast('Erro ao registrar movimentação','vermelho');return;}
  toast('Movimentação registrada ✓','verde');
  const pMov=_produtos.find(p=>p.id===prodId);
  await logAuditoria('Movimentação de estoque', `${pMov?.nome||prodId} · ${tipo} · ${qtd} ${pMov?.unidade||'un'}`);
  fecharModal('modal-movimento');
  await carregar();
  if(_tabAtual==='movimentos')renderMovimentos();
}

function filtrarMovimentos(){
  const prodId=document.getElementById('filtro-mov-produto').value;
  const tipo=document.getElementById('filtro-mov-tipo').value;
  const filtrados=_movimentos.filter(m=>
    (!prodId||m.produto_id===prodId)&&
    (!tipo||m.tipo===tipo)
  );
  renderTblMovimentos(filtrados);
}

function renderMovimentos(){
  // Popular select de produto no filtro
  const sel=document.getElementById('filtro-mov-produto');
  sel.innerHTML='<option value="">Todos os produtos</option>'+_produtos.map(p=>`<option value="${p.id}">${escapeHtml(p.nome)}</option>`).join('');
  sel.onchange=filtrarMovimentos;
  renderTblMovimentos(_movimentos);
}

function renderTblMovimentos(lista){
  const tb=document.getElementById('tbl-movimentos');
  if(!lista.length){
    tb.innerHTML=`<tr><td colspan="9"><div class="empty"><div class="empty-icon">🔄</div><p>Nenhuma movimentação encontrada.</p></div></td></tr>`;
    return;
  }
  const tipoLabel={entrada:'📥 Entrada',saida:'📤 Saída',uso:'💉 Uso',descarte:'🗑 Descarte',ajuste:'⚙️ Ajuste'};
  const tipoBadge={entrada:'verde',saida:'vermelho',uso:'roxo',descarte:'amarelo',ajuste:'azul'};
  tb.innerHTML=lista.map(m=>{
    const prod=_produtos.find(p=>p.id===m.produto_id);
    const pac=_pacientes.find(p=>p.id===m.paciente_id);
    const dv=m.validade?diasParaVencer(m.validade):null;
    const valdClass=dv!==null?(dv<0?'vermelho':dv<=30?'amarelo':'verde'):'';
    return`<tr>
      <td style="font-size:12px;color:var(--ct);white-space:nowrap">${fDt(m.criado_em?.split('T')[0])}</td>
      <td><div style="font-weight:600;font-size:13px">${prod?.nome||'—'}</div></td>
      <td><span class="badge ${tipoBadge[m.tipo]||'azul'}">${tipoLabel[m.tipo]||m.tipo}</span></td>
      <td style="font-weight:700">${m.quantidade} <span style="font-weight:400;font-size:11px;color:var(--ct)">${prod?.unidade||''}</span></td>
      <td style="font-size:12px">${m.lote||'—'}</td>
      <td style="font-size:12px;color:var(--ct)">${m.fabricacao?fDt(m.fabricacao):'—'}</td>
      <td style="font-size:12px">${m.validade?('<span class="badge '+valdClass+'">'+fDt(m.validade)+(dv!==null?(dv<0?' (vencido)':dv===0?' (hoje)':' ('+dv+'d)'):'')+'</span>'):'—'}</td>
      <td style="font-size:12px;color:var(--ct)">${pac?pac.nome:'—'}</td>
      <td style="font-size:12px;color:var(--ct);max-width:150px;overflow:hidden;text-overflow:ellipsis">${m.obs||'—'}</td>
    </tr>`;
  }).join('');
}

// ── FORNECEDORES ──
function filtrarFornecedores(){
  const q=(document.getElementById('busca-forn').value||'').toLowerCase();
  renderTblFornecedores(_fornecedores.filter(f=>f.nome.toLowerCase().includes(q)));
}

function renderFornecedores(){renderTblFornecedores(_fornecedores);}

function renderTblFornecedores(lista){
  const tb=document.getElementById('tbl-fornecedores');
  if(!lista.length){
    tb.innerHTML=`<tr><td colspan="6"><div class="empty"><div class="empty-icon">🏭</div><p>Nenhum fornecedor cadastrado.</p></div></td></tr>`;
    return;
  }
  tb.innerHTML=lista.map(f=>`<tr>
    <td><div style="font-weight:600">${escapeHtml(f.nome)}</div>${f.obs?`<div style="font-size:11px;color:var(--ct)">${escapeHtml(f.obs)}</div>`:''}</td>
    <td style="font-size:12px;color:var(--ct)">${escapeHtml(f.cnpj)||'—'}</td>
    <td style="font-size:12px">${escapeHtml(f.contato)||'—'}</td>
    <td style="font-size:12px">${f.telefone?`<a href="https://wa.me/${numeroWhatsApp(f.telefone)}" target="_blank" style="color:var(--verde)">💬 ${escapeHtml(f.telefone)}</a>`:'—'}</td>
    <td style="font-size:12px">${f.email?`<a href="mailto:${escapeHtml(f.email)}" style="color:var(--azul)">${escapeHtml(f.email)}</a>`:'—'}</td>
    <td style="display:flex;gap:6px">
      <button class="btn sm" aria-label="Editar: ${escapeHtml(f.nome)}" onclick="editarFornecedor('${f.id}')" title="Editar: ${escapeHtml(f.nome)}">✏️</button>
      <button class="btn sm dan" aria-label="Excluir: ${escapeHtml(f.nome)}" onclick="excluirFornecedor('${f.id}')" title="Excluir: ${escapeHtml(f.nome)}">🗑</button>
    </td>
  </tr>`).join('');
}

function abrirModalFornecedor(){
  ['forn-id','forn-nome','forn-cnpj','forn-contato','forn-tel','forn-email','forn-obs'].forEach(id=>document.getElementById(id).value='');
  document.getElementById('modal-forn-titulo').textContent='🏭 Novo fornecedor';
  abrirModal('modal-fornecedor');
}

function editarFornecedor(id){
  const f=_fornecedores.find(x=>x.id===id);if(!f)return;
  document.getElementById('modal-forn-titulo').textContent='✏️ Editar fornecedor';
  document.getElementById('forn-id').value=f.id;
  document.getElementById('forn-nome').value=f.nome;
  document.getElementById('forn-cnpj').value=f.cnpj||'';
  document.getElementById('forn-contato').value=f.contato||'';
  document.getElementById('forn-tel').value=f.telefone||'';
  document.getElementById('forn-email').value=f.email||'';
  document.getElementById('forn-obs').value=f.obs||'';
  abrirModal('modal-fornecedor');
}

async function salvarFornecedor(){
  const id=document.getElementById('forn-id').value;
  const nome=document.getElementById('forn-nome').value.trim();
  if(!nome){toast('Informe o nome','vermelho');return;}
  const obj={
    nome,
    cnpj:document.getElementById('forn-cnpj').value.trim()||null,
    contato:document.getElementById('forn-contato').value.trim()||null,
    telefone:document.getElementById('forn-tel').value.trim()||null,
    email:document.getElementById('forn-email').value.trim()||null,
    obs:document.getElementById('forn-obs').value.trim()||null
  };
  const{error}=id
    ?await db.from('fornecedores').update(obj).eq('id',id)
    :await db.from('fornecedores').insert(obj);
  if(error){toast('Erro: '+error.message,'vermelho');return;}
  toast(id?'Fornecedor atualizado ✓':'Fornecedor cadastrado ✓','verde');
  await logAuditoria(id?'Fornecedor atualizado':'Fornecedor cadastrado', nome);
  fecharModal('modal-fornecedor');
  await carregar();
  if(_tabAtual==='fornecedores')renderFornecedores();
}

async function excluirFornecedor(id){
  if(!confirm('Excluir este fornecedor?'))return;
  const{error}=await db.from('fornecedores').delete().eq('id',id);
  if(error){toast('Erro ao excluir','vermelho');return;}
  toast('Fornecedor excluído');
  const fExcl=_fornecedores.find(f=>f.id===id);
  await logAuditoria('Fornecedor excluído', fExcl?.nome||id);
  await carregar();
  if(_tabAtual==='fornecedores')renderFornecedores();
}

// ── POPULAR SELECTS GLOBAIS ──
function popularSelects(){
  // Selects de produto nos modais de movimento
  const opts='<option value="">Selecione um produto...</option>'+_produtos.map(p=>`<option value="${p.id}">${escapeHtml(p.nome)}</option>`).join('');
  const movProd=document.getElementById('mov-produto');
  if(movProd)movProd.innerHTML=opts;
}

// ── EXPORT EXCEL ──
async function exportarEstoqueExcel(){
  // Buscar nomes dos pacientes vinculados às movimentações
  const pacIds=[...new Set(_movimentos.filter(m=>m.paciente_id).map(m=>m.paciente_id))];
  let pacMap={};
  if(pacIds.length){
    const{data:pacs}=await db.from('pacientes').select('id,nome').in('id',pacIds);
    if(pacs) pacs.forEach(p=>pacMap[p.id]=p.nome);
  }
  // Criar CSV com BOM para Excel reconhecer UTF-8
  const bom='\uFEFF';
  const sep=';';
  const linhas=[];
  linhas.push(['RELATÓRIO DE ESTOQUE — Clínica '+CLINICA_CONFIG.nome,'','','','','','','',''].join(sep));
  linhas.push(['Gerado em: '+new Date().toLocaleDateString('pt-BR')+' '+new Date().toLocaleTimeString('pt-BR'),'','','','','','','',''].join(sep));
  linhas.push([]);
  linhas.push(['PRODUTOS','','','','','','','',''].join(sep));
  linhas.push(['Produto','Categoria','Unidade','Qtd Atual','Estoque Mínimo','Status','Lote Atual','Fabricação','Validade','Fornecedor','Código','ANVISA','Fabricante'].join(sep));
  _produtos.forEach(p=>{
    const forn=_fornecedores.find(f=>f.id===p.fornecedor_id);
    const status=p.estoque_minimo>0&&p.quantidade<=p.estoque_minimo?'CRÍTICO':'OK';
    linhas.push([
      p.nome,
      p.categoria||'',
      p.unidade||'unidade',
      p.quantidade||0,
      p.estoque_minimo||0,
      status,
      p.lote_atual||'',
      p.fabricacao_atual?new Date(p.fabricacao_atual+'T12:00:00').toLocaleDateString('pt-BR'):'',
      p.validade_atual?new Date(p.validade_atual+'T12:00:00').toLocaleDateString('pt-BR'):'',
      forn?.nome||'',
      p.codigo||'',
      p.anvisa||'',
      p.fabricante||''
    ].join(sep));
  });
  linhas.push([]);
  linhas.push(['MOVIMENTAÇÕES','','','','','','','',''].join(sep));
  linhas.push(['Data','Produto','Tipo','Quantidade','Lote','Fabricação','Validade','Paciente','Observações'].join(sep));
  const tipoLabel={entrada:'Entrada',saida:'Saída',uso:'Uso em procedimento',descarte:'Descarte',ajuste:'Ajuste'};
  _movimentos.forEach(m=>{
    const prod=_produtos.find(p=>p.id===m.produto_id);
    const nomePac=m.paciente_id?pacMap[m.paciente_id]||'':'';
    linhas.push([
      m.criado_em?new Date(m.criado_em).toLocaleDateString('pt-BR'):'',
      prod?.nome||'',
      tipoLabel[m.tipo]||m.tipo,
      m.quantidade||0,
      m.lote||'',
      m.fabricacao?new Date(m.fabricacao+'T12:00:00').toLocaleDateString('pt-BR'):'',
      m.validade?new Date(m.validade+'T12:00:00').toLocaleDateString('pt-BR'):'',
      nomePac,
      m.obs||''
    ].join(sep));
  });
  const csv=bom+linhas.map(l=>Array.isArray(l)?'':l).join('\n');
  const blob=new Blob([csv],{type:'text/csv;charset=utf-8;'});
  const url=URL.createObjectURL(blob);
  const a=document.createElement('a');
  a.href=url;
  a.download=`estoque_${new Date().toISOString().split('T')[0]}.csv`;
  a.click();
  URL.revokeObjectURL(url);
  toast('Exportado com sucesso ✓','verde');
}

// ── FECHAR MODAIS AO CLICAR FORA ──
document.querySelectorAll('.mb').forEach(m=>{
  m.addEventListener('click',e=>{if(e.target===m)m.classList.remove('open');});
});

// ── INIT ──
(async()=>{ if(!(await exigirPermissao('estoque'))) return; carregar(); })();
