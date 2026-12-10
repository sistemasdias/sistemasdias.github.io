// Script principal de custohora.html. Estava inline no HTML; movido para arquivo para o navegador guardar em cache.
// Roda no mesmo ponto e na mesma ordem de antes (script clássico, sem defer). Depois de editar, rode: node tests/atualizar-versao-js.js
// ── Auth ──
const authData = JSON.parse(localStorage.getItem('clinica_auth')||'{}');
if(!authData.ok || authData.expires < Date.now()) window.location.href='login.html?r=custohora.html';

// ── Supabase ──
const sb = sbClient();

// ── Estado ──
let custosFixos=[], custosVariaveis=[], procedimentos=[];
let config={dias_semana:5,horas_dia:8,semanas_mes:4.33,perc_ociosidade:20,perc_overhead:15};
let todosProcedimentos=[]; // para autocomplete
let acIdx=-1;

// ── Init ──
async function init(){
  await Promise.all([carregarFixos(), carregarVariaveis(), carregarConfig(), carregarProcedimentos()]);
  recalcular();
}

// ── Carregar ──
async function carregarFixos(){
  const {data}=await sb.from('custos_fixos').select('*').eq('ativo',true).order('categoria');
  custosFixos=data||[]; renderFixos();
}
async function carregarVariaveis(){
  const {data}=await sb.from('custos_variaveis').select('*').eq('ativo',true);
  custosVariaveis=data||[]; renderVariaveis();
}
async function carregarConfig(){
  const {data}=await sb.from('config_custohorario').select('*').limit(1);
  if(data&&data.length){
    config=data[0];
    document.getElementById('c-dias').value=config.dias_semana;
    document.getElementById('c-horas').value=config.horas_dia;
    document.getElementById('c-ocio').value=config.perc_ociosidade;
    document.getElementById('c-over').value=config.perc_overhead;
  }
}
async function carregarProcedimentos(){
  // Busca procedimentos usados na agenda e em planos de tratamento
  try {
    const [r1, r2] = await Promise.all([
      sb.from('agenda').select('procedimento').not('procedimento','is',null).limit(200),
      sb.from('plano_itens').select('descricao').limit(200)
    ]);
    const set = new Set();
    (r1.data||[]).forEach(r=>{ if(r.procedimento) set.add(r.procedimento.trim()); });
    (r2.data||[]).forEach(r=>{ if(r.descricao) set.add(r.descricao.trim()); });
    todosProcedimentos = [...set].sort();
  } catch(e){ todosProcedimentos=[]; }
}

// ── Render Fixos ──
function categoriaLabel(c){
  return {infraestrutura:'Infra',utilidades:'Utilidades',pessoal:'Pessoal',
    administrativo:'Administrativo',equipamentos:'Equipamentos',outros:'Outros'}[c]||c;
}
function renderFixos(){
  const el=document.getElementById('lista-fixos');
  if(!custosFixos.length){el.innerHTML='<div class="emp">Nenhum custo cadastrado.</div>';atualizarTotalFixos();return;}
  el.innerHTML=custosFixos.map(c=>`
    <div class="irow">
      <span class="icat cat-${c.categoria}">${categoriaLabel(c.categoria)}</span>
      <span class="idesc">${esc(c.descricao)}</span>
      <span class="ival">R$ ${fmt(c.valor)}</span>
      <button class="bdel" onclick="deletarFixo('${c.id}')" title="Remover">✕</button>
    </div>`).join('');
  atualizarTotalFixos();
}
function renderVariaveis(){
  const el=document.getElementById('lista-variaveis');
  if(!custosVariaveis.length){el.innerHTML='<div class="emp">Nenhum insumo cadastrado.</div>';atualizarTotalVariaveis();return;}
  el.innerHTML=custosVariaveis.map(c=>`
    <div class="irow">
      <span class="icat cat-insumo">Insumo</span>
      <span class="idesc">${esc(c.descricao)}</span>
      <span class="ival">R$ ${fmt(c.valor_medio)}/mês</span>
      <button class="bdel" onclick="deletarVariavel('${c.id}')" title="Remover">✕</button>
    </div>`).join('');
  atualizarTotalVariaveis();
}

