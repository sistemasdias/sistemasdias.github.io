// Script principal de admin-assinaturas.html. Estava inline no HTML; movido para arquivo para o navegador guardar em cache.
// Roda no mesmo ponto e na mesma ordem de antes (script clássico, sem defer). Depois de editar, rode: node tests/atualizar-versao-js.js
// ============================================================
// Configuração — troque pela URL e anon key do projeto
// nathaeuqbeqlvkftbmes (Settings → API no Supabase)
// ============================================================
const SUPABASE_URL = "https://nathaeuqbeqlvkftbmes.supabase.co";
const SUPABASE_ANON_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im5hdGhhZXVxYmVxbHZrZnRibWVzIiwicm9sZSI6ImFub24iLCJpYXQiOjE3Nzk4OTc4MzYsImV4cCI6MjA5NTQ3MzgzNn0.9t3q5C_h1pRb11gqRtpGGVpOUGey5TBzvMgal8h6wtg";

const supa = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

let assinaturasCache = [];
let clinicasCache = {};
let infoClinicaCache = {};
let historicoPorAssinaturaCache = {};

function mesRefAtual() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-01`;
}

// ---------------- Login ----------------
async function fazerLogin() {
  const email = document.getElementById("login-email").value.trim();
  const senha = document.getElementById("login-senha").value;
  const erroEl = document.getElementById("login-erro");
  const btn = document.getElementById("btn-login");

  erroEl.style.display = "none";
  btn.disabled = true;
  btn.textContent = "Entrando…";

  const { error } = await supa.auth.signInWithPassword({ email, password: senha });

  btn.disabled = false;
  btn.textContent = "Entrar";

  if (error) {
    erroEl.textContent = "E-mail ou senha incorretos.";
    erroEl.style.display = "block";
    return;
  }

  document.getElementById("login-screen").style.display = "none";
  document.getElementById("app").style.display = "block";
  carregarDados();
}

async function sair() {
  await supa.auth.signOut();
  document.getElementById("app").style.display = "none";
  document.getElementById("login-screen").style.display = "flex";
  document.getElementById("login-email").value = "";
  document.getElementById("login-senha").value = "";
}

// ---------------- Carregar dados ----------------
async function carregarDados() {
  const mesRef = mesRefAtual();

  const { data: assinaturas, error: errAssin } = await supa
    .from("assinaturas")
    .select("*")
    .order("nome_cliente", { ascending: true });

  if (errAssin) {
    document.getElementById("lista-clientes").innerHTML =
      `<div class="vazio">Erro ao carregar: ${errAssin.message}</div>`;
    return;
  }

  // Todo o histórico (não só o mês atual) — dá pra ver quantos meses um
  // cliente já pagou, calcular total recebido, etc. Com poucas dezenas de
  // clientes isso continua sendo uma consulta pequena.
  const { data: pagamentos } = await supa
    .from("pagamentos")
    .select("*")
    .order("mes_referencia", { ascending: false });

  // Status de bloqueio + plano/trial de cada clínica (tenant_id == clinicas.slug)
  const { data: clinicas } = await supa
    .from("clinicas")
    .select("slug,status,plano,criado_em,tem_subdominio");
  const statusClinicaPorSlug = {};
  const infoClinicaPorSlug = {};
  (clinicas || []).forEach(c => {
    statusClinicaPorSlug[c.slug] = c.status;
    infoClinicaPorSlug[c.slug] = { plano: c.plano, criado_em: c.criado_em, tem_subdominio: c.tem_subdominio };
  });

  // Saúde de uso por clínica (só totais — a função do banco só responde ao e-mail do dono)
  saudeCache = {};
  try {
    const { data: saude } = await supa.rpc("admin_saude_clinicas");
    (saude || []).forEach(s => { saudeCache[s.slug] = s; });
  } catch (e) { console.warn("[saude]", e); }

  const pagamentosPorAssinatura = {};
  const historicoPorAssinatura = {};
  (pagamentos || []).forEach(p => {
    if (p.mes_referencia === mesRef) pagamentosPorAssinatura[p.assinatura_id] = p;
    (historicoPorAssinatura[p.assinatura_id] ||= []).push(p);
  });

  assinaturasCache = assinaturas || [];
  clinicasCache = statusClinicaPorSlug;
  infoClinicaCache = infoClinicaPorSlug;
  historicoPorAssinaturaCache = historicoPorAssinatura;
  renderLista(assinaturasCache, pagamentosPorAssinatura, statusClinicaPorSlug, infoClinicaPorSlug);
  renderResumo(assinaturasCache, pagamentosPorAssinatura, pagamentos || []);
}

const TRIAL_DIAS = 14;

let saudeCache = {};

function diasDesde(iso) {
  if (!iso) return null;
  return Math.floor((Date.now() - new Date(iso).getTime()) / (1000 * 60 * 60 * 24));
}

// Verde: acessou na última semana. Amarelo: 8–21 dias. Vermelho: mais que isso (ou nunca).
function saudeClinicaHtml(slug) {
  const s = saudeCache[slug];
  if (!s) return "";
  const d = diasDesde(s.ultimo_login);
  let cor = "🟢", rotulo = "Em uso";
  if (d === null || d > 21) { cor = "🔴"; rotulo = "Parada"; }
  else if (d > 7) { cor = "🟡"; rotulo = "Esfriando"; }
  const acesso = d === null ? "nunca acessou" : d === 0 ? "acessou hoje" : `último acesso há ${d}d`;
  const faltaPct = (s.realizadas_30d + s.faltas_30d) > 0
    ? Math.round(100 * s.faltas_30d / (s.realizadas_30d + s.faltas_30d)) : null;
  const partes = [
    `${s.pacientes_total} paciente${s.pacientes_total === 1 ? "" : "s"}`,
    `${s.consultas_30d} consulta${s.consultas_30d === 1 ? "" : "s"} (30d)` + (faltaPct !== null ? ` · ${faltaPct}% faltas` : ""),
    `${s.lancamentos_30d} lançamento${s.lancamentos_30d === 1 ? "" : "s"} no financeiro`,
    `${s.whatsapp_30d} WhatsApp enviado${s.whatsapp_30d === 1 ? "" : "s"}`,
  ];
  const dica = cor === "🔴" ? " — vale uma mensagem perguntando se precisa de ajuda" : "";
  return `<div class="detalhe" title="Resumo dos últimos 30 dias">${cor} <b>${rotulo}</b> · ${acesso}${dica}<br>${partes.join(" · ")}</div>`;
}

function infoTrial(info) {
  if (!info || info.plano !== "trial") return null;
  const inicio = new Date(info.criado_em);
  const hoje = new Date();
  const diasPassados = Math.floor((hoje - inicio) / (1000 * 60 * 60 * 24));
  const restam = TRIAL_DIAS - diasPassados;
  return { restam, vencido: restam < 0 };
}

function diasEmAtraso(assinatura) {
  const hoje = new Date();
  const venc = new Date(hoje.getFullYear(), hoje.getMonth(), assinatura.dia_vencimento);
  if (hoje <= venc) return 0;
  return Math.floor((hoje - venc) / (1000 * 60 * 60 * 24));
}

// Positivo = dias que ainda faltam pro vencimento deste mês; negativo = já passou.
function diasParaVencer(assinatura) {
  const hoje = new Date();
  const venc = new Date(hoje.getFullYear(), hoje.getMonth(), assinatura.dia_vencimento);
  return Math.ceil((venc - hoje) / (1000 * 60 * 60 * 24));
}

function statusDoMes(assinatura, pagamento) {
  if (pagamento && pagamento.status === "pago") return "pago";
  const hoje = new Date();
  if (hoje.getDate() > assinatura.dia_vencimento) return "atrasado";
  return "pendente";
}

function renderResumo(assinaturas, pagamentosPorAssinatura, todosPagamentos) {
  const ativos = assinaturas.filter(a => a.status === "ativo");
  let pagos = 0, pendentes = 0, mrr = 0, emAberto = 0;
  ativos.forEach(a => {
    const st = statusDoMes(a, pagamentosPorAssinatura[a.id]);
    if (st === "pago") pagos++; else { pendentes++; emAberto += Number(a.valor_mensal) || 0; }
    mrr += Number(a.valor_mensal) || 0;
  });
  const totalRecebido = (todosPagamentos || [])
    .filter(p => p.status === "pago")
    .reduce((soma, p) => soma + (Number(p.valor_pago) || 0), 0);

  document.getElementById("resumo-total").textContent = ativos.length;
  document.getElementById("resumo-mrr").textContent = "R$ " + mrr.toFixed(2);
  document.getElementById("resumo-pagos").textContent = pagos;
  document.getElementById("resumo-pendentes").textContent = pendentes;
  document.getElementById("resumo-em-aberto").textContent = "R$ " + emAberto.toFixed(2);
  document.getElementById("resumo-total-recebido").textContent = "R$ " + totalRecebido.toFixed(2);
}

function renderLista(assinaturas, pagamentosPorAssinatura, statusClinicaPorSlug, infoClinicaPorSlug) {
  const container = document.getElementById("lista-clientes");

  if (!assinaturas.length) {
    container.innerHTML = `<div class="vazio">Nenhum cliente cadastrado ainda.</div>`;
    return;
  }

  container.innerHTML = assinaturas.map(a => {
    const pagamento = pagamentosPorAssinatura[a.id];
    const status = statusDoMes(a, pagamento);
    const label = { pago: "Pago", pendente: "Pendente", atrasado: "Atrasado" }[status];
    const atraso = status === "atrasado" ? diasEmAtraso(a) : 0;
    const clinicaStatus = statusClinicaPorSlug[a.tenant_id] || "ativa";
    const bloqueada = clinicaStatus !== "ativa";
    const trial = infoTrial((infoClinicaPorSlug || {})[a.tenant_id]);
    const badgeTrial = trial
      ? (trial.vencido
          ? `<span class="status-pill atrasado">Trial vencido</span>`
          : `<span class="status-pill pendente">Trial · ${trial.restam}d restantes</span>`)
      : "";

    const avisoAtraso = atraso >= 15 && !bloqueada ? `
      <div class="aviso-atraso">
        <span>⚠️ ${atraso} dias em atraso — considere avisar antes de bloquear</span>
        <a href="${linkWhatsAppCobranca(a, atraso)}" target="_blank">💬 Enviar aviso</a>
      </div>` : "";

    const avisoTrial = trial && !trial.vencido && trial.restam <= 3 ? `
      <div class="aviso-vence">
        <span>⌛ Trial termina ${trial.restam <= 0 ? "hoje" : `em ${trial.restam}d`} — que tal avisar sobre virar assinante?</span>
        <a href="${linkWhatsAppTrial(a)}" target="_blank">💬 Avisar cliente</a>
      </div>` : "";

    const diasVence = diasParaVencer(a);
    const avisoVence = status === "pendente" && diasVence >= 0 && diasVence <= 3 ? `
      <div class="aviso-vence">
        <span>⏳ ${diasVence === 0 ? "Vence hoje" : `Vence em ${diasVence}d`} — que tal um lembrete antes de atrasar?</span>
        <a href="${linkWhatsAppLembrete(a)}" target="_blank">💬 Enviar lembrete</a>
      </div>` : "";

    const avisoCancelado = a.status === "cancelado" ? `
      <div class="aviso-cancelado">
        🚫 Cancelado${a.data_cancelamento ? " em " + fmtDataBR(a.data_cancelamento) : ""}${a.motivo_cancelamento ? " — " + escapeHtml(a.motivo_cancelamento) : ""}
      </div>` : "";

    const temSubdominio = !!(infoClinicaPorSlug[a.tenant_id] || {}).tem_subdominio;
    const linkAcesso = temSubdominio
      ? `https://${a.tenant_id}.sistemasdias.com.br`
      : `https://sistemasdias.github.io/login.html?c=${encodeURIComponent(a.tenant_id)}`;
    const linkAcessoLabel = temSubdominio
      ? `${a.tenant_id}.sistemasdias.com.br`
      : `sistemasdias.github.io/login.html?c=${escapeHtml(a.tenant_id)}`;

    const telefoneDigitos = (a.telefone_contato || "").replace(/\D/g, "");
    const btnWhatsapp = telefoneDigitos
      ? `<a class="btn-icon" href="${linkWhatsAppSimples(a, telefoneDigitos)}" target="_blank" style="text-decoration:none;font-family:inherit;border-radius:8px;display:inline-block">💬 WhatsApp</a>`
      : "";

    const historico = (historicoPorAssinaturaCache[a.id] || []);
    const historicoHtml = historico.length ? `
      <button class="historico-toggle" onclick="toggleHistorico('${a.id}')">📜 Ver histórico (${historico.length} ${historico.length === 1 ? 'mês' : 'meses'})</button>
      <div class="historico" id="historico-${a.id}">
        ${historico.map(p => `
          <div class="historico-item">
            <span>${fmtMesAno(p.mes_referencia)}</span>
            <span class="${p.status === 'pago' ? 'st-pago' : 'st-atrasado'}">${p.status === 'pago' ? `Pago${p.data_pagamento ? ' em ' + fmtDataBR(p.data_pagamento) : ''}${p.forma_pagamento ? ' · ' + escapeHtml(p.forma_pagamento) : ''}` : 'Pendente'}</span>
          </div>`).join("")}
      </div>` : "";

    return `
      <div class="cliente">
        <div class="info">
          <div class="nome">${escapeHtml(a.nome_cliente)} ${bloqueada ? '<span class="status-pill bloqueada">Bloqueada</span>' : ''} ${badgeTrial}</div>
          <div class="detalhe">${escapeHtml(a.tenant_id)} · R$ ${Number(a.valor_mensal).toFixed(2)} · vence dia ${a.dia_vencimento}${a.telefone_contato ? ' · ' + escapeHtml(a.telefone_contato) : ''}</div>
          <div class="detalhe"><a href="${linkAcesso}" target="_blank" style="color:var(--accent)">🔗 ${linkAcessoLabel}</a></div>
          ${a.status === "cancelado" ? "" : saudeClinicaHtml(a.tenant_id)}
        </div>
        <div class="right">
          <span class="status-pill ${status}">${label}</span>
          ${status !== "pago"
            ? `<button class="btn-accent" onclick="abrirModalPagamento('${a.id}')">Marcar pago</button>`
            : ""}
          ${btnWhatsapp}
          <button class="btn-icon" onclick="abrirModalEditarPorId('${a.id}')">✏️ Editar</button>
          <button class="btn-danger ${bloqueada ? 'ativo' : ''}" onclick="alternarBloqueio('${a.tenant_id}',${bloqueada})">${bloqueada ? '🔓 Desbloquear' : '🔒 Bloquear'}</button>
        </div>
        ${avisoAtraso}
        ${avisoVence}
        ${avisoTrial}
        ${avisoCancelado}
        ${historicoHtml}
      </div>
    `;
  }).join("");
}

