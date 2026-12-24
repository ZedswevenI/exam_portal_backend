import mongoose from 'mongoose';

export async function connectDB() {
  const isProd = process.env.NODE_ENV === 'production' || Boolean(process.env.RAILWAY_ENVIRONMENT);
  const uri =
    process.env.MONGO_URL ||
    process.env.MONGODB_URI ||
    process.env.MONGO_URI ||
    (!isProd ? 'mongodb://127.0.0.1:27017/jee_neet_exam_db' : '');

  if (!uri) {
    throw new Error('MongoDB connection URL is not configured. Set MONGO_URL (or MONGODB_URI).');
  }

  const maxPoolSize = Number(process.env.MONGO_MAX_POOL_SIZE || 100);
  if (!Number.isSafeInteger(maxPoolSize) || maxPoolSize < 1) throw new Error('Invalid MONGO_MAX_POOL_SIZE');
  await mongoose.connect(uri, { maxPoolSize, waitQueueTimeoutMS: 5000 });
  const safeUri = uri.replace(/\/\/([^:]+):([^@]+)@/, '//***:***@');
  console.log(`[DB] Connected to MongoDB: ${safeUri}`);
}
