import express from 'express';
import bcrypt from 'bcryptjs';
import School from '../models/School.js';
import User from '../models/User.js';
import Batch from '../models/Batch.js';
import Exam from '../models/Exam.js';
import { requireAuth, requireSuperAdmin } from '../middleware/auth.js';

const router = express.Router();
router.use(requireAuth, requireSuperAdmin);

// Platform overview
router.get('/overview', async (_req, res) => {
  try {
    const [schoolCount, adminCount, studentCount, examCount] = await Promise.all([
      School.countDocuments(),
      User.countDocuments({ role: 'admin' }),
      User.countDocuments({ role: 'student' }),
      Exam.countDocuments()
    ]);
    res.json({ schoolCount, adminCount, studentCount, examCount });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// List all schools with stats
router.get('/schools', async (_req, res) => {
  try {
    const [schools, admins, students, exams] = await Promise.all([
      School.find({}).sort({ createdAt: -1 }).lean(),
      User.find({ role: 'admin' }).select('name email schoolId adminRole createdAt').lean(),
      User.find({ role: 'student' }).select('_id schoolId').lean(),
      Exam.find({}).select('_id schoolId').lean()
    ]);

    const enriched = schools.map((s) => {
      const sid = s._id.toString();
      const schoolAdmins = admins.filter((a) => a.schoolId?.toString() === sid);
      const studentCount = students.filter((st) => st.schoolId?.toString() === sid).length;
      const examCount = exams.filter((ex) => ex.schoolId?.toString() === sid).length;
      return {
        ...s,
        admins: schoolAdmins,
        adminCount: schoolAdmins.length,
        studentCount,
        examCount
      };
    });

    res.json({ schools: enriched });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// Create a school (and optionally its initial School Admin)
router.post('/schools', async (req, res) => {
  try {
    const {
      schoolCode,
      schoolName,
      displayName,
      tagline,
      logoUrl,
      city,
      state,
      contactEmail,
      contactPhone,
      adminName,
      adminEmail,
      adminPassword
    } = req.body || {};

    if (!schoolCode || !schoolName) {
      return res.status(400).json({ message: 'School code and school name are required' });
    }

    const codeNorm = String(schoolCode).trim().toUpperCase();
    const existingSchool = await School.findOne({ schoolCode: codeNorm });
    if (existingSchool) {
      return res.status(409).json({ message: `School code ${codeNorm} already exists` });
    }

    if (adminEmail) {
      const existingAdmin = await User.findOne({ email: String(adminEmail).trim().toLowerCase() });
      if (existingAdmin) {
        return res.status(409).json({ message: 'An account with this admin email already exists' });
      }
    }

    const school = await School.create({
      schoolCode: codeNorm,
      schoolName: String(schoolName).trim(),
      displayName: String(displayName || schoolName).trim(),
      tagline: String(tagline || '').trim(),
      logoUrl: String(logoUrl || '').trim(),
      city: String(city || '').trim(),
      state: String(state || '').trim(),
      contactEmail: String(contactEmail || '').trim().toLowerCase(),
      contactPhone: String(contactPhone || '').trim()
    });

    // Seed default JEE batches for the new school
    await Batch.insertMany([
      {
        schoolId: school._id,
        batchCode: `${codeNorm}-JEE12A`,
        batchName: 'XII JEE-A',
        targetExam: 'JEE Main',
        classLevel: 'Class 12',
        description: `${school.schoolName} Class 12 JEE Batch A`
      },
      {
        schoolId: school._id,
        batchCode: `${codeNorm}-JEE11`,
        batchName: 'XI JEE',
        targetExam: 'JEE Main',
        classLevel: 'Class 11',
        description: `${school.schoolName} Class 11 JEE Batch`
      }
    ]);

    let createdAdmin = null;
    if (adminEmail && adminName) {
      const passwordHash = await bcrypt.hash(adminPassword || 'Admin@123', 10);
      const adminDoc = await User.create({
        name: String(adminName).trim(),
        email: String(adminEmail).trim().toLowerCase(),
        passwordHash,
        role: 'admin',
        adminRole: 'School Admin',
        schoolId: school._id,
        schoolName: school.schoolName,
        allowedMenus: ['overview', 'batches', 'students', 'exams', 'questions', 'users']
      });
      const { passwordHash: _ph, ...safeAdmin } = adminDoc.toObject();
      createdAdmin = safeAdmin;
    }

    res.status(201).json({ school, admin: createdAdmin });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// Update / toggle school & branding
router.put('/schools/:id', async (req, res) => {
  try {
    const { schoolName, displayName, tagline, logoUrl, city, state, contactEmail, contactPhone, isActive } = req.body || {};
    const update = {};
    if (schoolName !== undefined) update.schoolName = String(schoolName).trim();
    if (displayName !== undefined) update.displayName = String(displayName).trim();
    if (tagline !== undefined) update.tagline = String(tagline).trim();
    if (logoUrl !== undefined) update.logoUrl = String(logoUrl).trim();
    if (city !== undefined) update.city = String(city).trim();
    if (state !== undefined) update.state = String(state).trim();
    if (contactEmail !== undefined) update.contactEmail = String(contactEmail).trim().toLowerCase();
    if (contactPhone !== undefined) update.contactPhone = String(contactPhone).trim();
    if (isActive !== undefined) update.isActive = Boolean(isActive);

    const school = await School.findByIdAndUpdate(req.params.id, { $set: update }, { new: true });
    if (!school) return res.status(404).json({ message: 'School not found' });

    if (displayName !== undefined || schoolName !== undefined) {
      const nextName = String(school.displayName || school.schoolName).trim();
      await User.updateMany({ schoolId: school._id }, { $set: { schoolName: nextName } });
    }
    res.json({ school });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// List admins for a school
router.get('/schools/:id/admins', async (req, res) => {
  try {
    const admins = await User.find({ role: 'admin', schoolId: req.params.id })
      .select('-passwordHash')
      .sort({ createdAt: -1 })
      .lean();
    res.json({ admins });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// Create an admin login for a specific school
router.post('/schools/:id/admins', async (req, res) => {
  try {
    const school = await School.findById(req.params.id);
    if (!school) return res.status(404).json({ message: 'School not found' });

    const { name, email, password, mobile } = req.body || {};
    if (!name || !email) {
      return res.status(400).json({ message: 'Admin name and email are required' });
    }

    const normalizedEmail = String(email).trim().toLowerCase();
    const exists = await User.findOne({ email: normalizedEmail });
    if (exists) return res.status(409).json({ message: 'Account with this email already exists' });

    const passwordHash = await bcrypt.hash(password || 'Admin@123', 10);
    const admin = await User.create({
      name: String(name).trim(),
      email: normalizedEmail,
      mobile: String(mobile || '').trim(),
      passwordHash,
      role: 'admin',
      adminRole: 'School Admin',
      schoolId: school._id,
      schoolName: school.schoolName,
      allowedMenus: ['overview', 'batches', 'students', 'exams', 'questions', 'users']
    });

    const { passwordHash: _ph, ...safe } = admin.toObject();
    res.status(201).json({ admin: safe });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

export default router;
