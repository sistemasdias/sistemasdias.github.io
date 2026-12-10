// Atualiza o "?v=" dos scripts locais em js/ dentro de cada página, conforme o conteúdo do arquivo.
// Por quê: o navegador guarda o JS em cache; quando o conteúdo muda, a versão no HTML muda e ele baixa de novo,
// e uma página HTML antiga em cache continua apontando para o JS antigo (os dois ficam sempre combinando).
// Uso: node tests/atualizar-versao-js.js   (o teste tests/js-externo.test.js falha se isso não foi feito)
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const RAIZ = path.join(__dirname, '..');

function versaoDe(arquivo) {
  const texto = fs.readFileSync(path.join(RAIZ, arquivo), 'utf8').replace(/\r\n/g, '\n');
  return crypto.createHash('sha1').update(texto).digest('hex').slice(0, 8);
}

if (require.main === module) {
  let mudou = 0;
  for (const pagina of fs.readdirSync(RAIZ).filter((f) => f.endsWith('.html'))) {
    const antes = fs.readFileSync(path.join(RAIZ, pagina), 'utf8');
    const depois = antes.replace(/(<script[^>]*\bsrc=")(js\/[^"?]+)(?:\?v=[0-9a-f]+)?(")/g, (_, a, arq, c) => `${a}${arq}?v=${versaoDe(arq)}${c}`);
    if (depois !== antes) { fs.writeFileSync(path.join(RAIZ, pagina), depois); mudou++; console.log('atualizado:', pagina); }
  }
  if (!mudou) console.log('nada a atualizar');
}
module.exports = { versaoDe };