// ── Totais ──
function somaFixos(){return custosFixos.reduce((s,c)=>s+Number(c.valor),0);}
function somaVariaveis(){return custosVariaveis.reduce((s,c)=>s+Number(c.valor_medio),0);}
function atualizarTotalFixos(){document.getElementById('total-fixos').textContent='R$ '+fmt(somaFixos());recalcular();}
function atualizarTotalVariaveis(){document.getElementById('total-variaveis').textContent='R$ '+fmt(somaVariaveis());recalcular();}

// ── CRUD Fixos ──
async function adicionarFixo(){
  const desc=document.getElementById('f-desc').value.trim();
  const cat=document.getElementById('f-cat').value;
  const val=parseFloat(document.getElementById('f-val').value);
  if(!desc||isNaN(val)||val<0){toast('Preencha descrição e valor.','err');return;}
  const {data,error}=await sb.from('custos_fixos').insert([{descricao:desc,categoria:cat,valor:val}]).select();
  if(error){toast('Erro ao salvar.','err');return;}
  custosFixos.push(data[0]); renderFixos();
  document.getElementById('f-desc').value=''; document.getElementById('f-val').value='';
  toast('Custo adicionado!');
}
async function deletarFixo(id){
  await sb.from('custos_fixos').update({ativo:false}).eq('id',id);
  custosFixos=custosFixos.filter(c=>c.id!==id); renderFixos(); toast('Removido.');
}
function sugerirFixo(desc,cat){
  document.getElementById('f-desc').value=desc;
  document.getElementById('f-cat').value=cat;
  document.getElementById('f-val').focus();
}

// ── CRUD Variáveis ──
async function adicionarVariavel(){
  const desc=document.getElementById('v-desc').value.trim();
  const val=parseFloat(document.getElementById('v-val').value);
  if(!desc||isNaN(val)||val<0){toast('Preencha descrição e valor.','err');return;}
  const {data,error}=await sb.from('custos_variaveis').insert([{descricao:desc,unidade:'un',valor_medio:val}]).select();
  if(error){toast('Erro ao salvar.','err');return;}
  custosVariaveis.push(data[0]); renderVariaveis();
  document.getElementById('v-desc').value=''; document.getElementById('v-val').value='';
  toast('Insumo adicionado!');
}
async function deletarVariavel(id){
  await sb.from('custos_variaveis').update({ativo:false}).eq('id',id);
  custosVariaveis=custosVariaveis.filter(c=>c.id!==id); renderVariaveis(); toast('Removido.');
}
function sugerirVar(desc){
  document.getElementById('v-desc').value=desc;
  document.getElementById('v-val').focus();
}

// ── Config ──
async function salvarConfig(){
  const dados={
    dias_semana:parseInt(document.getElementById('c-dias').value),
    horas_dia:parseFloat(document.getElementById('c-horas').value),
    semanas_mes:4.33,
    perc_ociosidade:parseFloat(document.getElementById('c-ocio').value),
    perc_overhead:parseFloat(document.getElementById('c-over').value),
    updated_at:new Date().toISOString()
  };
  const {data:ex}=await sb.from('config_custohorario').select('id').limit(1);
  if(ex&&ex.length) await sb.from('config_custohorario').update(dados).eq('id',ex[0].id);
  else await sb.from('config_custohorario').insert([dados]);
  config={...config,...dados};
  toast('Configuração salva!');
  recalcular();
}

