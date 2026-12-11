// Verificação de e-mail no cadastro público (Brevo, API transacional, sem dependência nova).
// A chave vem só de variável de ambiente; nada sensível vai a log, resposta ou repositório.
import { createHash, randomBytes } from 'node:crypto';

export const TOKEN_TTL_MINUTES = 24 * 60;
export const RESEND_COOLDOWN_SECONDS = 60;

export function verificationEnabled(env = process.env) {
  return Boolean((env.BREVO_API_KEY || '').trim() && (env.MAIL_FROM || '').trim());
}

export function hashToken(token) { return createHash('sha256').update(String(token)).digest('hex'); }
export function newToken() { return randomBytes(32).toString('base64url'); }

/** Origem do link vem da configuração, nunca do cabeçalho Host. */
export function verificationLink(token, env = process.env) {
  const base = (env.PUBLIC_APP_URL || String(env.FRONTEND_URL || '').split(',')[0] || 'https://consumo-energia-backend.vercel.app').trim().replace(/\/$/, '');
  return `${base}/#verificar=${encodeURIComponent(token)}`;
}

async function sendBrevo({ to, subject, text }, env = process.env) {
  const url = env.BREVO_API_URL || 'https://api.brevo.com/v3/smtp/email';
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'api-key': env.BREVO_API_KEY.trim(), accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify({ sender: { name: env.MAIL_FROM_NAME || 'Consumo de Energia', email: env.MAIL_FROM.trim() }, to: [{ email: to }], subject, textContent: text }),
      signal: AbortSignal.timeout(8000)
    });
    if (!res.ok) console.warn(`envio de e-mail recusado pelo provedor (HTTP ${res.status})`);
    return res.ok;
  } catch (err) {
    console.warn(`envio de e-mail falhou (${err?.name || 'erro'})`);
    return false;
  }
}

export function sendVerificationMail(to, link, appName, env = process.env) {
  return sendBrevo({
    to,
    subject: `Confirme seu e-mail no ${appName}`,
    text: `Você criou uma conta no ${appName}.\n\nAbra o link abaixo para confirmar este e-mail e definir sua senha. Ele vale por 24 horas e funciona uma única vez:\n\n${link}\n\nSe não foi você, ignore esta mensagem: a conta não será ativada.`
  }, env);
}

export function sendExistingAccountNotice(to, appName, env = process.env) {
  return sendBrevo({
    to,
    subject: `Tentativa de cadastro no ${appName}`,
    text: `Alguém tentou criar uma conta no ${appName} com este e-mail, que já tem cadastro.\n\nSe foi você, basta entrar com a sua senha. Se não foi, ignore esta mensagem: nada mudou na sua conta.`
  }, env);
}

/** Emite um token novo (invalida os anteriores ainda não usados) e devolve o token em claro, só para o e-mail. */
export async function issueToken(client, userId) {
  const token = newToken();
  await client.query('UPDATE email_verifications SET used_at=clock_timestamp() WHERE user_id=$1 AND used_at IS NULL', [userId]);
  await client.query(
    `INSERT INTO email_verifications (user_id, token_hash, created_at, expires_at)
     VALUES ($1,$2,clock_timestamp(),clock_timestamp() + make_interval(mins => $3))`,
    [userId, hashToken(token), TOKEN_TTL_MINUTES]
  );
  return token;
}

/** O chamador abre a transação. Cadastro, reenvio e confirmação travam o usuário antes de atualizar tokens. */
export async function consumeToken(client, token, name, passwordHash) {
  const tokenHash = hashToken(token);
  const { rows: [user] } = await client.query(
    `SELECT u.id FROM email_verifications t JOIN users u ON u.id=t.user_id
     WHERE t.token_hash=$1 AND u.active AND u.role='USER' AND NOT u.email_verified FOR UPDATE OF u`, [tokenHash]
  );
  if (!user) return false;
  // Revalida o token depois de obter a trava, pois um reenvio pode ter ocorrido durante a espera.
  const { rowCount } = await client.query(
    `UPDATE email_verifications SET used_at=clock_timestamp()
     WHERE token_hash=$1 AND user_id=$2 AND used_at IS NULL AND expires_at > clock_timestamp()`, [tokenHash, user.id]
  );
  if (!rowCount) return false;
  await client.query(
    'UPDATE users SET name=$1,password_hash=$2,email_verified=true,must_change_password=false,auth_version=auth_version+1 WHERE id=$3',
    [name, passwordHash, user.id]
  );
  return true;
}

export async function recentlyIssued(client, userId) {
  const { rows } = await client.query(
    `SELECT 1 FROM email_verifications WHERE user_id=$1 AND created_at > clock_timestamp() - make_interval(secs => $2) LIMIT 1`,
    [userId, RESEND_COOLDOWN_SECONDS]
  );
  return rows.length > 0;
}
