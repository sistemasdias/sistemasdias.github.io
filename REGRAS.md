# REGRAS.md

Regras de como este projeto é operado — se uma decisão importante não estiver
aqui, ela não existe (não confiar só no histórico de conversa).

## Onde fica cada coisa

- **Banco + backend**: Supabase, projeto `nathaeuqbeqlvkftbmes` (produção).
  Tabelas, RLS, Edge Functions — tudo lá.
- **Código do site**: este repositório (`sistemasdias-repo`).
- **Hospedagem do site**: **GitHub Pages** (remote `sistemasdias.github.io`).
  Não usa Vercel. Cada `git push` na `main` publica sozinho.
- **Servidor da Evolution API (WhatsApp)**: VPS próprio na Hetzner, fora do
  Supabase e fora deste repo. Ver `whatsapp-evolution/` para detalhes.
- **Subdomínio por clínica**: o mesmo Caddy do VPS acima também faz proxy de
  `<slug>.sistemasdias.com.br` pro GitHub Pages (ver `ROADMAP.md` →
  "Subdomínio por clínica"). O site principal fica acoplado à
  disponibilidade desse VPS quando acessado por subdomínio — se ele cair,
  os subdomínios caem junto (o link `?c=slug` no domínio do GitHub Pages
  continua no ar, pois não passa pelo VPS).

## RLS — padrão usado em toda tabela nova

Toda tabela nova de clínica segue o mesmo padrão:

- `clinica_id uuid not null default current_clinica_id() references clinicas(id)`
- Isolamento por clínica: `clinica_id = current_clinica_id()` em toda policy
- Escrita condicionada quando a seção tem permissão dedicada:
  `tem_permissao_secao('nome_da_secao')`
- Tabelas gravadas só por Edge Function (service role) não recebem policy de
  insert/update/delete para `anon`/`authenticated` — a ausência da policy já
  bloqueia, já que o Supabase concede grant de tabela por padrão e a RLS é a
  única barreira real.

Funções de apoio já existentes no banco: `current_clinica_id()` e
`tem_permissao_secao(secao text)`.

## Secrets

- Nunca em código, nunca em commit, nunca colados na conversa com a IA.
- Ficam só em **Supabase → Edge Functions → Secrets**.
- Quem precisa ver o valor pra colar em algum outro painel (Evolution API,
  etc.) é o humano — a IA não digita segredo em formulário de terceiros.

## Multi-clínica (WhatsApp)

Este sistema é multi-tenant. Uma única Evolution API (um VPS, vários
"instances") atende todas as clínicas. Ver `ROADMAP.md` para o passo a passo
de onboarding de clínica nova.

## Como uma atualização chega nas clínicas

- O site tem um service worker (`sw.js`) pro modo "app instalável"/offline.
  Os arquivos do app são servidos **network-first**: com internet, o
  navegador sempre baixa a versão publicada; o cache só entra se estiver
  offline. Um `git push` chega em todos os aparelhos na próxima abertura,
  sem precisar mudar nada no `sw.js`.
- `CACHE_NAME` em `sw.js` só precisa ser trocado quando se quer forçar uma
  limpeza geral do cache antigo em todos os aparelhos (raro).
- Se alguém "não vê a atualização": fechar todas as abas do sistema e abrir
  de novo com internet. Se persistir, no navegador: apagar dados do site.

## Tela principal (index.html): fechamento em lote, alertas e painel de faltas

- **Consultas passadas sem resultado:** o modal "Resolver agora" tem caixinhas, "Selecionar todas", "Só as com mais de 30 dias" e
  três botões em lote (compareceram / faltaram / canceladas). Grava em blocos de 50, registra **uma** linha na auditoria e guarda o
  estado anterior para o botão "Desfazer o último lote" (vale só até recarregar a página). Só mexe em consulta passada com status
  agendado, pendente ou confirmado.
- **Alertas de retorno:** agrupados em Atrasados (até 180 dias), Esta semana (até 7 dias), Próximos e "Muito atrasados (mais de 6 meses)"
  (os dois últimos começam recolhidos; o de muito atrasados fica por último, porque retorno de anos atrás raramente volta), 25 por vez.
- **Procedimento obrigatório ao criar consulta** (`salvarConsulta`): sem ele o painel de faltas e os relatórios ficam cegos. Editar consulta
  antiga continua livre; "Outro" é a saída quando não há procedimento. A agenda online (`agenda-online.html`) também exige o procedimento no passo 1.
  Bloqueios de horário não têm procedimento de propósito, e `agenda-add.html` não grava consulta.
