// Script principal de financas.html. Estava inline no HTML; movido para arquivo para o navegador guardar em cache.
// Roda no mesmo ponto e na mesma ordem de antes (script clássico, sem defer). Depois de editar, rode: node tests/atualizar-versao-js.js
const SUPABASE_URL = 'https://nathaeuqbeqlvkftbmes.supabase.co';
const SUPABASE_KEY = 'sb_publishable_Vfc0LObDm13-g74oZ6-xXg_gb5bbtYn';
const sb = supabase.createClient(SUPABASE_URL, SUPABASE_KEY);

const $  = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const brl = n => (Number(n)||0).toLocaleString('pt-BR',{style:'currency',currency:'BRL'});
const MES = ['janeiro','fevereiro','março','abril','maio','junho','julho','agosto','setembro','outubro','novembro','dezembro'];
const MES3 = ['jan','fev','mar','abr','mai','jun','jul','ago','set','out','nov','dez'];
const num = t => { const s=String(t||'').replace(/[^\d,.-]/g,'').replace(/\.(?=\d{3}\b)/g,'').replace(',','.'); const v=parseFloat(s); return isNaN(v)?0:v; };
const hoje = () => new Date();
const comp = d => `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-01`;
const ymd  = d => `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
const mesAno = d => MES[d.getMonth()].charAt(0).toUpperCase()+MES[d.getMonth()].slice(1)+' de '+d.getFullYear();

let EU=null, MEMBROS=[], CARTOES=[], REF=new Date(), REF_EX=new Date(), PARC=1;

function toast(msg){ const t=document.createElement('div'); t.className='toast'; t.textContent=msg;
  document.body.appendChild(t); setTimeout(()=>t.remove(),2600); }

/* ---------------- sessão ---------------- */
$('#btEntrar').onclick = async () => {
  const b=$('#btEntrar'); b.disabled=true; $('#loginErro').textContent='';
  const {error} = await sb.auth.signInWithPassword({email:$('#em').value.trim(), password:$('#pw').value});
  b.disabled=false;
  if(error){ $('#loginErro').textContent='E-mail ou senha não conferem.'; return; }
  iniciar();
};
$('#pw').addEventListener('keydown', e => { if(e.key==='Enter') $('#btEntrar').click(); });
$('#btSair').onclick = async () => { await sb.auth.signOut(); location.reload(); };

async function iniciar(){
  const {data:{user}} = await sb.auth.getUser();
  if(!user) return;
  const {data:eu} = await sb.from('fin_membros').select('*').eq('user_id', user.id).maybeSingle();
  if(!eu){ $('#loginErro').textContent='Esta conta ainda não está cadastrada como pessoa da família.'; await sb.auth.signOut(); return; }
  EU = eu;
  $('#login').classList.add('hide'); $('#app').classList.remove('hide'); $('#nav').classList.remove('hide');
  $('#fData').value = ymd(hoje());
  montarParcelas();
  await carregarBase();
  await Promise.all([renderFatura(), renderExtrato()]);
}

async function carregarBase(){
  const [m,c] = await Promise.all([
    sb.from('fin_membros').select('*').eq('ativo',true).order('nome'),
    sb.from('fin_cartoes').select('*').eq('ativo',true).order('apelido')
  ]);
  MEMBROS = m.data||[]; CARTOES = c.data||[];

  const opMem = MEMBROS.map(x=>`<option value="${x.id}">${x.nome}</option>`).join('');
  $('#fMembro').innerHTML = opMem;
  $('#fMembro').value = EU.id;
  $('#fMembro').disabled = !EU.admin;
  $('#exMembro').innerHTML = `<option value="">Todo mundo</option>`+opMem;
  const opCar = `<option value="">Sem cartão</option>`+CARTOES.map(x=>`<option value="${x.id}">${x.apelido}</option>`).join('');
  $('#fCartao').innerHTML = opCar; $('#mCartao').innerHTML = opCar;
  if(EU.cartao_padrao_id) $('#fCartao').value = EU.cartao_padrao_id;
  else if(CARTOES.length===1) $('#fCartao').value = CARTOES[0].id;
  renderAjustes();
}

/* ---------------- abas ---------------- */
$$('#nav button').forEach(b => b.onclick = () => {
  $$('#nav button').forEach(x=>x.removeAttribute('aria-current'));
  b.setAttribute('aria-current','page');
  $$('.tab').forEach(t=>t.classList.add('hide'));
  $('#tab-'+b.dataset.tab).classList.remove('hide');
  window.scrollTo(0,0);
});

/* ---------------- fatura ---------------- */
$('#mesAnt').onclick  = () => { REF.setMonth(REF.getMonth()-1); renderFatura(); };
$('#mesProx').onclick = () => { REF.setMonth(REF.getMonth()+1); renderFatura(); };

async function renderFatura(){
  const c = comp(REF);
  $('#mesTit').childNodes[0].nodeValue = mesAno(REF);

  const {data:rows} = await sb.from('fin_vw_parcelas').select('*').eq('competencia', c);
  const lista = rows||[];
  const total = lista.reduce((s,r)=>s+Number(r.valor),0);
  $('#fatTotal').textContent = brl(total);

  const venc = lista.length ? new Date(lista[0].vencimento+'T12:00:00') : null;
  $('#mesSub').textContent = venc ? 'vence em '+venc.toLocaleDateString('pt-BR') : '';
  $('#fatCap').textContent = lista.length
    ? `${lista.length} ${lista.length===1?'lançamento':'lançamentos'} nesta fatura`
    : 'nenhum gasto lançado neste mês';

  // por pessoa
  const pm = {};
  lista.forEach(r => { pm[r.membro_id] = pm[r.membro_id] || {nome:r.membro, cor:r.membro_cor, v:0};
                       pm[r.membro_id].v += Number(r.valor); });
  const pessoas = Object.values(pm).sort((a,b)=>b.v-a.v);
  $('#fatBarra').innerHTML = pessoas.map(p =>
    `<span style="width:${total?(p.v/total*100):0}%;background:${p.cor}"></span>`).join('');
  $('#fatPessoas').innerHTML = pessoas.length ? pessoas.map(p => `
    <div class="pessoa">
      <i class="dot" style="background:${p.cor}"></i>
      <span class="n">${p.nome}</span>
      <span class="p num">${total?Math.round(p.v/total*100):0}%</span>
      <span class="v num">${brl(p.v)}</span>
    </div>`).join('') : '';

  // a vencer
  const {data:fut} = await sb.from('fin_parcelas').select('competencia,valor').gt('competencia', c);
  const agr = {};
  (fut||[]).forEach(r => agr[r.competencia] = (agr[r.competencia]||0)+Number(r.valor));
  const meses = Object.keys(agr).sort().slice(0,6);
  const totFut = Object.values(agr).reduce((s,v)=>s+v,0);
  if(meses.length){
    $('#secFuturo').classList.remove('hide');
    $('#futuroTot').textContent = '· '+brl(totFut)+' no total';
    const max = Math.max(...meses.map(m=>agr[m]));
    $('#futuro').innerHTML = meses.map(m => {
      const d = new Date(m+'T12:00:00');
      return `<div class="fcol">
        <em class="num">${Math.round(agr[m])}</em>
        <i style="height:${Math.max(4,agr[m]/max*54)}px"></i>
        <b>${MES3[d.getMonth()]}</b></div>`;
    }).join('');
  } else $('#secFuturo').classList.add('hide');

  // categorias
  const pc = {};
  lista.forEach(r => { const k=(r.categoria_emoji||'📦')+' '+(r.categoria||'Outros');
                       pc[k]=(pc[k]||0)+Number(r.valor); });
  const cats = Object.entries(pc).sort((a,b)=>b[1]-a[1]);
  if(cats.length){
    $('#secCat').classList.remove('hide');
    const max = cats[0][1];
    $('#cats').innerHTML = cats.map(([k,v]) => `
      <div class="cat">
        <span class="n">${k}</span>
        <span class="bar"><i style="width:${v/max*100}%"></i></span>
        <span class="v num">${brl(v)}</span>
      </div>`).join('');
  } else $('#secCat').classList.add('hide');
}

/* ---------------- lançar ---------------- */
function montarParcelas(){
  $('#fParc').innerHTML = [1,2,3,4,5,6,10,12].map(n =>
    `<button type="button" data-n="${n}" aria-pressed="${n===1}">${n}x</button>`).join('');
  $$('#fParc button').forEach(b => b.onclick = () => {
    PARC = +b.dataset.n;
    $$('#fParc button').forEach(x=>x.setAttribute('aria-pressed', x===b));
    previa();
  });
}
['#fValor','#fData','#fCartao'].forEach(s => $(s).addEventListener('input', previa));

function previa(){
  const v = num($('#fValor').value);
  if(!v){ $('#fPrevia').textContent = 'Preencha o valor para ver como cai na fatura.'; return; }
  const cart = CARTOES.find(c=>c.id===$('#fCartao').value);
  const d = new Date(($('#fData').value||ymd(hoje()))+'T12:00:00');
  let mes = new Date(d.getFullYear(), d.getMonth(), 1);
  if(cart && cart.dia_fechamento && d.getDate() > cart.dia_fechamento) mes.setMonth(mes.getMonth()+1);
  const p = (v/PARC);
  $('#fPrevia').innerHTML = PARC === 1
    ? `Entra inteiro na fatura de <b>${MES[mes.getMonth()]}</b> · <b>${brl(v)}</b>`
    : `<b>${PARC}x de ${brl(p)}</b> · primeira em <b>${MES[mes.getMonth()]}</b>, última em <b>${MES[(mes.getMonth()+PARC-1)%12]}</b>`;
}

$('#btSalvar').onclick = async () => {
  const desc = $('#fDesc').value.trim(), valor = num($('#fValor').value);
  $('#fErro').textContent='';
  if(!desc){ $('#fErro').textContent='Escreva o que foi comprado.'; return; }
  if(valor<=0){ $('#fErro').textContent='Informe um valor maior que zero.'; return; }
  const b=$('#btSalvar'); b.disabled=true;
  const {error} = await sb.from('fin_lancamentos').insert({
    membro_id: $('#fMembro').value, cartao_id: $('#fCartao').value || null,
    descricao: desc, valor_total: valor, parcelas: PARC,
    data_compra: $('#fData').value || ymd(hoje()), origem:'manual'
  });
  b.disabled=false;
  if(error){ $('#fErro').textContent='Não deu para salvar: '+error.message; return; }
  $('#fDesc').value=''; $('#fValor').value=''; PARC=1; montarParcelas(); previa();
  toast('Gasto lançado');
  renderFatura(); renderExtrato();
};

/* ---------------- extrato ---------------- */
$('#exAnt').onclick  = () => { REF_EX.setMonth(REF_EX.getMonth()-1); renderExtrato(); };
$('#exProx').onclick = () => { REF_EX.setMonth(REF_EX.getMonth()+1); renderExtrato(); };
$('#exMembro').onchange = renderExtrato;

async function renderExtrato(){
  $('#exTit').textContent = mesAno(REF_EX);
  let q = sb.from('fin_vw_parcelas').select('*').eq('competencia', comp(REF_EX)).order('data_compra',{ascending:false});
  if($('#exMembro').value) q = q.eq('membro_id', $('#exMembro').value);
  const {data} = await q;
  const rows = data||[];
  if(!rows.length){ $('#exLista').innerHTML = '<p class="vazio">Nenhum lançamento neste mês para esse filtro.</p>'; return; }
  $('#exLista').innerHTML = rows.map(r => {
    const d = new Date(r.data_compra+'T12:00:00');
    const podeApagar = EU.admin || r.membro_id === EU.id;
    return `<div class="lanc">
      <span class="em">${r.categoria_emoji||'📦'}</span>
      <span class="mid">
        <span class="d">${r.descricao}</span>
        <span class="s"><i style="background:${r.membro_cor}"></i>${r.membro} · ${d.toLocaleDateString('pt-BR',{day:'2-digit',month:'2-digit'})}${r.cartao?' · '+r.cartao:''}${r.origem==='whatsapp'?' · zap':''}</span>
      </span>
      <span class="r">
        <b class="num">${brl(r.valor)}</b>
        ${r.total_parcelas>1?`<u class="num">${r.numero}/${r.total_parcelas} de ${brl(r.valor_total)}</u>`:''}
      </span>
      ${podeApagar?`<button class="x" data-del="${r.lancamento_id}" aria-label="Apagar">×</button>`:''}
    </div>`;
  }).join('');
  $$('#exLista [data-del]').forEach(b => b.onclick = async () => {
    if(!confirm('Apagar este lançamento? Se for parcelado, todas as parcelas somem.')) return;
    const {error} = await sb.from('fin_lancamentos').delete().eq('id', b.dataset.del);
    if(error){ toast('Não deu para apagar'); return; }
    toast('Lançamento apagado'); renderFatura(); renderExtrato();
  });
}

/* ---------------- ajustes ---------------- */
function renderAjustes(){
  $('#listaCartoes').innerHTML = CARTOES.length ? CARTOES.map(c => `
    <div class="item">
      <span class="dot" style="background:${c.cor};width:14px;height:22px;border-radius:4px"></span>
      <span class="mid"><span class="t">${c.apelido}</span>
        <span class="s">fecha dia ${c.dia_fechamento||'—'} · vence dia ${c.dia_vencimento||'—'}${c.limite?' · limite '+brl(c.limite):''}</span></span>
    </div>`).join('') : '<p class="vazio">Nenhum cartão cadastrado. Sem cartão, o gasto entra na fatura do próprio mês da compra.</p>';

  $('#listaMembros').innerHTML = MEMBROS.map(m => `
    <div class="item">
      <span class="dot" style="background:${m.cor};width:14px;height:22px;border-radius:4px"></span>
      <span class="mid"><span class="t">${m.nome}${m.admin?' <span class="chip">admin</span>':''}</span>
        <span class="s">${m.telefone ? m.telefone : 'sem WhatsApp cadastrado'}</span></span>
    </div>`).join('');

  const so = EU.admin;
  $('#btNovoCartao').classList.toggle('hide', !so);
  $('#btNovoMembro').classList.toggle('hide', !so);
}
$('#btNovoCartao').onclick = () => { $('#formCartao').classList.toggle('hide'); $('#btNovoCartao').classList.add('hide'); };
$('#btNovoMembro').onclick = () => { $('#formMembro').classList.toggle('hide'); $('#btNovoMembro').classList.add('hide'); };

$('#btSalvarCartao').onclick = async () => {
  const ap = $('#cApelido').value.trim();
  if(!ap){ toast('Dê um apelido ao cartão'); return; }
  const {error} = await sb.from('fin_cartoes').insert({
    apelido: ap, dia_fechamento: +$('#cFech').value||null, dia_vencimento: +$('#cVenc').value||null,
    limite: num($('#cLim').value)||null
  });
  if(error){ toast('Erro: '+error.message); return; }
  $('#cApelido').value=''; $('#cLim').value='';
  $('#formCartao').classList.add('hide'); $('#btNovoCartao').classList.remove('hide');
  toast('Cartão salvo'); await carregarBase();
};

$('#btSalvarMembro').onclick = async () => {
  const nome = $('#mNome').value.trim();
  if(!nome){ toast('Informe o nome'); return; }
  const tel = $('#mTel').value.replace(/\D/g,'');
  const {error} = await sb.from('fin_membros').insert({
    nome, telefone: tel ? (tel.length<=11 ? '55'+tel : tel) : null,
    cor: $('#mCor').value, cartao_padrao_id: $('#mCartao').value || null
  });
  if(error){ toast('Erro: '+error.message); return; }
  $('#mNome').value=''; $('#mTel').value='';
  $('#formMembro').classList.add('hide'); $('#btNovoMembro').classList.remove('hide');
  toast('Pessoa cadastrada'); await carregarBase();
};

/* ---------------- start ---------------- */
sb.auth.getSession().then(({data}) => { if(data.session) iniciar(); });
