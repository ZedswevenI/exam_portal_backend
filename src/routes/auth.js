import { verifyPassword } from '../passwordVerification.js';
import mongoose from 'mongoose';
import { createHash } from 'node:crypto';
import express from 'express';
import bcrypt from 'bcryptjs';
import User from '../models/User.js';
import School from '../models/School.js';
import { signToken, requireAuth, attachSchoolBranding } from '../middleware/auth.js';

const router = express.Router();

const Window = mongoose.model('AuthWindow', new mongoose.Schema({
  _id: String, count: Number, expires: { type: Date, expires: 0 }
}));

async function authRateLimit(req, res, next) {
  const minute = Math.floor(Date.now() / 60000);
  const student = req.path === '/student/login';
  const account = String(req.body?.identifier || req.body?.email || '').trim().toLowerCase();
  const limits = student ? [['campus:' + req.ip, 3000], ['student:' + account, 30]] :
    [['other:' + req.ip, 30]];
  try {
    for (const [key, limit] of limits) {
      const _id = createHash('sha256').update(minute + ':' + key).digest('hex');
      const update = { $inc: { count: 1 }, $setOnInsert: { expires: new Date((minute + 2) * 60000) } };
      const increment = upsert => Window.findOneAndUpdate({ _id }, update, { upsert, new: true }).lean();
      let row;
      try {
        row = await increment(true);
      } catch (err) {
        if (err.code !== 11000) throw err;
        row = await increment(false);
      }
      if (row.count > limit) {
        res.set('Retry-After', String(60 - Math.floor(Date.now() / 1000) % 60));
        return res.status(429).json({ message: 'Too many authentication attempts. Please wait a minute.' });
      }
    }
    next();
  } catch (err) { next(err); }
}

// Separate Admin Login
  router.post('/admin/login', authRateLimit, async (req, res) => {
    try {
      const { email, password } = req.body || {};
      if (!email || !password) {
        return res.status(400).json({ message: 'Email and password are required' });
      }
      const user = await User.findOne({
        email: String(email).trim().toLowerCase(),
        role: { $in: ['admin', 'super_admin'] }
      });
      if (!user) {
        return res.status(401).json({ message: 'Invalid admin credentials' });
      }
      const valid = await verifyPassword(password, user.passwordHash);
      if (!valid) {
        return res.status(401).json({ message: 'Invalid admin credentials' });
      }
      const token = signToken(user);
      const { passwordHash, ...safeUser } = user.toObject();
      res.json({ token, user: await attachSchoolBranding(safeUser) });
    } catch (err) {
      res.status([403, 503].includes(err.status) ? err.status : 500).json({ message: err.message });
    }
  });

  // Student Login (by email or mobile)
    router.post('/student/login', authRateLimit, async (req, res) => {
      try {
        const { identifier, email, password } = req.body || {};
        const loginId = String(identifier || email || '').trim().toLowerCase();
        if (!loginId || !password) {
          return res.status(400).json({ message: 'Email/Mobile and password are required' });
        }
        const user = await User.findOne({
          role: 'student',
          $or: [{ email: loginId }, { mobile: loginId }, { rollNo: loginId.toUpperCase() }]
        }).select('-approvalStatus');
        if (!user) {
          return res.status(401).json({ message: 'Invalid student credentials' });
        }
        const valid = await verifyPassword(password, user.passwordHash);
        if (!valid) {
          return res.status(401).json({ message: 'Invalid student credentials' });
        }
        if (!user.schoolId) {
          return res.status(403).json({ message: 'Your account must be linked to an active school. Contact your school administrator.' });
        }
        user.lastSeenAt = new Date();
        await user.save();
        const token = signToken(user);
        const { passwordHash, ...safeUser } = user.toObject();
        res.json({ token, user: await attachSchoolBranding(safeUser) });
      } catch (err) {
        res.status([403, 503].includes(err.status) ? err.status : 500).json({ message: err.message });
      }
    });

    // Student Registration (from 5-step onboarding)
      router.post('/student/register', authRateLimit, async (req, res) => {
        try {
          const { name, email, mobile, password, classLevel, preparingFor, examYear, schoolName } = req.body || {};
          if (!name || !email || !password) {
            return res.status(400).json({ message: 'Name, email and password are required' });
          }
          const normalizedEmail = String(email).trim().toLowerCase();
          const existing = await User.findOne({ email: normalizedEmail });
          if (existing) {
            return res.status(409).json({ message: 'An account with this email already exists' });
          }
          const schoolCode = String(req.body.schoolCode || '').trim().toUpperCase();
          const school = await School.findOne({ isActive: true, ...(schoolCode ? { schoolCode } : { schoolName }) });
          if (!school) return res.status(400).json({ message: 'Choose an active school.' });
          const passwordHash = await bcrypt.hash(password, 10);
          const count = await User.countDocuments({ role: 'student' });
          const rollNo = `ZN${new Date().getFullYear()}${String(count + 1).padStart(4, '0')}`;
          const batchName = 'Unassigned';

          const user = await User.create({
            name: String(name).trim(),
            email: normalizedEmail,
            mobile: String(mobile || '').trim(),
            passwordHash,
            role: 'student',
            rollNo,
            classLevel: classLevel || 'Class 12',
            preparingFor: Array.isArray(preparingFor) && preparingFor.length ? preparingFor : ['JEE Main'],
            examYear: Number(examYear) || 2027,
            batchName,
            schoolId: school._id,
            schoolName: school.schoolName
          });
          const token = signToken(user);
          const { passwordHash: _ph, ...safeUser } = user.toObject();
          res.status(201).json({ token, user: await attachSchoolBranding(safeUser) });
        } catch (err) {
          res.status([403, 503].includes(err.status) ? err.status : 500).json({ message: err.message });
        }
      });

      // Public branding lookup (by ?schoolCode=..., or default school)
      router.get('/branding', async (req, res) => {
        try {
          const code = String(req.query.schoolCode || '').trim().toUpperCase();
          const school = code
            ? await School.findOne({ schoolCode: code, isActive: true })
              .select('schoolCode schoolName displayName tagline logoUrl')
              .lean()
            : await School.findOne({ isActive: true })
              .sort({ createdAt: 1 })
              .select('schoolCode schoolName displayName tagline logoUrl')
              .lean();
          if (!school) return res.json({ branding: null });
          res.json({
            branding: {
              schoolCode: school.schoolCode,
              schoolName: school.schoolName,
              displayName: school.displayName || school.schoolName,
              tagline: school.tagline || '',
              logoUrl: school.logoUrl || ''
            }
          });
        } catch (err) {
          res.status([403, 503].includes(err.status) ? err.status : 500).json({ message: err.message });
        }
      });

      // Get current logged-in user
      router.get('/me', requireAuth, (req, res) => {
        res.json({ user: req.user });
      });

      export default router;