- **Adiar / dispensar alerta** (botão "⏸ Adiar" no cartão): adiar 7/30/90 dias ou até uma data; o alerta sai da lista e volta sozinho
  na data (filtro "⏸ Adiados" mostra os adiados, com "Voltar agora"). Dispensar exige um motivo da lista e guarda motivo e data.
  Tudo fica em `pacientes.retornos_status` com chaves `<id>_<tratamento>__ate`, `__adiado_em`, `__motivo`, `__motivo_em`
  (o campo é JSON livre: não precisa mexer no banco). Outras telas só olham a chave sem sufixo, então as extras não atrapalham.
  Nunca itere `retornos_status` assumindo que toda chave é um status. O contador "Alertas" do topo não conta adiados nem arquivados.
- **Ordem dos alertas:** dentro de cada grupo, maior valor médio do procedimento primeiro (média de `plano_itens.valor`, agrupando
  pelo primeiro nome: "Botox", "botox " e "Botox (toxina…)" valem o mesmo), depois o mais atrasado.
- **Celular:** o CSS de tela pequena de `index.html` fica em `@media(max-width:600px)`. Checkbox/radio têm regra global própria
  (`input` tem `width:100%`, então sem ela viram gigantes). Cartões da agenda (`.ag-stats-grid`) e botões da lista de pacientes
  (`.pa`) têm grade própria no celular. Para ver como fica: `FOTO=arquivo.png LARGURA=375 ALTURA=1200 JS="aba('pacientes',document.querySelector(\"[onclick*=\\\"aba('pacientes'\\\"]\"))" node tests/tela-principal.manual.js`
  (o Chrome sem interface não passa de ~485 px de janela, por isso a página é aberta dentro de uma moldura de 375 px).
- **Painel "Faltas e retornos por procedimento"** (aba Relatório): taxa de falta por período, por procedimento e por dia da semana,
  pacientes com 2+ faltas e retornos vencidos por procedimento. Só conta consultas fechadas (compareceu/faltou); cancelada não entra.
- **`plano_itens` não tem chave estrangeira para `pacientes`:** nunca use `pacientes(...)` embutido nessa consulta (dá erro 400).
  Pegue o nome na lista `pacs` já carregada.
- **Abertura:** `carregar()` pede os pacientes ao mesmo tempo que a configuração da clínica e desenha primeiro a tela de hoje;
  lista completa, relatório e aniversários vêm logo depois (`requestIdleCallback`).
- Teste manual com o Chrome (fora do `npm test`): `node tests/tela-principal.manual.js`.

## Segurança das páginas (CSP, SRI) e das funções (CORS)

- **CSP:** toda página `.html` tem um `<meta http-equiv="Content-Security-Policy">` logo depois do `<meta charset>`. Ele limita
  de onde vêm scripts (só o próprio site e `cdn.jsdelivr.net`), estilos/fontes (Google Fonts), imagens e vídeos (o próprio site +
  Supabase) e **para onde a página pode enviar dados** (`connect-src`: Supabase, ViaCEP, Z-API). O valor real: se um dia entrar
  código malicioso numa tela, ele não consegue mandar o login da pessoa para fora. `'unsafe-inline'` continua em `script-src`
  porque o sistema usa `onclick=` e scripts dentro das páginas; por isso o CSP **não** impede código injetado de rodar, só de
  vazar dados e de carregar scripts de outros sites. Sem `eval`, sem iframes, sem `<form>` para fora.
  **Página nova que chama um endereço de fora** (API, imagem, fonte): acrescente o endereço no CSP de TODAS as páginas que a usam,
  senão o navegador bloqueia em produção (o teste `tests/seguranca-front.test.js` falha se um `fetch` apontar para host não liberado).
  `configuracoes.html` aceita `https:` em `connect-src` porque testa a conexão com a Evolution que o usuário digita.
- **SRI:** os scripts de CDN têm versão exata na URL, `integrity="sha384-…"` e `crossorigin="anonymous"`. Se a versão mudar, o
  hash muda junto: baixe o arquivo e recalcule (`openssl dgst -sha384 -binary arquivo.js | openssl base64 -A`). Antes o
  supabase-js era `@2` (atualizava sozinho); agora está fixo em **2.120.0** (`dist/umd/supabase.js`). Atualizar é decisão
  consciente: trocar a versão nas páginas, recalcular o hash e testar.
