// Criptografia do backup diário (LGPD: dados de saúde não podem ir para o GitHub em texto puro).
// Só usa o módulo `crypto` do Node — nada para instalar.
//
// Esquema: cada arquivo .json vira um .json.enc com uma chave AES-256 aleatória (GCM: cifra + detecta adulteração),
// e essa chave AES é "trancada" com a CHAVE PÚBLICA RSA-4096 da clínica (OAEP/SHA-256).
// A chave pública fica no repositório (backup-chave-publica.pem) e só consegue TRANCAR. Quem destranca é a
// CHAVE PRIVADA, que NUNCA vai para o GitHub: fica com o dono (gerenciador de senhas + cópia offline).
// Perdeu a chave privada = os backups criptografados não abrem mais. Guarde em dois lugares.
//
// Uso:
//   node backup-cripto.js gerar-chaves <pasta-fora-do-repo>          cria o par de chaves (uma vez só)
//   node backup-cripto.js criptografar <pasta> <chave-publica.pem>   .json -> .json.enc e apaga o texto puro
//   node backup-cripto.js descriptografar <pasta> <chave-privada.pem>  .json.enc -> .json (restauração)
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

function criptografarTexto(buffer, chavePublicaPem) {
  const aes = crypto.randomBytes(32);
  const iv = crypto.randomBytes(12);
  const cifra = crypto.createCipheriv('aes-256-gcm', aes, iv);
  const dados = Buffer.concat([cifra.update(buffer), cifra.final()]);
  const chave = crypto.publicEncrypt(
    { key: chavePublicaPem, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, aes);
  return JSON.stringify({
    v: 1, alg: 'RSA-OAEP-256+AES-256-GCM',
    chave: chave.toString('base64'), iv: iv.toString('base64'),
    tag: cifra.getAuthTag().toString('base64'), dados: dados.toString('base64'),
  });
}

function descriptografarTexto(envelopeJson, chavePrivadaPem) {
  const e = JSON.parse(envelopeJson);
  if (e.v !== 1) throw new Error('versão de backup criptografado desconhecida: ' + e.v);
  const aes = crypto.privateDecrypt(
    { key: chavePrivadaPem, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
    Buffer.from(e.chave, 'base64'));
  const decifra = crypto.createDecipheriv('aes-256-gcm', aes, Buffer.from(e.iv, 'base64'));
  decifra.setAuthTag(Buffer.from(e.tag, 'base64'));
  return Buffer.concat([decifra.update(Buffer.from(e.dados, 'base64')), decifra.final()]);
}

function arquivosDe(pasta, termina) {
  const saida = [];
  for (const nome of fs.readdirSync(pasta)) {
    const p = path.join(pasta, nome);
    if (fs.statSync(p).isDirectory()) saida.push(...arquivosDe(p, termina));
    else if (nome.endsWith(termina)) saida.push(p);
  }
  return saida;
}

// Criptografa todo .json da pasta. Só apaga o texto puro DEPOIS de conferir que o .enc foi gravado.
function criptografarPasta(pasta, chavePublicaPem) {
  const arquivos = arquivosDe(pasta, '.json');
  if (!arquivos.length) throw new Error('nenhum .json para criptografar em ' + pasta);
  for (const arq of arquivos) {
    fs.writeFileSync(arq + '.enc', criptografarTexto(fs.readFileSync(arq), chavePublicaPem));
    if (!fs.existsSync(arq + '.enc') || fs.statSync(arq + '.enc').size === 0) throw new Error('falha ao gravar ' + arq + '.enc');
    fs.unlinkSync(arq);
  }
  return arquivos.length;
}

function descriptografarPasta(pasta, chavePrivadaPem) {
  const arquivos = arquivosDe(pasta, '.json.enc');
  for (const arq of arquivos) {
    fs.writeFileSync(arq.slice(0, -4), descriptografarTexto(fs.readFileSync(arq, 'utf8'), chavePrivadaPem));
  }
  return arquivos.length;
}

function gerarChaves(destino) {
  fs.mkdirSync(destino, { recursive: true });
  const priv = path.join(destino, 'backup-chave-privada.pem');
  const pub = path.join(destino, 'backup-chave-publica.pem');
  if (fs.existsSync(priv)) throw new Error('já existe ' + priv + ' — não sobrescrevo uma chave privada');
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 4096,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  fs.writeFileSync(priv, privateKey, { mode: 0o600 });
  fs.writeFileSync(pub, publicKey);
  return { priv, pub };
}

module.exports = { criptografarTexto, descriptografarTexto, criptografarPasta, descriptografarPasta, gerarChaves };

if (require.main === module) {
  const [cmd, a, b] = process.argv.slice(2);
  try {
    if (cmd === 'gerar-chaves' && a) {
      const { priv, pub } = gerarChaves(a);
      console.log('Chave PRIVADA (guarde em lugar seguro, NUNCA no GitHub):', priv);
      console.log('Chave PÚBLICA (vai para o repositório como backup-chave-publica.pem):', pub);
    } else if (cmd === 'criptografar' && a && b) {
      console.log(criptografarPasta(a, fs.readFileSync(b, 'utf8')) + ' arquivo(s) criptografado(s) em ' + a);
    } else if (cmd === 'descriptografar' && a && b) {
      console.log(descriptografarPasta(a, fs.readFileSync(b, 'utf8')) + ' arquivo(s) restaurado(s) em ' + a);
    } else {
      console.error('Uso: node backup-cripto.js gerar-chaves <pasta> | criptografar <pasta> <publica.pem> | descriptografar <pasta> <privada.pem>');
      process.exit(2);
    }
  } catch (e) { console.error('ERRO:', e.message); process.exit(1); }
}
