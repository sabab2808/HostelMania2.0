const hosts = {
  sandbox: 'sandbox.sslcommerz.com',
  live: 'securepay.sslcommerz.com'
};

export class PaymentGatewayError extends Error {
  constructor(message, status = 502) {
    super(message);
    this.name = 'PaymentGatewayError';
    this.status = status;
  }
}

export function getSslCommerzConfig(env = process.env) {
  const mode = env.SSLCOMMERZ_MODE || 'sandbox';
  if (!Object.prototype.hasOwnProperty.call(hosts, mode)) throw new PaymentGatewayError('Payment gateway mode must be sandbox or live.', 503);
  if (!env.SSLCOMMERZ_STORE_ID || !env.SSLCOMMERZ_STORE_PASSWORD) {
    throw new PaymentGatewayError('Online checkout is not configured yet. Please choose cash on delivery.', 503);
  }
  if (!env.PUBLIC_API_URL) {
    throw new PaymentGatewayError('Online checkout needs a public HTTPS API URL for payment confirmation.', 503);
  }
  let publicApiUrl;
  try {
    publicApiUrl = new URL(env.PUBLIC_API_URL);
  } catch {
    throw new PaymentGatewayError('PUBLIC_API_URL must be a valid public URL.', 503);
  }
  if (publicApiUrl.username || publicApiUrl.password || publicApiUrl.pathname !== '/' || publicApiUrl.search || publicApiUrl.hash) {
    throw new PaymentGatewayError('PUBLIC_API_URL must contain only the API origin, without credentials or a path.', 503);
  }
  if (!['http:', 'https:'].includes(publicApiUrl.protocol) || (env.NODE_ENV === 'production' && publicApiUrl.protocol !== 'https:')) {
    throw new PaymentGatewayError('Payment callbacks must use HTTPS in production.', 503);
  }
  const host = hosts[mode];
  return {
    host,
    storeId: env.SSLCOMMERZ_STORE_ID,
    storePassword: env.SSLCOMMERZ_STORE_PASSWORD,
    sessionUrl: `https://${host}/gwprocess/v4/api.php`,
    validationUrl: `https://${host}/validator/api/validationserverAPI.php`,
    publicApiUrl: publicApiUrl.origin
  };
}

async function readJson(response) {
  const text = await response.text();
  try {
    return JSON.parse(text);
  } catch {
    throw new PaymentGatewayError('The payment provider returned an unreadable response.');
  }
}

export async function createSslCommerzSession({ order, user, config = getSslCommerzConfig() }) {
  const callback = name => new URL(`/api/payments/sslcommerz/${name}`, config.publicApiUrl).toString();
  const form = new URLSearchParams({
    store_id: config.storeId,
    store_passwd: config.storePassword,
    total_amount: Number(order.total).toFixed(2),
    currency: 'BDT',
    tran_id: order.payment.gatewayTranId,
    success_url: callback('success'),
    fail_url: callback('fail'),
    cancel_url: callback('cancel'),
    ipn_url: callback('ipn'),
    product_category: 'food',
    product_name: 'HostelMania food order',
    product_profile: 'general',
    shipping_method: 'NO',
    num_of_item: String(order.items.reduce((sum, item) => sum + item.quantity, 0)),
    cus_name: `${user.firstName} ${user.lastName}`.slice(0, 50),
    cus_email: user.email,
    cus_add1: (order.deliveryAddress || 'Address provided at checkout').slice(0, 50),
    cus_city: (order.deliveryCity || '').slice(0, 50),
    cus_country: 'Bangladesh',
    cus_phone: user.phone.slice(0, 20),
    value_a: String(order.id)
  });

  let response;
  try {
    response = await fetch(config.sessionUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form,
      signal: AbortSignal.timeout(30000)
    });
  } catch {
    throw new PaymentGatewayError('Could not connect to the payment provider. No payment was started.');
  }
  if (!response.ok) throw new PaymentGatewayError('The payment provider could not start checkout. Please try again.');
  const data = await readJson(response);
  if (data.status !== 'SUCCESS' || typeof data.GatewayPageURL !== 'string') {
    throw new PaymentGatewayError('The payment provider declined checkout setup. Please try again or choose cash on delivery.');
  }
  let gatewayUrl;
  try {
    gatewayUrl = new URL(data.GatewayPageURL);
  } catch {
    throw new PaymentGatewayError('The payment provider returned an invalid checkout link.');
  }
  if (gatewayUrl.protocol !== 'https:' || gatewayUrl.hostname !== config.host) {
    throw new PaymentGatewayError('The payment provider returned an untrusted checkout link.');
  }
  return { gatewayUrl: gatewayUrl.toString(), sessionKey: data.sessionkey };
}

export async function validateSslCommerzPayment(valId, config = getSslCommerzConfig()) {
  if (typeof valId !== 'string' || !valId || valId.length > 200) {
    throw new PaymentGatewayError('Payment validation is missing its transaction reference.', 400);
  }
  const url = new URL(config.validationUrl);
  url.search = new URLSearchParams({
    val_id: valId,
    store_id: config.storeId,
    store_passwd: config.storePassword,
    format: 'json'
  }).toString();
  let response;
  try {
    response = await fetch(url, { signal: AbortSignal.timeout(30000) });
  } catch {
    throw new PaymentGatewayError('Could not verify the payment with the provider. Please retry shortly.');
  }
  if (!response.ok) throw new PaymentGatewayError('The provider could not verify this payment yet.');
  return readJson(response);
}

export function matchesSslCommerzPayment(result, { tranId, amount }) {
  const paidAmount = Number(result?.amount);
  return ['VALID', 'VALIDATED'].includes(result?.status) &&
    result.tran_id === tranId &&
    result.currency === 'BDT' &&
    Number.isFinite(paidAmount) &&
    Math.abs(paidAmount - amount) < 0.01;
}
