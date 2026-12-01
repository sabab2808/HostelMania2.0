import assert from 'node:assert/strict';
import test from 'node:test';
import { parseCourierLocation } from '../src/tracking.js';

test('courier GPS coordinates are range-checked and normalized', () => {
  assert.deepEqual(parseCourierLocation({ latitude: 23.8, longitude: 90.4, accuracy: 12 }), {
    latitude: 23.8,
    longitude: 90.4,
    accuracy: 12
  });
  assert.equal(parseCourierLocation({ latitude: 91, longitude: 90 }), null);
  assert.equal(parseCourierLocation({ latitude: 23, longitude: -181 }), null);
  assert.equal(parseCourierLocation({ latitude: 23, longitude: 90, accuracy: -1 }), null);
  assert.equal(parseCourierLocation({ latitude: '23', longitude: 90 }), null);
});
