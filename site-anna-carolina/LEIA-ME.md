# Site institucional – Dra. Anna Carolina Dias (PROTÓTIPO)

Site estático (HTML/CSS/JS, sem build). **Não publicado.** Ver localmente:

    python -m http.server 8765 --directory site-anna-carolina   # abrir http://localhost:8765
    node site-anna-carolina/verificar.js                        # links, âncoras e CSP

## O que preciso que você forneça
- **Domínio** do site público (a registrar; o subdomínio do sistema fica só para o sistema).
- **Textos** revisados pela Dra.: sobre, procedimentos, perguntas frequentes (hoje são rascunho).
- **Fotos**: Dra., consultório (e logo/cores próprias, se houver; hoje usa o verde do sistema).
- **CRO** (número e UF) e dados do rodapé exigidos pelo CFO.
- **Endereço, telefone, WhatsApp, Instagram, horários** e link do Google Maps.
- **Depoimentos reais** com autorização por escrito (os atuais são exemplo).
- Pagamento/convênios e regra de remarcação (FAQ).

Onde editar: placeholders `[ENTRE COLCHETES]` em `index.html`; número do WhatsApp e URL da agenda em `js/site.js` (`CONFIG`).

## Atenção jurídica (harmonização orofacial)
Pesquisa na internet indica que a Resolução CFO 198/2019 (que reconhece a HOF como especialidade) foi declarada ilegal pelo TRF1 e há discussão com os conselhos de medicina. Por isso o site não chama a HOF de "especialidade" e os cards de toxina/preenchimento/bioestimulador estão marcados para confirmação. Peça à Dra. para checar com o CRO a redação atual permitida antes de publicar.

## Visual
Cores e logo vêm do `logo.jpg` da Dra. (rosa #FFC7EB, grafite #4a4a4a; rosa mais escuro #B03F7C só em botões/links, para dar contraste). Logo em `img/logo.png`.

## Regras do CFO respeitadas
Sem preço promocional, sem promessa de resultado, sem "antes e depois"; textos marcados como rascunho. Revisar tudo com a Dra. antes de publicar.

## Como publicar em outro domínio (só após o seu "sim")
1. Registrar o domínio (ex.: registro.br).
2. Hospedar a pasta: opção simples = repositório GitHub Pages separado (ex.: `site-anna-carolina`) com o conteúdo da pasta na raiz + arquivo `CNAME` com o domínio; DNS: CNAME `www` → `<usuario>.github.io` e registros A do GitHub Pages no domínio raiz. (Alternativa: Cloudflare Pages/Netlify.)
3. Remover `<meta name="robots" content="noindex">` e a faixa "PROTÓTIPO" no lançamento; adicionar sitemap/Google Meu Negócio.
4. Os botões "Agendar" e a política de privacidade já apontam para `anna-carolina.sistemasdias.com.br`.
