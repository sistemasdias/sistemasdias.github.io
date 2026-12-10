// Teste MANUAL da tela principal (não roda no `npm test`, precisa do Chrome):  node tests/tela-principal.manual.js
// Abre index.html no Chrome sem interface com um banco falso (nenhum dado real, nenhuma chamada ao Supabase),
// abre o fechamento em lote, os alertas e o painel de faltas, e confere que renderizam sem erro no console.
const { execFile } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const RAIZ = path.join(__dirname, '..');
const NAVEGADORES = ['C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome', '/usr/bin/chromium'];
const navegador = process.env.NAVEGADOR || NAVEGADORES.find(p => fs.existsSync(p));
if (!navegador) { console.error('Chrome não encontrado. Defina NAVEGADOR=caminho.'); process.exit(2); }

const hoje = new Date(); const iso = d => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().split('T')[0];
const deslocar = n => { const d = new Date(hoje); d.setDate(d.getDate() + n); return iso(d); };
const pacientes = Array.from({ length: 6 }, (_, i) => ({ id: 'p' + i, nome: 'Paciente ' + i, apelido: '', telefone: '17999990000', instagram: i % 2 ? '@x' : '',
  tratamentos_adicionais: [{ nome: 'Botox', dataRetorno: deslocar(i === 0 ? -20 : i === 1 ? 3 : 25), dataAtendimento: deslocar(-120) }], atendimentos: [], lembretes: [] }));
const agenda = [];
for (let i = 0; i < 60; i++) agenda.push({ id: 'a' + i, paciente_id: 'p' + (i % 6), nome: 'Paciente ' + (i % 6), data: deslocar(-2 - i), hora: '10:00', status: 'agendado', procedimento: i % 2 ? 'Botox' : 'Preenchimento' });
for (let i = 0; i < 20; i++) agenda.push({ id: 'f' + i, paciente_id: 'p' + (i % 3), nome: 'Paciente ' + (i % 3), data: deslocar(-3 - i), hora: '09:00', status: i % 4 === 0 ? 'faltou' : 'realizado', procedimento: 'Botox' });
const dados = { pacientes, agenda, config_clinica: [{ nome: 'Clínica Teste', especialidade: 'Harmonização' }],
  plano_itens: [{ id: 'i1', procedimento: 'Botox', valor: 900, data_realizacao: deslocar(-1), paciente_id: 'p0', status: 'pendente' }] };

const STUB = `<script>
localStorage.setItem('clinica_auth', JSON.stringify({ok:true, expires:Date.now()+1e8, access_token: btoa('{"alg":"none"}')+'.'+btoa('{"exp":9999999999}')+'.x', refresh_token:'x'}));
(function(){
  const dados = ${JSON.stringify(dados)};
  function cadeia(t){ const c = new Proxy(function(){}, { get(_, k){
    if (k === 'then') return ok => Promise.resolve({ data: dados[t] || [], error: null, count: 0 }).then(ok);
    if (k === 'single' || k === 'maybeSingle') return () => Promise.resolve({ data: (dados[t]||[])[0] || null, error: null });
    return () => c; } }); return c; }
  const db = { from: cadeia, rpc: () => Promise.resolve({data:null,error:null}),
    storage:{ from: () => ({ list: async()=>({data:[],error:null}), createSignedUrls: async()=>({data:[],error:null}) }) },
    auth:{ getSession: async()=>({data:{session:null}}), getUser: async()=>({data:{user:null}}), onAuthStateChange: ()=>({data:{subscription:{unsubscribe(){}}}}) } };
  window.supabase = { createClient: () => db };
  // config.js busca a configuração da clínica com fetch direto (não pelo cliente): responde com a clínica falsa
  // (sem isso o servidor real recusa o token falso e a página mostra "acesso bloqueado").
  const fetchReal = window.fetch.bind(window);
  window.fetch = (url, o) => /\\/rest\\/v1\\/(\\w+)/.test(String(url))
    ? Promise.resolve(new Response(JSON.stringify(dados[String(url).match(/\\/rest\\/v1\\/(\\w+)/)[1]] || []), { status: 200, headers: { 'Content-Type': 'application/json' } }))
    : fetchReal(url, o);
})();
</script>`;

