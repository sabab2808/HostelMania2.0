import assert from 'node:assert/strict';
import test from 'node:test';
import { connectDatabase, databaseIssue, disconnectDatabase, isDatabaseReady, REQUIRED_READ_ONLY_RPCS, REQUIRED_TABLE_COLUMNS } from '../src/database.js';

test('database issue diagnostics identify configuration problems without exposing details', () => {
  assert.equal(databaseIssue({ code: 'PGRST205', message: "Could not find the table 'public.categories' in the schema cache" }), 'schema_not_ready');
  assert.equal(databaseIssue({ code: 'PGRST202', message: 'Function not found' }), 'schema_not_ready');
  assert.equal(databaseIssue({ code: 'PGRST204', message: 'Column not found' }), 'schema_not_ready');
  assert.equal(databaseIssue({ code: '401', message: 'Invalid API key' }), 'credentials_rejected');
  assert.equal(databaseIssue({ message: 'TypeError: fetch failed' }), 'database_unreachable');
});

function mockClient(errorTable = '') {
  const selected = [];
  const calledRpcs = [];
  return {
    selected,
    calledRpcs,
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
    },
    rpc(name, args) {
      calledRpcs.push([name, args]);
      return Promise.resolve({ data: [], error: null });
    }
  };
}

test('database health checks all application columns and required read-only RPCs', async () => {
  await disconnectDatabase();
  const client = mockClient();
  await connectDatabase(client);

  assert.deepEqual(client.selected, REQUIRED_TABLE_COLUMNS);
  assert.deepEqual(client.selected.find(([table]) => table === 'shopping_carts'), REQUIRED_TABLE_COLUMNS.find(([table]) => table === 'shopping_carts'));
  assert.deepEqual(client.selected.find(([table]) => table === 'platform_settings'), REQUIRED_TABLE_COLUMNS.find(([table]) => table === 'platform_settings'));
  assert.match(client.selected.find(([table]) => table === 'orders')[1], /pickup_code/);
  assert.deepEqual(client.selected.find(([table]) => table === 'user_notifications'), REQUIRED_TABLE_COLUMNS.find(([table]) => table === 'user_notifications'));
  assert.deepEqual(client.calledRpcs, REQUIRED_READ_ONLY_RPCS);
  assert.equal(isDatabaseReady(), true);
  await disconnectDatabase();
});

test('database health check marks the connection unavailable when an application table is missing', async () => {
  await disconnectDatabase();
  await connectDatabase(mockClient());
  await assert.rejects(connectDatabase(mockClient('meal_bundles')), error => error.code === '42P01');
  assert.equal(isDatabaseReady(), false);
});