function fmtDataBR(dataIso) {
  if (!dataIso) return "";
  const [ano, mes, dia] = dataIso.split("-");
  return `${dia}/${mes}/${ano}`;
}

function fmtMesAno(dataIso) {
  if (!dataIso) return "";
  const [ano, mes] = dataIso.split("-");
  const MESES = ["Jan","Fev","Mar","Abr","Mai","Jun","Jul","Ago","Set","Out","Nov","Dez"];
  return `${MESES[parseInt(mes, 10) - 1]}/${ano}`;
}

function toggleHistorico(id) {
  document.getElementById("historico-" + id)?.classList.toggle("open");
}

// Quando a assinatura tem telefone de contato salvo, o link já abre
// direto na conversa certa — sem isso, abre o WhatsApp Web genérico e é
// preciso escolher o contato na mão.
function _waNumeroOuVazio(assinatura) {
  const digitos = (assinatura.telefone_contato || "").replace(/\D/g, "");
  return digitos ? `55${digitos}` : "";
}

function linkWhatsAppCobranca(assinatura, diasAtraso) {
  const msg = `Olá, ${assinatura.nome_cliente}! Tudo bem? Passando para avisar que a mensalidade do sistema (venc. dia ${assinatura.dia_vencimento}) está em aberto há ${diasAtraso} dias. Para evitar o bloqueio do acesso ao final do mês, poderia regularizar o pagamento? Qualquer dúvida, me chama por aqui. Obrigado!`;
  return `https://wa.me/${_waNumeroOuVazio(assinatura)}?text=${encodeURIComponent(msg)}`;
}

