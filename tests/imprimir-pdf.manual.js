// Teste MANUAL de impressão (não roda no `npm test`, porque precisa do Edge/Chrome instalado):
//   node tests/imprimir-pdf.manual.js
//
// Abre documentos.html no Edge sem interface, com um banco falso (nenhuma chamada ao Supabase, nenhum dado
// real), "imprime" para PDF com o motor de impressão de verdade e confere a regra do modo lote:
//   folhas(A + B + C juntos) == folhas(A sozinho) + folhas(B sozinho) + folhas(C sozinho)
// ou seja, o lote nunca junta dois documentos na mesma folha nem deixa folha em branco sobrando.
// Se esta conta falhar, abra o PDF gerado (caminho impresso no erro) e olhe onde a folha quebrou.
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const RAIZ = path.join(__dirname, '..');
// Chrome primeiro: neste computador o Edge não gera o PDF em modo sem interface (sai sem erro e sem arquivo)
const NAVEGADORES = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/microsoft-edge',
];
const navegador = process.env.NAVEGADOR || NAVEGADORES.find(p => fs.existsSync(p));
if (!navegador) { console.error('Edge/Chrome não encontrado. Defina NAVEGADOR=caminho.'); process.exit(2); }

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'impr-pdf-'));
fs.copyFileSync(path.join(RAIZ, 'config.js'), path.join(tmp, 'config.js'));

// Banco falso: qualquer cadeia .from().select().eq()... termina em {data, error:null}
const PACIENTE = { id: 'p1', nome: 'Paciente de Teste', apelido: 'Teste', telefone: '17999990000', cpf: '111.222.333-44', rg: '12.345.678-9',
  data_nascimento: '1980-11-24', endereco: 'Rua Exemplo, 100', sexo: 'Feminino' };
const STUB = `
<script>
// token falso mas com "exp" distante: config.js decodifica o JWT e, se estivesse perto de vencer, tentaria renovar na rede e voltaria ao login
localStorage.setItem('clinica_auth', JSON.stringify({ok:true, expires:Date.now()+1e8,
  access_token: btoa('{"alg":"none"}')+'.'+btoa('{"exp":9999999999}')+'.x', refresh_token:'x'}));
(function(){
  const dados = { pacientes:[${JSON.stringify(PACIENTE)}], config_clinica:[{nome:'Clínica Teste', especialidade:'Harmonização', cidade:'Tanabi', uf:'SP'}] };
  function cadeia(tabela){
    const c = new Proxy(function(){}, {
      get(_, k){
        if (k === 'then') return (ok) => Promise.resolve({ data: dados[tabela] || [], error: null, count: 0 }).then(ok);
        if (k === 'single' || k === 'maybeSingle') return () => Promise.resolve({ data: (dados[tabela]||[])[0] || null, error: null });
        return () => c;
      }
    });
    return c;
  }
  const db = { from: cadeia, rpc: () => Promise.resolve({data:null,error:null}),
    storage:{ from: () => ({ list: async()=>({data:[],error:null}), createSignedUrls: async()=>({data:[],error:null}) }) },
    auth:{ getSession: async()=>({data:{session:null}}), getUser: async()=>({data:{user:null}}), onAuthStateChange: ()=>({data:{subscription:{unsubscribe(){}}}}) } };
  window.supabase = { createClient: () => db };
})();
</script>`;

function montarPagina(docs) {
  let html = fs.readFileSync(path.join(RAIZ, 'documentos.html'), 'utf8');
  html = html.replace(/<script src="https:\/\/cdn\.jsdelivr\.net[^>]*><\/script>\s*/g, '');
  html = html.replace('<script src="config.js"></script>', STUB + '\n<script src="config.js"></script>');
  const roda = `
<script>
(async () => {
  await new Promise(r => setTimeout(r, 300));
  await carregar().catch(e => console.error('carregar', e));
  selPac(pacs[0]);
  const docs = ${JSON.stringify(docs)};
  document.querySelectorAll('#sec-docs .doc-sel input').forEach(i => { i.checked = docs.includes(i.value); });
  atualizarSelecaoDocs();
  await imprimirSelecionados();
  document.title = 'PRONTO';
})();
</script></body>`;
  return html.replace(/<\/body>\s*<\/html>\s*$/, roda + '\n</html>');
}

function folhas(docs, rotulo) {
  const arq = path.join(tmp, rotulo + '.html');
  const pdf = path.join(tmp, rotulo + '.pdf');
  fs.writeFileSync(arq, montarPagina(docs));
  const r = spawnSync(navegador, ['--headless=new', '--disable-gpu', '--no-pdf-header-footer', '--virtual-time-budget=15000',
    '--user-data-dir=' + path.join(tmp, 'perfil-' + rotulo), '--print-to-pdf=' + pdf, 'file:///' + arq.replace(/\\/g, '/')],
    { encoding: 'utf8', timeout: 90000 });
  if (!fs.existsSync(pdf)) throw new Error('PDF não foi gerado para ' + docs.join('+') + '\n' + (r.stderr || '').slice(-500));
  const bin = fs.readFileSync(pdf).toString('latin1');
  const n = (bin.match(/\/Type\s*\/Page(?![s\w])/g) || []).length;
  return { n, pdf };
}

// Combinações que a Dra. usa + as que mais dão trabalho de encaixe
// COMBOS="atestado,termo-botox;anamnese,atestado" testa só essas combinações (separe documentos por vírgula e combinações por ;)
const COMBOS = process.env.COMBOS ? process.env.COMBOS.split(';').map(c => c.split(',')) : [
  ['autorizacao-imagem', 'termo-botox'],
  ['termo-botox', 'termo-preenchimento', 'autorizacao-imagem'],
  ['anamnese', 'autorizacao-imagem', 'termo-preenchimento'],
  ['receituario-simples', 'atestado', 'termo-bioestimulador'],
];

let falhou = false;
const sozinho = {};
for (const combo of COMBOS) {
  for (const d of combo) if (!(d in sozinho)) sozinho[d] = folhas([d], 'solo-' + d).n;
  const soma = combo.reduce((s, d) => s + sozinho[d], 0);
  const lote = folhas(combo, 'lote-' + combo.join('+'));
  const ok = lote.n === soma;
  if (!ok) falhou = true;
  console.log(`${ok ? '✔' : '✘'} ${combo.join(' + ')}: lote = ${lote.n} folha(s), soma dos individuais = ${soma} ${combo.map(d => `[${d}=${sozinho[d]}]`).join('')}${ok ? '' : '\n    PDF: ' + lote.pdf}`);
}
if (falhou) process.exit(1);
fs.rmSync(tmp, { recursive: true, force: true });
