// Script principal de documentos.html. Estava inline no HTML; movido para arquivo para o navegador guardar em cache.
// Roda no mesmo ponto e na mesma ordem de antes (script clássico, sem defer). Depois de editar, rode: node tests/atualizar-versao-js.js
const {createClient}=supabase;
const db=sbClient();
// Aviso automático: qualquer insert/update/delete/upsert que falhar mostra toast de erro,
// mesmo que o código que chamou não verifique 'error' explicitamente.
(function(){
  const _from=db.from.bind(db);
  const _ACAO={insert:'salvar',update:'atualizar',delete:'excluir',upsert:'salvar'};
  db.from=function(tabela){
    const qb=_from(tabela);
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
              if(typeof toast==='function')toast('Erro ao '+_ACAO[metodo]+' ('+tabela+'): '+(r.error.message||'falha desconhecida'),'vermelho');
            }
            return onOk?onOk(r):r;
          },onErr);
        };
        return res;
      };
    });
    return qb;
  };
})();

let pacs=[], pacSelecionada=null;
// Data LOCAL (não UTC): toISOString() dá o dia seguinte a partir das 21h no Brasil, e o documento
// saía com a data de amanhã.
const HOJE=(()=>{ const d=new Date(); return new Date(d.getTime()-d.getTimezoneOffset()*60000).toISOString().split('T')[0]; })();
let profissionaisDoc=[];
// Lista de profissionais (funcionários ativos) para vincular o atendimento realizado
// ao relatório de comissão em index.html (financeiro.profissional_id)
async function carregarProfissionaisDoc(){
  const{data}=await db.from('usuarios').select('id,nome').eq('ativo',true).order('nome');
  profissionaisDoc=data||[];
  const sel=document.getElementById('modal-prof');
  if(sel) sel.innerHTML='<option value="">— Não especificado —</option>'+profissionaisDoc.map(u=>`<option value="${u.id}">${escapeHtml(u.nome)}</option>`).join('');
}

// UTILS
function toast(m,t=''){const el=document.getElementById('toast');el.textContent=m;el.className='toast show '+t;setTimeout(()=>el.className='toast',3000);}
function fDt(s){if(!s)return'—';const[y,m,d]=s.split('-');return`${d}/${m}/${y}`;}
function fmtBRL(v){return'R$ '+parseFloat(v||0).toLocaleString('pt-BR',{minimumFractionDigits:2});}
// Escapa caracteres HTML perigosos antes de inserir dados do paciente via innerHTML (previne XSS armazenado)
function escapeHtml(s){if(s===null||s===undefined)return'';return String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}

// CARREGAR PACIENTES
async function carregar(){
  const{data}=await db.from('pacientes').select('*').order('nome');
  pacs=data||[];
  await carregarProdutosEstoque();
  await carregarMinhaAssinatura();
  await aplicarBrandingDocumentos();
  await carregarProfissionaisDoc();
}

// ── Assinatura do profissional (configurada em Configurações → Minha assinatura) ──
// Receituários mostram a assinatura + nome/registro de quem EMITIU. Ao salvar,
// isso fica gravado no próprio documento: reabrir ou reenviar depois continua
// saindo com a assinatura de quem prescreveu, não com a de quem está logado.
const PAINEIS_RECEITA = ['receituario', 'receituario-estetico', 'receituario-simples'];
const TIPOS_COM_ASSINANTE = [...PAINEIS_RECEITA, 'atestado'];
let _minhaAssinatura = null;   // { img, nome, registro } de quem está logado
let _assinaturaExibida = null; // a que está aparecendo nos documentos agora

async function carregarMinhaAssinatura(){
  try{
    const u = await usuarioAtual();
    if(!u) return;
    const{data}=await db.from('usuarios').select('nome,assinatura,registro_profissional').eq('id',u.id).maybeSingle();
    if(data && data.assinatura) _minhaAssinatura={img:data.assinatura,nome:data.nome||'',registro:data.registro_profissional||''};
  }catch(e){ console.warn('[assinatura]',e); }
}

function assinaturaDoDoc(doc){
  const d=(doc&&doc.dados)||{};
  if(!d.assinanteNome) return null; // documento de antes da assinatura por profissional
  return {img:doc.assinatura_profissional||null,nome:d.assinanteNome,registro:d.assinanteRegistro||''};
}

// ── Local e data por extenso junto das assinaturas ──
// Documento assinado precisa dizer onde e quando. Usa a cidade/UF cadastradas em Configurações e a
// data de HOJE ou, ao reabrir um documento salvo, a data em que ele foi feito (_dataDocLocal).
const MESES_EXTENSO=['janeiro','fevereiro','março','abril','maio','junho','julho','agosto','setembro','outubro','novembro','dezembro'];
function textoLocalData(iso){
  const m=/^(\d{4})-(\d{2})-(\d{2})/.exec(iso||'');
  if(!m) return '';
  const c=(typeof CLINICA_CONFIG!=='undefined')?CLINICA_CONFIG:{};
  const local=[c.cidade,c.uf].filter(Boolean).join('/');
  return (local?local+', ':'')+`${parseInt(m[3],10)} de ${MESES_EXTENSO[parseInt(m[2],10)-1]} de ${m[1]}`;
}
function garantirLocalData(painel, iso){
  if(!painel) return;
  const texto=textoLocalData(iso||HOJE);
  if(!texto) return;
  painel.querySelectorAll('.sig-row').forEach(linha=>{
    const antes=linha.previousElementSibling;
    const titulo=(antes&&antes.classList.contains('sec-title'))?antes:null;
    let el=titulo?titulo.querySelector('.doc-local-data'):(antes&&antes.classList.contains('doc-local-data')?antes:null);
    if(!el){
      el=document.createElement(titulo?'span':'div');
      el.className='doc-local-data';
      if(titulo) titulo.appendChild(el); else linha.parentElement.insertBefore(el,linha);
    }
    el.textContent=texto;
  });
}

function mostrarAssinatura(ass){
  _assinaturaExibida=ass||null;
  const c=(typeof CLINICA_CONFIG!=='undefined')?CLINICA_CONFIG:{};
  // Carimbo legível: nome em negrito e registro (CRO/CRM) na linha de baixo
  const nomeAss=ass?ass.nome:c.nome, regAss=ass?ass.registro:c.registro;
  const html=nomeAss?`<strong>${escapeHtml(nomeAss)}</strong>${regAss?'<br>'+escapeHtml(regAss):''}`:escapeHtml(regAss||'');
  PAINEIS_RECEITA.forEach(tipo=>{
    const linha=document.querySelector(`#panel-${tipo} .doc-clinic-assinatura`);
    if(!linha) return;
    linha.parentElement.querySelectorAll('.doc-assinatura-img').forEach(el=>el.remove());
    linha.innerHTML=html;
    if(ass&&ass.img){
      const img=document.createElement('img');
      img.className='doc-assinatura-img';
      img.src=ass.img;
      img.alt='Assinatura';
      img.style.cssText='display:block;margin:0 auto;max-height:64px;max-width:90%';
      linha.parentElement.insertBefore(img,linha);
      linha.style.marginTop='2px';
    } else {
      linha.style.marginTop='3rem';
    }
  });
  const nomeAtestado=document.getElementById('atestado-assinatura-nome');
  if(nomeAtestado) nomeAtestado.innerHTML=html;
}

// Desenha a assinatura no quadro do atestado mantendo a proporção
function preencherCanvasComAssinatura(id,dataUrl){
  const canvas=document.getElementById(id);
  if(!canvas||!dataUrl) return;
  const img=new Image();
  img.onload=()=>{
    const ctx=canvas.getContext('2d');
    ctx.clearRect(0,0,canvas.width,canvas.height);
    const esc=Math.min(canvas.width/img.width,canvas.height/img.height)*0.9;
    const w=img.width*esc,h=img.height*esc;
    ctx.drawImage(img,(canvas.width-w)/2,(canvas.height-h)/2,w,h);
  };
  img.src=dataUrl;
}

// Preenche a marca da clínica (logo, especialidade/CRO, endereço, assinatura)
// em todos os documentos de uma vez, puxando do cadastro — não fica mais preso
// à Dra. Anna Carolina. Roda no carregamento da página, e de novo sempre que
// um termo de consentimento é gerado dinamicamente (abrirTermo).
async function aplicarBrandingDocumentos(){
  if(window.CLINICA_CONFIG_PRONTO) await window.CLINICA_CONFIG_PRONTO;
  const c=(typeof CLINICA_CONFIG!=='undefined')?CLINICA_CONFIG:{};
  // Tipo de orçamento marcado por padrão = especialidade da clínica
  ['orc-categoria','orcs-categoria'].forEach(nome=>{
    const r=document.querySelector(`input[name="${nome}"][value="${CATEGORIA_PADRAO()}"]`);
    if(r) r.checked=true;
  });
  if(typeof toggleCategoriaOrc==='function') toggleCategoriaOrc();
  document.querySelectorAll('.doc-clinic-logo').forEach(el=>{
    el.src=c.logo||LOGO_VAZIO; el.style.display=c.logo?'':'none';
    el.alt=c.nome||'Clínica';
  });
  const subline=[c.especialidade,c.registro,c.telefone?('Tel: '+c.telefone):''].filter(Boolean).join(' · ').toUpperCase();
  document.querySelectorAll('.doc-clinic-subline').forEach(el=>{ el.textContent=subline; });
  document.querySelectorAll('.doc-clinic-endereco').forEach(el=>{ el.textContent=c.endereco||''; });
  document.querySelectorAll('.doc-clinic-assinatura').forEach(el=>{
    el.textContent=[c.nome,c.registro].filter(Boolean).join(' — ');
  });
  mostrarAssinatura(_assinaturaExibida); // receituários: mantém a assinatura de quem emitiu
  document.title='Documentos — '+(c.nome||'Clínica');
  const h1=document.getElementById('doc-h1-nome');
  if(h1) h1.textContent=c.nome||'Clínica';
}

// BUSCA PACIENTE
function sugPac(){
  const q=document.getElementById('busca-pac').value.toLowerCase().trim();
  const box=document.getElementById('sug-pac');
  if(q.length<2){box.innerHTML='';return;}
  const r=pacs.filter(p=>p.nome.toLowerCase().includes(q)||(p.apelido&&p.apelido.toLowerCase().includes(q))).slice(0,6);
  if(!r.length){box.innerHTML='';return;}
  box.innerHTML=`<div class="sug">${r.map(p=>`<div class="sug-item" onclick='selPac(${JSON.stringify(p).replace(/'/g,"&#39;")})'><strong>${escapeHtml(p.nome)}</strong>${p.apelido?` (${escapeHtml(p.apelido)})`:''}<br><span style="font-size:12px;color:var(--ct)">${escapeHtml(p.telefone)}</span></div>`).join('')}</div>`;
}

function selPac(p){
  pacSelecionada=p;
  document.getElementById('busca-pac').value=p.nome;
  document.getElementById('sug-pac').innerHTML='';
  document.getElementById('pac-selecionada').style.display='block';
  document.getElementById('pac-selecionada').innerHTML=`<div class="pac-info"><div><div class="pac-info-nome">${escapeHtml(p.nome)}${p.apelido?` (${escapeHtml(p.apelido)})`:''}</div><div class="pac-info-sub">${escapeHtml(p.telefone)}${p.data_nascimento?' · Nasc: '+fDt(p.data_nascimento):''}${p.cpf?' · CPF: '+escapeHtml(p.cpf):''}${p.rg?' · RG: '+escapeHtml(p.rg):''}</div></div></div>`;
  document.getElementById('hdr-pac').textContent=p.nome;
  document.getElementById('sec-docs').style.display='block';
  limparSelecaoDocs(); // marcação de outro paciente não vale para este
  carregarDocsSalvos();
}

document.addEventListener('click',e=>{if(!e.target.closest('#busca-pac')&&!e.target.closest('#sug-pac'))document.getElementById('sug-pac').innerHTML='';});

// DOCUMENTOS SALVOS
// ── COMPARTILHAR DOCUMENTO POR WHATSAPP (gera PDF real do que seria impresso) ──
const CSS_PDF_RECEITUARIO_SIMPLES = `
#panel-receituario-simples .card{width:794px!important;max-width:794px!important;box-sizing:border-box!important;padding:20px!important;margin:0!important}
#panel-receituario-simples .card>div:first-child{margin-bottom:8px!important}
#panel-receituario-simples .card>div:first-child>div:last-child{margin-top:6px!important;padding:3px!important}
#panel-receituario-simples .fgr{margin-bottom:8px!important}
#recs-area{min-height:340px!important;line-height:24px!important;margin-bottom:8px!important}
#panel-receituario-simples .orc-print-footer{margin-top:16px!important}
#panel-receituario-simples .orc-print-footer>div{margin-top:0!important;padding-top:0!important;border-top:none!important;gap:24px!important}
#panel-receituario-simples .orc-print-footer>div>div>div:not(.doc-assinatura-img){margin-top:20px!important}
#panel-receituario-simples .orc-print-footer>div>div>.doc-assinatura-img+div{margin-top:2px!important}`;

async function gerarPdfDoPainel(tipo){
  const el = document.querySelector('#panel-'+tipo+' .card');
  if(!el || typeof html2canvas === 'undefined' || typeof window.jspdf === 'undefined') return null;
  const canvas = await html2canvas(el, {
    scale: 2,
    useCORS: true,
    backgroundColor: '#ffffff',
    // Replica exatamente o que a impressão esconde (campos de edição, botões)
    ignoreElements: (node) => node.classList && (node.classList.contains('no-print') || node.classList.contains('btn')),
    // …e mostra o que só a impressão mostra (rodapé com assinatura, nome e registro)
    onclone: (doc) => {
      doc.querySelectorAll('.orc-print-footer').forEach(el => { el.style.display = 'block'; });
      // textos de exemplo (placeholder) de campos vazios não vão pro PDF
      doc.querySelectorAll('input, textarea').forEach(el => { if (!el.value) el.placeholder = ''; });
      const s = doc.createElement('style');
      s.textContent = '#recs-area:empty:before{content:none!important} .doc-clinic-logo{height:52px!important;margin-bottom:2px!important}';
      // Receituário simples: largura fixa de A4 (794px) + espaçamento compacto, para o PDF sair
      // sempre em UMA folha, não importa o tamanho da janela de quem gerou (antes, em janela
      // estreita a proporção altura/largura passava da A4 e virava 2 folhas).
      if (tipo === 'receituario-simples') s.textContent += CSS_PDF_RECEITUARIO_SIMPLES;
      doc.head.appendChild(s);
    }
  });
  const imgData = canvas.toDataURL('image/jpeg', 0.92);
  const { jsPDF } = window.jspdf;
  const pdf = new jsPDF({ unit: 'pt', format: 'a4' });
  const pageWidth = pdf.internal.pageSize.getWidth();
  const pageHeight = pdf.internal.pageSize.getHeight();
  const imgWidth = pageWidth;
  const imgHeight = canvas.height * imgWidth / canvas.width;
  let heightLeft = imgHeight, position = 0;
  pdf.addImage(imgData, 'JPEG', 0, position, imgWidth, imgHeight);
  heightLeft -= pageHeight;
  while (heightLeft > 0) {
    position = heightLeft - imgHeight;
    pdf.addPage();
    pdf.addImage(imgData, 'JPEG', 0, position, imgWidth, imgHeight);
    heightLeft -= pageHeight;
  }
  return pdf.output('blob');
}

async function compartilharWhatsApp(tipo){
  toast('Gerando PDF...','');
  const blob = await gerarPdfDoPainel(tipo);
  if(!blob){ toast('Erro ao gerar o PDF','vermelho'); return; }
  const nomeArquivo = 'documento.pdf';
  const file = new File([blob], nomeArquivo, {type:'application/pdf'});

  // Caminho ideal (celular): abre o menu nativo de compartilhar já com o PDF anexado
  if(navigator.canShare && navigator.canShare({files:[file]})){
    try{
      await navigator.share({files:[file], title:'Documento', text:'Segue o documento em anexo.'});
      return;
    }catch(e){
      if(e && e.name==='AbortError') return; // usuário cancelou o compartilhamento
      // qualquer outro erro cai no fallback abaixo
    }
  }

  // Fallback (computador ou navegador sem suporte): baixa o PDF e abre o WhatsApp
  // com uma mensagem — a pessoa só precisa anexar o arquivo já baixado.
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = nomeArquivo;
  document.body.appendChild(a); a.click(); document.body.removeChild(a);
  URL.revokeObjectURL(url);
  toast('PDF baixado — anexe ele na conversa do WhatsApp que vai abrir','verde');
  const tel = ((pacSelecionada && pacSelecionada.telefone)||'').replace(/\D/g,'');
  const msg = encodeURIComponent('Olá! Segue o documento em anexo.');
  window.open('https://wa.me/'+numeroWhatsApp(tel)+'?text='+msg, '_blank');
}

function compartilharPainelAtivoWhatsApp(){
  const painel = document.querySelector('.panel.active');
  if(!painel) return;
  compartilharWhatsApp(painel.id.replace('panel-',''));
}

async function compartilharDocSalvoWhatsApp(id, tipo){
  await verDoc(id, tipo);
  await new Promise(r=>setTimeout(r, 250)); // dá tempo do painel renderizar
  await compartilharWhatsApp(tipo);
}

async function carregarDocsSalvos(){
  if(!pacSelecionada)return;
  const{data}=await db.from('documentos').select('*').eq('paciente_id',pacSelecionada.id).order('criado_em',{ascending:false});
  const el=document.getElementById('docs-salvos');
  if(!data||!data.length){el.innerHTML='<div style="color:var(--ct);font-size:13px">Nenhum documento salvo ainda.</div>';return;}
  const nomes={anamnese:'📋 Ficha de Anamnese','termo-botox':'💉 Termo - Toxina Botulínica','termo-preenchimento':'💉 Termo - Preenchimento Facial','termo-bioestimulador':'💉 Termo - Bioestimuladores','autorizacao-imagem':'📸 Autorização de Imagem',orcamento:'💰 Ficha de Orçamento',planejamento:'📐 Planejamento de Procedimentos',odontograma:'🦷 Ficha Clínica / Odontograma','anamnese-odonto':'📋 Anamnese Odontológica',receituario:'💊 Receituário Médico','receituario-estetico':'✨ Receituário Estético','receituario-simples':'📝 Receituário Simples','orcamento-simples':'🧾 Orçamento Simples',atestado:'🩺 Atestado'};
  el.innerHTML=data.map(d=>`<div class="doc-salvo"><div><div class="doc-salvo-info">${nomes[d.tipo]||d.tipo}</div><div class="doc-salvo-sub">Salvo em ${fDt(d.data_assinatura||d.criado_em?.split('T')[0])}</div></div><div style="display:flex;gap:6px;flex-wrap:wrap"><button class="btn" aria-label="Ver documento" style="padding:6px 10px;font-size:12px" onclick="verDoc('${d.id}','${d.tipo}')">👁 Ver</button><button class="btn" aria-label="Enviar por WhatsApp: ${nomes[d.tipo]||d.tipo}" style="padding:6px 10px;font-size:12px;color:#25D366;border-color:#25D366" onclick="compartilharDocSalvoWhatsApp('${d.id}','${d.tipo}')" title="Enviar por WhatsApp">📲 WhatsApp</button><button class="btn dan" aria-label="Excluir: ${nomes[d.tipo]||d.tipo}" style="padding:6px 10px;font-size:12px" onclick="excluirDoc('${d.id}')" title="Excluir: ${nomes[d.tipo]||d.tipo}">🗑 Excluir</button></div></div>`).join('');
}