// PAGINA=paciente.html?id=p0 abre outra tela (modo foto/sonda); sem isso, a tela principal
const PAGINA = process.env.PAGINA || 'index.html';
const PAGINA_ARQ = PAGINA.split('?')[0];
let html = fs.readFileSync(path.join(RAIZ, PAGINA_ARQ), 'utf8');
html = html.replace(/<script src="https:\/\/cdn\.jsdelivr\.net[^>]*><\/script>\s*/g, '');
html = html.replace('<script src="config.js"></script>', STUB + '\n<script src="config.js"></script>');
const roda = `<script>
setTimeout(async () => {
  const saida = {};
  try {
    abrirAgendaAberta();
    const modal = document.getElementById('ag-aberta-lista');
    saida.itensModal = modal.querySelectorAll('input[type=checkbox]').length;
    agAbertaSelecionar('antigas');
    saida.selecionadasAntigas = _agAbertaSel.size;
    saida.alertas = document.getElementById('l-alertas').innerText.replace(/\\s+/g,' ').slice(0,200);
    saida.gruposAlertas = document.querySelectorAll('#l-alertas details.alerta-grupo').length;
    renderPainelFaltas();
    saida.painel = document.getElementById('painel-faltas').innerText.replace(/\\s+/g,' ').slice(0,260);
    // adiar o alerta do Paciente 0 por 7 dias: some da lista e aparece em "Adiados"
    const antes = document.querySelectorAll('#l-alertas .ai').length;
    abrirAdiarAlerta('p0','Botox'); await adiarAlerta(7);
    saida.alertasAntesDepois = antes + ' -> ' + document.querySelectorAll('#l-alertas .ai').length;
    setFiltro('adiado', document.querySelector('.filtro-btn:last-of-type') || document.querySelector('.filtro-btn'));
    saida.adiados = document.getElementById('l-alertas').innerText.replace(/\s+/g,' ').slice(0,120);
    abrirAdiarAlerta('p1','Botox'); document.getElementById('adiar-motivo').value = 'Mudou de cidade'; await dispensarAlerta();
    try{ renderPainelFaltas(); }catch(e){ saida.erroPainel = String(e.stack||e).slice(0,300); } saida.dbg = document.getElementById('painel-faltas').innerText.replace(/s+/g,' ').slice(-260); saida.rs = JSON.stringify(pacs.find(x=>x.id==='p1').retornos_status); saida.motivos = (document.getElementById('painel-faltas').innerText.match(/dispensados por motivo[^]*?Mudou de cidade\s*\d+/)||[''])[0].replace(/\s+/g,' ');
    saida.pagamento = document.getElementById('sec-atend-pendentes')?.innerText.replace(/\\s+/g,' ').slice(0,120);
  } catch (e) { saida.erro = String(e && e.stack || e); saida.corpo = document.body.innerText.replace(/s+/g,' ').slice(0,300); saida.url = location.href; }
  const pre = document.createElement('pre'); pre.id = 'saida-teste'; pre.textContent = JSON.stringify(saida); document.body.appendChild(pre);
}, 2500);
</script></body>`;
// Modo foto: FOTO=arquivo.png [LARGURA=375] [ALTURA=1500] [JS="código a rodar antes da foto"] node tests/tela-principal.manual.js
const FOTO = process.env.FOTO;
const rodaFoto = `<script>setTimeout(()=>{try{${process.env.JS || ''}}catch(e){document.title='ERRO '+e}},2500)</script></body>`;
html = html.replace(/<\/body>\s*<\/html>\s*$/, (FOTO || process.env.SONDA ? rodaFoto : roda) + '\n</html>');

const srv = http.createServer((q, r) => {
  const nome = decodeURIComponent(q.url.split('?')[0]);
  // /celular.html: a página dentro de uma moldura com a largura pedida (o Chrome sem interface não passa de ~485 px de janela mínima)
  if (nome === '/celular.html') { r.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); return r.end(`<body style="margin:0;background:#888"><iframe id="f" src="/${PAGINA}" style="width:${process.env.LARGURA || 375}px;height:${process.env.ALTURA || 1500}px;border:0;background:white"></iframe><script>setInterval(()=>{try{document.title=document.getElementById('f').contentDocument.title}catch(e){}},300)</script></body>`); }
  if (nome === '/' + PAGINA_ARQ) { r.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); return r.end(html); }
  const f = path.join(RAIZ, nome);
  if (!f.startsWith(RAIZ) || !fs.existsSync(f) || !fs.statSync(f).isFile()) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { 'Content-Type': f.endsWith('.js') ? 'text/javascript' : f.endsWith('.json') ? 'application/json' : 'application/octet-stream' }); r.end(fs.readFileSync(f));
}).listen(8779, async () => {
  if (process.env.SONDA) { // SONDA=1 JS="código que devolve algo": imprime o resultado em vez de tirar foto
    const r = await new Promise(res => execFile(navegador, ['--headless=new', '--disable-gpu', `--window-size=${process.env.LARGURA || 375},${process.env.ALTURA || 1500}`, '--virtual-time-budget=9000',
      '--user-data-dir=' + fs.mkdtempSync(path.join(os.tmpdir(), 'sonda-')), '--dump-dom', 'http://localhost:8779/celular.html'], { encoding: 'utf8', timeout: 90000, maxBuffer: 50e6 }, (e, out) => res(out || '')));
    srv.close(); console.log((r.match(/<title>([\s\S]*?)<\/title>/) || [])[1]); return;
  }
  if (FOTO) {
    await new Promise(res => execFile(navegador, ['--headless=new', '--disable-gpu', '--hide-scrollbars', `--window-size=${process.env.LARGURA || 375},${process.env.ALTURA || 1500}`, '--force-device-scale-factor=1', '--virtual-time-budget=9000',
      '--user-data-dir=' + fs.mkdtempSync(path.join(os.tmpdir(), 'foto-')), '--screenshot=' + FOTO, 'http://localhost:8779/celular.html'], { timeout: 90000 }, () => res()));
    srv.close(); console.log('foto salva em', FOTO); return;
  }
  const p = await new Promise(res => execFile(navegador, ['--headless=new', '--disable-gpu', '--enable-logging=stderr', '--v=0', '--virtual-time-budget=9000',
    '--user-data-dir=' + fs.mkdtempSync(path.join(os.tmpdir(), 'tela-')), '--dump-dom', 'http://localhost:8779/index.html'], { encoding: 'utf8', timeout: 90000, maxBuffer: 50e6 }, (err, stdout, stderr) => res({ stdout, stderr, status: err ? err.code : 0 })));
  srv.close(); if (process.env.DEBUG_TELA) console.log('status', p.status, p.signal, 'saida', (p.stdout||'').length, (p.stdout||'').slice(0,300), (p.stderr||'').slice(-600));
  const m = p.stdout.match(/<pre id="saida-teste">([\s\S]*?)<\/pre>/);
  const erros = (p.stderr || '').split('\n').filter(l => /CONSOLE/.test(l) && /Uncaught|Error|Refused/i.test(l)).map(l => l.replace(/^.*CONSOLE[^"]*"/, '').slice(0, 200));
  if (!m) {
    const consoleLinhas = (p.stderr || '').split('\n').filter(l => /CONSOLE/.test(l)).slice(0, 6).join('\n').slice(0, 900);
    console.error('A página não chegou ao fim. Erros:', erros, '\nTítulo:', (p.stdout.match(/<title>([^<]*)/) || [])[1], '\nConsole:', consoleLinhas);
    process.exit(1);
  }
  const s = JSON.parse(m[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>'));
  console.log(s);
  if (erros.length) console.log('Erros no console:', erros);
  const ok = !s.erro && s.itensModal > 10 && s.selecionadasAntigas > 0 && s.gruposAlertas >= 2 && /Paciente 0/.test(s.adiados) && /Mudou de cidade1/.test(s.dbg) && /taxa de falta/.test(s.painel) && !erros.length;
  console.log(ok ? '✔ tela principal OK' : '✘ algo falhou'); process.exit(ok ? 0 : 1);
});
