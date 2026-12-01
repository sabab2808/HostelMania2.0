import assert from 'node:assert/strict';
import test from 'node:test';
import { publicUser, requireCustomer, requireRestaurantOwner } from '../src/auth.js';

function response() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; }
  };
}

test('legacy customer accounts are exposed as student accounts', () => {
  const user = publicUser({
    id: 'student-id', username: 'student', firstName: 'Test', lastName: 'Student',
    email: 'student@example.com', phone: '123', address: '', role: 'customer',
    loyaltyPoints: 0, isActive: true
  });
  assert.equal(user.role, 'student');
});

test('restaurant-owner access rejects students and allows owners', () => {
  const denied = response();
  requireRestaurantOwner({ user: { role: 'student' } }, denied, () => assert.fail('student access must be denied'));
  assert.equal(denied.statusCode, 403);

  let allowed = false;
  requireRestaurantOwner({ user: { role: 'restaurant_owner' } }, response(), () => { allowed = true; });
  assert.equal(allowed, true);
});

test('legacy customer accounts retain student API access', () => {
  let allowed = false;
  requireCustomer({ user: { role: 'customer' } }, response(), () => { allowed = true; });
  assert.equal(allowed, true);
});
