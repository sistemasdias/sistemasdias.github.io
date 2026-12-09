// Backup criptografado: o que vai para o GitHub nunca pode estar legível, e tem de dar para restaurar.
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { criptografarTexto, descriptografarTexto, criptografarPasta, descriptografarPasta, gerarChaves } = require('../backup-cripto.js');
const { ler } = require('./helpers');

const par = () => crypto.generateKeyPairSync('rsa', { modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
const A = par();
const B = par();
const SEGREDO = JSON.stringify([{ nome: 'Maria Teste', cpf: '111.222.333-44', anamnese: 'diabetes' }]);

test('cripto: ida e volta devolve exatamente o original; o texto cifrado não contém nada legível', () => {
  const env = criptografarTexto(Buffer.from(SEGREDO), A.publicKey);
  assert.ok(!env.includes('Maria') && !env.includes('111.222') && !env.includes('diabetes'));
  assert.strictEqual(descriptografarTexto(env, A.privateKey).toString(), SEGREDO);
});

test('cripto: cada arquivo usa chave e IV novos (dois envelopes do mesmo texto diferem)', () => {
  const x = JSON.parse(criptografarTexto(Buffer.from(SEGREDO), A.publicKey));
  const y = JSON.parse(criptografarTexto(Buffer.from(SEGREDO), A.publicKey));
  assert.notStrictEqual(x.iv, y.iv);
  assert.notStrictEqual(x.dados, y.dados);
});

test('cripto: chave privada errada ou arquivo adulterado NÃO abrem (nunca devolvem lixo)', () => {
  const env = criptografarTexto(Buffer.from(SEGREDO), A.publicKey);
  assert.throws(() => descriptografarTexto(env, B.privateKey));
  const adulterado = JSON.parse(env);
  const bytes = Buffer.from(adulterado.dados, 'base64'); bytes[0] ^= 1; adulterado.dados = bytes.toString('base64');
  assert.throws(() => descriptografarTexto(JSON.stringify(adulterado), A.privateKey));
});

test('cripto: pasta inteira — texto puro some, .enc existe, restauração volta idêntica (inclusive subpastas)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bkp-'));
  fs.mkdirSync(path.join(dir, '2026-12-09', 'clinica-x'), { recursive: true });
  const arqs = ['2026-12-09/_resumo.json', '2026-12-09/clinica-x/pacientes.json'];
  arqs.forEach(a => fs.writeFileSync(path.join(dir, a), SEGREDO));
  assert.strictEqual(criptografarPasta(dir, A.publicKey), 2);
  arqs.forEach(a => {
    assert.ok(!fs.existsSync(path.join(dir, a)), 'texto puro sobrou: ' + a);
    assert.ok(fs.existsSync(path.join(dir, a + '.enc')));
    assert.ok(!fs.readFileSync(path.join(dir, a + '.enc'), 'utf8').includes('Maria'));
  });
  assert.strictEqual(descriptografarPasta(dir, A.privateKey), 2);
  arqs.forEach(a => assert.strictEqual(fs.readFileSync(path.join(dir, a), 'utf8'), SEGREDO));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('cripto: pasta sem nenhum .json é erro (backup vazio não passa despercebido)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bkp-'));
  assert.throws(() => criptografarPasta(dir, A.publicKey), /nenhum \.json/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('cripto: gerarChaves nunca sobrescreve uma chave privada existente', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chv-'));
  fs.writeFileSync(path.join(dir, 'backup-chave-privada.pem'), 'a minha');
  assert.throws(() => gerarChaves(dir), /não sobrescrevo/);
  assert.strictEqual(fs.readFileSync(path.join(dir, 'backup-chave-privada.pem'), 'utf8'), 'a minha');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('workflow: criptografa ANTES de copiar para o repositório de backups e nunca envia texto puro', () => {
  const y = ler('.github/workflows/backup-diario.yml');
  const iCripto = y.indexOf('backup-cripto.js criptografar');
  const iCopia = y.indexOf('cp -r backups');
  assert.ok(iCripto > 0, 'passo de criptografia ausente');
  assert.ok(iCripto < iCopia, 'a criptografia tem de vir antes da cópia');
  assert.ok(y.indexOf('node backup.js') < iCripto);
  assert.match(y, /permissions:\s*\n\s*contents:\s*read/);
  assert.ok(!/x-access-token:\$\{\{/.test(y), 'token não deve ser interpolado direto no comando');
});

test('repositório: não existe chave privada versionada e há chave pública', () => {
  const dir = path.join(__dirname, '..');
  assert.ok(fs.existsSync(path.join(dir, 'backup-chave-publica.pem')), 'falta backup-chave-publica.pem');
  assert.match(fs.readFileSync(path.join(dir, 'backup-chave-publica.pem'), 'utf8'), /BEGIN PUBLIC KEY/);
  fs.readdirSync(dir).filter(f => f.endsWith('.pem')).forEach(f =>
    assert.ok(!/PRIVATE KEY/.test(fs.readFileSync(path.join(dir, f), 'utf8')), 'chave privada na pasta do repositório: ' + f));
});
