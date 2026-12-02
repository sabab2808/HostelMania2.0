import assert from 'node:assert/strict';
import test from 'node:test';
import { connectDatabase, databaseIssue, disconnectDatabase, isDatabaseReady, REQUIRED_TABLE_COLUMNS } from '../src/database.js';

test('database issue diagnostics identify configuration problems without exposing details', () => {
  assert.equal(databaseIssue({ code: 'PGRST205', message: "Could not find the table 'public.categories' in the schema cache" }), 'schema_not_ready');
  assert.equal(databaseIssue({ code: '401', message: 'Invalid API key' }), 'credentials_rejected');
  assert.equal(databaseIssue({ message: 'TypeError: fetch failed' }), 'database_unreachable');
});

function mockClient(errorTable = '') {
  const selected = [];
  return {
    selected,
    from(table) {
      return {
        select(column) {
          selected.push([table, column]);
          return {
            limit: async () => ({
              data: [],
              error: table === errorTable ? { code: '42P01', message: 'relation missing' } : null
            })
          };
        }
      };
    }
  };
}

test('database health checks query existing key columns from every application table', async () => {
  await disconnectDatabase();
  const client = mockClient();
  await connectDatabase(client);

  assert.deepEqual(client.selected, REQUIRED_TABLE_COLUMNS);
  assert.deepEqual(client.selected.find(([table]) => table === 'shopping_carts'), ['shopping_carts', 'user_id']);
  assert.deepEqual(client.selected.find(([table]) => table === 'platform_settings'), ['platform_settings', 'key']);
  assert.equal(isDatabaseReady(), true);
  await disconnectDatabase();
});

test('database health check marks the connection unavailable when an application table is missing', async () => {
  await disconnectDatabase();
  await connectDatabase(mockClient());
  await assert.rejects(connectDatabase(mockClient('meal_bundles')), error => error.code === '42P01');
  assert.equal(isDatabaseReady(), false);
});
