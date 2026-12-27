import { MongoClient } from 'mongodb';

export async function connectDatabase(uri, databaseName = 'rxdesk') {
  if (typeof uri !== 'string' || !uri.trim()) {
    throw new Error('MONGO_URI is required. Add your MongoDB connection string to .env.');
  }

  const client = new MongoClient(uri, {
    maxPoolSize: 10,
    minPoolSize: 0,
    serverSelectionTimeoutMS: 10000
  });

  try {
    await client.connect();
    const db = client.db(databaseName);

    await Promise.all([
      db.collection('pharmacies').createIndex({ slug: 1 }, { unique: true }),
      db.collection('users').createIndex({ email: 1 }, { unique: true }),
      db.collection('users').createIndex({ pharmacyId: 1, role: 1 }),
      db.collection('inventory').createIndex(
        { pharmacyId: 1, sku: 1 },
        { unique: true }
      ),
      db.collection('inventory').createIndex({ pharmacyId: 1, name: 1 }),
      db.collection('prescriptions').createIndex({ pharmacyId: 1, createdAt: -1 }),
      db.collection('prescriptions').createIndex({ pharmacyId: 1, status: 1, createdAt: -1 }),
      db.collection('prescriptions').createIndex({ sourceMessageKey: 1 }, { unique: true, sparse: true }),
      db.collection('sessions').createIndex({ tokenHash: 1 }, { unique: true }),
      db.collection('sessions').createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 })
    ]);

    await db.command({ ping: 1 });
    return { client, db };
  } catch (error) {
    await client.close();
    throw error;
  }
}
