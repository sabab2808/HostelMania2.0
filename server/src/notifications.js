import nodemailer from 'nodemailer';

let cachedTransport;

function getTransport(env = process.env) {
  const credentials = [
    env.SMTP_HOST,
    env.SMTP_USER,
    env.SMTP_PASSWORD,
    env.SMTP_FROM
  ];
  if (!credentials.some(Boolean)) return null;
  if (!env.SMTP_HOST || !env.SMTP_FROM) {
    throw new Error('SMTP_HOST and SMTP_FROM are required to send email.');
  }
  if (Boolean(env.SMTP_USER) !== Boolean(env.SMTP_PASSWORD)) {
    throw new Error('Configure both SMTP_USER and SMTP_PASSWORD, or neither.');
  }
  const port = Number(env.SMTP_PORT || 587);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('SMTP_PORT must be a valid TCP port.');
  if (cachedTransport) return cachedTransport;
  cachedTransport = nodemailer.createTransport({
    host: env.SMTP_HOST,
    port,
    secure: env.SMTP_SECURE === 'true',
    ...(env.SMTP_USER ? { auth: { user: env.SMTP_USER, pass: env.SMTP_PASSWORD } } : {})
  });
  return cachedTransport;
}

export async function sendOrderEmail({ to, subject, text }, env = process.env) {
  const transport = getTransport(env);
  if (!transport) return { status: 'not_configured' };
  await transport.sendMail({ from: env.SMTP_FROM, to, subject, text });
  return { status: 'sent' };
}

export function isEmailConfigured(env = process.env) {
  return Boolean(env.SMTP_HOST && env.SMTP_FROM);
}

export async function sendPasswordResetEmail({ to, resetUrl }, env = process.env) {
  const transport = getTransport(env);
  if (!transport) throw new Error('Password reset email delivery is not configured.');
  const safeUrl = String(resetUrl).replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  await transport.sendMail({
    from: env.SMTP_FROM,
    to,
    subject: 'Reset your HostelMania password',
    text: `We received a request to reset your HostelMania password. Use this link to choose a new password:\n\n${resetUrl}\n\nIf you did not request this, you can ignore this email.`,
    html: `<p>We received a request to reset your HostelMania password.</p><p><a href="${safeUrl}">Choose a new password</a></p><p>If you did not request this, you can ignore this email.</p>`
  });
  return { status: 'sent' };
}
