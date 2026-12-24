import 'dotenv/config';
import mongoose from 'mongoose';
import { setTimeout as delay } from 'node:timers/promises';
import app from './app.js';
import { connectDB } from './src/config/db.js';
import { seedIfEmpty, ensureDefaultBatches, ensureSuperAdminAndDefaultSchool } from './src/seed/seedData.js';
import { acquire } from './src/lease.js';
import { startExamScheduler } from './src/jobs/examScheduler.js';


const PORT = Number(process.env.PORT || 4500);

async function initialize() {
  await connectDB();
  await Promise.all(Object.values(mongoose.models).map(model => model.init()));

  // A simultaneous deployment must not seed the same database on every replica.
  const deadline = Date.now() + 90000;
  let release;
  while (!(release = await acquire('bootstrap'))) {
    if (Date.now() >= deadline) throw new Error('Timed out waiting for database initialization');
    await delay(500);
  }
  try {
    await seedIfEmpty();
    await ensureDefaultBatches();
    await ensureSuperAdminAndDefaultSchool();
  } finally {
    await release();
  }
}

initialize()
  .then(() => {
    startExamScheduler(30000);
    app.listen(PORT, () => {
      console.log(`[Server] Standalone Exam Portal API running on http://localhost:${PORT}`);
    });
  })
  .catch((err) => {
    console.error('[Startup Error]', err);
    process.exit(1);
  });
