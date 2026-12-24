import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';

const Lease = mongoose.model('Lease', new mongoose.Schema({
  _id: String, owner: String, expires: { type: Date, expires: 0 }
}));

// The unique _id arbitrates simultaneous acquisition across API replicas.
export async function acquire(key) {
  const owner = randomUUID();
  const expiry = () => new Date(Date.now() + 90000);
  try {
    await Lease.updateOne({ _id: key, expires: { $lte: new Date() } },
      { $set: { owner, expires: expiry() } }, { upsert: true });
  } catch (err) {
    if (err.code === 11000) return null;
    throw err;
  }
  const timer = setInterval(() => {
    Lease.updateOne({ _id: key, owner }, { $set: { expires: expiry() } })
      .catch(err => console.error('Lease renewal failed', err.message));
  }, 25000);
  timer.unref();
  return async () => {
    clearInterval(timer);
    await Lease.deleteOne({ _id: key, owner });
  };
}
