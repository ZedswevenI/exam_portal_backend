import bcrypt from 'bcryptjs';
import User from '../models/User.js';
import Exam from '../models/Exam.js';
import Question from '../models/Question.js';
import ExamAttempt from '../models/ExamAttempt.js';
import Batch from '../models/Batch.js';
import School from '../models/School.js';
import Category from '../models/Category.js';

export async function ensureSuperAdminAndDefaultSchool() {
  const superEmail = 'admin@z7i.in';
  const hasTargetSuperAdmin = await User.exists({ email: superEmail, role: 'super_admin' });

  // One-time cleanup of legacy dummy/testing seed data
  const hasLegacyTestData =
    (await School.exists({ schoolCode: 'APEX01' })) ||
    (await User.exists({ email: 'student@examportal.in' })) ||
    (await User.exists({ email: 'superadmin@examportal.in' }));

  if (!hasTargetSuperAdmin && hasLegacyTestData) {
    console.log('[Seed] Clearing legacy testing data from database...');
    await Promise.all([
      ExamAttempt.deleteMany({}),
      Question.deleteMany({}),
      Exam.deleteMany({}),
      Batch.deleteMany({}),
      Category.deleteMany({}),
      User.deleteMany({}),
      School.deleteMany({})
    ]);
    console.log('[Seed] Legacy testing data cleared.');
  }

  // Ensure Super Admin (admin@z7i.in / Admin@123)
  let superAdmin = await User.findOne({ email: superEmail });
  if (!superAdmin) {
    const hash = await bcrypt.hash('Admin@123', 10);
    superAdmin = await User.create({
      name: 'Super Admin',
      email: superEmail,
      mobile: '',
      passwordHash: hash,
      role: 'super_admin',
      adminRole: 'Super Admin',
      schoolName: 'Suguna PIP School'
    });
    console.log('[Seed] Super Admin initialized (admin@z7i.in).');
  }

  // Ensure Suguna PIP School exists (single clean school)
  let school = await School.findOne({ schoolCode: 'SPS01' });
  if (!school) {
    school = await School.findOne().sort({ createdAt: 1 });
  }
  if (!school) {
    school = await School.create({
      schoolCode: 'SPS01',
      schoolName: 'Suguna PIP School',
      displayName: 'Suguna PIP School',
      tagline: 'a school of new thought',
      logoUrl: '/images/sps-logo.png',
      city: 'Coimbatore',
      state: 'Tamil Nadu',
      contactEmail: 'admin@z7i.in',
      isActive: true
    });
    console.log('[Seed] School initialized (SPS01 - Suguna PIP School).');
  }
}

export async function ensureDefaultBatches() {
  // No dummy batches seeded in clean production mode
}

export async function seedIfEmpty() {
  // No dummy students, exams, or questions seeded in clean production mode
}
