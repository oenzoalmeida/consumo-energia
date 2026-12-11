import { createRateLimitCleanup } from './maintenance.js';
import { databaseOptions, positiveInteger, proxyHops, createAuthRateLimit, securityHeaders } from './security.js';
import { validateUserData } from './validate-user-data.js';
import express from 'express';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import { generateTemporaryPassword, isStrongTemporaryPassword } from './temp-password.js';
import jwt from 'jsonwebtoken';
import crypto from 'crypto';
import pg from 'pg';
import { pathToFileURL, fileURLToPath } from 'node:url';
import path from 'node:path';
import { csrfOriginReferer } from './csrf-origin.js';
import { verificationEnabled, verificationLink, issueToken, consumeToken, recentlyIssued, sendVerificationMail, sendExistingAccountNotice } from './email-verification.js';

const app = express();
const PORT = process.env.PORT || 10000;
const DATABASE_URL = process.env.DATABASE_URL;
const JWT_SECRET = process.env.JWT_SECRET;
const FRONTEND_URL = process.env.FRONTEND_URL || 'https://consumo-energia-backend.vercel.app';
// FRONTEND_URL aceita uma ou mais origens separadas por vírgula (transição
// Render -> Cloudflare Pages). Com um único valor (ou o default), o
// comportamento permanece idêntico ao anterior (origin fixa).
const FRONTEND_ORIGINS = FRONTEND_URL.split(',').map(origin => origin.trim()).filter(Boolean);
if (!DATABASE_URL) throw new Error('DATABASE_URL is required');
if (!JWT_SECRET) throw new Error('JWT_SECRET is required');

const pool = new pg.Pool(databaseOptions());
pool.on('error', () => console.error('Database pool unavailable'));
app.set('trust proxy', proxyHops());
app.use(cors({ origin: FRONTEND_ORIGINS.length > 1 ? FRONTEND_ORIGINS : FRONTEND_URL, credentials: true }));
app.use(express.json({ limit: '1mb' }));
app.use(cookieParser());
app.use(csrfOriginReferer({ cookieName: 'energy_session', allowedOrigins: FRONTEND_ORIGINS }));

// Interface e API na mesma origem: cookie first-party (funciona no Safari).
const cookie = { httpOnly: true, secure: true, sameSite: 'lax', path: '/', maxAge: 7 * 24 * 60 * 60 * 1000 };

const rateLimit = createAuthRateLimit(pool, {
  max: positiveInteger(process.env.RATE_LIMIT_PER_MINUTE, 10, 'RATE_LIMIT_PER_MINUTE'),
  windowMs: 60000
});
app.use('/api/auth/login', rateLimit);
app.use('/api/auth/register', rateLimit);
app.use('/api/auth/verify-email', rateLimit);
app.use('/api/auth/resend-verification', rateLimit);
const sign = user => jwt.sign({ id: user.id, role: user.role, av: user.auth_version ?? 1 }, JWT_SECRET, { expiresIn: '7d' });
const safe = u => ({ id: String(u.id), name: u.name, email: u.email, role: u.role, active: u.active, mustChange: Boolean(u.must_change_password) });

function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = crypto.scryptSync(password, Buffer.from(salt, 'hex'), 64).toString('hex');
  return `${salt}:${hash}`;
}
function verifyPassword(password, stored) {
  const [salt, expected] = String(stored).split(':');
  if (!salt || !expected) return false;
  const actual = crypto.scryptSync(password, Buffer.from(salt, 'hex'), 64);
  const expectedBuf = Buffer.from(expected, 'hex');
  return actual.length === expectedBuf.length && crypto.timingSafeEqual(actual, expectedBuf);
}
async function auth(req, res, next) {
  try {
    const token = req.cookies.energy_session;
    if (!token) return res.status(401).json({ error: 'Não autenticado' });
    const payload = jwt.verify(token, JWT_SECRET);
    const { rows } = await pool.query('SELECT id,name,email,role,active,must_change_password,auth_version FROM users WHERE id=$1', [payload.id]);
    const user = rows[0];
    if (!user || !user.active) return res.status(401).json({ error: 'Acesso indisponível' });
    if (payload.av !== undefined && payload.av !== user.auth_version) return res.status(401).json({ error: 'Sessão expirada' });
    req.user = user; next();
  } catch { return res.status(401).json({ error: 'Sessão inválida' }); }
}
function admin(req, res, next) { return req.user?.role === 'ADMIN' ? next() : res.status(403).json({ error: 'Acesso restrito' }); }

