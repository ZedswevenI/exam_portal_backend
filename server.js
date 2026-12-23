import app from './app.js';
import dotenv from 'dotenv';
import { connectDB } from './src/config/db.js';
import { seedIfEmpty, ensureDefaultBatches, ensureSuperAdminAndDefaultSchool } from './src/seed/seedData.js';
import { startExamScheduler } from './src/jobs/examScheduler.js';

dotenv.config();

const PORT = Number(process.env.PORT || 4500);

connectDB()
  .then(() => seedIfEmpty())
  .then(() => ensureDefaultBatches())
  .then(() => ensureSuperAdminAndDefaultSchool())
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
