import './config.js';
import { once } from 'node:events';
import app from './app.js';
import { connectDatabase, databaseErrorCode, databaseErrorName, disconnectDatabase } from './database.js';

const port = Number(process.env.PORT) || 5000;

let server;
try {
  server = app.listen(port);
  await once(server, 'listening');
  console.log(`HostelMania API listening on port ${port}`);
} catch (error) {
  console.error('Could not start the HostelMania API:', databaseErrorName(error), databaseErrorCode(error));
  try {
    await disconnectDatabase();
  } catch (disconnectError) {
    console.error('Could not reset the Supabase database client:', databaseErrorName(disconnectError));
  }
  process.exitCode = 1;
}

if (server?.listening) {
  let shuttingDown = false;
  const shutdown = async signal => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`Received ${signal}; shutting down.`);
    try {
      const closed = once(server, 'close');
      server.close();
      server.closeAllConnections();
      await closed;
      await disconnectDatabase();
      console.log('HostelMania API shut down cleanly.');
    } catch (error) {
      console.error('Could not shut down cleanly:', databaseErrorName(error), databaseErrorCode(error));
      process.exitCode = 1;
    }
  };
  process.once('SIGINT', () => { void shutdown('SIGINT'); });
  process.once('SIGTERM', () => { void shutdown('SIGTERM'); });
  try {
    await connectDatabase();
    console.log('Supabase database connection established.');
  } catch (error) {
    console.error('Supabase database unavailable; API is running in degraded mode:', databaseErrorName(error), databaseErrorCode(error));
  }
}
