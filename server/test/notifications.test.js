import assert from 'node:assert/strict';
import test from 'node:test';
import { sendOrderEmail } from '../src/notifications.js';

test('email notifications report not configured when SMTP settings are absent', async () => {
  const result = await sendOrderEmail(
    { to: 'customer@example.test', subject: 'Test', text: 'Order received.' },
    { SMTP_PORT: '587', SMTP_SECURE: 'false' }
  );
  assert.deepEqual(result, { status: 'not_configured' });
});

test('partial SMTP authentication settings fail explicitly', async () => {
  await assert.rejects(
    sendOrderEmail(
      { to: 'customer@example.test', subject: 'Test', text: 'Order received.' },
      { SMTP_HOST: 'smtp.example.test', SMTP_FROM: 'orders@example.test', SMTP_USER: 'mailer' }
    ),
    /Configure both SMTP_USER and SMTP_PASSWORD/
  );
});