// Com senha temporária (must_change_password), o backend só responde
// /api/auth/me, /api/auth/change-password e /api/auth/logout. Todo o resto
// retorna 403 MUST_CHANGE_PASSWORD: o bloqueio é de servidor, não de tela.
function passwordChanged(req, res, next) {
  return req.user?.must_change_password
    ? res.status(403).json({ error: 'MUST_CHANGE_PASSWORD' })
    : next();
}

const PASSWORD_MIN = 12;
app.post('/api/auth/change-password', auth, async (req, res) => {
  const current = String(req.body.current_password || '');
  const next_ = String(req.body.new_password || '');
  if (next_.length < PASSWORD_MIN) return res.status(400).json({ error: `A nova senha precisa de pelo menos ${PASSWORD_MIN} caracteres` });
  if (next_ === current) return res.status(400).json({ error: 'A nova senha precisa ser diferente da atual' });
  try {
    const { rows } = await pool.query('SELECT password_hash FROM users WHERE id=$1', [req.user.id]);
    if (!rows[0] || !verifyPassword(current, rows[0].password_hash)) return res.status(401).json({ error: 'Senha atual incorreta' });
    const { rows: updated } = await pool.query(
      'UPDATE users SET password_hash=$1, must_change_password=false, auth_version=auth_version+1 WHERE id=$2 RETURNING id,name,email,role,active,must_change_password,auth_version',
      [hashPassword(next_), req.user.id]);
    const user = updated[0];
    res.cookie('energy_session', sign(user), cookie).json({ user: safe(user) });
  } catch (e) { console.error(e); res.status(500).json({ error: 'Erro interno' }); }
});

app.get('/api/internal/maintenance/rate-limits', createRateLimitCleanup(pool));

app.get('/health', (_req,res)=>res.json({ok:true}));
const APP_NAME = 'Consumo de Energia';
const NEUTRAL_REGISTER = 'Se o e-mail puder ser usado, enviamos um link de confirmação. Abra a mensagem (confira também o spam) para ativar a conta.';
app.get('/api/auth/registration-options', (_req,res) => {
  res.set('Cache-Control', 'no-store').json({ verifyEmail: verificationEnabled() });
});

async function transact(work) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally { client.release(); }
}

