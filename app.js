import express from 'express';
import cors from 'cors';
import authRoutes from './src/routes/auth.js';
import adminRoutes from './src/routes/admin.js';
import superAdminRoutes from './src/routes/superAdmin.js';
import studentRoutes from './src/routes/student.js';

const app = express();
if (process.env.TRUSTED_PROXY_CIDRS) app.set('trust proxy', process.env.TRUSTED_PROXY_CIDRS.split(',').map(v => v.trim()));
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

export default app;
