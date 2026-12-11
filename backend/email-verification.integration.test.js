// Verificação de e-mail no cadastro público (Consumo de Energia): Postgres real descartável + provedor (Brevo) simulado.
// Sem rede, sem chave real. Migrations 001-004 aplicadas antes (fixture + 004).
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { randomBytes, scryptSync } from 'node:crypto';
const hashPassword = (password) => { const salt = randomBytes(16).toString('hex'); return `${salt}:${scryptSync(password, Buffer.from(salt, 'hex'), 64).toString('hex')}`; };

const dbUrl = new URL(process.env.DATABASE_URL);
if (!['localhost', '127.0.0.1', '[::1]'].includes(dbUrl.hostname) || dbUrl.pathname !== '/consumo_test') {
  throw new Error('Use apenas o PostgreSQL local e descartável consumo_test.');
}

const received = []; // { key, body }
const provider = await new Promise(resolve => {
  const s = http.createServer((req, res) => {
    let data = '';
    req.on('data', c => { data += c; });
    req.on('end', () => { received.push({ key: req.headers['api-key'], body: JSON.parse(data) }); res.statusCode = 201; res.end('{}'); });
  }).listen(0, '127.0.0.1', () => resolve(s));
});
process.env.JWT_SECRET = process.env.JWT_SECRET || 'integration-test-secret';
process.env.DATABASE_SSL_MODE = process.env.DATABASE_SSL_MODE || 'disable';
process.env.FRONTEND_URL = 'https://app.exemplo.test';
process.env.RATE_LIMIT_PER_MINUTE = '1000';
process.env.BREVO_API_KEY = 'chave-falsa-so-de-teste';
process.env.MAIL_FROM = 'remetente@verificado.example';
process.env.BREVO_API_URL = `http://127.0.0.1:${provider.address().port}/v3/smtp/email`;

const { default: app } = await import('./server.js');
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, ssl: false });
let server, base;
const emails = [];