app.post('/api/auth/register', async (req,res) => {
  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  const verify = verificationEnabled();
  if (!email.includes('@') || email.length > 254) return res.status(400).json({ error: 'Informe um e-mail válido' });
  if (!verify && (name.length < 2 || password.length < PASSWORD_MIN)) return res.status(400).json({ error: 'Preencha nome, e-mail e uma senha com pelo menos 12 caracteres' });
  try {
    if (!verify) {
      const { rows } = await pool.query("INSERT INTO users(name,email,password_hash,role) VALUES($1,$2,$3,'USER') RETURNING id,name,email,role,active", [name,email,hashPassword(password)]);
      const user = rows[0]; return res.cookie('energy_session', sign(user), cookie).status(201).json({ user: safe(user) });
    }
    // Sem credencial utilizável antes da prova de posse do e-mail.
    const pendingHash = hashPassword(crypto.randomBytes(32).toString('hex'));
    const outcome = await transact(async client => {
      const { rows: inserted } = await client.query(
        "INSERT INTO users(name,email,password_hash,role,email_verified) VALUES('Conta pendente',$1,$2,'USER',false) ON CONFLICT(email) DO NOTHING RETURNING id",
        [email, pendingHash]
      );
      if (inserted[0]) return { token: await issueToken(client, inserted[0].id) };
      const { rows: [existing] } = await client.query('SELECT id,email_verified,active FROM users WHERE email=$1 FOR UPDATE', [email]);
      if (existing?.email_verified) return { alreadyActive: existing.active };
      if (existing?.active && !(await recentlyIssued(client, existing.id))) return { token: await issueToken(client, existing.id) };
      return {};
    });
    // Nunca envie um link antes de confirmar que ele foi armazenado.
    if (outcome.token) await sendVerificationMail(email, verificationLink(outcome.token), APP_NAME);
    else if (outcome.alreadyActive) await sendExistingAccountNotice(email, APP_NAME);
    return res.status(202).json({ verification: true, message: NEUTRAL_REGISTER });
  } catch (e) {
    if (e.code === '23505' && !verify) return res.status(400).json({ error: 'Não foi possível criar a conta com esses dados.' });
    console.error('Falha no fluxo de verificação de e-mail', e?.code || e?.name || 'Error');
    res.status(500).json({ error: 'Erro interno' });
  }
});
app.post('/api/auth/verify-email', async (req,res) => {
  const token = typeof req.body?.token === 'string' ? req.body.token : '';
  const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  const invalidLink = 'Link inválido ou expirado. Peça um novo link de confirmação.';
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return res.status(400).json({ error: invalidLink, code: 'INVALID_VERIFICATION_LINK' });
  if (name.length < 2 || name.length > 120 || password.length < PASSWORD_MIN || password.length > 256) {
    return res.status(400).json({ error: 'Informe um nome (2 a 120 caracteres) e uma senha com 12 a 256 caracteres.' });
  }
  try {
    const passwordHash = hashPassword(password);
    const verified = await transact(client => consumeToken(client, token, name, passwordHash));
    if (!verified) return res.status(400).json({ error: invalidLink, code: 'INVALID_VERIFICATION_LINK' });
    res.set('Cache-Control', 'no-store').json({ ok: true, message: 'E-mail confirmado e senha definida. Agora você já pode entrar.' });
  } catch (e) { console.error('Falha no fluxo de verificação de e-mail', e?.code || e?.name || 'Error');
    res.status(500).json({ error: 'Erro interno' }); }
});
app.post('/api/auth/resend-verification', async (req,res) => {
  try {
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    if (verificationEnabled() && email.includes('@') && email.length <= 254) {
      const token = await transact(async client => {
        const { rows: [u] } = await client.query('SELECT id,email_verified,active FROM users WHERE email=$1 FOR UPDATE', [email]);
        if (u?.active && !u.email_verified && !(await recentlyIssued(client, u.id))) return issueToken(client, u.id);
        return null;
      });
      if (token) await sendVerificationMail(email, verificationLink(token), APP_NAME);
    }
    res.status(202).json({ message: 'Se houver uma conta aguardando confirmação, enviamos um novo link.' });
  } catch (e) { console.error('Falha no fluxo de verificação de e-mail', e?.code || e?.name || 'Error');
    res.status(500).json({ error: 'Erro interno' }); }
});
app.post('/api/auth/login', async (req,res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const password = String(req.body.password || '');
  try {
    const { rows } = await pool.query('SELECT * FROM users WHERE email=$1', [email]);
    const user = rows[0];
    if (!user || !user.active || !verifyPassword(password, user.password_hash)) return res.status(401).json({ error: 'E-mail ou senha inválidos' });
    // Só depois de a senha conferir (não revela cadastro a quem não a conhece).
    if (user.email_verified === false) return res.status(403).json({ error: 'Confirme seu e-mail para entrar. Use o link que enviamos ou peça um novo.', code: 'EMAIL_NOT_VERIFIED' });
    res.cookie('energy_session', sign(user), cookie).json({ user: safe(user) });
  } catch (e) { console.error(e); res.status(500).json({ error: 'Erro interno' }); }
});
app.post('/api/auth/logout', (_req,res)=>res.clearCookie('energy_session', cookie).status(204).end());
app.get('/api/auth/me', auth, (req,res)=>res.json({user:safe(req.user)}));