function linkWhatsAppLembrete(assinatura) {
  const msg = `Olá, ${assinatura.nome_cliente}! Tudo bem? Passando só pra lembrar que a mensalidade do sistema vence dia ${assinatura.dia_vencimento}. Qualquer dúvida, me chama por aqui. Obrigado!`;
  return `https://wa.me/${_waNumeroOuVazio(assinatura)}?text=${encodeURIComponent(msg)}`;
}

function linkWhatsAppSimples(assinatura, telefoneDigitos) {
  const msg = `Olá, ${assinatura.nome_cliente}! Tudo bem?`;
  return `https://wa.me/55${telefoneDigitos}?text=${encodeURIComponent(msg)}`;
}

function linkWhatsAppTrial(assinatura) {
  const msg = `Olá, ${assinatura.nome_cliente}! Tudo bem? Seu período de teste do sistema está quase acabando. Posso te ajudar a ativar a assinatura pra você não perder o acesso? Qualquer dúvida, me chama por aqui!`;
  return `https://wa.me/${_waNumeroOuVazio(assinatura)}?text=${encodeURIComponent(msg)}`;
}

function linkWhatsAppConfirmacaoPagamento(assinatura) {
  const MESES = ["janeiro","fevereiro","março","abril","maio","junho","julho","agosto","setembro","outubro","novembro","dezembro"];
  const hoje = new Date();
  const msg = `Olá, ${assinatura.nome_cliente}! Recebemos seu pagamento da mensalidade de ${MESES[hoje.getMonth()]}/${hoje.getFullYear()} 😊 Muito obrigado! Qualquer dúvida, é só chamar.`;
  return `https://wa.me/${_waNumeroOuVazio(assinatura)}?text=${encodeURIComponent(msg)}`;
}