- **CORS das Edge Functions:** `criar-cliente-completo` e `whatsapp-enviar` só respondem a navegador vindo de
  `sistemasdias.github.io` ou `*.sistemasdias.com.br` (antes: qualquer site). `whatsapp-webhook` não tem CORS nenhum (só a
  Evolution o chama). **Mudou `index.ts` de função: publique de novo** (o GitHub Pages não publica função).

## Automação

Nenhuma automação nova (cron, disparo em massa) entra já ligada. Ela nasce
desligada e só é ativada quando pedido explicitamente.

Automações já ativas hoje (via `pg_cron`, ver `cron.job` no Supabase):

- `gerar-pagamentos-mensais` (todo dia 1, 06h): cria a linha `pendente` do
  mês em `pagamentos` pra cada assinatura ativa.
- `auto-bloquear-inadimplentes` (todo dia, 09h, só age no último dia do
  mês): bloqueia (`clinicas.status='bloqueada'`) quem não tem pagamento
  `pago` do mês corrente.
- `auto-bloquear-trials-vencidos` (todo dia, 09h): bloqueia clínica em
  `plano='trial'` que passou de 14 dias desde `criado_em` sem virar
  assinatura paga. O prazo (14 dias) também está hardcoded em
  `admin-assinaturas.html` (`TRIAL_DIAS`) — mudar um exige mudar o outro.

- `divulgacao-processar` (a cada minuto, **ligado em 10/11/2026 a pedido do dono**): chama a Edge Function de mesmo
  nome, que envia no máximo uma mensagem de divulgação por clínica por rodada. Só age em clínica com
  `config_clinica.divulgacao_whatsapp = true` (hoje: só a Dra. Anna Carolina Dias). Desligar tudo:
  `select cron.unschedule('divulgacao-processar');`. Ver "Divulgação pelo WhatsApp" abaixo.

## Painel de assinaturas (admin-assinaturas.html)

Ferramenta separada do sistema da clínica — é o painel **seu** (dono do
produto) pra cobrar as clínicas que usam o sistema, não algo que as clínicas
veem. Login por Supabase Auth normal; RLS de `assinaturas`, `pagamentos` e
escrita em `clinicas` restrita a `auth.jwt()->>'email' = 'claudiogallegoadv@gmail.com'`
— só sua conta consegue ler ou escrever essas tabelas, mesmo com a chave
anônima exposta no HTML (é seguro por design, não por obscuridade).

"+ Novo cliente" chama a Edge Function `criar-cliente-completo`
(`verify_jwt:true` + checagem do e-mail do dono dentro da função) e faz o
onboarding inteiro numa tacada: assinatura, `clinicas`, login no Supabase
Auth com **PIN aleatório gerado no servidor** (nunca escolhido/digitado por
ninguém), `usuarios` (admin da clínica), `config_clinica` básica, e dispara
um backup imediato. O PIN aparece uma única vez na tela pra você repassar.

**`criar-clinica` está desativada (20/10/2026).** Era uma função mais antiga,
protegida só por uma senha fixa (`ADMIN_SECRET`) e alcançável por qualquer
pessoa — risco de força bruta contra uma função que cria clínicas e admins com
`service_role`. Hoje responde 410 e não faz nada; a página
`admin-criar-clinica.html` foi removida. Todo onboarding passa pelo botão
"+ Novo cliente" (`criar-cliente-completo`: JWT + e-mail do dono). Não reative a
antiga nem chame função protegida por senha fixa a partir do HTML público.

**Materiais de onboarding** (seção "📚 Materiais" no painel): o guia abre o
`ajuda.html` do próprio sistema — o bloqueio dele aceita a sessão Supabase do
admin além do `clinica_auth`, então não precisa PIN de clínica pra ler. O
roteiro do vídeo fica em `admin-roteiro.html`, protegido pela mesma sessão
do painel (sem sessão, redireciona pro `admin-assinaturas.html`). Quando o
sistema mudar, atualizar os dois junto com o guia — é a mesma lista de
funcionalidades em três formatos (guia, roteiro, e o artefato externo).

**Saúde por clínica** (em cada cliente do painel): bolinha 🟢/🟡/🔴 pelo último acesso
(até 7 dias / até 21 / mais que isso) mais totais dos últimos 30 dias (consultas, faltas,
lançamentos, WhatsApp). Vem da função `admin_saude_clinicas()`, que só responde ao seu
e-mail e devolve apenas totais — nunca dados de pacientes (LGPD). Vermelho = vale uma
mensagem perguntando se a clínica precisa de ajuda.

