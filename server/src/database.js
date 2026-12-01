import mongoose from 'mongoose';

let connectionAttempt;
let disconnecting = false;

export function databaseErrorCode(error) {
  const servers = error?.reason?.servers;
  const codes = servers instanceof Map
    ? [...servers.values()].map(server => server.error?.cause?.code || server.error?.code).filter(Boolean)
    : [];
  return [...new Set(codes)].join(',') || error?.cause?.code || error?.code || '';
}

mongoose.connection.on('error', error => {
  console.error('MongoDB connection error:', error.name, databaseErrorCode(error));
});

mongoose.connection.on('disconnected', () => {
  if (!disconnecting) console.error('MongoDB disconnected.');
});

export async function connectDatabase() {
  if (!process.env.MONGODB_URI) {
    throw new Error('MONGODB_URI is required. Set it in the root .env file or backend environment.');
  }
  const dbName = (process.env.MONGODB_DB_NAME || 'hostelmania').trim();
  if (!dbName) throw new Error('MONGODB_DB_NAME cannot be empty.');
  if (mongoose.connection.readyState === 1) {
    if (mongoose.connection.name !== dbName) throw new Error('Mongoose is already connected to a different database.');
    return mongoose.connection;
  }
  if (!connectionAttempt) {
    connectionAttempt = mongoose.connect(process.env.MONGODB_URI, {
      dbName,
      serverSelectionTimeoutMS: 10000
    });
  }
  try {
    await connectionAttempt;
    return mongoose.connection;
  } finally {
    connectionAttempt = undefined;
  }
}

export async function checkDatabaseConnection() {
  if (mongoose.connection.readyState !== 1 || !mongoose.connection.db) return false;
  try {
    await mongoose.connection.db.command({ ping: 1 });
    return true;
  } catch (error) {
    console.error('MongoDB health check failed:', error.name, databaseErrorCode(error));
    return false;
  }
}

export async function disconnectDatabase() {
  if (mongoose.connection.readyState === 0) return;
  disconnecting = true;
  try {
    await mongoose.disconnect();
  } finally {
    disconnecting = false;
  }
}
