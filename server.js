import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import { connectDB } from './src/config/db.js';
import { seedIfEmpty, ensureDefaultBatches, ensureSuperAdminAndDefaultSchool } from './src/seed/seedData.js';
import { startExamScheduler } from './src/jobs/examScheduler.js';
import authRoutes from './src/routes/auth.js';
import adminRoutes from './src/routes/admin.js';
import superAdminRoutes from './src/routes/superAdmin.js';
import studentRoutes from './src/routes/student.js';

dotenv.config();

const app = express();
app.disable('x-powered-by');
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});
app.use(cors({ origin: true, credentials: true }));
app.use(express.json({ limit: '10mb' }));

app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', service: 'jee-neet-exam-portal-standalone' });
});

app.use('/api/auth', authRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/super-admin', superAdminRoutes);
app.use('/api/student', studentRoutes);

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