function escapeHtml(str) {
  const div = document.createElement("div");
  div.textContent = str ?? "";
  return div.innerHTML;
}

// ---------------- Modais ----------------
function abrirModalCliente() {
  document.getElementById("modal-cliente").classList.add("open");
}

function fecharModal(id) {
  document.getElementById(id).classList.remove("open");
}

async function salvarCliente() {
  const nome = document.getElementById("novo-nome").value.trim();
  const tenant = document.getElementById("novo-tenant").value.trim();
  const valor = parseFloat(document.getElementById("novo-valor").value);
  const dia = parseInt(document.getElementById("novo-dia").value, 10);
  const plano = document.getElementById("novo-plano").value;
  const telefone = document.getElementById("novo-telefone").value.trim();
  const emailLogin = document.getElementById("novo-email-login").value.trim();
  const nomeUsuario = document.getElementById("novo-nome-usuario").value.trim();
  const especialidade = document.getElementById("novo-especialidade").value.trim();
  const arquivoLogo = document.getElementById("novo-logo").files[0] || null;
  let logoBase64 = null, logoTipo = null;
  if (arquivoLogo) {
    if (!/^image\/(png|jpeg|webp)$/.test(arquivoLogo.type)) { alert("A logo precisa ser PNG, JPG ou WEBP."); return; }
    if (arquivoLogo.size > 3 * 1024 * 1024) { alert("A logo passa de 3 MB. Use uma imagem menor."); return; }
    logoTipo = arquivoLogo.type;
    logoBase64 = await new Promise((ok, erro) => {
      const r = new FileReader();
      r.onload = () => ok(String(r.result).split(",")[1]);
      r.onerror = () => erro(r.error);
      r.readAsDataURL(arquivoLogo);
    });
  }

  if (!nome || !tenant || !emailLogin || !nomeUsuario) {
    alert("Preencha nome da clínica, identificador, e-mail de login e nome de quem vai logar.");
    return;
  }

  const btn = document.getElementById("btn-salvar-cliente");
  btn.disabled = true;
  btn.textContent = "Criando…";

  try {
    const { data: sessao } = await supa.auth.getSession();
    const token = sessao?.session?.access_token;
    if (!token) {
      alert("Sessão expirada — recarregue a página e faça login de novo.");
      return;
    }

    const res = await fetch(`${SUPABASE_URL}/functions/v1/criar-cliente-completo`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}`, apikey: SUPABASE_ANON_KEY },
      body: JSON.stringify({
        nomeClinica: nome,
        slug: tenant,
        valorMensal: valor,
        diaVencimento: dia,
        plano,
        telefoneContato: telefone,
        emailLogin,
        nomeUsuario,
        especialidade,
        logoBase64,
        logoTipo
      })
    });
    const resultado = await res.json();

    if (!res.ok || resultado.error) {
      alert("Erro ao criar cliente: " + (resultado.error || `HTTP ${res.status}`));
      return;
    }

    fecharModal("modal-cliente");
    document.getElementById("novo-nome").value = "";
    document.getElementById("novo-tenant").value = "";
    document.getElementById("novo-valor").value = "250";
    document.getElementById("novo-dia").value = "10";
    document.getElementById("novo-plano").value = "trial";
    document.getElementById("novo-telefone").value = "";
    document.getElementById("novo-email-login").value = "";
    document.getElementById("novo-nome-usuario").value = "";
    document.getElementById("novo-especialidade").value = "";
    document.getElementById("novo-logo").value = "";
    carregarDados();
    if (resultado.avisoLogo) alert(resultado.avisoLogo);

    if (resultado.contaJaExistia) {
      alert(`Assinatura criada! Essa clínica (${resultado.slug}) já tinha login configurado antes, então ele não foi mexido.`);
    } else if (resultado.pin) {
      const linkAcesso = `https://sistemasdias.github.io/login.html?c=${resultado.slug}`;
      document.getElementById("pin-link").textContent = linkAcesso.replace("https://", "");
      document.getElementById("pin-email").textContent = resultado.emailLogin;
      document.getElementById("pin-valor").textContent = resultado.pin;

      const msgBoasVindas = `Olá, ${nomeUsuario}! Tudo bem? 🎉\n\nSeu acesso ao sistema já está pronto:\n\n🔗 Link: ${linkAcesso}\n📧 E-mail: ${resultado.emailLogin}\n🔑 PIN de acesso: ${resultado.pin}\n\nQualquer dúvida, me chama por aqui!`;
      const telefoneDigitos = telefone.replace(/\D/g, "");
      const numeroWa = telefoneDigitos ? `55${telefoneDigitos}` : "";
      const btnEnviar = document.getElementById("btn-enviar-boas-vindas");
      const avisoEnvioAuto = document.getElementById("aviso-envio-automatico");

      if (resultado.whatsappEnviado) {
        avisoEnvioAuto.style.display = "block";
        avisoEnvioAuto.textContent = "✅ Mensagem de boas-vindas já foi enviada automaticamente pelo WhatsApp.";
        btnEnviar.textContent = "📲 Reenviar por WhatsApp (manual)";
      } else {
        avisoEnvioAuto.style.display = telefoneDigitos ? "block" : "none";
        avisoEnvioAuto.textContent = "⚠️ Não deu pra enviar automático (WhatsApp do sistema desconectado?) — envie manualmente abaixo.";
        btnEnviar.textContent = "📲 Enviar por WhatsApp";
      }
      btnEnviar.href = `https://wa.me/${numeroWa}?text=${encodeURIComponent(msgBoasVindas)}`;

      const avisoWaInstancia = document.getElementById("aviso-wa-instancia-clinica");
      if (resultado.instanciaClinica) {
        avisoWaInstancia.style.display = "block";
        avisoWaInstancia.textContent = `📱 Instância "${resultado.instanciaClinica}" da clínica já está criada na Evolution API (webhook e filtro de grupo configurados) — falta só a clínica escanear o QR quando for usar o WhatsApp (Manager → ${resultado.instanciaClinica}).`;
      } else {
        avisoWaInstancia.style.display = "none";
      }

      document.getElementById("modal-pin-gerado").classList.add("open");
    }
  } catch (e) {
    alert("Erro de conexão ao criar cliente: " + e.message);
  } finally {
    btn.disabled = false;
    btn.textContent = "Salvar";
  }
}

