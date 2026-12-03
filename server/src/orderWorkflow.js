export function pickupHandoffIssue(order, suppliedCode) {
  if (order.fulfillment_method !== 'pickup') return 'not_pickup';
  if (order.status !== 'ready for pickup') return 'not_ready';
  const code = typeof suppliedCode === 'string' ? suppliedCode.trim().toUpperCase() : '';
  if (!code || code !== order.pickup_code) return 'invalid_code';
  if (order.payment_status !== 'paid') return 'payment_required';
  return '';
}