async function excluirDoc(id){
  // Buscar o documento para verificar o tipo
  const{data:doc}=await db.from('documentos').select('*').eq('id',id).single();
  if(!doc){toast('Documento não encontrado','vermelho');return;}

  // Documentos comuns — exclusão simples
  if(doc.tipo!=='orcamento'){
    if(!confirm('Excluir este documento?\n\nEle fica guardado na Lixeira (Gestão → Lixeira) e pode ser restaurado.'))return;
    const{error:eDel}=await db.from('documentos').delete().eq('id',id);
    if(eDel){toast('Erro ao excluir documento','vermelho');return;}
    await registrarExclusaoDocumento(doc,'');
    toast('Documento excluído');carregarDocsSalvos();
    return;
  }

  // ── ORÇAMENTO: exclusão em CASCATA ──
  if(!confirm('⚠️ EXCLUIR ORÇAMENTO\n\nSerão excluídos também:\n• Lançamentos financeiros vinculados\n• Estorno dos produtos baixados no estoque\n• O plano de tratamento e seus itens\n\nO orçamento fica guardado na Lixeira (Gestão → Lixeira) e pode ser restaurado, mas o estoque estornado não é descontado de novo. Continuar?'))return;

  let planoId = doc.dados?.plano_id || null;

  // Fallback 1 (docs antigos): plano único criado no mesmo dia
  if(!planoId && doc.paciente_id){
    const docData=(doc.criado_em||doc.data_assinatura||'').split('T')[0];
    if(docData){
      const{data:planos}=await db.from('planos_tratamento').select('id,criado_em')
        .eq('paciente_id',doc.paciente_id).gte('criado_em',docData+'T00:00:00').lte('criado_em',docData+'T23:59:59');
      if(planos&&planos.length===1) planoId=planos[0].id;
    }
  }

  // Fallback 2 (docs antigos): match exato dos itens do orçamento com plano_itens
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

  // Excluir lançamentos financeiros por DESCRIÇÃO (cobre lançamentos sem orcamento_id)
  if(doc.paciente_id && doc.dados?.itens?.length){
    const descBase=doc.dados.itens.map(i=>i.trat).join(' + ');
    const{data:pacDoc}=await db.from('pacientes').select('nome').eq('id',doc.paciente_id).single();
    if(pacDoc?.nome){
      const descExata=`${descBase} — ${pacDoc.nome}`;
      // Duas queries .eq separadas (evita problema do .or() com vírgulas na descrição)
      const{data:l1}=await db.from('financeiro').select('id,valor').eq('paciente_id',doc.paciente_id).eq('descricao',descExata);
      const{data:l2}=await db.from('financeiro').select('id,valor').eq('paciente_id',doc.paciente_id).eq('descricao',descExata+' (restante)');
      const lancsDesc=[...(l1||[]),...(l2||[])];
      if(lancsDesc.length){
        const ids=lancsDesc.map(l=>l.id);
        await db.from('financeiro').delete().in('id',ids);
        const tot=lancsDesc.reduce((s,l)=>s+(l.valor||0),0);
        resumo.push(`${lancsDesc.length} lançamento(s) financeiro(s) (${tot.toLocaleString('pt-BR',{style:'currency',currency:'BRL'})})`);
      }
    }
  }

  if(planoId){
    // 1. Excluir lançamentos financeiros vinculados
    const{data:lancs}=await db.from('financeiro').select('id,valor').eq('orcamento_id',planoId);
    if(lancs&&lancs.length){
      await db.from('financeiro').delete().eq('orcamento_id',planoId);
      const totalFin=lancs.reduce((s,l)=>s+(l.valor||0),0);
      resumo.push(`${lancs.length} lançamento(s) financeiro(s) (${totalFin.toLocaleString('pt-BR',{style:'currency',currency:'BRL'})})`);
    }

    // 2. Estornar estoque — devolver quantidades e remover movimentos de uso
    const{data:movs}=await db.from('estoque_movimentos').select('*').eq('plano_id',planoId).eq('tipo','uso');
    if(movs&&movs.length){
      for(const mov of movs){
        const{data:prod}=await db.from('produtos').select('quantidade').eq('id',mov.produto_id).single();
        if(prod){
          await db.from('produtos').update({quantidade:(prod.quantidade||0)+(mov.quantidade||0)}).eq('id',mov.produto_id);
        }
      }
      await db.from('estoque_movimentos').delete().eq('plano_id',planoId).eq('tipo','uso');
      resumo.push(`${movs.length} produto(s) estornado(s) ao estoque`);
    }

    // 3. Excluir itens e plano de tratamento
    await db.from('plano_itens').delete().eq('plano_id',planoId);
    await db.from('planos_tratamento').delete().eq('id',planoId);
    resumo.push('Plano de tratamento excluído');

    // Limpar estado em memória se for o plano ativo
    if(window._planoAtual?.id===planoId) window._planoAtual=null;
  } else {
    resumo.push('⚠️ Plano não localizado — apenas o documento foi excluído');
  }

  // 4. Excluir o documento
  await db.from('documentos').delete().eq('id',id);
  await registrarExclusaoDocumento(doc,resumo.join(' · '));

  toast('Orçamento excluído ✓ '+(resumo.length?resumo.join(' · '):''),'verde');
  carregarDocsSalvos();
}

// Registra na Auditoria (mesma ação/formato que a ficha do paciente usa)
async function registrarExclusaoDocumento(doc,detalhe){
  try{
    const data=fDt((doc.data_assinatura||doc.criado_em||'').split('T')[0]);
    await db.from('historico_paciente').insert({
      paciente_id:doc.paciente_id,
      acao:'Documento excluído',
      descricao:`Tipo: ${doc.tipo} · Data: ${data}`+(detalhe?` · ${detalhe}`:'')+' · pela tela de Documentos'
    });
  }catch(e){ console.warn('[auditoria exclusão]',e); }
}

// ABRIR DOCUMENTO
// (a definição real e usada fica mais abaixo, perto de verDoc — essa cópia
// antiga aqui em cima nunca era executada, JS sempre usa a última definição)

function voltarDocs(){
  document.querySelectorAll('.panel').forEach(p=>p.classList.remove('active','multi-quebra'));
  sairModoLote();
  document.getElementById('sec-docs').style.display='block';
  document.getElementById('sec-busca').style.display='block';
  _modoVer=false; // reseta o "modo visualização" — senão o próximo documento aberto herda esse estado indevidamente
}

// ── RECEITUÁRIO MÉDICO ──
function abrirReceituario(){
  const p=pacSelecionada; if(!p) return;
  document.getElementById('rec-pac-info').innerHTML=`<div class="pac-info-nome">${escapeHtml(p.nome)}</div><div class="pac-info-sub">${escapeHtml(p.telefone)}${p.data_nascimento?' · Nasc: '+fDt(p.data_nascimento):''}${p.cpf?' · CPF: '+escapeHtml(p.cpf):''}</div>`;
  document.getElementById('rec-data').value=HOJE;
  document.getElementById('rec-cid').value='';
  document.getElementById('rec-obs').value='';
  document.getElementById('rec-medicamentos').innerHTML='';
  addMedicamento(); // Já abre com 1 medicamento em branco
  mostrarAssinatura(_minhaAssinatura);
}

function addMedicamento(dados){
  const cont=document.getElementById('rec-medicamentos');
  const div=document.createElement('div');
  div.style.cssText='padding:12px;background:var(--bg);border-radius:8px;border:1px solid var(--borda);margin-bottom:8px';
  div.innerHTML=`
    <div style="display:grid;grid-template-columns:1fr 1fr auto;gap:8px;align-items:start;margin-bottom:6px">
      <div><label style="font-size:11px;font-weight:600;color:var(--ct)">MEDICAMENTO <span class="req-asterisco">*</span></label>
        <input type="text" class="rec-med-nome" placeholder="Ex: Ibuprofeno 600mg" value="${dados?.nome||''}" style="margin-top:2px"/></div>
      <div><label style="font-size:11px;font-weight:600;color:var(--ct)">QUANTIDADE</label>
        <input type="text" class="rec-med-qtd" placeholder="Ex: 10 comprimidos" value="${dados?.qtd||''}" style="margin-top:2px"/></div>
      <button class="no-print" onclick="this.closest('div').parentElement.remove()" style="background:none;border:none;cursor:pointer;color:var(--vermelho);font-size:18px;margin-top:20px">✕</button>
    </div>
    <div><label style="font-size:11px;font-weight:600;color:var(--ct)">POSOLOGIA (modo de uso)</label>
      <textarea class="rec-med-posologia" rows="2" placeholder="Ex: Tomar 1 comprimido a cada 8 horas por 5 dias, após as refeições." style="margin-top:2px">${dados?.posologia||''}</textarea></div>`;
  cont.appendChild(div);
}

// ── RECEITUÁRIO ESTÉTICO ──
function abrirReceituarioEstetico(){
  const p=pacSelecionada; if(!p) return;
  document.getElementById('rece-pac-info').innerHTML=`<div class="pac-info-nome">${escapeHtml(p.nome)}</div><div class="pac-info-sub">${escapeHtml(p.telefone)}${p.data_nascimento?' · Nasc: '+fDt(p.data_nascimento):''}${p.cpf?' · CPF: '+escapeHtml(p.cpf):''}</div>`;
  document.getElementById('rece-data').value=HOJE;
  document.getElementById('rece-procedimento').value='';
  document.getElementById('rece-obs').value='';
  document.getElementById('rece-retorno').value='';
  document.getElementById('rece-produtos').innerHTML='';
  // Desmarcar todos os cuidados
  for(let i=1;i<=8;i++) document.getElementById('rece-c'+i).checked=false;
  addProdutoEstetico();
  mostrarAssinatura(_minhaAssinatura);
}

function addProdutoEstetico(dados){
  const cont=document.getElementById('rece-produtos');
  const div=document.createElement('div');
  div.style.cssText='padding:12px;background:var(--bg);border-radius:8px;border:1px solid var(--borda);margin-bottom:8px';
  div.innerHTML=`
    <div style="display:grid;grid-template-columns:1fr 1fr auto;gap:8px;align-items:start;margin-bottom:6px">
      <div><label style="font-size:11px;font-weight:600;color:var(--ct)">PRODUTO <span class="req-asterisco">*</span></label>
        <input type="text" class="rece-prod-nome" placeholder="Ex: Protetor Solar FPS 50+" value="${dados?.nome||''}" style="margin-top:2px"/></div>
      <div><label style="font-size:11px;font-weight:600;color:var(--ct)">FREQUÊNCIA DE USO</label>
        <input type="text" class="rece-prod-freq" placeholder="Ex: 2x ao dia, manhã e noite" value="${dados?.freq||''}" style="margin-top:2px"/></div>
      <button class="no-print" onclick="this.closest('div').parentElement.remove()" style="background:none;border:none;cursor:pointer;color:var(--vermelho);font-size:18px;margin-top:20px">✕</button>
    </div>
    <div><label style="font-size:11px;font-weight:600;color:var(--ct)">ORIENTAÇÃO DE USO</label>
      <input type="text" class="rece-prod-obs" placeholder="Ex: Aplicar em camadas finas evitando a área dos olhos." value="${dados?.obs||''}" style="margin-top:2px"/></div>`;
  cont.appendChild(div);
}

// ── RECEITUÁRIO SIMPLES (EM BRANCO) ──
function abrirReceituarioSimples(){
  const p=pacSelecionada; if(!p) return;
  document.getElementById('recs-pac-info').innerHTML=`<div><div class="pac-info-nome">${escapeHtml(p.nome)}</div><div class="pac-info-sub">${escapeHtml(p.telefone)}${p.data_nascimento?' · Nasc: '+fDt(p.data_nascimento):''}${p.cpf?' · CPF: '+escapeHtml(p.cpf):''}</div></div>`;
  document.getElementById('recs-data').value=HOJE;
  const recsArea=document.getElementById('recs-area'); if(recsArea) recsArea.innerHTML='';
  mostrarAssinatura(_minhaAssinatura);
}

// ── ORÇAMENTO SIMPLES ──
function abrirOrcamentoSimples(){
  const p=pacSelecionada; if(!p) return;
  document.getElementById('orcs-pac-info').innerHTML=`<div><div class="pac-info-nome">${escapeHtml(p.nome)}${p.apelido?` (${escapeHtml(p.apelido)})`:''}</div><div class="pac-info-sub">${escapeHtml(p.telefone)}${p.data_nascimento?' · Nasc: '+fDt(p.data_nascimento):''}${p.cpf?' · CPF: '+escapeHtml(p.cpf):''}</div></div>`;
  document.getElementById('orcs-data').value=HOJE;
  document.getElementById('orcs-pagamento').value='';
  document.getElementById('orcs-obs').value='';
  document.getElementById('orcs-validade-dias').value='';
  document.getElementById('orcs-validade').value='';
  const radioPadrao=document.querySelector(`input[name="orcs-categoria"][value="${CATEGORIA_PADRAO()}"]`);
  if(radioPadrao) radioPadrao.checked=true;
  document.getElementById('orcs-itens').innerHTML='';
  addItemOrcSimples();
  addItemOrcSimples();
  calcTotalOrcSimples();
}

// ── ATESTADO ──
async function abrirAtestado(){
  const p=pacSelecionada; if(!p) return;
  document.getElementById('atestado-pac-info').innerHTML=`<div><div class="pac-info-nome">${escapeHtml(p.nome)}</div><div class="pac-info-sub">${escapeHtml(p.telefone)}${p.cpf?' · CPF: '+escapeHtml(p.cpf):''}</div></div>`;
  document.getElementById('atestado-data').value=HOJE;
  document.getElementById('atestado-dias').value='';
  document.getElementById('atestado-cid').value='';
  document.getElementById('atestado-finalidade').value='atividades laborais';
  document.getElementById('atestado-finalidade-outro').value='';
  document.getElementById('atestado-finalidade-outro').style.display='none';
  document.getElementById('atestado-obs').value='';

  if(window.CLINICA_CONFIG_PRONTO) await window.CLINICA_CONFIG_PRONTO;
  const c=(typeof CLINICA_CONFIG!=='undefined')?CLINICA_CONFIG:{};
  document.getElementById('atestado-logo').src=c.logo||LOGO_VAZIO; document.getElementById('atestado-logo').style.display=c.logo?'':'none';
  document.getElementById('atestado-esp-cro').textContent=[c.especialidade,c.registro].filter(Boolean).join(' · ');
  document.getElementById('atestado-endereco').textContent=[c.endereco,c.telefone?('Tel: '+c.telefone):''].filter(Boolean).join(' · ');
  mostrarAssinatura(_minhaAssinatura);

  if(typeof _modoVer==='undefined'||!_modoVer){
    limparSig('sig-atestado-pro');
    if(_minhaAssinatura) preencherCanvasComAssinatura('sig-atestado-pro',_minhaAssinatura.img);
  }
  iniciarSig('sig-atestado-pro');

  atualizarTextoAtestado();
}

function onMudarFinalidadeAtestado(){
  const sel=document.getElementById('atestado-finalidade');
  const outro=document.getElementById('atestado-finalidade-outro');
  outro.style.display=(sel.value==='__outro__')?'block':'none';
  if(sel.value==='__outro__') outro.focus();
  atualizarTextoAtestado();
}

function finalidadeAtestadoAtual(){
  const sel=document.getElementById('atestado-finalidade')?.value||'atividades laborais';
  if(sel==='__outro__'){
    return document.getElementById('atestado-finalidade-outro')?.value.trim()||'suas atividades';
  }
  return sel;
}

function atualizarTextoAtestado(){
  const p=pacSelecionada; if(!p) return;
  const c=(typeof CLINICA_CONFIG!=='undefined')?CLINICA_CONFIG:{};
  const data=document.getElementById('atestado-data')?.value||HOJE;
  const dias=document.getElementById('atestado-dias')?.value||'';
  const cid=document.getElementById('atestado-cid')?.value||'';
  const finalidade=finalidadeAtestadoAtual();
  const obs=document.getElementById('atestado-obs')?.value||'';

  let texto=`Atesto, para os devidos fins, que o(a) paciente <strong>${escapeHtml(p.nome)}</strong>${p.cpf?`, portador(a) do CPF <strong>${escapeHtml(p.cpf)}</strong>,`:''} foi atendido(a) nesta clínica em <strong>${fDt(data)}</strong>`;
  if(dias&&parseInt(dias)>0){
    texto+=`, necessitando de afastamento de suas ${finalidade} pelo período de <strong>${dias} dia(s)</strong> a contar desta data`;
  }
  texto+='.';
  if(cid) texto+=` CID: <strong>${escapeHtml(cid)}</strong>.`;
  if(obs) texto+=` ${escapeHtml(obs)}`;
  texto+=`<br/><br/>Por ser verdade, firmo o presente atestado.`;

  const preview=document.getElementById('atestado-preview');
  if(preview) preview.innerHTML=`<p>${texto}</p>`;
}

function addItemOrcSimples(dados){
  const el=document.getElementById('orcs-itens');
  const d=document.createElement('div');
  d.className='orcs-linha';
  d.style.cssText='display:flex;gap:8px;align-items:center;margin-bottom:7px';
  d.innerHTML=`<input type="text" class="orcs-desc" placeholder="Tratamento / item..." value="${dados?.desc?escapeHtml(dados.desc):''}" style="flex:1"/>
    <input type="number" class="orcs-val" placeholder="R$" min="0" step="0.01" oninput="calcTotalOrcSimples()" value="${dados?.val||''}" style="width:110px;text-align:right;flex-shrink:0"/>
    <button class="btn dan no-print" aria-label="Remover item" style="padding:6px 8px;flex-shrink:0" onclick="this.closest('.orcs-linha').remove();calcTotalOrcSimples()" title="Remover item">✕</button>`;
  el.appendChild(d);
}

function getOrcsItens(){
  return Array.from(document.querySelectorAll('#orcs-itens .orcs-linha')).map(l=>({
    desc:l.querySelector('.orcs-desc')?.value||'',
    val:l.querySelector('.orcs-val')?.value||''
  })).filter(i=>i.desc||i.val);
}

function calcTotalOrcSimples(){
  const total=Array.from(document.querySelectorAll('#orcs-itens .orcs-val')).reduce((s,i)=>s+(parseFloat(i.value)||0),0);
  document.getElementById('orcs-total').textContent=total.toLocaleString('pt-BR',{style:'currency',currency:'BRL'});
}

function calcValidadeOrcSimples(){
  const dias=parseInt(document.getElementById('orcs-validade-dias')?.value)||0;
  if(!dias){document.getElementById('orcs-validade').value='';return;}
  const base=document.getElementById('orcs-data')?.value?new Date(document.getElementById('orcs-data').value+'T00:00:00'):new Date();
  base.setDate(base.getDate()+dias);
  document.getElementById('orcs-validade').value=base.toISOString().split('T')[0];
}

function imprimirOrcamentoSimples(){
  const emi=document.getElementById('orcs-data')?.value;
  const val=document.getElementById('orcs-validade')?.value;
  document.getElementById('orcs-print-emissao-texto').textContent=emi?`Emitido em: ${fDt(emi)}`:'';
  document.getElementById('orcs-print-validade-texto').textContent=val?`Válido até: ${fDt(val)}`:'';
  window.print();
}