function abrirModalPagamento(assinaturaId) {
  document.getElementById("pag-assinatura-id").value = assinaturaId;
  document.getElementById("pag-data").value = new Date().toISOString().slice(0, 10);
  document.getElementById("pag-form").style.display = "block";
  document.getElementById("pag-sucesso").style.display = "none";
  document.getElementById("modal-pagamento").classList.add("open");
}

function fecharModalPagamentoSucesso() {
  fecharModal("modal-pagamento");
}

// ---------------- Editar assinatura ----------------
function abrirModalEditarPorId(id) {
  const assinatura = assinaturasCache.find(a => a.id === id);
  if (assinatura) abrirModalEditar(assinatura);
}

function abrirModalEditar(assinatura) {
  document.getElementById("editar-id").value = assinatura.id;
  document.getElementById("editar-nome-cliente").textContent = assinatura.nome_cliente;
  document.getElementById("editar-valor").value = assinatura.valor_mensal;
  document.getElementById("editar-dia").value = assinatura.dia_vencimento;
  document.getElementById("editar-telefone").value = assinatura.telefone_contato || "";
  document.getElementById("editar-subdominio").checked = !!(infoClinicaCache[assinatura.tenant_id] || {}).tem_subdominio;
  document.getElementById("editar-status").value = assinatura.status;
  document.getElementById("editar-motivo").value = assinatura.motivo_cancelamento || "";
  document.getElementById("editar-data-cancelamento-info").textContent = assinatura.data_cancelamento
    ? "Cancelado em " + fmtDataBR(assinatura.data_cancelamento) + "."
    : "";
  atualizarCampoMotivoCancelamento();
  document.getElementById("modal-editar").classList.add("open");
}

