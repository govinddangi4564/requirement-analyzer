import mongoose from "mongoose";

// Cache the connection across invocations. Vercel reuses warm serverless instances,
// so reconnecting on every request would be slow and would exhaust Atlas connections.
let connectionPromise = null;
let repairedLegacyIndexes = false;

/**
 * Replaces old `{ unique: true, sparse: true }` legacyAnalysisId indexes (which still
 * reject multiple documents with `legacyAnalysisId: null`) with strict ObjectId partial indexes.
 */
export async function ensureSafePartialIndexes(connection = mongoose.connection) {
  const db = connection?.db;
  if (!db) return;

  for (const collectionName of ["projects", "projectversions"]) {
    try {
      const col = db.collection(collectionName);
      const indexes = await col.indexes();
      const legacyIdx = indexes.find(
        (idx) => idx?.key?.legacyAnalysisId === 1 && !idx.partialFilterExpression
      );
      if (legacyIdx) {
        await col.dropIndex(legacyIdx.name);
        await col.createIndex(
          { legacyAnalysisId: 1 },
          {
            name: "legacyAnalysisId_1",
            unique: true,
            partialFilterExpression: { legacyAnalysisId: { $type: "objectId" } },
            background: true,
          }
        );
      }
    } catch (err) {
      if (err?.code === 26 || err?.codeName === "NamespaceNotFound") {
        continue;
      }
      console.error(`Index check warning on ${collectionName}:`, err?.message || err);
    }
  }
}

export async function connectDB() {
  if (mongoose.connection.readyState === 1) {
    if (!repairedLegacyIndexes) {
      repairedLegacyIndexes = true;
      await ensureSafePartialIndexes(mongoose.connection);
    }
    return mongoose.connection;
  }

  if (!connectionPromise) {
    const uri = process.env.MONGODB_URI;
    if (!uri) {
      throw new Error("MONGODB_URI is not set");
    }
    connectionPromise = mongoose
      .connect(uri, { serverSelectionTimeoutMS: 8000 })
      .then(async (conn) => {
        if (!repairedLegacyIndexes) {
          repairedLegacyIndexes = true;
          await ensureSafePartialIndexes(mongoose.connection);
        }
        return conn;
      })
      .catch((error) => {
        connectionPromise = null;
        throw error;
      });
  }

  await connectionPromise;
  return mongoose.connection;
}