## Backup diário criptografado

`backup-diario.yml` (todo dia 03h, e manual) baixa as tabelas com `backup.js`, **criptografa** cada `.json` com
`backup-cripto.js` e só então envia ao repositório privado `clinica-backups`. Esquema: AES-256-GCM por arquivo, chave
trancada com a chave pública RSA-4096 `backup-chave-publica.pem` (está neste repositório; só tranca). A **chave privada**
(`backup-chave-privada.pem`) fica fora do GitHub — hoje em `Documentos\\chaves-backup-sistemasdias` no computador do dono;
**guarde uma cópia no gerenciador de senhas e outra offline. Sem ela os backups novos não abrem.** Se o passo de
criptografia falhar, o job para antes de copiar qualquer coisa (nunca cai para texto puro).

- Restaurar: `node backup-cripto.js descriptografar <pasta-do-dia> <chave-privada.pem>` gera os `.json` ao lado dos `.enc`.
- Trocar de chave: `node backup-cripto.js gerar-chaves <pasta>`, substituir `backup-chave-publica.pem` e guardar a nova
  privada; backups antigos só abrem com a privada antiga — guarde as duas.
- O histórico do repositório de backups anterior a esta mudança continua em texto puro; se quiser eliminá-lo (LGPD),
  é preciso reescrever/limpar aquele repositório à mão.
- O workflow agora também roda com `permissions: contents: read` e o token do repo de backups entra por variável de ambiente.
- Teste: `tests/backup-cripto.test.js`.

## Testes automáticos

`npm test` (só precisa do Node, sem instalar nada) roda os testes da pasta `tests/`:

- **sintaxe**: nenhuma tela nem `config.js` pode ter erro de sintaxe (um erro derruba a página);
- **estrutura**: todo botão (`onclick`, `onchange`...) chama uma função que existe, e todo
  `getElementById('x')` aponta para um elemento que existe (casos antigos já conferidos ficam
  numa lista comentada em `tests/estrutura.test.js`);
- **funções**: regras delicadas extraídas do próprio código das telas — número do WhatsApp,
  ligação consulta↔paciente, cobranças, fechamento da agenda, reativação, taxas e saúde por clínica.

Rode **antes de cada push** (`npm test`). O GitHub também roda sozinho a cada push
(`.github/workflows/testes.yml`): um X vermelho no commit avisa que algo quebrou, mas não
impede o site de ser publicado. Mudou uma regra de propósito? Atualize o teste junto. Função nova
com regra de dinheiro, agenda ou paciente? Acrescente um teste em `tests/funcoes.test.js`.
Os testes não cobrem o banco (RLS, funções SQL) nem o visual — isso continua sendo conferido à mão.

**Como verificar impressão de verdade (A4):** dá para gerar o PDF com o motor de impressão do Edge/Chrome
sem imprimir — `msedge --headless=new --no-pdf-header-footer --virtual-time-budget=12000
--print-to-pdf=saida.pdf <url>` — e contar/ver as páginas. Foi assim que se ajustou o encaixe dos
documentos em 21/10/2026 (uma simulação por medidas de altura não bastou: o PDF real mostrou um termo
com a assinatura caindo sozinha na 2ª folha). Pegadinha: `@page` com nome aplicado a um painel força uma
folha em branco antes; o nome de página só pode ir no `body`.

## Impressão de vários documentos (documentos.html)

Cada card tem um checkbox; "Imprimir selecionados" chama `prepararDoc(tipo)` (a mesma rotina que `abrirDoc` usa, então o
preenchimento é idêntico ao de abrir um por um) para cada marcado e deixa todos os painéis visíveis ao mesmo tempo, com
`body.multi-print`; o 2º painel em diante recebe `.multi-quebra` (`break-before: page`) e um único `window.print()` imprime tudo.
Pontos que não são óbvios:
- **A ordem de saída é a ordem dos painéis no HTML**, que tem de ser igual à ordem dos cards (um teste confere). Painel novo:
  coloque card e painel na mesma posição.
- Em lote o `@page docmulti` (rubrica + "Pág. x/y") é desligado (`page:auto`): ele vai no `body` e contaria as folhas de todos
  os documentos juntos. Por isso anamnese/odontograma/orçamento impressos em lote saem sem a rubrica no rodapé.
