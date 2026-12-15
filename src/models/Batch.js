import mongoose from 'mongoose';

const BatchSchema = new mongoose.Schema(
  {
    schoolId: { type: mongoose.Schema.Types.ObjectId, ref: 'School', default: null, index: true },
    batchCode: { type: String, required: true, trim: true },
    batchName: { type: String, required: true, trim: true },
    targetExam: {
      type: String,
      enum: ['JEE Main', 'JEE Advanced', 'NEET', 'Foundation'],
      default: 'JEE Main'
    },
    classLevel: {
      type: String,
      enum: ['Class 11', 'Class 12', '12th passed'],
      default: 'Class 12'
    },
    description: { type: String, default: '' },
    isActive: { type: Boolean, default: true }
  },
  { timestamps: true }
);

export default mongoose.model('Batch', BatchSchema);