// ── Cálculo ──
function getCustoHora(){
  const dias=parseFloat(document.getElementById('c-dias').value)||config.dias_semana||5;
  const horas=parseFloat(document.getElementById('c-horas').value)||config.horas_dia||8;
  const semanas=config.semanas_mes||4.33;
  const ocio=(parseFloat(document.getElementById('c-ocio').value)||config.perc_ociosidade||20)/100;
  const over=(parseFloat(document.getElementById('c-over').value)||config.perc_overhead||15)/100;
  const horasBrutas=dias*horas*semanas;
  const horasProd=horasBrutas*(1-ocio);
  const totalMes=(somaFixos()+somaVariaveis())*(1+over);
  const custoHora=horasProd>0?totalMes/horasProd:0;
  return {custoHora,horasBrutas,horasProd,totalMes,dias,horas,ocio,over};
}

function recalcular(){
  const {custoHora,horasBrutas,horasProd,totalMes,dias,horas,ocio,over}=getCustoHora();
  const totalFixos=somaFixos(), totalVariaveis=somaVariaveis();

  document.getElementById('kpi-hora').textContent='R$ '+fmt(custoHora);
  document.getElementById('kpi-mes').textContent='R$ '+fmt(totalMes);
  document.getElementById('kpi-mes-sub').textContent=`Fixos R$ ${fmt(totalFixos)} + Variáveis R$ ${fmt(totalVariaveis)}`;
  document.getElementById('kpi-hprod').textContent=Math.round(horasProd)+'h';
  document.getElementById('kpi-hprod-sub').textContent=`${Math.round(horasBrutas)}h brutas × ${100-Math.round(ocio*100)}% aproveitamento`;
  const procDia=Math.floor(horas*(1-ocio)/(45/60));
  document.getElementById('kpi-proc-dia').textContent=procDia||'—';

  document.getElementById('ban-min').textContent='R$ '+fmt(custoHora);
  document.getElementById('ban-20').textContent='R$ '+fmt(custoHora*1.2);
  document.getElementById('ban-30').textContent='R$ '+fmt(custoHora*1.3);
  document.getElementById('ban-50').textContent='R$ '+fmt(custoHora*1.5);

  document.getElementById('resumo-agenda').innerHTML=
    `<strong>${dias}d × ${horas}h × 4,33 sem.</strong> = ${Math.round(horasBrutas)}h brutas/mês<br>`+
    `Descontando ${Math.round(ocio*100)}% ociosidade = <strong>${Math.round(horasProd)}h produtivas/mês</strong><br>`+
    `Overhead de ${Math.round(over*100)}% aplicado sobre os custos totais.`;

  renderDistribuicao(totalFixos+totalVariaveis);
  if(procedimentos.length) renderProcedimentos();
}

function renderDistribuicao(total){
  const el=document.getElementById('dist-bar');
  if(total===0){el.innerHTML='<div class="emp">Sem dados ainda.</div>';return;}
  const cats={};
  custosFixos.forEach(c=>{cats[c.categoria]=(cats[c.categoria]||0)+Number(c.valor);});
  if(custosVariaveis.length) cats['insumos']=custosVariaveis.reduce((s,c)=>s+Number(c.valor_medio),0);
  const cores={infraestrutura:'#3b82f6',utilidades:'#f59e0b',pessoal:'#8b5cf6',
    administrativo:'#06b6d4',equipamentos:'#10b981',outros:'#94a3b8',insumos:'#f97316'};
  const labels={infraestrutura:'Infraestrutura',utilidades:'Utilidades',pessoal:'Pessoal',
    administrativo:'Administrativo',equipamentos:'Equipamentos',outros:'Outros',insumos:'Insumos'};
  const ord=Object.entries(cats).sort((a,b)=>b[1]-a[1]);
  el.innerHTML=ord.map(([cat,val])=>{
    const pct=Math.round(val/total*100);
    return `<div class="ditem">
      <span class="dlbl">${labels[cat]||cat}</span>
      <div class="dtrack"><div class="dfill" style="width:${pct}%;background:${cores[cat]||'#94a3b8'}"></div></div>
      <span class="dpct">${pct}%</span>
      <span class="dval" style="color:${cores[cat]||'#94a3b8'}">R$ ${fmt(val)}</span>
    </div>`;
  }).join('');
}