- `body.multi-print .main` precisa continuar `display:block` na impressão: a regra do receituário simples esconde `.main`, e
  anamnese, termos, autorização e orçamento ficam dentro do `.main`.
  Atenção: a regra do receituário simples é `body:has(#panel-receituario-simples.active) .main`, mais específica que
  `body.multi-print .main`; por isso há um 2º seletor `body.multi-print:has(#panel-receituario-simples.active) .main`.
  Sem ele, qualquer termo marcado junto com o receituário simples some do papel (bug pego pelo teste de impressão).
- Teste da lógica: `tests/documentos-lote.test.js` (roda no `npm test`).
- **Teste de impressão de verdade:** `node tests/imprimir-pdf.manual.js` (fora do `npm test`; precisa do Chrome ou Edge).
  Abre a tela de Documentos com um banco falso (sem dado real), imprime em PDF e confere que as folhas do lote são a
  soma das folhas de cada documento impresso sozinho. Rode sempre que mexer no CSS de impressão.
  `COMBOS="a,b;c,d"` testa só essas combinações. Neste computador só o Chrome gera PDF sem interface (o Edge sai sem
  erro e sem arquivo).

## Confirmação da consulta pela paciente (WhatsApp)

A Edge Function `whatsapp-webhook` (v11) entende respostas das PACIENTES à mensagem de confirmação. **Nasce desligada**
(`config_clinica.whatsapp_confirmacao = 'off'`); a clínica liga em Configurações como `registrar` (só marca a consulta)
ou `responder` (marca e agradece). Regras de segurança: só mensagens curtas e inequívocas (`resposta.mjs`: "1", "sim",
"não posso"...), só para consultas dos próximos 4 dias, número da clínica/autorizado nunca é tratado como paciente, e
"remarcar" nunca cancela nada. Resposta repetida é ignorada (evita vai-e-vem). O código está em
`supabase/functions/whatsapp-webhook/` e é publicado com o deploy do MCP/CLI — **mudou `index.ts` ou `resposta.mjs`,
publique de novo** (o GitHub Pages não publica Edge Functions). `tests/webhook.test.js` roda o fluxo real com banco falso.

## Pacotes de sessões

`pacotes_sessoes` (RLS por clínica). O desconto de sessão é feito por trigger no banco (`trg_agenda_sessao_pacote`):
consulta com `pacote_id` que vira "realizado" soma 1; sair de "realizado", trocar de pacote ou apagar a consulta devolve.
Por isso vale para qualquer caminho (botão, "Fechar dia", fechamento guiado, WhatsApp) sem mexer em cada tela.

## Divulgação pelo WhatsApp (vídeo, imagem, texto, link)

Tela `divulgacao.html` (botão "🎬 Divulgação" ao lado de Campanhas; permissão `divulgacao`). A clínica escreve a mensagem,
anexa vídeo/imagem (bucket privado `divulgacao-midia`, até 16 MB, MP4/JPG/PNG), escolhe as pacientes e o sistema envia
sozinho. A fila fica em `divulgacoes` + `divulgacao_envios`; quem envia é a Edge Function `divulgacao-processar`
(`verify_jwt: false`, protegida pelo header `x-cron-secret` conferido no Vault), chamada a cada minuto pelo `pg_cron`.

**Proteção do número (não afrouxar sem motivo):** uma mensagem por clínica por rodada; intervalo sorteado entre o mínimo e
o máximo (mínimo absoluto 45 s; na prática ≥ 1 min, porque o cron roda de minuto em minuto); limite por dia **da clínica**
(somando todas as divulgações; teto de 80 no banco); só de segunda a sábado, entre 7h e 21h no máximo; três erros seguidos
pausam a divulgação sozinha. Os tetos são `check` das tabelas — a tela não consegue pedir um ritmo mais agressivo.

**Nasce desligada, com três travas:** (1) `config_clinica.divulgacao_whatsapp = false` por clínica; (2) sem o segredo
`divulgacao_cron_secret` no Vault a função recusa tudo; (3) o job do cron só existe depois de aplicar
`supabase/migrations/20261110_divulgacao_cron_LIGAR.sql`. O "Enviar teste" (um número só, via `whatsapp-enviar`) funciona
mesmo com tudo desligado.

**LGPD:** toda divulgação termina com "responda SAIR" (frase única em `fila.mjs`, repetida na tela; um teste confere).
Quem responde SAIR/parar (só mensagem curta, e só se recebeu divulgação nos últimos 60 dias) é marcada em
`pacientes.sem_divulgacao`, sai das filas pendentes e nunca mais entra em lista — o servidor confere de novo na hora de
enviar. A clínica também pode marcar/desmarcar na própria tela. Mudou `fila.mjs`, `processar.mjs`, `resposta.mjs` ou os
`index.ts`: **publique as Edge Functions de novo** (o GitHub Pages não publica função).

