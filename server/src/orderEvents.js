const subscribers = new Map();

export function streamOrderEvents(_req, res) {
  const userId = _req.user.id;
  res.set({
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no'
  });
  res.flushHeaders();
  res.write('event: ready\ndata: {}\n\n');

  const clients = subscribers.get(userId) || new Set();
  clients.add(res);
  subscribers.set(userId, clients);

  const heartbeat = setInterval(() => {
    if (!res.destroyed) res.write(': keep-alive\n\n');
  }, 25000);

  res.on('close', () => {
    clearInterval(heartbeat);
    clients.delete(res);
    if (clients.size === 0) subscribers.delete(userId);
  });
}

export function publishOrderUpdate(userId, order, additionalUserIds = [], options = {}) {
  const userIds = new Set([userId, ...additionalUserIds].filter(Boolean).map(String));
  const withoutLocation = new Set((options.withoutLocationFor || []).map(String));
  for (const id of userIds) {
    const clients = subscribers.get(id);
    if (!clients) continue;
    const payload = JSON.stringify({
      orderId: String(order._id),
      status: order.status,
      paymentStatus: order.payment?.status || 'not_required',
      courierLocation: withoutLocation.has(id) || order.courierLocation?.latitude == null ? null : {
        latitude: order.courierLocation.latitude,
        longitude: order.courierLocation.longitude,
        updatedAt: order.courierLocation.updatedAt
      }
    });
    for (const client of clients) {
      if (!client.destroyed) client.write(`event: order-updated\ndata: ${payload}\n\n`);
    }
  }
}
