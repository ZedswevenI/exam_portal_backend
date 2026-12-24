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
    preparingFor: { type: [String], default: [] },
    examYear: { type: Number, default: new Date().getFullYear() + 1 },
    batchName: { type: String, trim: true, default: '' },
    schoolName: { type: String, trim: true, default: '' },
    lastSeenAt: { type: Date, default: null }
  },
  { timestamps: true }
);

UserSchema.index({ mobile: 1, role: 1 });
UserSchema.index({ rollNo: 1, role: 1 });
UserSchema.index({ schoolId: 1, role: 1, name: 1 });

export default mongoose.model('User', UserSchema);