// Versionamento otimista (migration 003): o GET devolve a versão atual e o PUT
// só grava se a versão em que o cliente se baseou ainda for a vigente. Versão
// ausente é 400 (cliente antigo precisa recarregar); versão defasada é 409 com
// a versão atual, para a tela oferecer escolha explícita em vez de sobrescrever
// em silêncio o que outra aba/dispositivo salvou.
app.get('/api/data', auth, passwordChanged, async (req,res)=>{
  const { rows } = await pool.query('SELECT data, version FROM user_data WHERE user_id=$1',[req.user.id]);
  res.json({ data: rows[0]?.data || {}, version: rows[0]?.version ?? 0 });
});
app.put('/api/data', auth, passwordChanged, async (req,res)=>{
  const data = req.body.data && typeof req.body.data === 'object' ? req.body.data : {};
  // CE-3: o servidor valida tipos e faixas; o cliente não é confiável.
  const invalido = validateUserData(data);
  if (invalido) return res.status(400).json({ error: invalido });
  const baseVersion = req.body.baseVersion;
  if (!Number.isInteger(baseVersion) || baseVersion < 0) {
    return res.status(400).json({ error: 'Versão do cenário ausente; recarregue a página antes de salvar' });
  }
  const rows = baseVersion === 0
    ? (await pool.query(
        "INSERT INTO user_data(user_id,data,version) VALUES($1,$2::jsonb,1) ON CONFLICT(user_id) DO NOTHING RETURNING version",
        [req.user.id, JSON.stringify(data)])).rows
    : (await pool.query(
        "UPDATE user_data SET data=$2::jsonb, version=version+1, updated_at=NOW() WHERE user_id=$1 AND version=$3 RETURNING version",
        [req.user.id, JSON.stringify(data), baseVersion])).rows;
  if (!rows[0]) {
    const { rows: current } = await pool.query('SELECT version FROM user_data WHERE user_id=$1', [req.user.id]);
    return res.status(409).json({ error: 'CONFLITO_VERSAO', version: current[0]?.version ?? 0 });
  }
  res.json({ version: rows[0].version });
});

app.delete('/api/account', auth, passwordChanged, async (req,res)=>{
  await pool.query('DELETE FROM user_data WHERE user_id=$1',[req.user.id]);
  await pool.query('DELETE FROM users WHERE id=$1',[req.user.id]);
  res.clearCookie('energy_session', cookie).status(204).end();
});

app.get('/api/admin/users', auth, passwordChanged, admin, async (_req,res)=>{
  const { rows } = await pool.query("SELECT u.id,u.name,u.email,u.role,u.active,u.created_at, CASE WHEN d.user_id IS NULL THEN false ELSE true END AS has_data FROM users u LEFT JOIN user_data d ON d.user_id=u.id ORDER BY u.created_at DESC");
  res.json({ users: rows.map(safe) });
});
app.patch('/api/admin/users/:id', auth, passwordChanged, admin, async (req,res)=>{
  const active = Boolean(req.body.active);
  if (String(req.params.id) === String(req.user.id) && !active) return res.status(400).json({error:'Você não pode desativar sua própria conta'});
  if (!active) {
    const { rows: target } = await pool.query('SELECT role FROM users WHERE id=$1', [req.params.id]);
    if (target[0]?.role === 'ADMIN') {
      const { rows: others } = await pool.query("SELECT count(*)::int AS n FROM users WHERE role='ADMIN' AND active AND id<>$1", [req.params.id]);
      if (others[0].n === 0) return res.status(400).json({error:'Não é possível desativar o último administrador ativo'});
    }
  }
  const { rows } = await pool.query('UPDATE users SET active=$1 WHERE id=$2 RETURNING id,name,email,role,active,must_change_password,auth_version',[active,req.params.id]);
  if (!rows[0]) return res.status(404).json({error:'Usuário não encontrado'});
  res.json({user:safe(rows[0])});
});