// ── Procedimentos ──
function calcularProc(){
  const nome=document.getElementById('p-nome').value.trim();
  const min=parseInt(document.getElementById('p-min').value);
  if(!nome||isNaN(min)||min<1){toast('Preencha o procedimento e duração.','err');return;}
  const {custoHora}=getCustoHora();
  const custo=custoHora*(min/60);
  procedimentos.unshift({nome,min,custo});
  renderProcedimentos();
  document.getElementById('p-nome').value='';
  document.getElementById('p-min').value='';
  fecharAc();
}
function addProc(nome,min){
  document.getElementById('p-nome').value=nome;
  document.getElementById('p-min').value=min;
  calcularProc();
}
function renderProcedimentos(){
  const el=document.getElementById('proc-resultados');
  if(!procedimentos.length){el.innerHTML='';return;}
  el.innerHTML=`
    <div class="proc-row header">
      <span>Procedimento</span><span>Duração</span>
      <span>Mín (custo)</span><span>+30%</span><span>+50%</span>
    </div>`+
    procedimentos.slice(0,10).map(p=>`
    <div class="proc-row">
      <span style="font-weight:600;font-size:13px">${esc(p.nome)}</span>
      <span class="pmin">${p.min}min</span>
      <span class="pmin-val">R$ ${fmt(p.custo)}</span>
      <span class="p30">R$ ${fmt(p.custo*1.3)}</span>
      <span class="p50">R$ ${fmt(p.custo*1.5)}</span>
    </div>`).join('');
}

// ── Autocomplete procedimentos ──
function acProc(q){
  acIdx=-1;
  const list=document.getElementById('ac-list');
  if(!q||q.length<2){list.classList.remove('show');return;}
  const ql=q.toLowerCase();
  const matches=todosProcedimentos.filter(p=>p.toLowerCase().includes(ql)).slice(0,8);
  if(!matches.length){list.classList.remove('show');return;}
  list.innerHTML=matches.map((m,i)=>{
    const hi=m.replace(new RegExp(`(${q.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')})`, 'gi'),'<mark>$1</mark>');
    return `<div class="ac-item" data-idx="${i}" data-val="${esc(m)}" onmousedown="selecionarAc('${esc(m)}')">${hi}</div>`;
  }).join('');
  list.classList.add('show');
}
function selecionarAc(val){
  document.getElementById('p-nome').value=val;
  fecharAc();
  document.getElementById('p-min').focus();
}
function fecharAc(){document.getElementById('ac-list').classList.remove('show');acIdx=-1;}
function acKey(e){
  const items=document.querySelectorAll('.ac-item');
  if(!items.length)return;
  if(e.key==='ArrowDown'){e.preventDefault();acIdx=Math.min(acIdx+1,items.length-1);}
  else if(e.key==='ArrowUp'){e.preventDefault();acIdx=Math.max(acIdx-1,0);}
  else if(e.key==='Enter'&&acIdx>=0){e.preventDefault();selecionarAc(items[acIdx].dataset.val);return;}
  else if(e.key==='Escape'){fecharAc();return;}
  items.forEach((it,i)=>it.classList.toggle('sel',i===acIdx));
}
document.addEventListener('click',e=>{if(!e.target.closest('.ac-wrap'))fecharAc();});

// ── Utilitários ──
function fmt(v){return Number(v).toLocaleString('pt-BR',{minimumFractionDigits:2,maximumFractionDigits:2});}
function esc(s){if(!s)return '';return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');}
let toastT;
function toast(msg,tipo='ok'){
  const el=document.getElementById('toast');
  el.textContent=(tipo==='err'?'⚠️ ':'✅ ')+msg;
  el.className='toast show '+(tipo==='err'?'err':'ok');
  clearTimeout(toastT);
  toastT=setTimeout(()=>el.classList.remove('show'),2500);
}

(async()=>{ if(!(await exigirPermissao('custohora'))) return; init(); })();