function atualizarCampoMotivoCancelamento() {
  const status = document.getElementById("editar-status").value;
  document.getElementById("editar-motivo-wrap").style.display = status === "cancelado" ? "block" : "none";
}

async function salvarEdicao() {
  const id = document.getElementById("editar-id").value;
  const valor = parseFloat(document.getElementById("editar-valor").value);
  const dia = parseInt(document.getElementById("editar-dia").value, 10);
  const telefone = document.getElementById("editar-telefone").value.trim();
  const temSubdominio = document.getElementById("editar-subdominio").checked;
  const status = document.getElementById("editar-status").value;
  const motivo = document.getElementById("editar-motivo").value.trim();
  const assinatura = assinaturasCache.find(a => a.id === id);

  const dados = { valor_mensal: valor, dia_vencimento: dia, telefone_contato: telefone || null, status };
  if (status === "cancelado") {
    // Só define a data na primeira vez que vira "cancelado" — reeditar o
    // motivo depois não deve mudar a data original do cancelamento.
    dados.data_cancelamento = (assinatura && assinatura.data_cancelamento) || new Date().toISOString().slice(0, 10);
    dados.motivo_cancelamento = motivo || null;
  } else {
    dados.data_cancelamento = null;
    dados.motivo_cancelamento = null;
  }

  const { error } = await supa
    .from("assinaturas")
    .update(dados)
    .eq("id", id);

  if (error) {
    alert("Erro ao salvar: " + error.message);
    return;
  }

  if (assinatura) {
    const { error: erroSubdominio } = await supa
      .from("clinicas")
      .update({ tem_subdominio: temSubdominio })
      .eq("slug", assinatura.tenant_id);
    if (erroSubdominio) {
      alert("Assinatura salva, mas houve erro ao atualizar o status do subdomínio: " + erroSubdominio.message);
    }
  }

  fecharModal("modal-editar");
  carregarDados();
}

