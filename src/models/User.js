import mongoose from 'mongoose';

const UserSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    email: { type: String, required: true, trim: true, lowercase: true, unique: true },
    mobile: { type: String, trim: true, default: '' },
    passwordHash: { type: String, required: true },
    role: { type: String, enum: ['super_admin', 'admin', 'student'], default: 'student', index: true },
    schoolId: { type: mongoose.Schema.Types.ObjectId, ref: 'School', default: null, index: true },
    adminRole: { type: String, trim: true, default: '' },
    allowedMenus: { type: [String], default: [] },
    // Student profile fields
    rollNo: { type: String, trim: true, default: '' },
    classLevel: { type: String, trim: true, default: 'Class 12' },
    preparingFor: { type: [String], default: ['JEE Main'] },
    examYear: { type: Number, default: 2027 },
    batchName: { type: String, trim: true, default: 'XII JEE-A' },
    schoolName: { type: String, trim: true, default: 'Apex Academy' },
    approvalStatus: { type: String, enum: ['approved', 'pending', 'rejected'], default: 'approved' },
    lastSeenAt: { type: Date, default: null }
  },
  { timestamps: true }
);

export default mongoose.model('User', UserSchema);
