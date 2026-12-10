// Verifica links internos, âncoras e CSP do protótipo. Uso: node site-anna-carolina/verificar.js
const fs = require('fs'), path = require('path');
const dir = __dirname, html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
const erros = [];
if (!/Content-Security-Policy/.test(html)) erros.push('sem CSP');
if (/<script(?![^>]*\bsrc=)(?![^>]*application\/ld\+json)[^>]*>/i.test(html)) erros.push('script inline (bloqueado pela CSP)');
if (/\son\w+\s*=/i.test(html)) erros.push('handler on* inline');
if (/<style[\s>]/i.test(html) || /\sstyle=/i.test(html)) erros.push('estilo inline (bloqueado pela CSP)');
const ids = new Set([...html.matchAll(/\sid="([^"]+)"/g)].map(m => m[1]));
for (const m of html.matchAll(/(?:href|src)="([^"]+)"/g)) {
  const u = m[1];
  if (u.startsWith('#')) { if (u.length > 1 && !ids.has(u.slice(1))) erros.push('âncora sem destino: ' + u); }
  else if (/^tel:/.test(u)) { if (!/^tel:\+\d{12,13}$/.test(u)) erros.push('tel inválido: ' + u); }
  else if (/^https?:/.test(u)) {
    const h = new URL(u).hostname;
    if (!['fonts.googleapis.com', 'fonts.gstatic.com', 'anna-carolina.sistemasdias.com.br', 'www.instagram.com', 'www.google.com'].includes(h)) erros.push('host inesperado: ' + h);
  } else if (!fs.existsSync(path.join(dir, u))) erros.push('arquivo ausente: ' + u);
}
const js = fs.readFileSync(path.join(dir, 'js/site.js'), 'utf8');
for (const m of js.matchAll(/getElementById\("([^"]+)"\)/g)) if (!ids.has(m[1])) erros.push('JS usa id inexistente: ' + m[1]);
console.log(erros.length ? 'FALHOU:\n- ' + erros.join('\n- ') : 'OK: links, âncoras e CSP verificados');
process.exit(erros.length ? 1 : 0);