// ---------------- Bloquear / desbloquear clínica ----------------
async function alternarBloqueio(tenantSlug, estaBloqueada) {
  const cliente = assinaturasCache.find(a => a.tenant_id === tenantSlug);
  const nomeCliente = cliente ? cliente.nome_cliente : tenantSlug;
  const acao = estaBloqueada ? "desbloquear" : "bloquear";
  const confirmMsg = estaBloqueada
    ? `Desbloquear o acesso de ${nomeCliente}? Ela volta a acessar o sistema normalmente.`
    : `Bloquear o acesso de ${nomeCliente}? Ela não vai conseguir mais entrar no sistema até você desbloquear.`;
  if (!confirm(confirmMsg)) return;

  const novoStatus = estaBloqueada ? "ativa" : "bloqueada";
  const { error } = await supa
    .from("clinicas")
    .update({ status: novoStatus })
    .eq("slug", tenantSlug);

  if (error) {
    alert(`Erro ao ${acao}: ` + error.message);
    return;
  }

  carregarDados();
}

async function confirmarPagamento() {
  const assinaturaId = document.getElementById("pag-assinatura-id").value;
  const data = document.getElementById("pag-data").value;
  const forma = document.getElementById("pag-forma").value;

  const assinatura = assinaturasCache.find(a => a.id === assinaturaId);

  const { error } = await supa
    .from("pagamentos")
    .upsert({
      assinatura_id: assinaturaId,
      mes_referencia: mesRefAtual(),
      status: "pago",
      data_pagamento: data,
      valor_pago: assinatura ? assinatura.valor_mensal : null,
      forma_pagamento: forma
    }, { onConflict: "assinatura_id,mes_referencia" });

  if (error) {
    alert("Erro ao registrar pagamento: " + error.message);
    return;
  }

  carregarDados();

  const temTelefone = !!(assinatura && (assinatura.telefone_contato || "").replace(/\D/g, ""));
  document.getElementById("pag-sucesso-texto").textContent = temTelefone
    ? "Quer avisar a clínica por WhatsApp?"
    : "Essa clínica não tem telefone de contato salvo — edite a assinatura pra adicionar.";
  const btnWpp = document.getElementById("btn-pag-confirmacao-wpp");
  if (temTelefone && assinatura) {
    btnWpp.style.display = "inline-block";
    btnWpp.href = linkWhatsAppConfirmacaoPagamento(assinatura);
  } else {
    btnWpp.style.display = "none";
  }
  document.getElementById("pag-form").style.display = "none";
  document.getElementById("pag-sucesso").style.display = "block";
}

