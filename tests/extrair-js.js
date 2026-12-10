// Ferramenta de uso único por página: move o MAIOR <script> inline de uma página para js/<nome>.js
// e deixa <script src="js/<nome>.js?v=hash"></script> no mesmo lugar (mesma ordem, script clássico).
// Uso: node tests/extrair-js.js pagina.html nome-do-arquivo
const fs = require('fs');
const path = require('path');
const { versaoDe } = require('./atualizar-versao-js');
const RAIZ = path.join(__dirname, '..');
const [pagina, nome] = process.argv.slice(2);
let s = fs.readFileSync(path.join(RAIZ, pagina), 'utf8');
const crlf = s.includes('\r\n');
s = s.replace(/\r\n/g, '\n');
const re = /<script(?![^>]*\bsrc=)([^>]*)>([\s\S]*?)<\/script>/g;
let melhor = null, m;
while ((m = re.exec(s))) if (!melhor || m[2].length > melhor.corpo.length) melhor = { ini: m.index, fim: m.index + m[0].length, attrs: m[1], corpo: m[2] };
if (!melhor) throw new Error('sem script inline');
if (melhor.attrs.trim()) throw new Error('script com atributos: ' + melhor.attrs);
if (/<\/script/i.test(melhor.corpo) || /currentScript/.test(melhor.corpo)) throw new Error('script não pode sair do HTML');
const corpo = melhor.corpo.replace(/^\n/, '').replace(/\n$/, '');
const cab = `// Script principal de ${pagina}. Estava inline no HTML; movido para arquivo para o navegador guardar em cache.\n// Roda no mesmo ponto e na mesma ordem de antes (script clássico, sem defer). Depois de editar, rode: node tests/atualizar-versao-js.js\n`;
fs.writeFileSync(path.join(RAIZ, 'js', nome + '.js'), cab + corpo + '\n');
const novo = s.slice(0, melhor.ini) + `<script src="js/${nome}.js?v=${versaoDe('js/' + nome + '.js')}"></script>` + s.slice(melhor.fim);
fs.writeFileSync(path.join(RAIZ, pagina), crlf ? novo.replace(/\n/g, '\r\n') : novo);
console.log(pagina, '->', 'js/' + nome + '.js', corpo.length, 'bytes');
