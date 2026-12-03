import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';

process.env.CLIENT_URL = 'http://localhost:5173';
process.env.SSLCOMMERZ_MODE = 'sandbox';
process.env.SSLCOMMERZ_STORE_ID = '';
process.env.SSLCOMMERZ_STORE_PASSWORD = '';
process.env.PUBLIC_API_URL = '';
process.env.SUPABASE_URL = '';
process.env.SUPABASE_PUBLISHABLE_KEY = 'test-publishable-key';
process.env.SUPABASE_SECRET_KEY = '';
const { default: app } = await import('../src/app.js');
const { setSessionCookies } = await import('../src/auth.js');

async function withServer(run) {
  const server = app.listen(0);
  await once(server, 'listening');
  try {
    await run(`http://127.0.0.1:${server.address().port}`);
  } finally {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
}

test('health endpoint reports a disconnected database as degraded', async () => {
  await withServer(async baseUrl => {
    const response = await fetch(`${baseUrl}/api/health`);
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), {
      status: 'degraded',
      backend: 'ok',
      database: 'disconnected',
      databaseIssue: 'configuration_missing'
    });
  });
});

test('database-backed catalog requests report temporary unavailability when disconnected', async () => {
  await withServer(async baseUrl => {
    const response = await fetch(`${baseUrl}/api/categories`);
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), {
      message: 'The service is temporarily unavailable while the database reconnects. Please try again shortly.'
    });
  });
});

test('payment availability reports configuration without exposing credentials', async () => {
  await withServer(async baseUrl => {
    const response = await fetch(`${baseUrl}/api/payments/availability`);
    const data = await response.json();
    assert.equal(response.status, 200);
    assert.equal(data.onlineCheckoutEnabled, false);
    assert.equal(typeof data.reason, 'string');
    assert.equal(Object.prototype.hasOwnProperty.call(data, 'storePassword'), false);
  });
});

test('auth configuration exposes only the public Supabase settings', async () => {
  await withServer(async baseUrl => {
    const response = await fetch(`${baseUrl}/api/auth/config`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      url: process.env.SUPABASE_URL,
      publishableKey: process.env.SUPABASE_PUBLISHABLE_KEY
    });
  });
});

test('password reset rejects invalid email before contacting Supabase Auth', async () => {
  await withServer(async baseUrl => {
    const response = await fetch(`${baseUrl}/api/auth/password-reset`, {
      method: 'POST',
      headers: { Origin: process.env.CLIENT_URL, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'not-an-email' })
    });
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { message: 'Enter the email address for your account.' });
  });
});

test('cookie-authenticated mutations reject requests from an untrusted origin', async () => {
  await withServer(async baseUrl => {
    const response = await fetch(`${baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: { Origin: 'https://untrusted.example' }
    });
    assert.equal(response.status, 403);
    assert.deepEqual(await response.json(), { message: 'Request origin is not allowed.' });
  });
});

test('logout is available from the configured client origin', async () => {
  await withServer(async baseUrl => {
    const response = await fetch(`${baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: { Origin: process.env.CLIENT_URL }
    });
    assert.equal(response.status, 204);
  });
});

test('Supabase access and refresh tokens are stored in HTTP-only cookies', () => {
  const cookies = new Map();
  const response = {
    cookie(name, value, options) {
      cookies.set(name, { value, options });
    }
  };
  setSessionCookies(response, { access_token: 'access-token', refresh_token: 'refresh-token', expires_in: 3600 });

  assert.equal(cookies.get('hostelmania_access').value, 'access-token');
  assert.equal(cookies.get('hostelmania_refresh').value, 'refresh-token');
  assert.equal(cookies.get('hostelmania_access').options.httpOnly, true);
  assert.equal(cookies.get('hostelmania_refresh').options.httpOnly, true);
});

test('Supabase sessions without both tokens are rejected', () => {
  assert.throws(() => setSessionCookies({ cookie() {} }, { access_token: 'access-token' }), /complete session/);
});

test('payment callbacks can be posted by the provider without a browser Origin header', async () => {
  await withServer(async baseUrl => {
    const response = await fetch(`${baseUrl}/api/payments/sslcommerz/success`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: ''
    });
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { message: 'Payment callback is missing its order reference.' });
  });
});

test('owner workspace requires a signed-in account', async () => {
  await withServer(async baseUrl => {
    const response = await fetch(`${baseUrl}/api/owner/restaurants`);
    assert.equal(response.status, 401);
    assert.deepEqual(await response.json(), { message: 'Please sign in to continue.' });
  });
});

test('notification and pickup handoff actions require signed-in users', async () => {
  await withServer(async baseUrl => {
    const notificationResponse = await fetch(`${baseUrl}/api/notifications`);
    const handoffResponse = await fetch(`${baseUrl}/api/owner/orders/00000000-0000-4000-8000-000000000001/pickup-handoff`, {
      method: 'POST',
      headers: { Origin: process.env.CLIENT_URL, 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: 'C0FFEE1234' })
    });
    assert.equal(notificationResponse.status, 401);
    assert.equal(handoffResponse.status, 401);
  });
});

test('cart endpoints require a signed-in student account', async () => {
  await withServer(async baseUrl => {
    const requests = [
      { method: 'GET', path: '/api/cart' },
      { method: 'PUT', path: '/api/cart', body: JSON.stringify({ items: [] }) },
      { method: 'DELETE', path: '/api/cart' }
    ];
    for (const request of requests) {
      const response = await fetch(`${baseUrl}${request.path}`, {
        method: request.method,
        headers: {
          Origin: process.env.CLIENT_URL,
          ...(request.body ? { 'Content-Type': 'application/json' } : {})
        },
        body: request.body
      });
      assert.equal(response.status, 401);
      assert.deepEqual(await response.json(), { message: 'Please sign in to continue.' });
    }
  });
});

test('referral endpoints require a signed-in account', async () => {
  await withServer(async baseUrl => {
    const studentResponse = await fetch(`${baseUrl}/api/me/referral`);
    const adminResponse = await fetch(`${baseUrl}/api/admin/settings/referrals`);
    assert.equal(studentResponse.status, 401);
    assert.equal(adminResponse.status, 401);
  });
});

test('retired courier API routes are not exposed', async () => {
  await withServer(async baseUrl => {
    const response = await fetch(`${baseUrl}/api/courier/orders`);
    assert.equal(response.status, 404);
    assert.deepEqual(await response.json(), { message: 'API route not found.' });
  });
});
