import './config.js';
import { once } from 'node:events';
import app from './app.js';
import { connectDatabase, databaseErrorCode, disconnectDatabase } from './database.js';

const port = Number(process.env.PORT) || 5000;

if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) {
  throw new Error('JWT_SECRET must be set to a random value of at least 32 characters.');
}

let server;
try {
  server = app.listen(port);
  await once(server, 'listening');
  console.log(`HostelMania API listening on port ${port}`);
} catch (error) {
  console.error('Could not start the HostelMania API:', error.name, databaseErrorCode(error));
  try {
    await disconnectDatabase();
  } catch (disconnectError) {
    console.error('Could not close the MongoDB connection:', disconnectError.name);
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
      console.error('Could not shut down cleanly:', error.name);
      process.exitCode = 1;
    }
  };
  process.once('SIGINT', () => { void shutdown('SIGINT'); });
  process.once('SIGTERM', () => { void shutdown('SIGTERM'); });
  try {
    await connectDatabase();
    console.log('MongoDB connection established.');
  } catch (error) {
    console.error('MongoDB unavailable; API is running in degraded mode:', error.name, databaseErrorCode(error));
  }
}
