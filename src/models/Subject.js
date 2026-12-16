import mongoose from 'mongoose';

const SubjectSchema = new mongoose.Schema(
  {
    schoolId: { type: mongoose.Schema.Types.ObjectId, ref: 'School', default: null, index: true },
    name: { type: String, required: true, trim: true }
  },
  { timestamps: true }
);

SubjectSchema.index({ schoolId: 1, name: 1 }, { unique: true });

export default mongoose.model('Subject', SubjectSchema);
