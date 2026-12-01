import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createSslCommerzSession,
  getSslCommerzConfig,
  matchesSslCommerzPayment,
  PaymentGatewayError
} from '../src/sslcommerz.js';

const config = {
  host: 'sandbox.sslcommerz.com',
  storeId: 'test-store',
  storePassword: 'test-password',
  sessionUrl: 'https://sandbox.sslcommerz.com/gwprocess/v4/api.php',
  validationUrl: 'https://sandbox.sslcommerz.com/validator/api/validationserverAPI.php',
  publicApiUrl: 'https://api.example.test'
};

test('online checkout stays unavailable without merchant credentials', () => {
  assert.throws(
    () => getSslCommerzConfig({ SSLCOMMERZ_MODE: 'sandbox', PUBLIC_API_URL: 'https://api.example.test' }),
    error => error instanceof PaymentGatewayError && error.status === 503
  );
});

test('production payment callbacks require HTTPS', () => {
  assert.throws(
    () => getSslCommerzConfig({
      NODE_ENV: 'production',
      SSLCOMMERZ_MODE: 'live',
      SSLCOMMERZ_STORE_ID: 'store',
      SSLCOMMERZ_STORE_PASSWORD: 'password',
      PUBLIC_API_URL: 'http://api.example.test'
    }),
    error => error instanceof PaymentGatewayError && error.status === 503
  );
});

test('hosted checkout validates the gateway redirect host', async () => {
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: true,
    text: async () => JSON.stringify({
      status: 'SUCCESS',
      GatewayPageURL: 'https://attacker.example/collect',
      sessionkey: 'session'
    })
  });
  try {
    await assert.rejects(createSslCommerzSession({
      order: { total: 125, payment: { gatewayTranId: 'HMtransaction' }, items: [{ quantity: 1 }], deliveryAddress: 'Dhaka' },
      user: { firstName: 'Test', lastName: 'Customer', email: 'test@example.test', phone: '01700000000' },
      config
    }), error => error instanceof PaymentGatewayError);
  } finally {
    globalThis.fetch = previousFetch;
  }
});

test('hosted checkout sends the order total and accepts only the configured provider host', async () => {
  const previousFetch = globalThis.fetch;
  let submittedForm;
  globalThis.fetch = async (_url, options) => {
    submittedForm = new URLSearchParams(options.body);
    return {
      ok: true,
      text: async () => JSON.stringify({
        status: 'SUCCESS',
        GatewayPageURL: 'https://sandbox.sslcommerz.com/gwprocess/v4/gw.php?Q=abc',
        sessionkey: 'session'
      })
    };
  };
  try {
    const result = await createSslCommerzSession({
      order: {
        total: 125,
        payment: { gatewayTranId: 'HMtransaction' },
        items: [{ quantity: 2 }],
        deliveryAddress: 'House 1, Road 2',
        deliveryCity: 'Dhaka'
      },
      user: { firstName: 'Test', lastName: 'Customer', email: 'test@example.test', phone: '01700000000' },
      config
    });
    assert.equal(result.gatewayUrl, 'https://sandbox.sslcommerz.com/gwprocess/v4/gw.php?Q=abc');
    assert.equal(submittedForm.get('total_amount'), '125.00');
    assert.equal(submittedForm.get('tran_id'), 'HMtransaction');
    assert.equal(submittedForm.get('currency'), 'BDT');
    assert.equal(submittedForm.get('cus_city'), 'Dhaka');
  } finally {
    globalThis.fetch = previousFetch;
  }
});

test('payment verification requires matching status, transaction, BDT, and exact amount', () => {
  const valid = { status: 'VALID', tran_id: 'HM123', currency: 'BDT', amount: '99.50' };
  assert.equal(matchesSslCommerzPayment(valid, { tranId: 'HM123', amount: 99.5 }), true);
  assert.equal(matchesSslCommerzPayment({ ...valid, tran_id: 'HM999' }, { tranId: 'HM123', amount: 99.5 }), false);
  assert.equal(matchesSslCommerzPayment({ ...valid, currency: 'USD' }, { tranId: 'HM123', amount: 99.5 }), false);
  assert.equal(matchesSslCommerzPayment({ ...valid, amount: '98.50' }, { tranId: 'HM123', amount: 99.5 }), false);
  assert.equal(matchesSslCommerzPayment({ ...valid, status: 'INVALID' }, { tranId: 'HM123', amount: 99.5 }), false);
});