// ---------------- Exportar CSV ----------------
function csvEscape(v) {
  const s = String(v ?? "");
  return /[",\n;]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

function exportarCSV() {
  const linhas = [["Cliente", "Identificador", "Mês", "Status", "Valor pago (R$)", "Data pagamento", "Forma de pagamento"]];

  assinaturasCache.forEach(a => {
    const historico = historicoPorAssinaturaCache[a.id] || [];
    if (!historico.length) {
      linhas.push([a.nome_cliente, a.tenant_id, "", "sem registro", "", "", ""]);
      return;
    }
    historico.forEach(p => {
      linhas.push([
        a.nome_cliente,
        a.tenant_id,
        fmtMesAno(p.mes_referencia),
        p.status,
        p.status === "pago" ? Number(p.valor_pago || 0).toFixed(2) : "",
        p.data_pagamento ? fmtDataBR(p.data_pagamento) : "",
        p.forma_pagamento || ""
      ]);
    });
  });

  const csv = "﻿" + linhas.map(l => l.map(csvEscape).join(",")).join("\n");
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `assinaturas-pagamentos-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

// se já houver uma sessão ativa, pula a tela de login
supa.auth.getSession().then(({ data }) => {
  if (data.session) {
    document.getElementById("login-screen").style.display = "none";
    document.getElementById("app").style.display = "block";
    carregarDados();
  }
});
