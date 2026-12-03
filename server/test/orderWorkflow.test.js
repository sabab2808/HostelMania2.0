import assert from 'node:assert/strict';
import test from 'node:test';
import { pickupHandoffIssue } from '../src/orderWorkflow.js';

const readyPickup = {
  fulfillment_method: 'pickup',
  status: 'ready for pickup',
  pickup_code: 'C0FFEE1234',
  payment_status: 'paid'
};

test('pickup handoff accepts the exact code after payment', () => {
  assert.equal(pickupHandoffIssue(readyPickup, ' c0ffee1234 '), '');
});

test('pickup handoff rejects orders that are not pickup orders', () => {
  assert.equal(pickupHandoffIssue({ ...readyPickup, fulfillment_method: 'delivery' }, readyPickup.pickup_code), 'not_pickup');
});

test('pickup handoff rejects food that is not marked ready', () => {
  assert.equal(pickupHandoffIssue({ ...readyPickup, status: 'in process' }, readyPickup.pickup_code), 'not_ready');
});

test('pickup handoff rejects incorrect codes and unpaid orders', () => {
  assert.equal(pickupHandoffIssue(readyPickup, 'BADCODE'), 'invalid_code');
  assert.equal(pickupHandoffIssue({ ...readyPickup, payment_status: 'pending' }, readyPickup.pickup_code), 'payment_required');
});