test.before(async () => {
  server = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(async () => {
  server.close(); provider.close();
  await pool.query('DELETE FROM users WHERE email = ANY($1::text[])', [emails]);
  await pool.query("DELETE FROM auth_rate_limit WHERE key IN ('127.0.0.1','::1','::ffff:127.0.0.1','localhost')");
  await pool.end();
});

async function post(path, body) {
  const res = await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  let json = null; try { json = await res.json(); } catch {}
  return { status: res.status, json, cookie: res.headers.get('set-cookie') };
}
const novoEmail = () => { const e = `verif-${randomUUID()}@example.com`; emails.push(e); return e; };
const PW = 'senha-super-longa-123';
const confirm = (token, name = 'Pessoa com acesso') => post('/api/auth/verify-email', { token, name, password: PW });
const tokenDoUltimoEmail = () => {
  const m = received.at(-1).body.textContent.match(/#verificar=([A-Za-z0-9_-]{40,})/);
  assert.ok(m, 'o e-mail traz o link com o token');
  return m[1];
};

test('cadastro não cria sessão, envia link com origem da configuração e guarda só o hash', async () => {
  const email = novoEmail();
  const antes = received.length;
  const r = await post('/api/auth/register', { name: 'Pessoa Nova', email });
  assert.equal(r.status, 202);
  assert.equal(r.cookie, null);
  assert.equal(received.length, antes + 1);
  assert.equal(received.at(-1).key, 'chave-falsa-so-de-teste');
  assert.equal(received.at(-1).body.to[0].email, email);
  assert.match(received.at(-1).body.textContent, /^[\s\S]*https:\/\/app\.exemplo\.test\/#verificar=/m);
  const token = tokenDoUltimoEmail();
  const { rows } = await pool.query('SELECT count(*)::int n FROM email_verifications WHERE token_hash=$1', [token]);
  assert.equal(rows[0].n, 0, 'o token em claro não está no banco');
  const { rows: ttl } = await pool.query("SELECT round(extract(epoch FROM (expires_at-created_at))/3600)::int h FROM email_verifications ORDER BY id DESC LIMIT 1");
  assert.equal(ttl[0].h, 24, 'expira em 24 horas');
});

test('login só depois de confirmar; link de uso único; reuso falha', async () => {
  const email = novoEmail();
  await post('/api/auth/register', { name: 'Pessoa Dois', email });
  const token = tokenDoUltimoEmail();
  assert.equal((await post('/api/auth/login', { email, password: 'senha-errada-qualquer-1' })).status, 401, 'senha errada não revela estado da conta');
  const bloqueado = await post('/api/auth/login', { email, password: PW });
  assert.equal(bloqueado.status, 401);
  assert.equal(bloqueado.cookie, null);
  const incomplete = await post('/api/auth/verify-email', { token, name: 'Pessoa Dois', password: 'curta' });
  assert.equal(incomplete.status, 400);
  const ok = await confirm(token, 'Pessoa Dois');
  assert.equal(ok.status, 200);
  assert.equal(ok.cookie, null);
  const login = await post('/api/auth/login', { email, password: PW });
  assert.equal(login.status, 200);
  assert.equal(login.json.user.name, 'Pessoa Dois');
  assert.ok(BigInt(login.json.user.id) > 2147483647n, 'o fluxo aceita um ID real acima do limite de INTEGER');
  assert.ok(login.cookie);
  const { rows: [state] } = await pool.query(
    'SELECT u.email_verified,u.auth_version,t.used_at FROM users u JOIN email_verifications t ON u.id=t.user_id WHERE u.email=$1', [email]
  );
  assert.equal(state.email_verified, true);
  assert.equal(state.auth_version, 2);
  assert.ok(state.used_at);
  const reuso = await confirm(token);
  assert.equal(reuso.status, 400);
});

test('link expirado e link inventado são recusados', async () => {
  const email = novoEmail();
  await post('/api/auth/register', { name: 'Pessoa Tres', email });
  const token = tokenDoUltimoEmail();
  await pool.query("UPDATE email_verifications SET created_at=now()-interval '25 hours', expires_at=now()-interval '1 hour' WHERE user_id=(SELECT id FROM users WHERE email=$1)", [email]);
  assert.equal((await confirm(token)).status, 400);
  assert.equal((await confirm('x'.repeat(43))).status, 400);
  assert.equal((await post('/api/auth/login', { email, password: PW })).status, 401, 'segue sem confirmar');
});

test('e-mail já cadastrado recebe a mesma resposta (sem sessão) e um aviso, nunca um link', async () => {
  const email = novoEmail();
  await post('/api/auth/register', { name: 'Pessoa Quatro', email });
  await confirm(tokenDoUltimoEmail());
  const nova = await post('/api/auth/register', { name: 'Outra', email: novoEmail(), password: PW });
  const antes = received.length;
  const repetida = await post('/api/auth/register', { name: 'Outra', email: email.toUpperCase(), password: PW });
  assert.equal(repetida.status, nova.status);
  assert.deepEqual(repetida.json, nova.json);
  assert.equal(repetida.cookie, null);
  assert.equal(received.length, antes + 1);
  assert.doesNotMatch(received.at(-1).body.textContent, /verificar=/);
  // a senha da conta confirmada não foi trocada pelo cadastro repetido
  assert.equal((await post('/api/auth/login', { email, password: PW })).status, 200);
});

test('reenvio: neutro para e-mail desconhecido, invalida o link anterior e respeita o intervalo', async () => {
  const antes0 = received.length;
  const desconhecido = await post('/api/auth/resend-verification', { email: `nao-existe-${randomUUID()}@example.com` });
  assert.equal(desconhecido.status, 202);
  assert.equal(received.length, antes0, 'nada enviado para conta inexistente');
  const email = novoEmail();
  await post('/api/auth/register', { name: 'Pessoa Cinco', email });
  const primeiro = tokenDoUltimoEmail();
  const n = received.length;
  assert.equal((await post('/api/auth/resend-verification', { email })).status, 202);
  assert.equal(received.length, n, 'dentro do intervalo de 60 s não reenvia');
  await pool.query("UPDATE email_verifications SET created_at=now()-interval '2 minutes' WHERE user_id=(SELECT id FROM users WHERE email=$1)", [email]);
  const results = await Promise.all([
    post('/api/auth/resend-verification', { email }),
    post('/api/auth/resend-verification', { email })
  ]);
  assert.deepEqual(results.map(r => r.status), [202, 202]);
  assert.equal(received.length, n + 1, 'dois cliques simultâneos enviam um único link');
  const segundo = tokenDoUltimoEmail();
  assert.notEqual(primeiro, segundo);
  assert.equal((await confirm(primeiro)).status, 400, 'o link antigo morreu');
  assert.equal((await confirm(segundo)).status, 200);
});

test('duas tentativas simultâneas de cadastro recebem a resposta neutra e enviam apenas um link', async () => {
  const email = novoEmail();
  const before = received.length;
  const results = await Promise.all([post('/api/auth/register', { email }), post('/api/auth/register', { email })]);
  assert.deepEqual(results[0], results[1]);
  assert.equal(results[0].status, 202);
  assert.equal(received.length, before + 1);
  assert.equal((await confirm(tokenDoUltimoEmail())).status, 200);
});

test('envio simultâneo do formulário aceita uma só confirmação', async () => {
  const email = novoEmail();
  await post('/api/auth/register', { email });
  const token = tokenDoUltimoEmail();
  const results = await Promise.all([confirm(token), confirm(token)]);
  assert.deepEqual(results.map(r => r.status).sort(), [200, 400]);
  const { rows: [u] } = await pool.query('SELECT email_verified,auth_version FROM users WHERE email=$1', [email]);
  assert.equal(u.email_verified, true);
  assert.equal(u.auth_version, 2);
});

test('com provedor desativado, cadastro clássico cria sessão sem e-mail', async () => {
  const before = received.length;
  const fakeKey = process.env.BREVO_API_KEY;
  const enabled = await fetch(base + '/api/auth/registration-options');
  assert.deepEqual(await enabled.json(), { verifyEmail: true });
  assert.equal(enabled.headers.get('cache-control'), 'no-store');
  delete process.env.BREVO_API_KEY;
  try {
    const disabled = await fetch(base + '/api/auth/registration-options');
    assert.deepEqual(await disabled.json(), { verifyEmail: false });
    const email = novoEmail();
    const created = await post('/api/auth/register', { name: 'Cadastro clássico', email, password: PW });
    assert.equal(created.status, 201);
    assert.ok(created.cookie);
    assert.equal((await post('/api/auth/login', { email, password: PW })).status, 200);
    assert.equal(received.length, before);
  } finally { process.env.BREVO_API_KEY = fakeKey; }
});

test('conta legítima que já existia continua entrando (verificada por padrão)', async () => {
  const email = novoEmail();
  const hash = hashPassword(PW);
  await pool.query("INSERT INTO users (name,email,password_hash,role,active) VALUES ('Antiga',$1,$2,'USER',true)", [email, hash]);
  const r = await post('/api/auth/login', { email, password: PW });
  assert.equal(r.status, 200);
});
