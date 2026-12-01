import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { publishOrderUpdate, streamOrderEvents } from '../src/orderEvents.js';

class EventResponse extends EventEmitter {
  constructor() {
    super();
    this.chunks = [];
    this.destroyed = false;
  }
  set() {}
  flushHeaders() {}
  write(chunk) {
    this.chunks.push(chunk);
    return true;
  }
}

test('order location events reach the customer and assigned courier but not a prior courier', () => {
  const customerResponse = new EventResponse();
  const courierResponse = new EventResponse();
  const priorCourierResponse = new EventResponse();
  streamOrderEvents({ user: { id: 'customer-1' } }, customerResponse);
  streamOrderEvents({ user: { id: 'courier-1' } }, courierResponse);
  streamOrderEvents({ user: { id: 'courier-2' } }, priorCourierResponse);
  const order = {
    _id: 'order-1',
    status: 'in process',
    payment: { status: 'not_required' },
    courierLocation: { latitude: 23.8, longitude: 90.4, updatedAt: new Date('2026-01-01T00:00:00Z') }
  };
  publishOrderUpdate('customer-1', order, ['courier-1', 'courier-2'], {
    withoutLocationFor: ['courier-2']
  });
  assert.match(customerResponse.chunks.at(-1), /"latitude":23\.8/);
  assert.match(courierResponse.chunks.at(-1), /"latitude":23\.8/);
  assert.match(priorCourierResponse.chunks.at(-1), /"courierLocation":null/);
  customerResponse.emit('close');
  courierResponse.emit('close');
  priorCourierResponse.emit('close');
});