// Recuperação segura sem e-mail: o admin gera uma senha temporária exclusiva.
// A conta fica com must_change_password e todas as sessões antigas caem
// (auth_version+1). A senha temporária aparece uma única vez na resposta.
app.post('/api/admin/users/:id/reset-password', auth, passwordChanged, admin, async (req,res)=>{
  try {
    // Auditoria v4 (item 09): um ADMIN não redefine a senha de outro ADMIN
    // (tomada horizontal de conta, sem reautenticação nem trilha). O reset da
    // própria conta de admin segue permitido.
    const { rows: targetRole } = await pool.query('SELECT role FROM users WHERE id=$1', [req.params.id]);
    if (!targetRole[0]) return res.status(404).json({error:'Usuário não encontrado'});
    if (targetRole[0].role === 'ADMIN' && String(req.params.id) !== String(req.user.id)) {
      return res.status(403).json({error:'Não é permitido redefinir a senha de outro administrador'});
    }
    // Senha digitada pelo admin (opcional): nunca é devolvida na resposta.
    const supplied = req.body?.temporary_password;
    if (supplied !== undefined && !isStrongTemporaryPassword(supplied)) return res.status(400).json({error:'A senha temporária precisa ter de 16 a 128 caracteres, com maiúscula, minúscula, número e símbolo'});
    const temp = supplied ?? generateTemporaryPassword();
    const { rows } = await pool.query(
      'UPDATE users SET password_hash=$1, must_change_password=true, auth_version=auth_version+1 WHERE id=$2 RETURNING id,name,email,role,active,must_change_password,auth_version',
      [hashPassword(temp), req.params.id]);
    if (!rows[0]) return res.status(404).json({error:'Usuário não encontrado'});
    res.set('Cache-Control', 'no-store').json(supplied === undefined ? { user: safe(rows[0]), temporary_password: temp } : { user: safe(rows[0]) });
  } catch (e) { console.error(e); res.status(500).json({ error: 'Erro interno' }); }
});
// Encerra todas as sessões de um usuário (admin) ou as minhas (qualquer perfil).
app.post('/api/admin/users/:id/revoke-sessions', auth, passwordChanged, admin, async (req,res)=>{
  const { rows } = await pool.query('UPDATE users SET auth_version=auth_version+1 WHERE id=$1 RETURNING id',[req.params.id]);
  if (!rows[0]) return res.status(404).json({error:'Usuário não encontrado'});
  // Auditoria: só identificadores, sem e-mail, senha ou token.
  console.info(JSON.stringify({ audit: 'revoke-sessions', actor: req.user.id, target: rows[0].id, at: new Date().toISOString() }));
  if (String(rows[0].id) === String(req.user.id)) res.clearCookie('energy_session', cookie);
  res.status(204).end();
});
app.post('/api/auth/logout-all', auth, async (req,res)=>{
  await pool.query('UPDATE users SET auth_version=auth_version+1 WHERE id=$1',[req.user.id]);
  console.info(JSON.stringify({ audit: 'logout-all', actor: req.user.id, target: req.user.id, at: new Date().toISOString() }));
  res.clearCookie('energy_session', cookie).status(204).end();
});

// Interface web servida pela mesma origem da API (cookies first-party, HttpOnly
// + verificação de Origin). Safari bloqueia cookies entre domínios diferentes.
const publicDir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'public');
app.use(securityHeaders());
app.use(express.static(publicDir, {
  setHeaders(res, file) {
    if (/\.(html|js|css)$/.test(file)) res.setHeader('Cache-Control', 'max-age=0, must-revalidate');
  }
}));
app.use((req, res, next) => {
  if (req.method !== 'GET' || req.path.startsWith('/api/') || req.path === '/health') return next();
  res.status(404).sendFile(path.join(publicDir, '404.html'));
});

app.use((err,_req,res,_next)=>{ console.error(err); res.status(500).json({error:'Erro interno'}); });

export default app;

// O servidor só sobe quando o arquivo é executado diretamente (node server.js,
// modo Render/local). Detecção pela comparação canônica entre import.meta.url e
// process.argv[1] via pathToFileURL (padrão do Node para "main module" em ESM,
// portável entre SOs). Quando o módulo é apenas importado, caso do handler
// serverless api/index.js na Vercel, nada escuta porta; o app só é exportado.
const isDirectRun = typeof process.argv[1] === 'string'
  && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectRun) {
  app.listen(PORT, '0.0.0.0', ()=>console.log(`Consumo Energia API on ${PORT}`));
}
