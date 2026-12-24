import mongoose from 'mongoose';

const SectionSchema = new mongoose.Schema(
  {
    sectionId: { type: String, required: true, trim: true },
    sectionCode: { type: String, default: '', trim: true },
    sectionName: { type: String, required: true, trim: true },
    subject: {
      type: String,
      required: true,
      trim: true
    },
    questionType: {
      type: String,
      default: 'mcq_single',
      enum: ['mcq_single', 'mcq_multi', 'integer', 'numeric', 'true_false', 'subjective', 'passage_qns', 'matrix']
    },
    positiveMarks: { type: Number, default: 4 },
    negativeMarks: { type: Number, default: 1 },
    numberOfQuestions: { type: Number, default: 0 },
    sortOrder: { type: Number, default: 0 },
    status: { type: String, default: 'active', enum: ['active', 'inactive'] }
  },
  { _id: false }
);

const ExamSchema = new mongoose.Schema(
  {
    examCode: { type: String, required: true, unique: true, trim: true },
    examName: { type: String, required: true, trim: true },
    examCategory: {
      type: String,
      trim: true,
      default: 'JEE Main'
    },
    testType: {
      type: String,
      enum: ['practice', 'mock', 'full_test', 'part_test'],
      default: 'practice'
    },
    medium: {
      type: String,
      enum: ['en', 'ta', 'hi'],
      default: 'en'
    },
    password: { type: String, default: '', trim: true },
    calculatorType: {
      type: String,
      enum: ['none', 'normal', 'scientific'],
      default: 'none'
    },
    classNo: { type: Number, default: 12, min: 5, max: 13 },
    description: { type: String, default: '' },
    instructions: {
      type: [String],
      default: [
        'Total duration of the examination is as indicated on the timer.',
        'Each single-choice question carries +4 marks for a correct response and -1 mark for an incorrect response.',
        'Numerical value questions carry +4 marks for a correct response and 0 negative marks.',
        'Use the question palette on the right to navigate between questions or mark them for review.',
        'Do not refresh or close the browser tab during an active examination.'
      ]
    },
    durationMinutes: { type: Number, default: 180 },
    totalQuestions: { type: Number, default: 0 },
    totalMarks: { type: Number, default: 0 },
    sections: { type: [SectionSchema], default: [] },
    targetBatches: { type: [String], default: [] },
    scheduledStart: { type: Date, default: null },
    scheduledEnd: { type: Date, default: null },
    autoPublishAt: { type: Date, default: null },
    status: {
      type: String,
      enum: ['draft', 'published', 'live', 'paused', 'ended', 'result_published'],
      default: 'draft',
      index: true
    },
    previousStatusBeforePause: { type: String, default: null },
    pausedAt: { type: Date, default: null },
    publishedAt: { type: Date, default: null },
    gradingPending: { type: Boolean, default: false },
    resultPublishedAt: { type: Date, default: null },
    disabledStudents: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }],
    removedStudents: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }],
    schoolId: { type: mongoose.Schema.Types.ObjectId, ref: 'School', default: null, index: true },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null }
  },
  { timestamps: true }
);

ExamSchema.index({ status: 1, scheduledStart: 1 });
ExamSchema.index({ status: 1, scheduledEnd: 1 });
ExamSchema.index({ status: 1, autoPublishAt: 1 });
ExamSchema.index({ status: 1, gradingPending: 1 });

export default mongoose.model('Exam', ExamSchema);
