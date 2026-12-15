import mongoose from 'mongoose';

const SchoolSchema = new mongoose.Schema(
  {
    schoolCode: { type: String, required: true, unique: true, trim: true, uppercase: true },
    schoolName: { type: String, required: true, trim: true },
    displayName: { type: String, trim: true, default: '' },
    tagline: { type: String, trim: true, default: '' },
    logoUrl: { type: String, default: '' },
    city: { type: String, trim: true, default: '' },
    state: { type: String, trim: true, default: '' },
    contactEmail: { type: String, trim: true, lowercase: true, default: '' },
    contactPhone: { type: String, trim: true, default: '' },
    isActive: { type: Boolean, default: true }
  },
  { timestamps: true }
);

export default mongoose.model('School', SchoolSchema);