// ── ANAMNESE ──
const AN_GRUPOS=[
  {titulo:'Histórico de Saúde',perguntas:[
    {id:'trat-estetico',label:'Já fez algum tipo de tratamento estético?',qual:true},
    {id:'medicamento',label:'Faz uso de algum medicamento?',qual:true},
    {id:'alergia',label:'Tem alguma alergia (medicamentos, anestesia, etc)?',qual:true},
    {id:'acidos',label:'Usa ou já usou ácidos na pele?',qual:true},
    {id:'cuidado-diario',label:'Faz algum tipo de cuidado diário estético facial ou corporal?',qual:true},
    {id:'trat-medico',label:'Está sob algum tipo de tratamento médico?',qual:true},
    {id:'cirurgia',label:'Já fez alguma cirurgia (estética, odontológica ou outra)?',qual:true},
    {id:'patologia-derm',label:'Alguma patologia dermatológica?',qual:true},
    {id:'alteracao-vasc',label:'Tem alguma alteração vascular? (petéquias, cianose, eritema, etc)',qual:true},
  ]},
  {titulo:'Saúde Geral',perguntas:[
    {id:'alergia-ovo',label:'Possui alergia a ovo?',legacyIdx:1},
    {id:'alergia-abelha',label:'Possui alergia a picada de abelha?',legacyIdx:2},
    {id:'herpes',label:'Já teve ou tem herpes?',legacyIdx:3},
    {id:'protese',label:'Tem alguma prótese?',qual:true,legacyIdx:12},
    {id:'hematoma-facil',label:'Tem hematomas com facilidade?',legacyIdx:14},
    {id:'varizes',label:'Tem varizes e/ou varicose?',legacyIdx:15},
    {id:'doenca-infecto',label:'Tem alguma doença infectocontagiosa?',qual:true,legacyIdx:18},
    {id:'doenca-orgao',label:'Tem alguma doença nos órgãos essenciais?',qual:true,legacyIdx:19},
    {id:'desmaio-convulsao',label:'Já sofreu algum desmaio ou convulsão?',legacyIdx:20},
    {id:'trauma-facial',label:'Já sofreu algum trauma na face?',qual:true,legacyIdx:21},
    {id:'doenca-cardio',label:'Tem alguma doença cardiovascular?',qual:true,legacyIdx:22},
    {id:'disturbio-resp',label:'Tem ou já teve algum distúrbio respiratório?',qual:true,legacyIdx:23},
    {id:'peso-mudanca',label:'Perdeu ou ganhou peso ultimamente?',qual:true,legacyIdx:25},
    {id:'diabetes',label:'Tem diabetes?',legacyIdx:26},
    {id:'roacutan',label:'Faz uso de roacutan?',legacyIdx:27},
  ]},
  {titulo:'Hábitos e Estilo de Vida',perguntas:[
    {id:'fumante',label:'É ou já foi fumante?',legacyIdx:4},
    {id:'exposicao-sol',label:'Possui muita exposição ao sol?',legacyIdx:5},
    {id:'exercicio',label:'Pratica algum exercício físico?',legacyIdx:7},
    {id:'alimentacao-bal',label:'Tem uma alimentação balanceada?',legacyIdx:8},
    {id:'alcool',label:'Faz uso de bebida alcoólica com frequência?',legacyIdx:24},
  ]},
  {titulo:'Pele e Estética',perguntas:[
    {id:'manchas-pele',label:'Possui manchas na pele?',qual:true,legacyIdx:16},
    {id:'formacao-pele',label:'Tem alguma formação sólida na pele?',qual:true,legacyIdx:17},
    {id:'acne-hereditaria',label:'Hereditariedade de acne?',legacyIdx:13},
    {id:'queloide',label:'Possui predisposição para queloides?',legacyIdx:28},
  ]},
  {titulo:'Saúde da Mulher',wrapId:'grupo-saude-mulher',perguntas:[
    {id:'lactante',label:'É lactante?',legacyIdx:0},
    {id:'gestante',label:'É gestante?',qual:true,qualPlaceholder:'Quantos meses?',legacyIdx:6},
    {id:'anticoncepcional',label:'Usa método anticoncepcional?',qual:true,legacyIdx:9},
    {id:'ciclo-regular',label:'Ciclo menstrual regular?',legacyIdx:10},
    {id:'reposicao-hormonal',label:'Faz reposição hormonal?',qual:true,legacyIdx:11},
  ]},
  {titulo:'Saúde Odontológica',perguntas:[
    {id:'circulatorio',label:'Já teve algum problema circulatório?',qual:true},
    {id:'reumatismo',label:'Sofreu de reumatismo infeccioso?'},
    {id:'dor-peito-costas',label:'Sente dores no peito ou nas costas?'},
    {id:'cansaco-esforco',label:'Sente-se cansado ao fazer qualquer esforço?'},
    {id:'hipertensao',label:'É hipertenso?'},
    {id:'doenca-renal',label:'Tem ou teve doença renal?',qual:true},
    {id:'doenca-sangue',label:'Já teve alguma doença no sangue?',qual:true},
    {id:'sangramento-excessivo',label:'Sangra excessivamente quando se machuca?'},
    {id:'reacao-anestesia',label:'Já tomou anestesia local? Teve alguma reação?',qual:true},
    {id:'extracao-dental',label:'Já extraiu algum dente?'},
    {id:'teste-hiv-hep',label:'Já fez teste para HIV ou Hepatite?',qual:true},
  ]},
  {titulo:'Saúde Bucal',extra:'<div class="fgr" style="margin-bottom:.75rem"><label>Quantas vezes escova os dentes por dia?</label><input type="text" id="an-escovacao-freq" placeholder="Ex: 2 vezes ao dia" style="max-width:220px"/></div>',perguntas:[
    {id:'respirador-bucal',label:'É respirador bucal?'},
    {id:'mau-halito',label:'Sente mau hálito?'},
    {id:'dor-facial-muscular',label:'Tem dor facial ou muscular?'},
    {id:'dor-atm',label:'Sente dor na ATM (articulação da mandíbula)?'},
    {id:'estalo-atm',label:'Tem estalos ou ruídos na ATM?'},
    {id:'sangramento-gengival',label:'Sua gengiva sangra com facilidade?'},
    {id:'usa-fio-dental',label:'Usa fio dental?'},
    {id:'bochecho-antisseptico',label:'Faz bochecho com soluções anti-séptica?'},
  ]},
];
// Mapeamento legado (formato antigo de checkbox, usado só para carregar anamneses salvas antes desta atualização)
const AN_CHECKS_LEGADO=[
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
// Lista plana de todas as perguntas (usada para salvar/carregar)
function anTodasPerguntas(){ return AN_GRUPOS.flatMap(g=>g.perguntas); }

function toggleSecaoFeminina(){
  const sexo=document.getElementById('an-sexo')?.value;
  const wrap=document.getElementById('grupo-saude-mulher');
  if(wrap) wrap.style.display=(sexo==='Masculino')?'none':'';
}

function abrirAnamnese(){
  const p=pacSelecionada;
  document.getElementById('anamnese-pac-info').innerHTML=`<div><div class="pac-info-nome">${escapeHtml(p.nome)}${p.apelido?` (${escapeHtml(p.apelido)})`:''}</div><div class="pac-info-sub">${escapeHtml(p.telefone)}${p.data_nascimento?' · Nasc: '+fDt(p.data_nascimento):''}</div></div>`;
  // Preencher campos com dados do cadastro
  if(p.endereco) document.getElementById('an-endereco').value=p.endereco;
  if(p.rg) document.getElementById('an-rg').value=p.rg;
  if(p.cpf) document.getElementById('an-cpf').value=p.cpf;
  if(p.sexo) document.getElementById('an-sexo').value=p.sexo;
  // Renderizar grupos
  document.getElementById('an-grupos').innerHTML=AN_GRUPOS.map(g=>`
    <div${g.wrapId?` id="${g.wrapId}"`:''}>
      <div class="sec-title">${g.titulo}</div>
      ${g.extra||''}
      ${g.perguntas.map(q=>`
        <div class="resp-row" id="row-${q.id}">
          <span class="resp-label">${q.label}</span>
          <div class="resp-opts">
            <label><input type="radio" name="${q.id}" value="sim" onchange="anAtualizaQual('${q.id}')"> Sim</label>
            <label><input type="radio" name="${q.id}" value="nao" onchange="anAtualizaQual('${q.id}')"> Não</label>
            <label><input type="radio" name="${q.id}" value="naoresp" checked onchange="anAtualizaQual('${q.id}')"> —</label>
            ${q.qual?`<input type="text" class="qual-input" id="qual-${q.id}" placeholder="${q.qualPlaceholder||'Qual?'}" style="display:none">`:''}
          </div>
        </div>`).join('')}
    </div>`).join('');
  toggleSecaoFeminina();
  iniciarSig('sig-an-pac');iniciarSig('sig-an-pro');
  limparSig('sig-an-pac');limparSig('sig-an-pro');
}

function anAtualizaQual(id){
  const qi=document.getElementById('qual-'+id);
  if(!qi) return;
  const v=document.querySelector(`input[name="${id}"]:checked`)?.value;
  qi.style.display=v==='sim'?'block':'none';
}


// ── TERMOS DE CONSENTIMENTO ──
const TERMOS={
  'termo-botox':{
    titulo:'Termo de Consentimento — Toxina Botulínica',
    procedimento:'aplicação de Toxina Botulínica',
    descricao:'a toxina botulínica é um medicamento injetável usado para tratar determinadas condições médicas, tais como rugas faciais, distúrbios neurológicos e hiperidrose, entre outras.',
    riscos:['Reações alérgicas, como coceira, vermelhidão, inchaço ou erupções cutâneas','Hematomas, dor ou desconforto no local da injeção','Fraqueza muscular temporária na área tratada','Assimetria facial ou alterações na expressão facial','Infecção no local da injeção','Outras complicações possíveis, que serão explicadas pelo(a) profissional'],
    beneficios:'os benefícios da aplicação de toxina botulínica podem incluir a redução das rugas e linhas de expressão, melhora dos sintomas de distúrbios neurológicos, redução da sudorese excessiva, entre outros tratamentos discutidos com o(a) profissional.',
  },
  'termo-preenchimento':{
    titulo:'Termo de Consentimento — Preenchimento Facial',
    procedimento:'Preenchimento Facial e Labial',
    descricao:'o preenchimento facial e labial envolve a injeção de substâncias para melhorar o contorno, volume e aparência dos lábios e áreas faciais específicas.',
    riscos:['Reações alérgicas, como coceira, vermelhidão, inchaço ou erupções cutâneas','Hematomas, dor ou desconforto no local da injeção','Infecção no local da injeção','Deslocamento do produto, resultando em assimetria ou alterações na aparência','Formação de nódulos ou granulomas','Necrose tecidual (raro, mas possível)','Outras complicações possíveis, que serão explicadas pelo profissional'],
    beneficios:'os benefícios do preenchimento facial e labial podem incluir o aumento do volume e definição dos lábios, redução de rugas e sulcos faciais, e melhora da simetria facial.',
  },
  'termo-bioestimulador':{
    titulo:'Termo de Consentimento — Bioestimuladores de Colágeno',
    procedimento:'Bioestimuladores de Colágeno',
    descricao:'os bioestimuladores de colágeno são substâncias injetáveis utilizadas para estimular a produção de colágeno na pele, visando melhorar a firmeza, elasticidade e qualidade da pele.',
    riscos:['Dor, desconforto, inchaço e/ou hematoma no local da injeção','Reações alérgicas, irritação ou inflamação na área tratada','Infecção no local da injeção','Assimetria, irregularidades ou resultados insatisfatórios','Formação de nódulos, granulomas ou reação inflamatória crônica','Outras complicações possíveis, que serão explicadas pelo profissional'],
    beneficios:'os benefícios da aplicação de bioestimuladores de colágeno podem incluir a melhora da firmeza e elasticidade da pele, redução de rugas e linhas finas, e aumento da luminosidade e qualidade geral da pele.',
  },
};

function abrirTermo(tipo){
  const t=TERMOS[tipo];const p=pacSelecionada;
  const html=`<div class="card">
    <div style="text-align:center;margin-bottom:1rem">
      <img class="doc-clinic-logo" src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7" alt="Logo da clínica" style="height:70px;object-fit:contain;margin-bottom:4px"/>
      <div class="doc-clinic-subline" style="font-size:11px;color:var(--ct);margin-top:2px"></div>
      <div class="doc-clinic-endereco" style="font-size:10px;color:var(--ct)"></div>
      <div style="font-size:15px;font-weight:600;margin-top:12px;padding:6px;background:var(--verde-c);border-radius:8px;color:var(--verde-e)">${t.titulo}</div>
    </div>
    <div class="pac-info"><div><div class="pac-info-nome">${escapeHtml(p.nome)}${p.apelido?` (${escapeHtml(p.apelido)})`:''}</div><div class="pac-info-sub">${escapeHtml(p.telefone)}</div></div></div>
    <div class="fg" style="margin-bottom:1rem">
      <div class="fgr"><label>CPF do Paciente</label><input type="text" id="${tipo}-cpf" value="${p.cpf||''}" placeholder="000.000.000-00"/></div>
      <div class="fgr"><label>CPF/CNPJ do Profissional</label><input type="text" value="${escapeHtml((typeof CLINICA_CONFIG!=='undefined'&&CLINICA_CONFIG.cnpjCpf)||'')}" readonly/></div>
    </div>
    <div class="termo-texto">
      <p>Eu, <strong>${escapeHtml(p.nome)}</strong>, declaro estar ciente e concordo em realizar o procedimento de <strong>${escapeHtml(t.procedimento)}</strong>, conforme orientação e esclarecimentos prestados pela profissional responsável ${escapeHtml((typeof CLINICA_CONFIG!=='undefined'&&CLINICA_CONFIG.nome)||'Clínica')}.</p>
      <p>Declaro que recebi informações adequadas sobre o procedimento e suas possíveis complicações, riscos e benefícios. Entendo que ${t.descricao}</p>
      <p><strong>Natureza do procedimento:</strong> Compreendo que o procedimento de ${escapeHtml(t.procedimento)} será realizado através de injeções nas áreas específicas acordadas com o(a) profissional responsável.</p>
      <p><strong>Benefícios e resultados esperados:</strong> Fui informado(a) de que ${t.beneficios} No entanto, entendo que os resultados podem variar de pessoa para pessoa, e não há garantia de resultados completos ou permanentes.</p>
      <p><strong>Riscos e complicações:</strong> Fui devidamente informado(a) sobre os riscos associados ao procedimento, que podem incluir, mas não se limitar a:</p>
      <ul>${t.riscos.map(r=>`<li>${r};</li>`).join('')}</ul>
      <p><strong>Cuidados pós-tratamento:</strong> Fui devidamente instruído(a) sobre os cuidados pós-tratamento. Estou ciente de que podem ser necessárias sessões de acompanhamento para avaliar os resultados e realizar ajustes, se necessário.</p>
      <p><strong>Sigilo e privacidade:</strong> Concordo que todas as informações relacionadas ao meu tratamento serão mantidas em sigilo de acordo com as leis e regulamentos aplicáveis.</p>
      <p>Confirmo que li e compreendi completamente este termo de consentimento livre e esclarecido e concordo em seguir as instruções do(a) profissional responsável antes, durante e após o procedimento.</p>
    </div>
    <div class="sec-title">Assinaturas</div>
    <div class="sig-row">
      <div><label>Assinatura do(a) Paciente</label><div class="sig-area"><canvas id="sig-${tipo}-pac" width="340" height="120"></canvas><span class="sig-label">Assine aqui</span></div><button class="btn" style="margin-top:6px;font-size:12px" onclick="limparSig('sig-${tipo}-pac')">Limpar</button></div>
      <div><label>Assinatura do(a) Profissional</label><div class="sig-area"><canvas id="sig-${tipo}-pro" width="340" height="120"></canvas><span class="sig-label">Assine aqui</span></div><button class="btn" style="margin-top:6px;font-size:12px" onclick="limparSig('sig-${tipo}-pro')">Limpar</button></div>
    </div>
    <div class="br no-print">
      <button class="btn" onclick="voltarDocs()">← Voltar</button>
      <button class="btn" onclick="window.print()">🖨️ Imprimir</button>
        <button class="btn" onclick="compartilharPainelAtivoWhatsApp()" style="color:#25D366;border-color:#25D366">📲 WhatsApp</button>
      <button class="btn pri" onclick="salvarDoc('${tipo}')">✓ Salvar documento</button>
    </div>
  </div>`;
  document.getElementById('conteudo-'+tipo).innerHTML=html;
  aplicarBrandingDocumentos();
  iniciarSig(`sig-${tipo}-pac`);iniciarSig(`sig-${tipo}-pro`);
}

// ── AUTORIZAÇÃO DE IMAGEM ──
function abrirAutorizacaoImagem(){
  const p=pacSelecionada;
  document.getElementById('imagem-pac-info').innerHTML=`<div><div class="pac-info-nome">${escapeHtml(p.nome)}${p.apelido?` (${escapeHtml(p.apelido)})`:''}</div><div class="pac-info-sub">${escapeHtml(p.telefone)}</div></div>`;
  document.getElementById('img-nome-display').textContent=p.nome;
  if(p.rg) document.getElementById('img-rg').value=p.rg;
  if(p.cpf) document.getElementById('img-cpf').value=p.cpf;
  iniciarSig('sig-img-pac');iniciarSig('sig-img-pro');
  limparSig('sig-img-pac');limparSig('sig-img-pro');
}

// ── ORÇAMENTO ──
// ── ORÇAMENTO ──
async function abrirOrcamento(){
  const p=pacSelecionada;
  if(!p) return;
  document.getElementById('orc-pac-info').innerHTML=`<div><div class="pac-info-nome">${escapeHtml(p.nome)}${p.apelido?` (${escapeHtml(p.apelido)})`:''}</div><div class="pac-info-sub">${escapeHtml(p.telefone)}</div></div>`;
  // Buscar plano ativo
  const{data:planos}=await db.from('planos_tratamento').select('*, plano_itens(*)').eq('paciente_id',p.id).eq('status','ativo').order('criado_em',{ascending:false}).limit(1);
  const plano=planos?.[0];
  // Buscar último orçamento salvo para recuperar produtos
  const{data:docsSalvos}=await db.from('documentos').select('dados').eq('paciente_id',p.id).eq('tipo','orcamento').order('criado_em',{ascending:false}).limit(1);
  const ultimoOrc=docsSalvos?.[0]?.dados||{};
  // Restaurar categoria do último orçamento (ou a categoria padrão da clínica)
  const radioCategoria=document.querySelector(`input[name="orc-categoria"][value="${ultimoOrc.categoriaPadrao||CATEGORIA_PADRAO()}"]`);
  if(radioCategoria) radioCategoria.checked=true;
  document.getElementById('orc-validade-dias').value=ultimoOrc.validadeDias||'';
  if(plano){
    window._planoAtual={id:plano.id,itens:plano.plano_itens||[]};
    document.getElementById('orc-validade').value=plano.validade||ultimoOrc.validade||'';
    document.getElementById('orc-pagamento').value=plano.condicoes_pagamento||ultimoOrc.pagamento||'';
    document.getElementById('orc-obs').value='';
    renderItensPlano();
    mostrarBannerPlanoAtivo();
  } else {
    window._planoAtual=null;
    document.getElementById('orc-itens').innerHTML='';
    // Validade não nasce mais preenchida com hoje — fica em branco até a Dra. escolher
    // (evita orçamento "vencido" no mesmo dia em que foi criado)
    document.getElementById('orc-validade').value=ultimoOrc.validade||'';
    document.getElementById('orc-pagamento').value=ultimoOrc.pagamento||'';
    document.getElementById('orc-obs').value='';
    addItemOrc();addItemOrc();addItemOrc();
    esconderBannerPlanoAtivo();
  }
  toggleCategoriaOrc();
  // Histórico de atendimentos: mescla o que já estava salvo (preserva linhas manuais)
  // com qualquer atendimento novo que ainda não constava na tabela
  await carregarHistoricoOrcInicial(ultimoOrc.historico);
  // Restaurar produtos do último orçamento salvo (apenas se não foram baixados)
  limparProdutosOrc();
  if(ultimoOrc.produtos&&ultimoOrc.produtos.length&&!ultimoOrc.produtos_baixados){
    ultimoOrc.produtos.forEach(prod=>adicionarProdutoOrc(prod));
  }
  calcTotal();
  resetFechamentoAtendimento();
  restaurarRascunhoOrcamento();
}

function addItemOrc(){
  const el=document.getElementById('orc-itens');
  const catPadrao=categoriaDefaultOrc();
  const ehDente=catPadrao==='Odontologia';
  const d=document.createElement('div');
  d.className='orc-linha';
  d.style.cssText='display:flex;gap:8px;align-items:center;margin-bottom:7px';
  d.innerHTML=`<select class="orc-linha-cat" onchange="aplicarCategoriaLinha(this)" style="font-size:11px;padding:4px;border-radius:6px;border:1px solid var(--borda);flex-shrink:0">
      <option value="Harmonização Orofacial" ${!ehDente?'selected':''}>✨ Harm.</option>
      <option value="Odontologia" ${ehDente?'selected':''}>🦷 Dente</option>
    </select>
    <input type="text" class="orc-dente" placeholder="Dente" style="width:64px;flex-shrink:0;display:${ehDente?'block':'none'}"/>
    <input type="text" class="orc-trat" list="${ehDente?'lista-trats-dente':'lista-trats-harmonizacao'}" placeholder="Tratamento..." style="flex:1" onchange="autoPrecoConvenio(this)"/>
    <input type="number" class="orc-val" placeholder="R$" min="0" step="0.01" oninput="calcTotal()" style="width:110px;text-align:right;flex-shrink:0"/>
    <button class="btn dan" aria-label="Remover item" style="padding:6px 8px;flex-shrink:0" onclick="this.closest('.orc-linha').remove();calcTotal()" title="Remover item">✕</button>`;
  el.appendChild(d);
}

// Puxa os itens de um "Orçamento Simples" salvo dessa paciente pra dentro
// da Ficha de Orçamento — sem tocar em nada que já esteja preenchido (nem
// nos tratamentos já digitados, nem em Condições de Pagamento/Observações/
// Validade). Só acrescenta os itens no final da lista de tratamentos.
// Se houver mais de um Orçamento Simples salvo (ex: vários feitos no
// mesmo dia), mostra uma lista pra escolher qual puxar — com só um, puxa
// direto sem perguntar.
async function puxarOrcamentoSimples(){
  if(!pacSelecionada){toast('Selecione um paciente primeiro!','vermelho');return;}
  const{data:docs}=await db.from('documentos').select('dados,criado_em').eq('paciente_id',pacSelecionada.id).eq('tipo','orcamento-simples').order('criado_em',{ascending:false});
  const validos=(docs||[]).filter(d=>(d.dados?.itens||[]).some(i=>i.desc));
  if(!validos.length){toast('Nenhum Orçamento Simples encontrado pra essa paciente.','vermelho');return;}
  if(validos.length===1){ aplicarItensOrcSimples(validos[0].dados); return; }
  abrirEscolhaOrcSimples(validos);
}

function aplicarItensOrcSimples(dadosSimples){
  const itens=(dadosSimples?.itens||[]).filter(i=>i.desc);
  const categoria=dadosSimples.categoriaPadrao||CATEGORIA_PADRAO();
  itens.forEach(item=>{
    addItemOrc();
    const linhas=document.querySelectorAll('#orc-itens .orc-linha');
    const linha=linhas[linhas.length-1];
    const selectCat=linha.querySelector('.orc-linha-cat');
    const inputTrat=linha.querySelector('.orc-trat');
    const inputVal=linha.querySelector('.orc-val');
    if(selectCat){ selectCat.value=categoria; aplicarCategoriaLinha(selectCat); }
    if(inputTrat) inputTrat.value=item.desc||'';
    if(inputVal) inputVal.value=item.val||'';
  });
  calcTotal();
  toast(`${itens.length} ${itens.length===1?'item puxado':'itens puxados'} do Orçamento Simples ✓`,'verde');
}

// ── Puxar itens da Ficha Clínica / Odontograma pra Ficha de Orçamento ──
// Mesmo comportamento do Orçamento Simples: só ACRESCENTA linhas (não mexe em
// condições de pagamento/observações/validade); categoria sempre Odontologia;
// se houver mais de uma ficha salva, abre a escolha.
function itensDoOdontograma(dados){
  return (dados?.trats||[])
    .map(t=>({desc:(t.trat||'').trim()||(t.dente?`Tratamento no dente ${t.dente}`:''),dente:(t.dente||'').trim(),val:parseFloat(t.val)||0}))
    .filter(t=>t.desc&&(t.val>0||(t.dente&&t.desc)));
}

async function puxarOdontograma(){
  if(!pacSelecionada){toast('Selecione um paciente primeiro!','vermelho');return;}
  const{data:docs,error}=await db.from('documentos').select('dados,criado_em').eq('paciente_id',pacSelecionada.id).eq('tipo','odontograma').order('criado_em',{ascending:false});
  if(error){toast('Não foi possível ler os odontogramas: '+error.message,'vermelho');return;}
  const validos=(docs||[]).filter(d=>itensDoOdontograma(d.dados).length);
  if(!validos.length){toast('Nenhum Odontograma com tratamentos encontrado pra essa paciente.','vermelho');return;}
  if(validos.length===1){ aplicarItensOdontograma(validos[0].dados); return; }
  abrirEscolhaOrcSimples(validos,'odonto');
}

function aplicarItensOdontograma(dados){
  const itens=itensDoOdontograma(dados);
  itens.forEach(item=>{
    addItemOrc();
    const linhas=document.querySelectorAll('#orc-itens .orc-linha');
    const linha=linhas[linhas.length-1];
    const selectCat=linha.querySelector('.orc-linha-cat');
    if(selectCat){ selectCat.value='Odontologia'; aplicarCategoriaLinha(selectCat); }
    const inputTrat=linha.querySelector('.orc-trat');
    const inputVal=linha.querySelector('.orc-val');
    const inputDente=linha.querySelector('.orc-dente');
    if(inputTrat) inputTrat.value=item.desc;
    if(inputVal) inputVal.value=item.val||'';
    if(inputDente) inputDente.value=item.dente;
  });
  calcTotal();
  toast(`${itens.length} ${itens.length===1?'item puxado':'itens puxados'} do Odontograma ✓`,'verde');
}

let _orcsEscolhaOpcoes=[];
let _escolhaOrigem='simples';
function abrirEscolhaOrcSimples(opcoes,origem){
  _escolhaOrigem=origem||'simples';
  _orcsEscolhaOpcoes=opcoes;
  document.getElementById('escolha-orcs-titulo').textContent=_escolhaOrigem==='odonto'?'Qual Odontograma puxar?':'Qual Orçamento Simples puxar?';
  const lista=document.getElementById('escolha-orcs-lista');
  lista.innerHTML=opcoes.map((o,i)=>{
    const itens=_escolhaOrigem==='odonto'
      ?itensDoOdontograma(o.dados).map(it=>({desc:it.desc+(it.dente&&!/dente/i.test(it.desc)?` (dente ${it.dente})`:''),val:it.val}))
      :(o.dados?.itens||[]).filter(it=>it.desc);
    const total=itens.reduce((s,it)=>s+(parseFloat(it.val)||0),0);
    const primeiro=itens[0]?.desc||'';
    const resumo=itens.length>1?`${primeiro} + ${itens.length-1}`:primeiro;
    const dt=new Date(o.criado_em);
    const dataFmt=dt.toLocaleDateString('pt-BR')+' '+dt.toLocaleTimeString('pt-BR',{hour:'2-digit',minute:'2-digit'});
    return `<button class="btn" style="width:100%;text-align:left;margin-bottom:8px;display:flex;flex-direction:column;align-items:flex-start;gap:2px;padding:10px 12px" onclick="escolherOrcSimples(${i})">
      <span style="font-weight:600;font-size:13px">${escapeHtml(dataFmt)} · ${itens.length} ${itens.length===1?'item':'itens'} · ${fmtBRL(total)}</span>
      <span style="font-size:12px;color:var(--ct)">${escapeHtml(resumo)}</span>
    </button>`;
  }).join('');
  document.getElementById('modal-escolha-orcs').style.display='flex';
}

function escolherOrcSimples(i){
  const escolhido=_orcsEscolhaOpcoes[i];
  document.getElementById('modal-escolha-orcs').style.display='none';
  if(!escolhido) return;
  if(_escolhaOrigem==='odonto') aplicarItensOdontograma(escolhido.dados);
  else aplicarItensOrcSimples(escolhido.dados);
}

function fecharEscolhaOrcSimples(){
  document.getElementById('modal-escolha-orcs').style.display='none';
}

// Se o paciente tem convênio e existe um preço cadastrado para esse procedimento,
// preenche automaticamente o valor (só quando o campo valor ainda está vazio,
// para nunca sobrescrever algo que a Dra. já digitou).
async function autoPrecoConvenio(inputTrat){
  try{
    const convenioId=pacSelecionada?.convenio_id;
    if(!convenioId) return;
    const nomeProc=(inputTrat.value||'').trim();
    if(!nomeProc) return;
    const linha=inputTrat.closest('.orc-linha')||inputTrat.closest('tr');
    const inputVal=linha?.querySelector('.orc-val');
    if(!inputVal||inputVal.value) return;
    const{data}=await db.from('convenio_precos').select('valor').eq('convenio_id',convenioId).ilike('procedimento',nomeProc).limit(1);
    if(data&&data[0]){
      inputVal.value=data[0].valor;
      calcTotal();
    }
  }catch(e){console.warn('[auto-preco-convenio]',e);}
}

// Categoria padrão usada apenas para pré-marcar uma linha recém-criada — cada
// linha tem sua própria categoria a partir daqui, e pode ser trocada individualmente
function categoriaDefaultOrc(){
  return document.querySelector('input[name="orc-categoria"]:checked')?.value||CATEGORIA_PADRAO();
}

// Mantido por compatibilidade — atualiza só o texto padrão usado na impressão
function toggleCategoriaOrc(){
  const cat=categoriaDefaultOrc();
  const elPrint=document.getElementById('orc-categoria-print');
  if(elPrint) elPrint.textContent='Categoria padrão para novos itens: '+(cat==='Odontologia'?'🦷 ':'✨ ')+cat;
}

// Aplica a categoria escolhida NESSA linha específica: mostra/esconde o campo Dente,
// ajusta a lista de sugestões de tratamento e reorganiza a grade (se necessário)
function aplicarCategoriaLinha(select){
  const linha=select.closest('.orc-linha');
  if(!linha) return;
  const ehDente=select.value==='Odontologia';
  const dente=linha.querySelector('.orc-dente');
  const trat=linha.querySelector('.orc-trat');
  if(dente) dente.style.display=ehDente?'block':'none';
  if(trat) trat.setAttribute('list',ehDente?'lista-trats-dente':'lista-trats-harmonizacao');
  if(getComputedStyle(linha).display==='grid'){
    linha.style.gridTemplateColumns = ehDente
      ? '24px 95px 60px 1fr 110px auto 32px'
      : '24px 95px 1fr 110px auto 32px';
  }
}

// Listas de tratamentos por categoria (sem divisores — divisores numa datalist
// apareciam como opções clicáveis reais, podendo ser selecionadas por engano)
if(!document.getElementById('lista-trats-harmonizacao')){
  const dl=document.createElement('datalist');
  dl.id='lista-trats-harmonizacao';
  [
    'Botox (toxina botulínica)','Botox para bruxismo (masseter)','Botox para sorriso gengival',
    'Preenchimento labial','Preenchimento de bigode chinês','Preenchimento de olheiras',
    'Preenchimento de mandíbula','Preenchimento de mento (queixo)','Preenchimento de têmporas',
    'Preenchimento de maçãs do rosto','Radiesse (hidroxiapatita de cálcio)',
    'Enzima hialuronidase (dissolução)','Bichectomia','Rinomodelação',
    'Lifting com fios de PDO','Bioestimulador de colágeno','Skinbooster',
    'PRP / PRF (plasma rico em plaquetas)','Lipo de papada (Deoxicolato)',
    'Consulta / avaliação','Outro'
  ].forEach(t=>{
    const op=document.createElement('option');op.value=t;dl.appendChild(op);
  });
  document.body.appendChild(dl);
}
if(!document.getElementById('lista-trats-dente')){
  const dl=document.createElement('datalist');
  dl.id='lista-trats-dente';
  [
    'Harmonização do sorriso','Clareamento dental (consultório)','Clareamento dental (caseiro)',
    'Facetas de porcelana','Facetas de resina','Facetas de cerâmica (e.max)','Facetas de zircônia','Faceta provisória','Lentes de contato dental',
    'Design de sorriso','Restauração estética (resina)','Contorno gengival / Gengivoplastia',
    'Alongamento de coroa clínica','Micropigmentação labial','Fechamento de diastema (resina)',
    'Profilaxia (limpeza dental)','Profilaxia infantil','Profilaxia + flúor','Jato de bicarbonato/glicina','Raspagem e alisamento radicular','Aplicação de flúor',
    'Aplicação de selante','Consulta de manutenção','Radiografia (RX)',
    'Restauração (resina composta)','Restauração (amálgama)','Restauração de urgência',
    'Restauração em ionômero de vidro','Pino intra-radicular (núcleo)','Reparo de restauração','Polimento dental',
    'Tratamento de canal (unirradicular)','Tratamento de canal (birradicular)',
    'Tratamento de canal (multirradicular)','Retratamento de canal',
    'Pulpotomia','Capeamento pulpar',
    'Implante dentário','Coroa sobre implante','Enxerto ósseo','Regeneração óssea guiada (ROG)',
    'Tratamento periodontal','Cirurgia periodontal','Manutenção periodontal','Enxerto gengival',
    'Cirurgia de retalho periodontal','Enxerto de tecido conjuntivo',
    'Aparelho ortodôntico (metálico)','Aparelho ortodôntico (estético)',
    'Alinhador invisível','Manutenção ortodôntica','Contenção ortodôntica',
    'Extração simples','Extração de siso (terceiro molar)','Frenectomia labial','Frenectomia lingual',
    'Cirurgia ortognática','Osteotomia','Apicectomia','Biópsia oral','Remoção de cisto/tumor odontogênico',
    'Prótese total (dentadura)','Prótese parcial removível (PPR)','Prótese fixa (ponte)',
    'Manutenção/reparo de prótese','Reembasamento de prótese',
    'Tomografia computadorizada (TC)','Documentação ortodôntica','Moldagem / modelo de estudo','Fotografia odontológica',
    'Tratamento de DTM','Placa para apneia do sono / ronco','Atendimento odontopediátrico',
    'Placa de bruxismo (esplinte)','Placa clareadora','Consulta / avaliação',
    'Urgência odontológica','Outro'
  ].forEach(t=>{
    const op=document.createElement('option');op.value=t;dl.appendChild(op);
  });
  document.body.appendChild(dl);
}
// Lista combinada (Harmonização + Dente) — usada no campo "Procedimento realizado" do
// Histórico de Atendimentos, já que ali as linhas podem ser de categorias diferentes
if(!document.getElementById('lista-trats-todos')){
  const dl=document.createElement('datalist');
  dl.id='lista-trats-todos';
  const opcoesHarm=document.getElementById('lista-trats-harmonizacao')?.querySelectorAll('option')||[];
  const opcoesDente=document.getElementById('lista-trats-dente')?.querySelectorAll('option')||[];
  const vistos=new Set();
  [...opcoesHarm,...opcoesDente].forEach(o=>{
    if(vistos.has(o.value)) return;
    vistos.add(o.value);
    const op=document.createElement('option');op.value=o.value;dl.appendChild(op);
  });
  document.body.appendChild(dl);
}

function calcTotal(){
  let t=0;
  document.querySelectorAll('#orc-itens .orc-val').forEach(i=>t+=parseFloat(i.value)||0);
  document.getElementById('orc-total').textContent=fmtBRL(t);
}

function getOrcItens(){
  const itens=[];
  document.querySelectorAll('#orc-itens .orc-linha').forEach(linha=>{
    const dente=linha.querySelector('.orc-dente')?.value||'';
    const trat=linha.querySelector('.orc-trat')?.value||'';
    const val=parseFloat(linha.querySelector('.orc-val')?.value)||0;
    const categoria=linha.querySelector('.orc-linha-cat')?.value||CATEGORIA_PADRAO();
    if(trat||val) itens.push({trat,val,dente,categoria});
  });
  return itens;
}

// ── HISTÓRICO DE ATENDIMENTOS (Ficha de Orçamento) ──
// Carrega o histórico ao abrir o orçamento: preserva o que já estava salvo (inclusive
// linhas digitadas manualmente) e ACRESCENTA automaticamente atendimentos novos (datas
// que ainda não apareciam na tabela) — sem nunca apagar o que já estava lá.
async function carregarHistoricoOrcInicial(historicoSalvo){
  document.getElementById('orc-historico').innerHTML='';
  const base=historicoSalvo||[];
  base.forEach(row=>{
    addLinhaHistoricoOrc();
    const trs=document.querySelectorAll('#orc-historico tr');
    const tr=trs[trs.length-1];
    const inputs=tr.querySelectorAll('input');
    row.forEach((v,i)=>{if(inputs[i])inputs[i].value=v;});
  });
  if(!pacSelecionada) return;
  const {data:pac}=await db.from('pacientes').select('atendimentos').eq('id',pacSelecionada.id).single();
  const atends=(pac?.atendimentos||[]).slice().sort((a,b)=>(a.data||'').localeCompare(b.data||''));
  const datasExistentes=new Set(base.map(r=>r[0]));
  atends.forEach(at=>{
    if(datasExistentes.has(at.data)) return;
    const trats=(at.trats&&at.trats.length)?at.trats:[{nome:'',dente:'',valor:at.valor}];
    trats.forEach(t=>{
      addLinhaHistoricoOrc();
      const trs=document.querySelectorAll('#orc-historico tr');
      const tr=trs[trs.length-1];
      const inputs=tr.querySelectorAll('input');
      if(inputs[0]) inputs[0].value=at.data||'';
      if(inputs[1]) inputs[1].value=t.dente||'';
      if(inputs[2]) inputs[2].value=t.nome||'';
      if(inputs[3]) inputs[3].value=t.valor||'';
    });
  });
  if(base.length===0 && atends.length===0){
    addLinhaHistoricoOrc();addLinhaHistoricoOrc();addLinhaHistoricoOrc();
  }
}

function addLinhaHistoricoOrc(){
  const tb=document.getElementById('orc-historico');
  const tr=document.createElement('tr');
  tr.innerHTML=`<td style="padding:6px;border:1px solid var(--borda)"><input type="date" style="width:100%;padding:4px;font-size:12px"/></td>
    <td class="orc-hist-dente-col" style="padding:6px;border:1px solid var(--borda)"><input type="text" placeholder="Dente" style="width:100%;padding:4px;font-size:12px"/></td>
    <td style="padding:6px;border:1px solid var(--borda)"><input type="text" class="orc-trat" list="lista-trats-todos" placeholder="Procedimento..." style="width:100%;padding:4px;font-size:12px"/></td>
    <td style="padding:6px;border:1px solid var(--borda);text-align:right"><input type="number" min="0" step="0.01" placeholder="0,00" style="width:100%;padding:4px;font-size:12px;text-align:right"/></td>`;
  tb.appendChild(tr);
}

// Puxa o histórico já registrado em "✅ Procedimento realizado" (tabela pacientes.atendimentos)
// silencioso=true: usado na abertura automática da ficha (não pede confirmação)
async function atualizarHistoricoOrcDoAtendimento(silencioso){
  if(!pacSelecionada) return;
  if(!silencioso){
    if(!confirm('Isso vai substituir as linhas atuais pelas registradas em "Procedimento realizado". Linhas digitadas manualmente e ainda não salvas serão perdidas. Continuar?')) return;
  }
  const {data:pac}=await db.from('pacientes').select('atendimentos').eq('id',pacSelecionada.id).single();
  const atends=(pac?.atendimentos||[]).slice().sort((a,b)=>(a.data||'').localeCompare(b.data||''));
  document.getElementById('orc-historico').innerHTML='';
  if(atends.length===0){
    addLinhaHistoricoOrc();addLinhaHistoricoOrc();addLinhaHistoricoOrc();
    return;
  }
  atends.forEach(at=>{
    const trats=(at.trats&&at.trats.length)?at.trats:[{nome:'',dente:'',valor:at.valor}];
    trats.forEach(t=>{
      addLinhaHistoricoOrc();
      const trs=document.querySelectorAll('#orc-historico tr');
      const tr=trs[trs.length-1];
      const inputs=tr.querySelectorAll('input');
      if(inputs[0]) inputs[0].value=at.data||'';
      if(inputs[1]) inputs[1].value=t.dente||'';
      if(inputs[2]) inputs[2].value=t.nome||'';
      if(inputs[3]) inputs[3].value=t.valor||'';
    });
  });
  if(!silencioso) toast('Histórico atualizado a partir dos atendimentos registrados ✓','verde');
}

// Calcula a data de validade a partir do número de dias informado (igual ao papel: "válido por X dias")
function calcValidadeOrc(){
  const dias=parseInt(document.getElementById('orc-validade-dias')?.value)||0;
  const campoData=document.getElementById('orc-validade');
  if(!dias){ return; }
  const dt=new Date();
  dt.setDate(dt.getDate()+dias);
  campoData.value=dt.toISOString().split('T')[0];
}

// ── ASSINATURA DIGITAL ──
const sigs={};
function iniciarSig(id){
  // Configura eventos de desenho SEM limpar o canvas
  // A limpeza só acontece via botão "Limpar" (limparSig)
  const setup=()=>{
    const canvas=document.getElementById(id);
    if(!canvas){setTimeout(setup,100);return;}
    const ctx=canvas.getContext('2d');
    ctx.strokeStyle='#1A1916';ctx.lineWidth=2;ctx.lineCap='round';ctx.lineJoin='round';
    let drawing=false,lastX=0,lastY=0;
    function getPos(e){
      const r=canvas.getBoundingClientRect();
      if(e.touches){return{x:e.touches[0].clientX-r.left,y:e.touches[0].clientY-r.top};}
      return{x:e.clientX-r.left,y:e.clientY-r.top};
    }
    canvas.onmousedown=canvas.ontouchstart=(e)=>{e.preventDefault();drawing=true;const p=getPos(e);lastX=p.x;lastY=p.y;};
    canvas.onmousemove=canvas.ontouchmove=(e)=>{e.preventDefault();if(!drawing)return;const p=getPos(e);ctx.beginPath();ctx.moveTo(lastX,lastY);ctx.lineTo(p.x,p.y);ctx.stroke();lastX=p.x;lastY=p.y;};
    canvas.onmouseup=canvas.ontouchend=()=>{drawing=false;};
    canvas.onmouseleave=()=>{drawing=false;};
    sigs[id]=canvas;
  };
  setTimeout(setup,80);
}

function limparSig(id){const canvas=document.getElementById(id);if(canvas)canvas.getContext('2d').clearRect(0,0,canvas.width,canvas.height);}

function getSig(id){
  const canvas=document.getElementById(id);
  if(!canvas)return null;
  const ctx=canvas.getContext('2d');
  const data=ctx.getImageData(0,0,canvas.width,canvas.height).data;
  const hasContent=data.some((v,i)=>i%4===3&&v>0);
  if(!hasContent)return null;
  // Comprimir: criar canvas menor e usar JPEG 60%
  const c2=document.createElement('canvas');
  c2.width=280;c2.height=100;
  const ctx2=c2.getContext('2d');
  ctx2.fillStyle='#fff';ctx2.fillRect(0,0,280,100);
  ctx2.drawImage(canvas,0,0,280,100);
  return c2.toDataURL('image/jpeg',0.6);
}

// ── SALVAR DOCUMENTO ──
async function salvarDoc(tipo){
  if(!pacSelecionada){toast('Selecione um paciente primeiro!','vermelho');return;}
  const sigPac=getSig(`sig-${tipo}-pac`)||getSig(`sig-an-pac`)||getSig(`sig-img-pac`)||null;
  // Receituários não têm quadro de assinatura: grava a assinatura do profissional
  // que está aparecendo no documento (não cai nos quadros de outros painéis).
  const sigPro=PAINEIS_RECEITA.includes(tipo)
    ?(_assinaturaExibida&&_assinaturaExibida.img)||null
    :getSig(`sig-${tipo}-pro`)||getSig(`sig-an-pro`)||getSig(`sig-img-pro`)||null;
  let dados={};
  if(TIPOS_COM_ASSINANTE.includes(tipo)&&_assinaturaExibida){
    dados.assinanteNome=_assinaturaExibida.nome;
    dados.assinanteRegistro=_assinaturaExibida.registro;
  }
  if(tipo==='anamnese'){
    dados.respostas={};
    anTodasPerguntas().forEach(q=>{
      let v='naoresp';
      document.querySelectorAll(`input[name="${q.id}"]`).forEach(r=>{ if(r.checked) v=r.value; });
      const qual=document.getElementById('qual-'+q.id)?.value||'';
      dados.respostas[q.id]={v,qual};
    });
    dados.obs=document.getElementById('an-obs')?.value||'';
    dados.endereco=document.getElementById('an-endereco')?.value||'';
    dados.cpf=document.getElementById('an-cpf')?.value||'';
    dados.rg=document.getElementById('an-rg')?.value||'';
    dados.sexo=document.getElementById('an-sexo')?.value||'';
    dados.queixa=document.getElementById('an-queixa')?.value||'';
    dados.expectativa=document.getElementById('an-expectativa')?.value||'';
    dados.pa=document.getElementById('an-pa')?.value||'';
    dados.peso=document.getElementById('an-peso')?.value||'';
    dados.altura=document.getElementById('an-altura')?.value||'';
    dados.escovacaoFreq=document.getElementById('an-escovacao-freq')?.value||'';
  } else if(tipo==='orcamento'){
    dados.itens=getOrcItens();
    dados.pagamento=document.getElementById('orc-pagamento')?.value||'';
    dados.obs=document.getElementById('orc-obs')?.value||'';
    dados.validade=document.getElementById('orc-validade')?.value||'';
    dados.validadeDias=document.getElementById('orc-validade-dias')?.value||'';
    dados.categoriaPadrao=document.querySelector('input[name="orc-categoria"]:checked')?.value||CATEGORIA_PADRAO();
    dados.historico=Array.from(document.querySelectorAll('#orc-historico tr')).map(tr=>
      Array.from(tr.querySelectorAll('input')).map(i=>i.value)
    ).filter(row=>row.some(v=>v));
    dados.produtos=getProdutosOrcamento();
  } else if(tipo==='autorizacao-imagem'){
    dados.rg=document.getElementById('img-rg')?.value||'';
    dados.cpf=document.getElementById('img-cpf')?.value||'';
  } else if(tipo==='planejamento'){
    dados.procs=Array.from(document.querySelectorAll('#plan-procs input:checked')).map(i=>i.nextElementSibling?.textContent||'');
    dados.outros=[document.getElementById('plan-outros1')?.value||'',document.getElementById('plan-outros2')?.value||'',document.getElementById('plan-outros3')?.value||''];
    // Regiões toxina - capturar label + valor
    dados.regioes={};
    document.querySelectorAll('#plan-regioes > div').forEach((div,i)=>{
      const inp=div.querySelector('input[type=number]');
      const lbl=div.querySelector('label');
      if(inp&&inp.value) dados.regioes[lbl?lbl.textContent:i]=inp.value;
    });
    dados.validade=document.getElementById('plan-validade')?.value||'';
    dados.lote=document.getElementById('plan-lote')?.value||'';
    dados.diluicao=document.getElementById('plan-diluicao')?.value||'';
    // Preenchimentos - cada div tem 3 inputs (região, volume, produto)
    dados.preench=Array.from(document.querySelectorAll('#plan-preench > div')).map(div=>
      Array.from(div.querySelectorAll('input')).map(i=>i.value)
    ).filter(row=>row.some(v=>v));
    dados.anotacoes=document.getElementById('plan-anotacoes')?.value||'';
  } else if(tipo==='odontograma'){
    dados.estadoDentes=JSON.parse(JSON.stringify(estadoDentes||{}));
    dados.trats=Array.from(document.querySelectorAll('#od-trats tr')).map(tr=>{
      const inputs=tr.querySelectorAll('input');
      return{dente:inputs[0]?.value||'',trat:inputs[1]?.value||'',val:inputs[2]?.value||''};
    }).filter(r=>r.dente||r.trat||r.val);
    dados.end=document.getElementById('od-end')?.value||'';
    dados.bairro=document.getElementById('od-bairro')?.value||'';
    dados.cidade=document.getElementById('od-cidade')?.value||'';
    dados.rg=document.getElementById('od-rg')?.value||'';
    dados.cpf=document.getElementById('od-cpf')?.value||'';
    dados.resp=document.getElementById('od-resp')?.value||'';
    dados.validade=document.getElementById('od-validade-dias')?.value||'';
    dados.pagamento=document.getElementById('od-pagamento')?.value||'';
    dados.obs=document.getElementById('od-obs')?.value||'';
  } else if(tipo==='anamnese-odonto'){
    dados.rg=document.getElementById('ao-rg')?.value||'';
    dados.cpf=document.getElementById('ao-cpf')?.value||'';
    dados.end=document.getElementById('ao-end')?.value||'';
    dados.resp=document.getElementById('ao-resp')?.value||'';
    dados.obs=document.getElementById('ao-obs')?.value||'';
    // Histórico clínico
    dados.historico=Array.from(document.querySelectorAll('#ao-historico tr')).map(tr=>
      Array.from(tr.querySelectorAll('input')).map(i=>i.value)
    ).filter(row=>row.some(v=>v));
    // Perguntas Sim/Não (anamnese geral)
    dados.perguntas={};
    AO_PERGUNTAS.forEach((_,i)=>{
      const checked=document.querySelector(`input[name="ao-${i}"]:checked`);
      dados.perguntas[i]=checked?checked.value:'nao';
    });
    // Saúde bucal
    dados.bucal={};
    AO_BUCAL.forEach((_,i)=>{
      const checked=document.querySelector(`input[name="aob-${i}"]:checked`);
      dados.bucal[i]=checked?checked.value:'nao';
    });
  } else if(tipo.startsWith('termo-')){
    dados.cpf=document.getElementById(`${tipo}-cpf`)?.value||'';
    dados.rg=document.getElementById(`${tipo}-rg`)?.value||'';
  } else if(tipo==='receituario'){
    dados.data=document.getElementById('rec-data')?.value||'';
    dados.cid=document.getElementById('rec-cid')?.value||'';
    dados.obs=document.getElementById('rec-obs')?.value||'';
    dados.medicamentos=Array.from(document.querySelectorAll('#rec-medicamentos > div')).map(div=>({
      nome:div.querySelector('.rec-med-nome')?.value||'',
      qtd:div.querySelector('.rec-med-qtd')?.value||'',
      posologia:div.querySelector('.rec-med-posologia')?.value||''
    })).filter(m=>m.nome);
  } else if(tipo==='receituario-estetico'){
    dados.data=document.getElementById('rece-data')?.value||'';
    dados.procedimento=document.getElementById('rece-procedimento')?.value||'';
    dados.obs=document.getElementById('rece-obs')?.value||'';
    dados.retorno=document.getElementById('rece-retorno')?.value||'';
    dados.produtos=Array.from(document.querySelectorAll('#rece-produtos > div')).map(div=>({
      nome:div.querySelector('.rece-prod-nome')?.value||'',
      freq:div.querySelector('.rece-prod-freq')?.value||'',
      obs:div.querySelector('.rece-prod-obs')?.value||''
    })).filter(p=>p.nome);
    dados.cuidados=Array.from({length:8},(_,i)=>document.getElementById('rece-c'+(i+1))?.checked||false);
  } else if(tipo==='receituario-simples'){
    dados.data=document.getElementById('recs-data')?.value||'';
    dados.conteudo=document.getElementById('recs-area')?.innerHTML||'';
  } else if(tipo==='orcamento-simples'){
    dados.data=document.getElementById('orcs-data')?.value||'';
    dados.categoriaPadrao=document.querySelector('input[name="orcs-categoria"]:checked')?.value||CATEGORIA_PADRAO();
    dados.itens=getOrcsItens();
    dados.pagamento=document.getElementById('orcs-pagamento')?.value||'';
    dados.obs=document.getElementById('orcs-obs')?.value||'';
    dados.validade=document.getElementById('orcs-validade')?.value||'';
    dados.validadeDias=document.getElementById('orcs-validade-dias')?.value||'';
  } else if(tipo==='atestado'){
    dados.data=document.getElementById('atestado-data')?.value||'';
    dados.dias=document.getElementById('atestado-dias')?.value||'';
    dados.cid=document.getElementById('atestado-cid')?.value||'';
    dados.finalidade=finalidadeAtestadoAtual();
    dados.obs=document.getElementById('atestado-obs')?.value||'';
  }


  const btnSalvar=document.querySelector(`[onclick="salvarDoc('${tipo}')"]`);
  if(btnSalvar){btnSalvar.disabled=true;btnSalvar.textContent='Salvando...';}

  const{error}=await db.from('documentos').insert({
    paciente_id:pacSelecionada.id,
    tipo,
    dados,
    assinatura_paciente:sigPac,
    assinatura_profissional:sigPro,
    data_assinatura:HOJE
  });

  if(btnSalvar){btnSalvar.disabled=false;btnSalvar.textContent=(tipo==='orcamento'||tipo==='orcamento-simples')?'✓ Salvar orçamento':'✓ Salvar documento';}

  if(error){
    console.error('Erro Supabase:', error);
    alert('Erro ao salvar: ' + (error.message||JSON.stringify(error)));
    return;
  }
  toast('Documento salvo com sucesso! ✓','verde');
  carregarDocsSalvos();
  voltarDocs();
}

async function verDoc(id,tipo){
  const{data,error}=await db.from('documentos').select('*').eq('id',id).single();
  if(!data){toast('Erro ao carregar documento','vermelho');return;}
  const d=data.dados||{};

  // Ativa modo visualização para o iniciarSig não apagar o canvas
  _modoVer=true;

  // Abre o painel (já preenche os campos base via abrirDoc). O local/data junto das assinaturas
  // usa a data em que o documento foi feito, não a de hoje.
  window._dataDocLocal=(data.data_assinatura||data.criado_em||'').split('T')[0]||null;
  try{ await abrirDoc(tipo); } finally { window._dataDocLocal=null; }

  // Aguarda o DOM renderizar antes de preencher
  await new Promise(r=>setTimeout(r,120));
  if(tipo==='orcamento'){
    // Não sobrescrever itens do plano ativo — apenas condições e validade do documento histórico
    if(d.pagamento) document.getElementById('orc-pagamento').value=d.pagamento;
    if(d.obs) document.getElementById('orc-obs').value=d.obs;
    if(d.validade) document.getElementById('orc-validade').value=d.validade;
    if(d.validadeDias) document.getElementById('orc-validade-dias').value=d.validadeDias;
    if(d.categoriaPadrao){
      const radio=document.querySelector(`input[name="orc-categoria"][value="${d.categoriaPadrao}"]`);
      if(radio) radio.checked=true;
    }
    toggleCategoriaOrc();
    // Histórico de atendimentos — carrega o que estava salvo neste documento
    document.getElementById('orc-historico').innerHTML='';
    if(d.historico&&d.historico.length>0){
      d.historico.forEach(row=>{
        addLinhaHistoricoOrc();
        const trs=document.querySelectorAll('#orc-historico tr');
        const tr=trs[trs.length-1];
        const inputs=tr.querySelectorAll('input');
        row.forEach((v,i)=>{if(inputs[i])inputs[i].value=v;});
      });
    } else {
      await atualizarHistoricoOrcDoAtendimento(true);
    }
    // Carregar produtos utilizados salvos
    limparProdutosOrc();
    if(d.produtos&&d.produtos.length){
      d.produtos.forEach(p=>adicionarProdutoOrc(p));
    }
    // Se não tem plano ativo, carregar itens do histórico
    if(!window._planoAtual?.id){
      document.getElementById('orc-itens').innerHTML='';
      const itens=d.itens||[];
      if(itens.length===0){addItemOrc();addItemOrc();addItemOrc();}
      else{
        itens.forEach(item=>{
          addItemOrc();
          const linhas=document.querySelectorAll('#orc-itens .orc-linha');
          const ultima=linhas[linhas.length-1];
          if(ultima){
            ultima.querySelector('.orc-trat').value=item.trat||'';
            ultima.querySelector('.orc-val').value=item.val||'';
            if(ultima.querySelector('.orc-dente')) ultima.querySelector('.orc-dente').value=item.dente||'';
            const selCat=ultima.querySelector('.orc-linha-cat');
            if(selCat){ selCat.value=item.categoria||CATEGORIA_PADRAO(); aplicarCategoriaLinha(selCat); }
          }
        });
      }
      calcTotal();
    }

  } else if(tipo==='autorizacao-imagem'){
    if(d.rg) document.getElementById('img-rg').value=d.rg;
    if(d.cpf) document.getElementById('img-cpf').value=d.cpf;

  } else if(tipo==='anamnese'){
    preencherDocSalvo('anamnese', d);

  } else if(tipo.startsWith('termo-')){
    if(d.cpf) document.getElementById(`${tipo}-cpf`).value=d.cpf;
    if(d.rg) { const rg=document.getElementById(`${tipo}-rg`); if(rg) rg.value=d.rg; }

  } else if(tipo==='planejamento'){
    if(d.validade) document.getElementById('plan-validade').value=d.validade;
    if(d.lote) document.getElementById('plan-lote').value=d.lote;
    if(d.diluicao) document.getElementById('plan-diluicao').value=d.diluicao;
    if(d.anotacoes) document.getElementById('plan-anotacoes').value=d.anotacoes;
    if(d.outros){
      ['plan-outros1','plan-outros2','plan-outros3'].forEach((id,i)=>{
        const el=document.getElementById(id); if(el) el.value=d.outros[i]||'';
      });
    }
    if(d.procs){
      document.querySelectorAll('#plan-procs input[type=checkbox]').forEach(cb=>{
        if(d.procs.includes(cb.nextElementSibling?.textContent)) cb.checked=true;
      });
    }
    // Restaurar regiões toxina botulínica
    if(d.regioes){
      document.querySelectorAll('#plan-regioes > div').forEach(div=>{
        const inp=div.querySelector('input[type=number]');
        const lbl=div.querySelector('label');
        if(inp&&lbl){
          const val=d.regioes[lbl.textContent];
          if(val) inp.value=val;
        }
      });
    }
    // Restaurar preenchimentos
    if(d.preench&&d.preench.length>0){
      document.getElementById('plan-preench').innerHTML='';
      d.preench.forEach(row=>{
        addLinhaPreench();
        const divs=document.querySelectorAll('#plan-preench > div');
        const div=divs[divs.length-1];
        const inputs=div.querySelectorAll('input');
        row.forEach((v,i)=>{if(inputs[i])inputs[i].value=v;});
      });
      // Completar com linhas vazias até 4
      const atual=document.querySelectorAll('#plan-preench > div').length;
      for(let i=atual;i<4;i++) addLinhaPreench();
    }
  } else if(tipo==='odontograma'){
    if(d.end) document.getElementById('od-end').value=d.end;
    if(d.bairro) document.getElementById('od-bairro').value=d.bairro;
    if(d.cidade) document.getElementById('od-cidade').value=d.cidade;
    if(d.rg) document.getElementById('od-rg').value=d.rg;
    if(d.cpf) document.getElementById('od-cpf').value=d.cpf;
    if(d.resp) document.getElementById('od-resp').value=d.resp;
    if(d.validade) document.getElementById('od-validade-dias').value=d.validade;
    if(d.pagamento) document.getElementById('od-pagamento').value=d.pagamento;
    if(d.obs) document.getElementById('od-obs').value=d.obs;
    if(d.estadoDentes&&Object.keys(d.estadoDentes).length>0){
      estadoDentes=d.estadoDentes;
      renderOdontograma();
    }
    if(d.trats&&d.trats.length>0){
      document.getElementById('od-trats').innerHTML='';
      d.trats.forEach(r=>{
        addLinhaOdonto();
        const trs=document.querySelectorAll('#od-trats tr');
        const tr=trs[trs.length-1];
        const inputs=tr.querySelectorAll('input');
        if(inputs[0]) inputs[0].value=r.dente||'';
        if(inputs[1]) inputs[1].value=r.trat||'';
        if(inputs[2]) inputs[2].value=r.val||'';
      });
      calcTotalOdonto();
    }
  } else if(tipo==='anamnese-odonto'){
    if(d.rg) document.getElementById('ao-rg').value=d.rg;
    if(d.cpf) document.getElementById('ao-cpf').value=d.cpf;
    if(d.end) document.getElementById('ao-end').value=d.end;
    if(d.resp) document.getElementById('ao-resp').value=d.resp;
    if(d.obs) document.getElementById('ao-obs').value=d.obs;
    // Restaurar histórico clínico
    if(d.historico&&d.historico.length>0){
      document.getElementById('ao-historico').innerHTML='';
      d.historico.forEach(row=>{
        addLinhaHistorico();
        const trs=document.querySelectorAll('#ao-historico tr');
        const tr=trs[trs.length-1];
        const inputs=tr.querySelectorAll('input');
        row.forEach((v,i)=>{if(inputs[i])inputs[i].value=v;});
      });
      const atual=document.querySelectorAll('#ao-historico tr').length;
      for(let i=atual;i<5;i++) addLinhaHistorico();
    }
    if(d.perguntas){
      Object.entries(d.perguntas).forEach(([i,v])=>{
        const radio=document.querySelector(`input[name="ao-${i}"][value="${v}"]`);
        if(radio) radio.checked=true;
      });
    }
    if(d.bucal){
      Object.entries(d.bucal).forEach(([i,v])=>{
        const radio=document.querySelector(`input[name="aob-${i}"][value="${v}"]`);
        if(radio) radio.checked=true;
      });
    }
  } else if(tipo==='receituario'){
    if(d.data) document.getElementById('rec-data').value=d.data;
    if(d.cid)  document.getElementById('rec-cid').value=d.cid;
    if(d.obs)  document.getElementById('rec-obs').value=d.obs;
    if(d.medicamentos&&d.medicamentos.length){
      document.getElementById('rec-medicamentos').innerHTML='';
      d.medicamentos.forEach(m=>addMedicamento(m));
    }
  } else if(tipo==='receituario-estetico'){
    if(d.data)         document.getElementById('rece-data').value=d.data;
    if(d.procedimento) document.getElementById('rece-procedimento').value=d.procedimento;
    if(d.obs)          document.getElementById('rece-obs').value=d.obs;
    if(d.retorno)      document.getElementById('rece-retorno').value=d.retorno;
    if(d.produtos&&d.produtos.length){
      document.getElementById('rece-produtos').innerHTML='';
      d.produtos.forEach(p=>addProdutoEstetico(p));
    }
    if(d.cuidados){
      d.cuidados.forEach((v,i)=>{const el=document.getElementById('rece-c'+(i+1));if(el)el.checked=v;});
    }
  } else if(tipo==='receituario-simples'){
    if(d.data) document.getElementById('recs-data').value=d.data;
    document.getElementById('recs-area').innerHTML=d.conteudo||'';
  } else if(tipo==='orcamento-simples'){
    if(d.data) document.getElementById('orcs-data').value=d.data;
    const radioCat=document.querySelector(`input[name="orcs-categoria"][value="${d.categoriaPadrao||CATEGORIA_PADRAO()}"]`);
    if(radioCat) radioCat.checked=true;
    if(d.pagamento) document.getElementById('orcs-pagamento').value=d.pagamento;
    if(d.obs) document.getElementById('orcs-obs').value=d.obs;
    if(d.validade) document.getElementById('orcs-validade').value=d.validade;
    if(d.validadeDias) document.getElementById('orcs-validade-dias').value=d.validadeDias;
    document.getElementById('orcs-itens').innerHTML='';
    const itens=d.itens||[];
    if(!itens.length){addItemOrcSimples();addItemOrcSimples();}
    else itens.forEach(item=>addItemOrcSimples(item));
    calcTotalOrcSimples();
  } else if(tipo==='atestado'){
    if(d.data) document.getElementById('atestado-data').value=d.data;
    if(d.dias) document.getElementById('atestado-dias').value=d.dias;
    if(d.cid) document.getElementById('atestado-cid').value=d.cid;
    if(d.finalidade){
      const opcoes=Array.from(document.getElementById('atestado-finalidade').options).map(o=>o.value);
      if(opcoes.includes(d.finalidade)){
        document.getElementById('atestado-finalidade').value=d.finalidade;
        document.getElementById('atestado-finalidade-outro').style.display='none';
      } else {
        document.getElementById('atestado-finalidade').value='__outro__';
        document.getElementById('atestado-finalidade-outro').value=d.finalidade;
        document.getElementById('atestado-finalidade-outro').style.display='block';
      }
    }
    if(d.obs) document.getElementById('atestado-obs').value=d.obs;
    atualizarTextoAtestado();
  }

  if(TIPOS_COM_ASSINANTE.includes(tipo)) mostrarAssinatura(assinaturaDoDoc(data));

  // Restaurar assinaturas - iniciarSig não limpa mais o canvas, então pode fazer direto
  const sigIds={
    pac: [`sig-${tipo}-pac`, `sig-an-pac`, `sig-img-pac`],
    pro: [`sig-${tipo}-pro`, `sig-an-pro`, `sig-img-pro`]
  };
  setTimeout(()=>{
    if(data.assinatura_paciente) sigIds.pac.forEach(id=>restaurarSig(id,data.assinatura_paciente));
    if(data.assinatura_profissional&&!PAINEIS_RECEITA.includes(tipo)) sigIds.pro.forEach(id=>restaurarSig(id,data.assinatura_profissional));
  },150);

  toast('Documento carregado ✓','verde');
}

function restaurarSig(id,dataUrl){
  if(!dataUrl)return;
  const canvas=document.getElementById(id);
  if(!canvas)return;
  const img=new Image();
  img.onload=()=>{
    const ctx=canvas.getContext('2d');
    ctx.clearRect(0,0,canvas.width,canvas.height);
    ctx.drawImage(img,0,0,canvas.width,canvas.height);
  };
  img.src=dataUrl;
}

// ── PLANEJAMENTO ──
const PLAN_PROCS=['Toxina Botulínica','Preenchimento Facial','Preenchimento Labial','Bioestimuladores','Fios de Sustentação','Rinomodelação','Skinbooster','Microagulhamento','Peeling Químico','Bichectomia','Lipo de papada','Harmonização do sorriso'];
const PLAN_REGIOES=['Frontal','Corrugador','Prócero','Orbicular do olho','Mentual','Levantador do lábio superior','Depressor do septo nasal','Depressor do ângulo da boca','Platisma','Masseter','Outras'];

function toggleSecoesPlan(){
  // Toxina: aparece se o checkbox "Toxina Botulínica" está marcado OU alguma região tem unidades preenchidas
  const toxMarcado=document.getElementById('plck-0')?.checked;
  const toxComUnidades=Array.from(document.querySelectorAll('#plan-regioes input')).some(i=>i.value);
  const secTox=document.getElementById('sec-toxina-wrap');
  if(secTox) secTox.style.display=(toxMarcado||toxComUnidades)?'':'none';

  // Preenchimento: aparece se "Preenchimento Facial" ou "Preenchimento Labial" marcados, ou alguma linha preenchida
  const preMarcado=document.getElementById('plck-1')?.checked||document.getElementById('plck-2')?.checked;
  const preComLinha=Array.from(document.querySelectorAll('#plan-preench > div')).some(div=>Array.from(div.querySelectorAll('input')).some(i=>i.value));
  const secPre=document.getElementById('sec-preench-wrap');
  if(secPre) secPre.style.display=(preMarcado||preComLinha)?'':'none';
}

async function abrirPlanejamento(){
  const p=pacSelecionada;
  document.getElementById('plan-pac-info').innerHTML=`<div><div class="pac-info-nome">${escapeHtml(p.nome)}${p.apelido?` (${escapeHtml(p.apelido)})`:''}</div><div class="pac-info-sub">${escapeHtml(p.telefone)}${p.data_nascimento?' · Nasc: '+fDt(p.data_nascimento):''}</div></div>`;
  document.getElementById('plan-procs').innerHTML=PLAN_PROCS.map((c,i)=>`<div class="check-item"><input type="checkbox" id="plck-${i}" onchange="toggleSecoesPlan()"><label for="plck-${i}">${c}</label></div>`).join('');
  document.getElementById('plan-regioes').innerHTML=PLAN_REGIOES.map((r,i)=>`<div style="display:grid;grid-template-columns:140px 80px;gap:8px;align-items:center;margin-bottom:6px"><label style="text-transform:none;letter-spacing:0;font-size:13px;font-weight:400;color:var(--txt)">${r}</label><input type="number" id="plan-reg-${i}" placeholder="U" min="0" style="padding:5px 8px;font-size:13px" oninput="toggleSecoesPlan()"/></div>`).join('');
  document.getElementById('plan-preench').innerHTML='';
  for(let i=0;i<4;i++) addLinhaPreench();
  toggleSecoesPlan();

  // Carregar último planejamento salvo automaticamente
  const {data:docs} = await db.from('documentos').select('*')
    .eq('paciente_id', p.id).eq('tipo','planejamento')
    .order('criado_em',{ascending:false}).limit(1);

  if(docs && docs.length > 0){
    const d = docs[0].dados || {};
    // Indicar que está carregando dados salvos
    const info = document.getElementById('plan-pac-info');
    info.innerHTML += `<div style="font-size:11px;color:var(--verde-e);background:var(--verde-c);padding:4px 10px;border-radius:6px;margin-top:6px;display:inline-block">✅ Carregado do último planejamento (${fDt(docs[0].data_assinatura||docs[0].criado_em?.split('T')[0])})</div>`;

    // Preencher campos
    if(d.validade) document.getElementById('plan-validade').value=d.validade;
    if(d.lote) document.getElementById('plan-lote').value=d.lote;
    if(d.diluicao) document.getElementById('plan-diluicao').value=d.diluicao;
    if(d.anotacoes) document.getElementById('plan-anotacoes').value=d.anotacoes;
    if(d.outros){
      ['plan-outros1','plan-outros2','plan-outros3'].forEach((id,i)=>{
        const el=document.getElementById(id); if(el) el.value=d.outros[i]||'';
      });
    }
    // Marcar checkboxes
    if(d.procs){
      document.querySelectorAll('#plan-procs input[type=checkbox]').forEach(cb=>{
        if(d.procs.includes(cb.nextElementSibling?.textContent)) cb.checked=true;
      });
    }
    // Regiões toxina
    if(d.regioes){
      document.querySelectorAll('#plan-regioes > div').forEach(div=>{
        const inp=div.querySelector('input[type=number]');
        const lbl=div.querySelector('label');
        if(inp&&lbl){ const val=d.regioes[lbl.textContent]; if(val) inp.value=val; }
      });
    }
    // Preenchimentos
    if(d.preench&&d.preench.length>0){
      document.getElementById('plan-preench').innerHTML='';
      d.preench.forEach(row=>{
        addLinhaPreench();
        const divs=document.querySelectorAll('#plan-preench > div');
        const div=divs[divs.length-1];
        const inputs=div.querySelectorAll('input');
        row.forEach((v,i)=>{if(inputs[i])inputs[i].value=v;});
      });
      const atual=document.querySelectorAll('#plan-preench > div').length;
      for(let i=atual;i<4;i++) addLinhaPreench();
    }
  }
  toggleSecoesPlan();
}

function addLinhaPreench(){
  const el=document.getElementById('plan-preench');
  const d=document.createElement('div');
  d.style.cssText='display:grid;grid-template-columns:1fr 80px 1fr 30px;gap:6px;margin-bottom:6px;align-items:center';
  d.innerHTML=`<input type="text" placeholder="Região..." style="font-size:13px;padding:6px 8px" oninput="toggleSecoesPlan()"/>
    <input type="text" placeholder="Volume" style="font-size:13px;padding:6px 8px" oninput="toggleSecoesPlan()"/>
    <input type="text" placeholder="Produto..." style="font-size:13px;padding:6px 8px" oninput="toggleSecoesPlan()"/>
    <button class="btn dan no-print" aria-label="Remover item" style="padding:5px 8px" onclick="this.parentElement.remove();toggleSecoesPlan()" title="Remover item">✕</button>`;
  el.appendChild(d);
}

// ── ODONTOGRAMA ──
const DENTES_SUP=[18,17,16,15,14,13,12,11,21,22,23,24,25,26,27,28];
const DENTES_INF=[48,47,46,45,44,43,42,41,31,32,33,34,35,36,37,38];
const CORES_DENTE={normal:'#F0EDE8',carie:'#E24B4A',restauracao:'#EF9F27',higido:'#1D9E75',extracao:'#185FA5',ausente:'#888',protese:'#7C3AED'};
let estadoDentes={};

async function abrirOdontograma(){
  const p=pacSelecionada;
  estadoDentes={};
  document.getElementById('odonto-pac-info').innerHTML=`<div><div class="pac-info-nome">${escapeHtml(p.nome)}${p.apelido?` (${escapeHtml(p.apelido)})`:''}</div><div class="pac-info-sub">${escapeHtml(p.telefone)}</div></div>`;
  if(p.rg) document.getElementById('od-rg').value=p.rg;
  if(p.cpf) document.getElementById('od-cpf').value=p.cpf;
  if(p.endereco){const end=p.endereco.split(',');document.getElementById('od-end').value=p.endereco;}
  renderOdontograma();
  document.getElementById('od-trats').innerHTML='';
  for(let i=0;i<5;i++) addLinhaOdonto();
  calcTotalOdonto();
  // Carregar último salvo automaticamente
  const {data:docs}=await db.from('documentos').select('*').eq('paciente_id',p.id).eq('tipo','odontograma').order('criado_em',{ascending:false}).limit(1);
  if(docs&&docs.length>0){
    const d=docs[0].dados||{};
    const info=document.getElementById('odonto-pac-info');
    info.innerHTML+=`<div style="font-size:11px;color:var(--verde-e);background:var(--verde-c);padding:4px 10px;border-radius:6px;margin-top:6px;display:inline-block">✅ Carregado do último registro (${fDt(docs[0].data_assinatura||docs[0].criado_em?.split('T')[0])})</div>`;
    if(d.estadoDentes){estadoDentes=d.estadoDentes;renderOdontograma();}
    if(d.end) document.getElementById('od-end').value=d.end;
    if(d.bairro) document.getElementById('od-bairro').value=d.bairro;
    if(d.cidade) document.getElementById('od-cidade').value=d.cidade;
    if(d.rg) document.getElementById('od-rg').value=d.rg;
    if(d.cpf) document.getElementById('od-cpf').value=d.cpf;
    if(d.resp) document.getElementById('od-resp').value=d.resp;
    if(d.validade) document.getElementById('od-validade-dias').value=d.validade;
    if(d.pagamento) document.getElementById('od-pagamento').value=d.pagamento;
    if(d.obs) document.getElementById('od-obs').value=d.obs;
    if(d.trats&&d.trats.length>0){
      document.getElementById('od-trats').innerHTML='';
      d.trats.forEach(t=>{addLinhaOdonto();const trs=document.querySelectorAll('#od-trats tr');const tr=trs[trs.length-1];const ins=tr.querySelectorAll('input');if(ins[0])ins[0].value=t.dente||'';if(ins[1])ins[1].value=t.trat||'';if(ins[2])ins[2].value=t.val||'';});
      calcTotalOdonto();
    }
  }
}

function renderOdontograma(){
  const cont=document.getElementById('odontograma-container');
  let html=`<div style="font-size:11px;font-weight:600;color:var(--ct);text-align:center;margin-bottom:4px">SUPERIOR</div>
  <div style="display:flex;justify-content:center;gap:3px;margin-bottom:3px;flex-wrap:wrap">
    ${DENTES_SUP.map(n=>denteSVG(n,'sup')).join('')}
  </div>
  <div style="display:flex;justify-content:center;gap:3px;margin-bottom:8px;font-size:10px;color:var(--ct)">
    ${DENTES_SUP.map(n=>`<div style="width:34px;text-align:center">${n}</div>`).join('')}
  </div>
  <div style="border-top:1px solid var(--borda);margin:4px 0;border-bottom:1px solid var(--borda);padding:4px 0;text-align:center;font-size:10px;color:var(--ct)">DIR ←————————————————— ESQ</div>
  <div style="display:flex;justify-content:center;gap:3px;margin-top:8px;font-size:10px;color:var(--ct)">
    ${DENTES_INF.map(n=>`<div style="width:34px;text-align:center">${n}</div>`).join('')}
  </div>
  <div style="display:flex;justify-content:center;gap:3px;margin-bottom:4px">
    ${DENTES_INF.map(n=>denteSVG(n,'inf')).join('')}
  </div>
  <div style="font-size:11px;font-weight:600;color:var(--ct);text-align:center;margin-top:4px">INFERIOR</div>
  <div style="margin-top:10px;display:flex;gap:6px;flex-wrap:wrap;justify-content:center">
    <select id="cor-sel" style="padding:5px 8px;font-size:12px;width:auto">
      <option value="normal">Hígido</option>
      <option value="carie">Cárie</option>
      <option value="restauracao">Restauração</option>
      <option value="extracao">Indicar extração</option>
      <option value="ausente">Ausente</option>
      <option value="protese">Prótese</option>
    </select>
    <span style="font-size:12px;color:var(--ct);align-self:center">← Selecione o status e clique no dente</span>
  </div>`;
  cont.innerHTML=html;
}

function denteSVG(num,pos){
  const cor=CORES_DENTE[estadoDentes[num]||'normal'];
  return `<div onclick="clicarDente(${num})" style="width:34px;height:34px;background:${cor};border:1.5px solid var(--borda);border-radius:6px;cursor:pointer;display:flex;align-items:center;justify-content:center;font-size:10px;font-weight:600;color:white;transition:all .1s" title="Dente ${num}">${num}</div>`;
}

function clicarDente(num){
  const sel=document.getElementById('cor-sel');
  if(sel)estadoDentes[num]=sel.value;
  renderOdontograma();
}

function addLinhaOdonto(){
  const tb=document.getElementById('od-trats');
  const tr=document.createElement('tr');
  tr.innerHTML=`<td style="padding:6px;border:1px solid var(--borda)"><input type="text" placeholder="Ex: 16" style="width:60px;padding:4px;font-size:12px"/></td>
    <td style="padding:6px;border:1px solid var(--borda)"><input type="text" list="lista-trats-odonto" placeholder="Tratamento..." style="width:100%;padding:4px;font-size:12px"/></td>
    <td style="padding:6px;border:1px solid var(--borda);text-align:right"><input type="number" placeholder="0,00" min="0" step="0.01" style="width:90px;padding:4px;font-size:12px;text-align:right" oninput="calcTotalOdonto()"/></td>`;
  tb.appendChild(tr);
}

// Lista pré-fixada de tratamentos odontológicos
if(!document.getElementById('lista-trats-odonto')){
  const dl=document.createElement('datalist');
  dl.id='lista-trats-odonto';
  ['Profilaxia (limpeza)','Restauração resina','Exodontia simples','Exodontia cirúrgica','Canal radicular','Clareamento dental','Faceta de porcelana','Coroa total','Prótese parcial removível','Prótese total','Implante','Raspagem periodontal','Aplicação de flúor','Selante','Radiografia periapical','Radiografia panorâmica','Gengivoplastia','Tratamento periodontal'].forEach(t=>{
    const op=document.createElement('option');op.value=t;dl.appendChild(op);
  });
  document.body.appendChild(dl);
}

function calcTotalOdonto(){
  const inputs=document.querySelectorAll('#od-trats input[type=number]');
  const t=Array.from(inputs).reduce((s,i)=>s+(parseFloat(i.value)||0),0);
  const el=document.getElementById('od-total');
  if(el)el.textContent=fmtBRL(t);
}

// ── ANAMNESE ODONTOLÓGICA ──
const AO_PERGUNTAS=[
  'Está sob tratamento médico?','Faz uso de algum medicamento?','Sofreu ou sofre de alguma perturbação cardíaca?',
  'Já teve algum problema circulatório?','Sofreu de reumatismo infeccioso?','Sente dores no peito ou nas costas?',
  'Tem dificuldade para respirar?','Sente-se cansado ao fazer qualquer esforço?','É diabético?',
  'Costuma sentir tontura, ter desmaios ou convulsões?','É hipertenso?','Tem ou teve doença renal?',
  'Passou por alguma cirurgia?','Já teve alguma doença no sangue?','Sangra excessivamente quando se machuca?',
  'Já tomou anestesia para tratar de dente?','Observou alguma reação?','Já extraiu algum dente?',
  'É alérgico a algum medicamento?','Já tomou penicilina?','Foi observada alguma reação?','É fumante?',
  'Tem conhecimento de ter alguma doença contagiosa?','Já fez teste HIV?','Está grávida? Quantos meses?',
];
const AO_BUCAL=[
  'É respirador bucal?','Sente mau hálito?','Tem dor facial/muscular?','Sente dor na ATM?',
  'Tem estalos/ruídos na ATM?','Sua gengiva sangra com facilidade?','Quantas vezes escova os dentes por dia?',
  'Usa fio dental?','Faz bochecho com soluções anti-séptica?',
];

function abrirAnamneseOdonto(){
  const p=pacSelecionada;
  document.getElementById('anodonto-pac-info').innerHTML=`<div><div class="pac-info-nome">${escapeHtml(p.nome)}${p.apelido?` (${escapeHtml(p.apelido)})`:''}</div><div class="pac-info-sub">${escapeHtml(p.telefone)}${p.data_nascimento?' · Nasc: '+fDt(p.data_nascimento):''}</div></div>`;
  if(p.rg) document.getElementById('ao-rg').value=p.rg;
  if(p.cpf) document.getElementById('ao-cpf').value=p.cpf;
  if(p.endereco) document.getElementById('ao-end').value=p.endereco;
  document.getElementById('ao-perguntas').innerHTML=AO_PERGUNTAS.map((q,i)=>`
    <div class="resp-row">
      <span class="resp-label">${i+1}. ${q}</span>
      <div class="resp-opts">
        <label><input type="radio" name="ao-${i}" value="sim"> Sim</label>
        <label><input type="radio" name="ao-${i}" value="nao" checked> Não</label>
      </div>
    </div>`).join('');
  document.getElementById('ao-bucal').innerHTML=AO_BUCAL.map((q,i)=>`
    <div class="resp-row">
      <span class="resp-label">${q}</span>
      <div class="resp-opts">
        <label><input type="radio" name="aob-${i}" value="sim"> Sim</label>
        <label><input type="radio" name="aob-${i}" value="nao" checked> Não</label>
      </div>
    </div>`).join('');
  document.getElementById('ao-historico').innerHTML='';
  for(let i=0;i<5;i++) addLinhaHistorico();
}

function addLinhaHistorico(){
  const tb=document.getElementById('ao-historico');
  const tr=document.createElement('tr');
  tr.innerHTML=`<td style="padding:6px;border:1px solid var(--borda)"><input type="date" style="width:120px;padding:4px;font-size:12px"/></td>
    <td style="padding:6px;border:1px solid var(--borda)"><input type="text" placeholder="Histórico..." style="width:100%;padding:4px;font-size:12px"/></td>
    <td style="padding:6px;border:1px solid var(--borda);text-align:center"><input type="text" placeholder="Ass." style="width:80px;padding:4px;font-size:12px"/></td>
    <td style="padding:6px;border:1px solid var(--borda);text-align:center"><input type="text" placeholder="Ass." style="width:80px;padding:4px;font-size:12px"/></td>`;
  tb.appendChild(tr);
}

// ATUALIZAR abrirDoc para incluir novos tipos
const _abrirDocOrig=abrirDoc;
// Abre UM documento: esconde a lista e mostra só o painel dele.
async function abrirDoc(tipo){
  document.querySelectorAll('.panel').forEach(p=>p.classList.remove('active','multi-quebra'));
  sairModoLote();
  document.getElementById('sec-docs').style.display='none';
  document.getElementById('sec-busca').style.display='none';
  await prepararDoc(tipo);
  window.scrollTo(0,0);
}

// ── IMPRESSÃO EM LOTE ──
// A Dra. marca vários cards e clica em "Imprimir selecionados": cada documento é preenchido pela mesma
// rotina de sempre (prepararDoc) e todos os painéis ficam empilhados na tela, na ordem dos cards, com
// quebra de página entre eles (CSS @media print) — um único window.print() imprime tudo.
function tiposSelecionados(){
  return [...document.querySelectorAll('#sec-docs .doc-sel input:checked')].map(i=>i.value);
}
function atualizarSelecaoDocs(){
  const n=tiposSelecionados().length;
  document.getElementById('sel-docs-imprimir').disabled=n===0;
  document.getElementById('sel-docs-imprimir').textContent=n>1?`🖨️ Imprimir selecionados (${n})`:'🖨️ Imprimir selecionados';
  document.getElementById('sel-docs-limpar').style.display=n?'':'none';
  document.getElementById('sel-docs-txt').textContent=n
    ? `${n} documento${n>1?'s':''} marcado${n>1?'s':''} — saem na ordem dos cards, preenchidos com os dados da paciente.`
    : 'Dica: marque os quadradinhos dos documentos que quer imprimir juntos.';
}
// Atalhos: marcam de uma vez os documentos que costumam ir juntos num procedimento (a Dra. ainda pode
// marcar/desmarcar à mão antes de imprimir). Para mudar um combo, edite a lista de tipos aqui — os tipos são
// os mesmos dos cards (um teste confere que existem).
const COMBOS_DOCS={
  toxina:['anamnese','termo-botox','autorizacao-imagem'],
  preenchimento:['anamnese','termo-preenchimento','autorizacao-imagem'],
  bioestimulador:['anamnese','termo-bioestimulador','autorizacao-imagem'],
};
function marcarCombo(id){
  const tipos=COMBOS_DOCS[id]||[];
  document.querySelectorAll('#sec-docs .doc-sel input').forEach(i=>{i.checked=tipos.includes(i.value);});
  atualizarSelecaoDocs();
}
function limparSelecaoDocs(){
  document.querySelectorAll('#sec-docs .doc-sel input').forEach(i=>{i.checked=false;});
  atualizarSelecaoDocs();
}
function sairModoLote(){
  document.body.classList.remove('multi-print');
  const barra=document.getElementById('multi-bar');
  if(barra) barra.style.display='none';
}
async function imprimirSelecionados(){
  const tipos=tiposSelecionados();
  if(!pacSelecionada){toast('Selecione a paciente primeiro','vermelho');return;}
  if(!tipos.length){toast('Marque ao menos um documento','vermelho');return;}
  if(tipos.length===1){await abrirDoc(tipos[0]);return;}
  toast('Preparando '+tipos.length+' documentos...');
  document.querySelectorAll('.panel').forEach(p=>p.classList.remove('active','multi-quebra'));
  document.getElementById('sec-docs').style.display='none';
  document.getElementById('sec-busca').style.display='none';
  document.body.classList.add('multi-print');
  const abertos=[];
  for(const tipo of tipos){
    try{
      const painel=await prepararDoc(tipo);
      if(painel) abertos.push(painel);
    }catch(e){
      console.error('[lote]',tipo,e);
      toast('Não foi possível preparar um dos documentos ('+tipo+')','vermelho');
    }
  }
  abertos.forEach((p,i)=>p.classList.toggle('multi-quebra',i>0));
  document.getElementById('multi-bar-txt').textContent=abertos.length+' documentos prontos — confira, assine se precisar e clique em Imprimir todos.';
  document.getElementById('multi-bar').style.display='flex';
  window.scrollTo(0,0);
}

// Preenche o painel do documento com os dados da paciente e o deixa visível (sem mexer nos outros).
async function prepararDoc(tipo){
  if(tipo==='anamnese') abrirAnamnese();
  else if(tipo==='autorizacao-imagem') abrirAutorizacaoImagem();
  else if(tipo==='orcamento') await abrirOrcamento();
  else if(tipo==='planejamento') await abrirPlanejamento();
  else if(tipo==='odontograma') await abrirOdontograma();
  else if(tipo==='anamnese-odonto') abrirAnamneseOdonto();
  else if(tipo==='receituario') abrirReceituario();
  else if(tipo==='receituario-estetico') abrirReceituarioEstetico();
  else if(tipo==='receituario-simples') abrirReceituarioSimples();
  else if(tipo==='orcamento-simples') abrirOrcamentoSimples();
  else if(tipo==='atestado') await abrirAtestado();
  else if(tipo.startsWith('termo-')) abrirTermo(tipo);
  const panel=document.getElementById('panel-'+tipo);
  if(panel)panel.classList.add('active');
  garantirLocalData(panel, window._dataDocLocal);
  // Garantir linha inicial nos receituários
  if(tipo==='receituario'&&!document.querySelector('#rec-medicamentos > div')) addMedicamento();
  if(tipo==='receituario-estetico'&&!document.querySelector('#rece-produtos > div')) addProdutoEstetico();
  return panel;
}

function calcDataVerificacao(){
  const dias=parseInt(document.getElementById('modal-ver-dias')?.value)||0;
  const dataAtend=document.getElementById('modal-data')?.value;
  const DIAS_SEM=['Domingo','Segunda-feira','Terça-feira','Quarta-feira','Quinta-feira','Sexta-feira','Sábado'];
  if(dias>0&&dataAtend){
    const dt=new Date(dataAtend+'T12:00:00');
    dt.setDate(dt.getDate()+dias);
    const iso=dt.toISOString().split('T')[0];
    document.getElementById('modal-ver-data').value=iso;
    const span=document.getElementById('modal-ver-diasem');
    if(span) span.textContent=DIAS_SEM[dt.getDay()];
  } else {
    document.getElementById('modal-ver-data').value='';
  }
  atualizarResumoVerificacao();
}

function atualizarResumoVerificacao(){
  const dias=parseInt(document.getElementById('modal-ver-dias')?.value)||0;
  const el=document.getElementById('modal-ver-resumo-texto');
  if(el) el.textContent=dias>0?`${dias} dias`:'sem verificação';
}

function mostrarVerControles(){
  document.getElementById('modal-ver-resumo').style.display='none';
  document.getElementById('modal-ver-wrap').style.display='block';
}

function mostrarObsFin(){
  document.getElementById('modal-obs-toggle').style.display='none';
  document.getElementById('modal-obs-wrap').style.display='block';
  document.getElementById('modal-obs-fin').focus();
}

function sincDiasVerificacao(){
  const dataVer=document.getElementById('modal-ver-data').value;
  const dataAtend=document.getElementById('modal-data').value;
  if(dataVer&&dataAtend){
    const d1=new Date(dataAtend+'T12:00:00');
    const d2=new Date(dataVer+'T12:00:00');
    const diff=Math.round((d2-d1)/(1000*60*60*24));
    document.getElementById('modal-ver-dias').value=diff>0?diff:0;
  }
}

// ── MODAL PROCEDIMENTO REALIZADO ──
function abrirModalRealizado(){
  if(!pacSelecionada){toast('Selecione um paciente primeiro!','vermelho');return;}
  const itens=getOrcItens().filter(i=>i.trat);
  if(!itens.length){toast('Adicione ao menos um tratamento no orçamento!','vermelho');return;}

  document.getElementById('modal-pac-nome').textContent=pacSelecionada.nome+(pacSelecionada.apelido?` (${pacSelecionada.apelido})`:'');
  document.getElementById('modal-data').value=HOJE;
  document.getElementById('modal-data').oninput=calcDataVerificacao;
  document.getElementById('modal-ver-dias').value=15;
  document.getElementById('modal-ver-resumo').style.display='flex';
  document.getElementById('modal-ver-wrap').style.display='none';
  document.getElementById('modal-obs-fin').value='';
  document.getElementById('modal-obs-toggle').style.display='inline';
  document.getElementById('modal-obs-wrap').style.display='none';
  document.getElementById('modal-parcial-check').checked=false;
  document.getElementById('modal-parcial-box').style.display='none';
  document.getElementById('modal-entrada').value='';
  document.getElementById('modal-restante').value='';
  document.getElementById('modal-lembrete-dias').value=30;
  document.getElementById('modal-pgto').value='pix';
  document.querySelector('input[name="modal-status"][value="recebido"]').checked=true;
  atualizarInfoParcelasModal();
  calcDataVerificacao();

  // Só 1 profissional ativo: pré-seleciona e esconde o campo — perguntar
  // algo com resposta única todo atendimento é fricção pura.
  const wrapProf=document.getElementById('modal-prof-wrap');
  if(profissionaisDoc.length===1){
    document.getElementById('modal-prof').value=profissionaisDoc[0].id;
    wrapProf.style.display='none';
  } else {
    document.getElementById('modal-prof').value='';
    wrapProf.style.display='block';
  }

  // Montar lista de checkboxes com tratamentos e valores
  document.getElementById('modal-lista-trats').innerHTML=itens.map((item,i)=>`
    <label style="display:flex;align-items:center;gap:10px;padding:10px 12px;border:1.5px solid var(--borda);border-radius:8px;margin-bottom:6px;cursor:pointer;background:var(--bg)" onclick="atualizarTotalSelecionado()">
      <input type="checkbox" id="modal-trat-${i}" checked style="width:16px;height:16px;cursor:pointer" onchange="atualizarTotalSelecionado()"/>
      <div style="flex:1">
        <div style="font-size:14px;font-weight:500">${item.trat}</div>
        ${item.val?`<div style="font-size:13px;font-weight:600;color:var(--verde-e)">${fmtBRL(item.val)}</div>`:''}
      </div>
    </label>`).join('');

  atualizarTotalSelecionado();
  document.getElementById('modal-realizado').style.display='flex';
}


// ── PAGAMENTO PARCIAL ──
function toggleParcial(){
  const check = document.getElementById('modal-parcial-check').checked;
  const box = document.getElementById('modal-parcial-box');
  box.style.display = check ? 'flex' : 'none';
  if(check){
    calcRestante();
    calcLembreteData();
  }
}

function calcRestante(){
  const total = totalRealizadosAtual();
  const entrada = parseFloat(document.getElementById('modal-entrada')?.value) || 0;
  const restante = Math.max(0, total - entrada);
  document.getElementById('modal-restante').value = restante > 0 ? restante.toFixed(2) : '';
}

function calcLembreteData(){
  const dias = parseInt(document.getElementById('modal-lembrete-dias')?.value) || 30;
  const dataAtend = document.getElementById('modal-data')?.value;
  if(!dataAtend) return;
  const dt = new Date(dataAtend + 'T12:00:00');
  dt.setDate(dt.getDate() + dias);
  const iso = dt.toISOString().split('T')[0];
  document.getElementById('modal-lembrete-data').value = iso;
  const DIAS_SEM = ['Domingo','Segunda-feira','Terça-feira','Quarta-feira','Quinta-feira','Sexta-feira','Sábado'];
  document.getElementById('modal-lembrete-diasem').textContent = '📅 ' + DIAS_SEM[dt.getDay()] + ', ' + fDt(iso);
}

function calcLembreteDias(){
  const dataVenc = document.getElementById('modal-lembrete-data')?.value;
  const dataAtend = document.getElementById('modal-data')?.value;
  if(!dataVenc || !dataAtend) return;
  const d1 = new Date(dataAtend + 'T12:00:00');
  const d2 = new Date(dataVenc + 'T12:00:00');
  const diff = Math.round((d2 - d1) / (1000 * 60 * 60 * 24));
  document.getElementById('modal-lembrete-dias').value = diff > 0 ? diff : 1;
  const DIAS_SEM = ['Domingo','Segunda-feira','Terça-feira','Quarta-feira','Quinta-feira','Sexta-feira','Sábado'];
  document.getElementById('modal-lembrete-diasem').textContent = '📅 ' + DIAS_SEM[d2.getDay()] + ', ' + fDt(dataVenc);
}

function atualizarTotalSelecionado(){
  const itens=getOrcItens().filter(i=>i.trat);
  const total=itens.reduce((s,item,i)=>{
    const cb=document.getElementById(`modal-trat-${i}`);
    return s+(cb?.checked?(parseFloat(item.val)||0):0);
  },0);
  document.getElementById('modal-total-sel').textContent=fmtBRL(total);
  if(document.getElementById('modal-parcial-check')?.checked) calcRestante();
}

function atualizarInfoParcelasModal(){
  const pgto=document.getElementById('modal-pgto')?.value||'';
  const info=document.getElementById('modal-info-parcelas');
  if(info) info.style.display=pgto.startsWith('credito-')&&pgto!=='credito-1x'?'':'none';
}

function fecharModalRealizado(){
  document.getElementById('modal-realizado').style.display='none';
}

async function confirmarRealizado(){
  const dataAtend=document.getElementById('modal-data').value;
  if(!dataAtend){toast('Informe a data do atendimento!','vermelho');return;}
  const categoriaOrc=document.querySelector('input[name="orc-categoria"]:checked')?.value||CATEGORIA_PADRAO();

const itens = window._modalRealizados || getOrcItens().filter(i=>i.trat);
const selecionados = itens;
if(!selecionados.length){toast('Marque ao menos um tratamento!','vermelho');return;}

  const verDias=parseInt(document.getElementById('modal-ver-dias').value)||0;
  const verificacaoData=document.getElementById('modal-ver-data').value||null;
  const pgto=document.getElementById('modal-pgto').value;
  const status=document.querySelector('input[name="modal-status"]:checked')?.value||'recebido';
  const obs=document.getElementById('modal-obs-fin').value.trim()||null;
  const valorTotal=selecionados.reduce((s,i)=>s+(parseFloat(i.val)||0),0);

  const PRAZOS={
    'Botox (toxina botulínica)':6,'Botox para bruxismo (masseter)':6,'Botox para sorriso gengival':6,
    'Preenchimento labial':12,'Preenchimento de bigode chinês':12,'Preenchimento de olheiras':12,
    'Bioestimulador de colágeno':6,'Skinbooster':6,'Lifting com fios de PDO':12,
    'Profilaxia (limpeza dental)':6,'Clareamento dental (consultório)':12,
  };

  const trats=selecionados.map(item=>{
    const prazo=PRAZOS[item.trat]||6;
    const dtRet=new Date(dataAtend+'T12:00:00');
    dtRet.setMonth(dtRet.getMonth()+prazo);
    return{nome:item.trat,prazo,valor:item.val||0,dataAtendimento:dataAtend,dataRetorno:dtRet.toISOString().split('T')[0]};
  });

  const btn=document.getElementById('btn-confirmar-realizado');
  btn.disabled=true;btn.textContent='Salvando...';

  // 1. Atualizar paciente
  const{data:pacAtual}=await db.from('pacientes').select('*').eq('id',pacSelecionada.id).single();
  if(!pacAtual){btn.disabled=false;btn.textContent='✅ Confirmar e registrar';toast('Erro ao carregar paciente','vermelho');return;}

  const tratsAntigos=(pacAtual.tratamentos_adicionais||[]).filter(t=>t.dataAtendimento!==dataAtend);
  const tratsFinais=[...tratsAntigos,...trats];
  const atends=(pacAtual.atendimentos||[]).filter(a=>a.data!==dataAtend);
  atends.push({data:dataAtend,valor:valorTotal||null,verificacaoDias:verDias,verificacaoData,trats:trats.map(t=>({nome:t.nome,prazo:t.prazo}))});

  const{error:errPac}=await db.from('pacientes').update({
    tratamentos_adicionais:tratsFinais,
    tratamento:tratsFinais[tratsFinais.length-1]?.nome||null,
    data_atendimento:dataAtend,
    atendimentos:atends
  }).eq('id',pacSelecionada.id);

  if(errPac){btn.disabled=false;btn.textContent='✅ Confirmar e registrar';toast('Erro: '+errPac.message,'vermelho');return;}

  // 2. Lançar no financeiro
  if(valorTotal>0){
    const descFin=selecionados.map(s=>s.trat).join(' + ')+' — '+pacSelecionada.nome;
    const parcialCheck=document.getElementById('modal-parcial-check')?.checked;
    const entrada=parseFloat(document.getElementById('modal-entrada')?.value)||0;
    const restante=parseFloat(document.getElementById('modal-restante')?.value)||0;
    const lembretaData=document.getElementById('modal-lembrete-data')?.value||null;
    const lembreteDias=parseInt(document.getElementById('modal-lembrete-dias')?.value)||30;

    if(parcialCheck && entrada > 0 && restante > 0){
      // Lançar entrada como pago
      await db.from('financeiro').insert({
        tipo:'receita', data:dataAtend, descricao:descFin+' (entrada)',
        categoria:categoriaOrc, valor:entrada,
        forma_pagamento:pgto, status:'recebido', obs:obs||null
      });
      // Lançar restante como pendente
      await db.from('financeiro').insert({
        tipo:'receita', data:lembretaData||dataAtend,
        descricao:descFin+' (restante)',
        categoria:categoriaOrc, valor:restante,
        forma_pagamento:pgto, status:'pendente',
        obs:`Vencimento em ${lembreteDias} dias`
      });
      // Criar lembrete no sistema
      if(lembretaData){
        const pacAtual2=pacs.find(p=>p.id===pacSelecionada.id);
        const lembretes=pacAtual2?.lembretes||[];
        lembretes.push({
          texto:`💰 Cobrar restante: ${fmtBRL(restante)} — ${descFin}`,
          data:lembretaData,
          tipo:'cobranca',
          criado_em:dataAtend
        });
        await db.from('pacientes').update({lembretes}).eq('id',pacSelecionada.id);
      }
    } else {
      // Pagamento normal
      const objFin={
        tipo:'receita', data:dataAtend, descricao:descFin,
        categoria:categoriaOrc, valor:valorTotal,
        forma_pagamento:pgto, status, obs:obs||null
      };
      const{error:errFin}=await db.from('financeiro').insert(objFin);
      // Se crédito parcelado, criar parcelas futuras
      if(!errFin&&pgto.startsWith('credito-')&&pgto!=='credito-1x'){
        const parcelas=parseInt(pgto.split('-')[1]);
        const valorParc=Math.round((valorTotal/parcelas)*100)/100;
        const extras=[];
        for(let i=1;i<parcelas;i++){
          const dt=new Date(dataAtend+'T12:00:00');
          dt.setMonth(dt.getMonth()+i);
          extras.push({...objFin,data:dt.toISOString().split('T')[0],valor:valorParc,
            descricao:`${descFin} (${i+1}/${parcelas})`,status:'pendente'});
        }
        if(extras.length) await db.from('financeiro').insert(extras);
      }
    }
  }

  // Dar baixa automática nos produtos utilizados (se houver)
  const produtosUsados = getProdutosOrcamento();
  if(produtosUsados.length > 0){
    await baixarProdutosEstoque(produtosUsados, pacSelecionada?.id, planoId);
    // Marcar orçamento como baixado — preserva produtos para histórico
    const{data:docOrc}=await db.from('documentos').select('id,dados').eq('paciente_id',pacSelecionada.id).eq('tipo','orcamento').order('criado_em',{ascending:false}).limit(1);
    if(docOrc&&docOrc[0]){
      const dadosAtualiz={...docOrc[0].dados, produtos_baixados:true};
      await db.from('documentos').update({dados:dadosAtualiz}).eq('id',docOrc[0].id);
    }
  }

  btn.disabled=false;btn.textContent='✅ Confirmar e registrar';
  fecharModalRealizado();
  limparProdutosOrc();
  toast('Atendimento e lançamento financeiro registrados! ✓','verde');
  carregarDocsSalvos();
}

// ── PRODUTOS NO ORÇAMENTO ──
let _produtosEstoque = [];

async function carregarProdutosEstoque(){
  const {data} = await db.from('produtos').select('*').order('nome');
  _produtosEstoque = data || [];
}

function adicionarProdutoOrc(dados){
  const cont = document.getElementById('orc-produtos');
  const div = document.createElement('div');
  div.className = 'prod-orc-linha';
  div.style.cssText = 'display:grid;grid-template-columns:1fr 70px 110px 130px auto;gap:6px;align-items:start;margin-bottom:8px;padding:10px;background:var(--bg);border-radius:8px;border:1px solid var(--borda)';
  // Sempre gerar opts do _produtosEstoque atual
  const opts = _produtosEstoque.map(p=>`<option value="${p.id}" data-codigo="${p.codigo||''}" data-anvisa="${p.anvisa||''}" data-fabricante="${encodeURIComponent(p.fabricante||'')}" data-lote="${p.lote_atual||''}" data-fabricacao="${p.fabricacao_atual||''}" data-validade="${p.validade_atual||''}">${escapeHtml(p.nome)}</option>`).join('');
  const qtdVal = (dados&&dados.qtd!=null) ? dados.qtd : 1;
  const loteVal = (dados&&dados.lote) ? dados.lote : '';
  const valVal = (dados&&dados.validade) ? dados.validade : '';
  div.innerHTML = `
    <div>
      <select class="prod-orc-sel" onchange="preencherDadosProduto(this)" style="width:100%;padding:7px 9px;border:1.5px solid var(--borda);border-radius:7px;font-size:13px;font-family:'DM Sans',sans-serif;background:var(--card);color:var(--txt)">
        <option value="">Selecionar produto...</option>${opts}
      </select>
      <div class="prod-orc-rastro" style="font-size:11px;color:var(--ct);margin-top:3px;min-height:14px"></div>
    </div>
    <input type="number" class="prod-orc-qtd" placeholder="Qtd" min="0.01" step="0.01" value="${qtdVal}" style="padding:7px 9px;border:1.5px solid var(--borda);border-radius:7px;font-size:13px;font-family:'DM Sans',sans-serif;background:var(--card);color:var(--txt);width:100%;text-align:center"/>
    <input type="text" class="prod-orc-lote" placeholder="Lote" value="${loteVal}" style="padding:7px 9px;border:1.5px solid var(--borda);border-radius:7px;font-size:13px;font-family:'DM Sans',sans-serif;background:var(--card);color:var(--txt);width:100%"/>
    <input type="date" class="prod-orc-val" value="${valVal}" style="padding:7px 9px;border:1.5px solid var(--borda);border-radius:7px;font-size:13px;font-family:'DM Sans',sans-serif;background:var(--card);color:var(--txt);width:100%"/>
    <button onclick="this.closest('.prod-orc-linha').remove()" style="background:none;border:none;cursor:pointer;color:var(--vermelho);font-size:18px;padding:4px 2px;line-height:1;margin-top:6px">✕</button>
  `;
  cont.appendChild(div);
  // Setar produto selecionado APÓS o DOM estar pronto
  if(dados&&dados.produto_id){
    const sel = div.querySelector('.prod-orc-sel');
    sel.value = dados.produto_id;
    // Forçar exibição da rastreabilidade
    preencherDadosProduto(sel);
    // Se o select não achou o valor (produto não carregado ainda), tentar novamente
    if(!sel.value || sel.value !== dados.produto_id){
      sel.value = dados.produto_id;
      setTimeout(()=>{
        sel.value = dados.produto_id;
        preencherDadosProduto(sel);
      }, 300);
    }
  }
}

function preencherDadosProduto(sel){
  const opt = sel.options[sel.selectedIndex];
  const div = sel.closest('.prod-orc-linha');
  if(!opt.value){ div.querySelector('.prod-orc-rastro').textContent=''; return; }
  // Preencher lote/fabricacao/validade a partir do cadastro do produto
  const loteInput = div.querySelector('.prod-orc-lote');
  const valInput = div.querySelector('.prod-orc-val');
  if(!loteInput.value && opt.dataset.lote) loteInput.value = opt.dataset.lote;
  if(!valInput.value && opt.dataset.validade) valInput.value = opt.dataset.validade;
  // Se não tem no cadastro, buscar último movimento de entrada
  if(!loteInput.value && !valInput.value){
    db.from('estoque_movimentos').select('lote,validade').eq('produto_id',opt.value).eq('tipo','entrada').not('lote','is',null).order('criado_em',{ascending:false}).limit(1).then(({data})=>{
      if(data&&data[0]){
        if(!loteInput.value) loteInput.value = data[0].lote||'';
        if(!valInput.value) valInput.value = data[0].validade||'';
      }
    });
  }
  // Info rastreabilidade
  const codigo = opt.dataset.codigo;
  const anvisa = opt.dataset.anvisa;
  const fabricante = decodeURIComponent(opt.dataset.fabricante||'');
  const fabricacao = opt.dataset.fabricacao ? `Fab: ${fDt(opt.dataset.fabricacao)}` : '';
  const partes = [];
  if(codigo) partes.push('Cód: '+codigo);
  if(anvisa) partes.push('ANVISA: '+anvisa);
  if(fabricante) partes.push(fabricante);
  if(fabricacao) partes.push(fabricacao);
  div.querySelector('.prod-orc-rastro').textContent = partes.join(' · ');
}

function getProdutosOrcamento(){
  const result = [];
  document.querySelectorAll('.prod-orc-linha').forEach(div=>{
    const sel = div.querySelector('.prod-orc-sel');
    const prodId = sel ? sel.value : '';
    const qtd = parseFloat(div.querySelector('.prod-orc-qtd').value)||0;
    const lote = div.querySelector('.prod-orc-lote').value.trim();
    const validade = div.querySelector('.prod-orc-val').value;
    const nomeProd = sel && sel.selectedIndex > 0 ? sel.options[sel.selectedIndex].text : '';
    const fabricacao = sel && sel.selectedIndex > 0 ? (sel.options[sel.selectedIndex].dataset.fabricacao||null) : null;
    if(prodId&&qtd>0) result.push({produto_id:prodId,nome:nomeProd,qtd,lote:lote||null,validade:validade||null,fabricacao:fabricacao||null});
  });
  return result;
}

async function baixarProdutosEstoque(produtosUsados, pacienteId, planoId){
  for(const item of produtosUsados){
    const movObj={
      produto_id:item.produto_id, tipo:'uso', quantidade:item.qtd,
      lote:item.lote||null, fabricacao:item.fabricacao||null, validade:item.validade||null,
      paciente_id:pacienteId||null,
      obs:'Baixa automática — procedimento realizado'
    };
    // plano_id opcional — só inclui se a coluna existir
    if(planoId) movObj.plano_id = planoId;
    const{error:eB}=await db.from('estoque_movimentos').insert(movObj);
    if(eB){
      console.error('[ERRO baixarProdutos]', eB.message, JSON.stringify(movObj));
      // Tentar sem plano_id
      delete movObj.plano_id;
      const{error:eB2}=await db.from('estoque_movimentos').insert(movObj);
      if(eB2){console.error('[ERRO baixarProdutos sem plano_id]', eB2.message); continue;}
    }
    const prod = _produtosEstoque.find(p=>p.id===item.produto_id);
    if(prod){
      const novaQtd = Math.max(0,(prod.quantidade||0)-item.qtd);
      await db.from('produtos').update({quantidade:novaQtd}).eq('id',item.produto_id);
      prod.quantidade = novaQtd;
    }
  }
}

function limparProdutosOrc(){
  document.getElementById('orc-produtos').innerHTML='';
}

function imprimirOrcamento(){
  // Montar versão de impressão dos produtos
  const produtos = getProdutosOrcamento();
  const printDiv = document.getElementById('orc-print-produtos');
  if(produtos.length > 0){
    printDiv.innerHTML = `
      <div style="margin-top:1rem">
        <div style="font-size:13px;font-weight:700;color:#2d6a4f;border-bottom:2px solid #2d6a4f;padding-bottom:4px;margin-bottom:8px">📦 Produtos Utilizados</div>
        <table style="width:100%;border-collapse:collapse;font-size:12px">
          <thead>
            <tr style="background:#f0f7f4">
              <th style="text-align:left;padding:6px 8px;border:1px solid #ddd">Produto</th>
              <th style="text-align:center;padding:6px 8px;border:1px solid #ddd">Qtd</th>
              <th style="text-align:left;padding:6px 8px;border:1px solid #ddd">Lote</th>
              <th style="text-align:left;padding:6px 8px;border:1px solid #ddd">Fabricação</th>
              <th style="text-align:left;padding:6px 8px;border:1px solid #ddd">Validade</th>
              <th style="text-align:left;padding:6px 8px;border:1px solid #ddd">Cód. / ANVISA</th>
            </tr>
          </thead>
          <tbody>
            ${produtos.map(p=>{
              const sel = document.querySelector(`.prod-orc-sel option[value="${p.produto_id}"]`);
              const codigo = sel?.dataset?.codigo||'';
              const anvisa = sel?.dataset?.anvisa||'';
              const fabricante = sel?decodeURIComponent(sel.dataset?.fabricante||''):'';
              const fabricacao = sel?.dataset?.fabricacao||'';
              return `<tr>
                <td style="padding:6px 8px;border:1px solid #ddd">
                  <strong>${p.nome||'—'}</strong>
                  ${fabricante?`<br><span style="font-size:10px;color:#666">${fabricante}</span>`:''}
                </td>
                <td style="text-align:center;padding:6px 8px;border:1px solid #ddd">${p.qtd}</td>
                <td style="padding:6px 8px;border:1px solid #ddd">${p.lote||'—'}</td>
                <td style="padding:6px 8px;border:1px solid #ddd">${fabricacao?fDt(fabricacao):'—'}</td>
                <td style="padding:6px 8px;border:1px solid #ddd">${p.validade?fDt(p.validade):'—'}</td>
                <td style="padding:6px 8px;border:1px solid #ddd;font-size:10px">${codigo||''}${anvisa?` / ${anvisa}`:''}</td>
              </tr>`;
            }).join('')}
          </tbody>
        </table>
      </div>`;
  } else {
    printDiv.innerHTML = '';
  }
  // Preencher emissão e validade no rodapé
  const validade = document.getElementById('orc-validade')?.value;
  const emissaoEl = document.getElementById('orc-print-emissao-texto');
  const validadeEl = document.getElementById('orc-print-validade-texto');
  if(emissaoEl) emissaoEl.innerHTML = `📅 Emitido em: <strong>${new Date().toLocaleDateString('pt-BR')}</strong>`;
  if(validadeEl) validadeEl.innerHTML = validade
    ? `⏳ Válido até: <strong>${new Date(validade+'T12:00:00').toLocaleDateString('pt-BR')}</strong>`
    : '';
  window.print();
}

// INICIAR
carregar().then(()=>{
  // Verificar parâmetros na URL — este bloco só trata o formato antigo
  // (usado pelo index.html: doc=tipo, ver=id). Quando "tipo" também vem
  // na URL, é o formato novo (usado pelo paciente.html: doc=id, tipo=tipo),
  // que é tratado por outro bloco mais abaixo — não faz nada aqui pra não
  // colidir com ele.
  const params=new URLSearchParams(window.location.search);
  if(params.get('tipo')) return;
  const pacId=params.get('pac');
  const docTipo=params.get('doc');
  const verId=params.get('ver'); // ID do documento para carregar via Ver
  if(pacId){
    const p=pacs.find(x=>x.id===pacId);
    if(p){
      selPac(p);
      if(verId){
        setTimeout(()=>verDoc(verId, docTipo||'orcamento'),500);
      } else if(docTipo){
        setTimeout(()=>abrirDoc(docTipo),500);
      }
    }
  }
});