## Lixeira (nada excluído some de vez)

Criada em 11/11/2026 depois que a Dra. Anna Carolina relatou orçamentos/fichas "sumidos" e não havia como saber se foram
excluídos, por quem ou quando (o backup diário não pega o que é criado e apagado no mesmo dia). Migração
`supabase/migrations/20261111_lixeira.sql`; tela `lixeira.html` (card em Gestão; permissão `lixeira`, admin sempre tem).

- Gatilho `trg_lixeira` (BEFORE DELETE) em `pacientes`, `documentos`, `planos_tratamento`, `plano_itens`, `financeiro` e
  `pacotes_sessoes` copia a linha inteira para `public.lixeira` com `excluido_por`/`excluido_por_nome`. Pega exclusão pela
  tela, pelas funções do banco e em cascata. **Tabela nova com dado de paciente que pode ser excluído: incluir no gatilho
  e no `check` de `lixeira.tabela`, e em `lixeira_restaurar` (ordem de restauração).**
- O gatilho nunca trava uma exclusão (falha vira `warning` no log). Dados de exemplo (`exemplo = true`) não entram.
- `lixeira` não aceita escrita da tela: só leitura (RLS por clínica + seção). Restaurar = `lixeira_restaurar(ids)`
  (devolve sempre para a clínica dona); apagar de vez = `lixeira_apagar(ids)`, só `eh_admin`.
- Sem limpeza automática (regra de automação). O admin tem o botão "apagar de vez itens com mais de 90 dias".
- Não cobre: exclusão de atendimento (é `update` em `pacientes.atendimentos`/`tratamentos_adicionais`) e arquivos do
  Storage (fotos, ficha digitalizada). Restaurar orçamento não volta a descontar o estoque.
- Teste: a migração foi testada em Postgres local (PGlite) com esqueleto das tabelas — exemplo não entra, RLS por
  clínica/permissão, restauração completa e parcial, idempotência, exclusão sem usuário não trava.

## Pergunta de comparecimento pelo WhatsApp ("Você conseguiu comparecer? SIM ou NÃO")

- **Nasce DESLIGADA.** `config_clinica.whatsapp_comparecimento` (padrão `false`). Liga por SQL na clínica desejada; não há tela para isso ainda.
- **Envio:** Edge Function `comparecimento-processar` (`verify_jwt: false`, protegida pelo `x-cron-secret`, o mesmo segredo do Vault da divulgação),
  chamada pelo cron a cada 5 min (`20261210_comparecimento_cron_LIGAR.sql`). Só envia **entre 19h e 22h (Brasília)**, no máximo 5 por clínica por
  chamada, só para consultas de **hoje** em aberto (agendado/pendente/confirmado), **uma pergunta por número por dia**, nunca para quem tem
  `sem_divulgacao`. Marca `agenda.comparecimento_perguntado_em` antes de enviar (trava contra envio duplo); se o envio falha, libera para a rodada seguinte.
- **Resposta:** tratada em `whatsapp-webhook` (`processarRespostaComparecimento`), **antes** da confirmação de consulta. Só age se existir uma
  **pergunta aberta** para o número (feita nas últimas 24 h, sem resposta, consulta ainda em aberto). `SIM`/`1` → `realizado`; `NÃO`/`2` → `faltou` (a pergunta pede SIM ou NÃO; 1 e 2 também valem).
  Só vale a primeira resposta. Fica no histórico da paciente ("Comparecimento (WhatsApp)" / "Falta (WhatsApp)") e dá para desfazer na tela.
  Sem pergunta aberta, "sim"/"não"/"1"/"2" seguem o fluxo antigo (confirmação/remarcação). Frases ambíguas ("não sei", "talvez") não contam.
- **Ordem para ligar:** aplicar `20261210_comparecimento_whatsapp.sql` → publicar as funções `comparecimento-processar` e `whatsapp-webhook` →
  ligar a clínica → aplicar o `_LIGAR.sql` do cron. Para desligar: `select cron.unschedule('comparecimento-processar')`.
- Consultas antigas pendentes não são perguntadas (a pergunta é só do dia); continuam no "Resolver agora".
- Testes: `tests/comparecimento.test.js` (regras e rodada com banco falso) e os casos "comparecimento" em `tests/webhook.test.js`.
