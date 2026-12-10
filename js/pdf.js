// Script principal de pdf.html. Estava inline no HTML; movido para arquivo para o navegador guardar em cache.
// Roda no mesmo ponto e na mesma ordem de antes (script clássico, sem defer). Depois de editar, rode: node tests/atualizar-versao-js.js
// ── Estado global ──
var PAC = null;        // paciente selecionado
var PACS = [];         // lista de pacientes
var TIPO = 'ficha';    // tipo de documento
var CFG = {};          // config da clínica
var TOKEN = '';        // access token

// ── Utilitários ──
function fmt(v){return Number(v||0).toLocaleString('pt-BR',{minimumFractionDigits:2,maximumFractionDigits:2});}
function esc(s){if(!s)return '';return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');}
function dt(s){if(!s)return '—';var p=s.split('T')[0].split('-');return p[2]+'/'+p[1]+'/'+p[0];}
function dtHoje(){return dt(new Date().toISOString());}
function anos(s){if(!s)return '';var n=new Date(),b=new Date(s),a=n.getFullYear()-b.getFullYear();if(n<new Date(n.getFullYear(),b.getMonth(),b.getDate()))a--;return a+' anos';}
function toast(m,t){var e=document.getElementById('toast');e.textContent=m;e.className='toast show '+(t||'ok');setTimeout(function(){e.classList.remove('show');},3000);}

// ── Fetch autenticado ──
function api(tabela, qs){
  return fetch(SB_URL+'/rest/v1/'+tabela+'?'+qs, {
    headers:{'apikey':SB_KEY,'Authorization':'Bearer '+TOKEN}
  }).then(function(r){return r.json();});
}

// ── Busca de paciente ──
function norm(s){return (s||'').toLowerCase().replace(/[áàãâä]/g,'a').replace(/[éèêë]/g,'e').replace(/[íìîï]/g,'i').replace(/[óòõôö]/g,'o').replace(/[úùûü]/g,'u').replace(/ç/g,'c');}

var _buscarTimer=null;
function buscar(q){
  var lista=document.getElementById('busca-lista');
  if(!q||q.length<2){lista.classList.remove('show');return;}
  
  // Sempre busca no servidor para garantir resultado correto
  lista.innerHTML='<div class="busca-item"><span style="color:var(--ct)">🔍 Buscando...</span></div>';
  lista.classList.add('show');
  clearTimeout(_buscarTimer);
  _buscarTimer=setTimeout(function(){
    if(!TOKEN){lista.innerHTML='<div class="busca-item"><span style="color:var(--vermelho)">Aguarde, conectando...</span></div>';return;}
    fetch(SB_URL+'/rest/v1/pacientes?select=id,nome,telefone,data_nascimento&nome=ilike.%25'+encodeURIComponent(q)+'%25&order=nome&limit=8',{
      headers:{'apikey':SB_KEY,'Authorization':'Bearer '+TOKEN}
    }).then(function(r){return r.json();}).then(function(d){
      if(Array.isArray(d)){mostrarResultados(d,lista);}
    }).catch(function(){lista.innerHTML='<div class="busca-item"><span style="color:var(--vermelho)">Erro na busca.</span></div>';});
  },400);
}

function mostrarResultados(res,lista){
  if(!res.length){lista.innerHTML='<div class="busca-item"><span style="color:var(--ct)">Nenhum paciente encontrado.</span></div>';lista.classList.add('show');return;}
  lista.innerHTML=res.map(function(p,i){return '<div class="busca-item" data-i="'+i+'"><strong>'+esc(p.nome)+'</strong><span>'+(p.telefone||'Sem telefone')+(p.data_nascimento?' · '+dt(p.data_nascimento):'')+'</span></div>';}).join('');
  lista.querySelectorAll('.busca-item').forEach(function(el,i){
    el.addEventListener('mousedown',function(e){e.preventDefault();selPac(res[i]);});
    el.addEventListener('touchend',function(e){e.preventDefault();selPac(res[i]);});
  });
  lista.classList.add('show');
}

function selPac(p){
  PAC=p;
  document.getElementById('pac-av').textContent=(p.nome||'?').split(' ').map(function(w){return w[0]||'';}).join('').slice(0,2).toUpperCase();
  document.getElementById('pac-nome-sel').textContent=p.nome;
  var m=[];if(p.telefone)m.push(p.telefone);if(p.data_nascimento)m.push(dt(p.data_nascimento));
  document.getElementById('pac-meta-sel').textContent=m.join(' · ')||'—';
  document.getElementById('pac-sel').style.display='flex';
  document.getElementById('busca-wrap').style.display='none';
  document.getElementById('busca-lista').classList.remove('show');
  document.getElementById('btn-gerar').disabled=false;
}

function trocar(){
  PAC=null;
  document.getElementById('pac-sel').style.display='none';
  document.getElementById('busca-wrap').style.display='block';
  document.getElementById('busca-input').value='';
  document.getElementById('busca-lista').classList.remove('show');
  document.getElementById('btn-gerar').disabled=true;
  document.getElementById('preview-wrap').classList.remove('show');
}

document.addEventListener('click',function(e){if(!e.target.closest('.busca-wrap'))document.getElementById('busca-lista').classList.remove('show');});

// ── Tipo de documento ──
function setTipo(t){
  TIPO=t;
  ['ficha','orcamento','recibo'].forEach(function(x){
    document.getElementById('btn-'+x).classList.toggle('active',x===t);
    document.getElementById('opcoes-'+x).style.display=x===t?'block':'none';
  });
  document.getElementById('hdr-titulo').textContent={ficha:'🗂️ Ficha do paciente',orcamento:'📋 Orçamento',recibo:'🧾 Recibo'}[t];
  document.getElementById('preview-wrap').classList.remove('show');
}

// ── Gerar documento ──
function gerar(){
  if(!PAC){toast('Selecione um paciente.','err');return;}
  var btn=document.getElementById('btn-gerar');
  btn.disabled=true;btn.textContent='⏳ Gerando...';
  var p;
  if(TIPO==='ficha') p=gerarFicha();
  else if(TIPO==='orcamento') p=gerarOrcamento();
  else p=gerarRecibo();
  p.then(function(){
    document.getElementById('preview-wrap').classList.add('show');
    document.getElementById('preview-wrap').scrollIntoView({behavior:'smooth'});
    btn.disabled=false;btn.textContent='📄 Gerar documento';
  }).catch(function(e){
    toast('Erro: '+e.message,'err');
    btn.disabled=false;btn.textContent='📄 Gerar documento';
  });
}

// ── FICHA ──
function gerarFicha(){
  var pac=PAC;
  var opts={
    dados:document.getElementById('opt-dados').checked,
    consultas:document.getElementById('opt-consultas').checked,
    plano:document.getElementById('opt-plano').checked,
    fin:document.getElementById('opt-financeiro').checked
  };
  var promises=[
    opts.consultas?api('agenda','select=data,hora,procedimento,status&paciente_id=eq.'+pac.id+'&order=data.desc&limit=20'):Promise.resolve([]),
    opts.plano?api('planos_tratamento','select=id,criado_em,status,obs,validade,condicoes_pagamento,plano_itens(procedimento,valor,status)&paciente_id=eq.'+pac.id+'&order=criado_em.desc&limit=5'):Promise.resolve([]),
    opts.fin?api('financeiro','select=descricao,valor,tipo,status,data_vencimento&paciente_id=eq.'+pac.id+'&order=data_vencimento.desc&limit=20'):Promise.resolve([])
  ];
  return Promise.all(promises).then(function(rs){
    var cons=Array.isArray(rs[0])?rs[0]:[];
    var planos=Array.isArray(rs[1])?rs[1]:[];
    var fin=Array.isArray(rs[2])?rs[2]:[];
    var html=cabecalho('FICHA DO PACIENTE')+'<div class="doc-body">';
    if(opts.dados){
      html+='<div class="doc-section"><div class="doc-section-title">Dados pessoais</div><div class="doc-grid">';
      html+='<div class="doc-field"><div class="doc-field-label">Nome</div><div class="doc-field-value">'+esc(pac.nome)+'</div></div>';
      html+='<div class="doc-field"><div class="doc-field-label">Telefone</div><div class="doc-field-value">'+(pac.telefone||'—')+'</div></div>';
      html+='<div class="doc-field"><div class="doc-field-label">Nascimento</div><div class="doc-field-value">'+(pac.data_nascimento?dt(pac.data_nascimento)+' ('+anos(pac.data_nascimento)+')':'—')+'</div></div>';
      html+='<div class="doc-field"><div class="doc-field-label">Emissão</div><div class="doc-field-value">'+dtHoje()+'</div></div>';
      html+='</div></div>';
    }
    if(opts.consultas&&cons.length){
      html+='<div class="doc-section"><div class="doc-section-title">Histórico de consultas</div>';
      html+='<table class="doc-table"><tr><th>Data</th><th>Horário</th><th>Procedimento</th><th>Status</th></tr>';
      cons.forEach(function(c){html+='<tr><td>'+dt(c.data)+'</td><td>'+(c.hora||'—')+'</td><td>'+esc(c.procedimento||'—')+'</td><td>'+(c.status||'—')+'</td></tr>';});
      html+='</table></div>';
    }
    if(opts.plano&&planos.length){
      html+='<div class="doc-section"><div class="doc-section-title">Planos de tratamento</div>';
      planos.forEach(function(pl){
        html+='<div style="margin-bottom:1rem"><div style="font-size:12px;color:var(--ct);margin-bottom:.5rem">Plano de '+dt(pl.criado_em)+' — '+(pl.status||'ativo')+'</div>';
        if(pl.plano_itens&&pl.plano_itens.length){
          html+='<table class="doc-table"><tr><th>Procedimento</th><th>Valor</th><th>Status</th></tr>';
          pl.plano_itens.forEach(function(it){html+='<tr><td>'+esc(it.procedimento||'—')+'</td><td>'+(it.valor?'R$ '+fmt(it.valor):'—')+'</td><td>'+(it.status||'—')+'</td></tr>';});
          html+='</table>';
        }
        if(pl.obs)html+='<div class="doc-obs">'+esc(pl.obs)+'</div>';
        html+='</div>';
      });
      html+='</div>';
    }
    if(opts.fin&&fin.length){
      html+='<div class="doc-section"><div class="doc-section-title">Histórico financeiro</div>';
      html+='<table class="doc-table"><tr><th>Descrição</th><th>Tipo</th><th>Valor</th><th>Vencimento</th><th>Status</th></tr>';
      fin.forEach(function(f){html+='<tr><td>'+esc(f.descricao||'—')+'</td><td>'+(f.tipo||'—')+'</td><td>R$ '+fmt(f.valor)+'</td><td>'+dt(f.data_vencimento)+'</td><td>'+(f.status||'—')+'</td></tr>';});
      html+='</table></div>';
    }
    html+=assinatura()+rodape()+'</div>';
    document.getElementById('doc-preview').innerHTML=html;
  });
}

// ── ORÇAMENTO ──
function gerarOrcamento(){
  var pac=PAC;
  return api('planos_tratamento','select=id,criado_em,obs,validade,condicoes_pagamento,plano_itens(procedimento,valor)&paciente_id=eq.'+pac.id+'&order=criado_em.desc&limit=1')
  .then(function(planos){
    var pl=Array.isArray(planos)&&planos[0]?planos[0]:null;
    var itens=pl&&pl.plano_itens?pl.plano_itens:[];
    var total=itens.reduce(function(s,i){return s+Number(i.valor||0);},0);
    var val=Number(document.getElementById('opt-validade').value||30);
    var forma=document.getElementById('opt-forma').value;
    // Só usa pl.obs se o usuário não digitou nada E se não for apenas lista de procedimentos
    var obsManual=document.getElementById('opt-obs-orc').value.trim();
    var obsPlano=pl&&pl.obs?pl.obs.trim():'';
    var procNomes=itens.map(function(it){return(it.procedimento||'').toLowerCase().trim();});
    var partes=obsPlano.toLowerCase().split(/[+\n,;]/).map(function(s){return s.trim();}).filter(Boolean);
    var obsEhRedundante=obsPlano&&procNomes.length>0&&procNomes.every(function(p){return partes.some(function(pt){return pt.includes(p)||p.includes(pt);});});
    var obs=obsManual||(obsEhRedundante?'':obsPlano);
    var cond=pl&&pl.condicoes_pagamento?pl.condicoes_pagamento:'';

    var dtVal=new Date();dtVal.setDate(dtVal.getDate()+val);
    var html=cabecalho('ORÇAMENTO')+'<div class="doc-body">';
    html+='<div class="doc-section"><div class="doc-section-title">Dados do paciente</div><div class="doc-grid">';
    html+='<div class="doc-field"><div class="doc-field-label">Nome</div><div class="doc-field-value">'+esc(pac.nome)+'</div></div>';
    html+='<div class="doc-field"><div class="doc-field-label">Telefone</div><div class="doc-field-value">'+(pac.telefone||'—')+'</div></div>';
    html+='<div class="doc-field"><div class="doc-field-label">Emissão</div><div class="doc-field-value">'+dtHoje()+'</div></div>';
    html+='<div class="doc-field"><div class="doc-field-label">Válido até</div><div class="doc-field-value">'+dt(dtVal.toISOString())+'</div></div>';
    html+='</div></div>';
    if(itens.length){
      html+='<div class="doc-section"><div class="doc-section-title">Procedimentos</div>';
      html+='<table class="doc-table"><tr><th>#</th><th>Procedimento</th><th style="text-align:right">Valor</th></tr>';
      itens.forEach(function(it,i){html+='<tr><td style="width:40px;color:var(--ct)">'+(i+1)+'</td><td>'+esc(it.procedimento||'—')+'</td><td style="text-align:right;font-weight:600">R$ '+fmt(it.valor||0)+'</td></tr>';});
      html+='</table>';
      html+='<div class="doc-total"><div class="doc-total-box"><div class="doc-total-label">Total</div><div class="doc-total-valor">R$ '+fmt(total)+'</div>'+(forma?'<div style="font-size:11px;color:var(--ct)">'+esc(forma)+'</div>':'')+'</div></div>';
      html+='</div>';
    }
    if(obs)html+='<div class="doc-obs"><strong>Observações:</strong> '+esc(obs)+'</div>';
    if(cond)html+='<div class="doc-obs" style="margin-top:.5rem"><strong>Condições de pagamento:</strong> '+esc(cond)+'</div>';
    html+=assinatura('Paciente','Profissional')+rodape()+'</div>';
    document.getElementById('doc-preview').innerHTML=html;
  });
}

// ── RECIBO ──
function gerarRecibo(){
  var pac=PAC;
  var serv=document.getElementById('opt-servico').value||'Consulta / Procedimento';
  var val=parseFloat(document.getElementById('opt-valor-rec').value)||0;
  var forma=document.getElementById('opt-forma-rec').value;
  var data=document.getElementById('opt-data-rec').value;
  var obs=document.getElementById('opt-obs-rec').value;
  var num='REC-'+Date.now().toString().slice(-6);
  var html=cabecalho('RECIBO DE PAGAMENTO')+'<div class="doc-body">';
  html+='<div style="text-align:center;margin-bottom:1.5rem"><div style="font-size:36px;font-weight:700;color:var(--verde-e)">R$ '+fmt(val)+'</div><div style="font-size:13px;color:var(--ct)">Valor recebido</div><div style="font-size:11px;color:var(--ct)">'+num+'</div></div>';
  html+='<div class="doc-section"><div class="doc-section-title">Dados do pagamento</div><div class="doc-grid">';
  html+='<div class="doc-field"><div class="doc-field-label">Pagador</div><div class="doc-field-value">'+esc(pac.nome)+'</div></div>';
  html+='<div class="doc-field"><div class="doc-field-label">Serviço</div><div class="doc-field-value">'+esc(serv)+'</div></div>';
  html+='<div class="doc-field"><div class="doc-field-label">Forma de pagamento</div><div class="doc-field-value">'+esc(forma)+'</div></div>';
  html+='<div class="doc-field"><div class="doc-field-label">Data</div><div class="doc-field-value">'+(data?dt(data):dtHoje())+'</div></div>';
  html+='</div></div>';
  if(obs)html+='<div class="doc-obs">'+esc(obs)+'</div>';
  html+='<div style="background:var(--verde-c);border-radius:8px;padding:.875rem;font-size:12px;color:var(--verde-e);margin-top:1rem">Declaro que recebi R$ '+fmt(val)+' referente a '+esc(serv)+'.</div>';
  html+=assinatura('Pagador ('+esc(pac.nome)+')','Profissional')+rodape()+'</div>';
  document.getElementById('doc-preview').innerHTML=html;
  return Promise.resolve();
}

// ── Componentes do documento ──
function cabecalho(tipo){
  var c=CFG;
  var contatos=[];
  if(c.telefone)contatos.push('Tel: '+c.telefone);
  if(c.email)contatos.push(c.email);
  var end=[c.rua&&c.numero?c.rua+', '+c.numero:c.rua||'',c.cidade&&c.uf?c.cidade+'/'+c.uf:''].filter(Boolean).join(' — ');
  return '<div class="doc-header" style="background:'+(c.cor_principal||'#0F6E56')+'"><div><div class="doc-clinica-nome">'+esc(c.nome||CLINICA_CONFIG.nome)+'</div><div class="doc-clinica-esp">'+esc(c.especialidade||CLINICA_CONFIG.especialidade)+'</div>'+(contatos.length||end?'<div class="doc-clinica-contact">'+[...contatos,end].filter(Boolean).join(' · ')+'</div>':'')+'</div><div style="text-align:right"><img class="doc-logo" src="'+(c.logo_url||CLINICA_CONFIG.logo||'')+'" onerror="this.style.display=\'none\'"/><div><span class="doc-tipo" style="margin-top:8px;display:inline-block">'+tipo+'</span></div></div></div>';
}
function assinatura(esq,dir){
  esq=esq||'Paciente';dir=dir||CFG.nome||CLINICA_CONFIG.nome;
  return '<div class="doc-assinatura"><div class="doc-assin-item"><div class="doc-assin-linha"></div><div class="doc-assin-label">'+esc(esq)+'</div></div><div class="doc-assin-item"><div class="doc-assin-linha"></div><div class="doc-assin-label">'+esc(dir)+'</div></div></div>';
}
function rodape(){
  return '<div class="doc-footer">Documento gerado em '+dtHoje()+' · '+esc(CFG.nome||CLINICA_CONFIG.nome)+'</div>';
}

// ── INICIALIZAÇÃO ──
(function(){
  // Verificar auth
  var auth=JSON.parse(localStorage.getItem('clinica_auth')||'{}');
  if(!auth.ok){window.location.href='login.html?r=pdf.html';return;}

  // Configurar data do recibo
  document.getElementById('opt-data-rec').value=new Date().toISOString().split('T')[0];

  // Verificar tipo na URL
  var params=new URLSearchParams(window.location.search);
  var tipo=params.get('tipo');
  if(tipo)setTipo(tipo);

  // Renovar token e depois carregar dados
  var renovar=auth.refresh_token
    ?fetch(SB_URL+'/auth/v1/token?grant_type=refresh_token',{
        method:'POST',
        headers:{'Content-Type':'application/json','apikey':SB_KEY},
        body:JSON.stringify({refresh_token:auth.refresh_token})
      }).then(function(r){return r.json();}).then(function(d){
        if(d.access_token){
          auth.access_token=d.access_token;
          auth.refresh_token=d.refresh_token||auth.refresh_token;
          auth.expires=Date.now()+24*60*60*1000;
          localStorage.setItem('clinica_auth',JSON.stringify(auth));
        }
        return auth.access_token;
      }).catch(function(){return auth.access_token;})
    :Promise.resolve(auth.access_token);

  renovar.then(function(token){
    TOKEN=token;

    // Carregar config e pacientes em paralelo
    var carregarCfg=fetch(SB_URL+'/rest/v1/config_clinica?select=*&limit=1',{
      headers:{'apikey':SB_KEY,'Authorization':'Bearer '+TOKEN}
    }).then(function(r){return r.json();}).then(function(d){if(Array.isArray(d)&&d.length)CFG=d[0];}).catch(function(){});

    var carregarPacs=fetch(SB_URL+'/rest/v1/pacientes?select=id,nome,telefone,data_nascimento&order=nome',{
      headers:{'apikey':SB_KEY,'Authorization':'Bearer '+TOKEN}
    }).then(function(r){return r.json();}).then(function(d){
      if(Array.isArray(d)){
        PACS=d;
        // Se o usuário já digitou algo enquanto carregava, refaz a busca
        var q=document.getElementById('busca-input').value;
        if(q&&q.length>=2)buscar(q);
      }
    }).catch(function(e){console.error('Erro ao carregar pacientes:',e);});

    return Promise.all([carregarCfg,carregarPacs]);
  });
})();
