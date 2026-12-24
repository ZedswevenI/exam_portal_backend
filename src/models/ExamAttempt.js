import mongoose from 'mongoose';

const AttemptAnswerSchema = new mongoose.Schema(
  {
    questionId: { type: mongoose.Schema.Types.ObjectId, ref: 'Question', required: true },
    sectionId: { type: String, default: '' },
    subject: { type: String, default: '' },
    selectedOptions: { type: [String], default: [] }, // ['B'], ['A','C'], ['True'], or matrix ['A-P','B-Q']
    numericValue: { type: String, default: '' }, // used for numeric, integer, subjective
    markedForReview: { type: Boolean, default: false },
    visited: { type: Boolean, default: false },
    timeSpentSeconds: { type: Number, default: 0 },
    isCorrect: { type: Boolean, default: null },
    isSkipped: { type: Boolean, default: true },
    marksAwarded: { type: Number, default: 0 }
  },
  { _id: false }
);

const SectionSummarySchema = new mongoose.Schema(
  {
    sectionId: String,
    subject: String,
    totalQuestions: Number,
    correctCount: Number,
    wrongCount: Number,
    skippedCount: Number,
    totalMarks: Number,
    obtainedMarks: Number,
    timeSpentSeconds: Number
  },
  { _id: false }
);

const ExamAttemptSchema = new mongoose.Schema(
  {
    examId: { type: mongoose.Schema.Types.ObjectId, ref: 'Exam', required: true, index: true },
    studentId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    status: {
      type: String,
      enum: ['in_progress', 'paused', 'submitted', 'evaluated'],
      default: 'in_progress'
    },
    startedAt: { type: Date, default: Date.now },
    submittedAt: { type: Date, default: null },
    timeRemainingSeconds: { type: Number, default: 10800 },
    totalTimeSpentSeconds: { type: Number, default: 0 },
    answers: { type: [AttemptAnswerSchema], default: [] },
    totalQuestions: { type: Number, default: 0 },
    answeredCount: { type: Number, default: 0 },
    correctCount: { type: Number, default: 0 },
    wrongCount: { type: Number, default: 0 },
    skippedCount: { type: Number, default: 0 },
    totalMarks: { type: Number, default: 0 },
    obtainedMarks: { type: Number, default: 0 },
    accuracy: { type: Number, default: 0 },
    percentile: { type: Number, default: 0 },
    rank: { type: Number, default: null },
    submittedByAdmin: { type: Boolean, default: false },
    violationCount: { type: Number, default: 0 },
    proctoringRound: { type: Number, default: 0 },
    violations: {
      type: [
        {
          type: { type: String, required: true }, // 'tab_switch', 'fullscreen_exit', 'window_blur', 'copy_paste'
          detail: { type: String, default: '' },
          eventId: { type: String },
          timestamp: { type: Date, default: Date.now }
        }
      ],
      default: []
    },
    sectionSummary: { type: [SectionSummarySchema], default: [] }
  },
  { timestamps: true }
);

ExamAttemptSchema.index({ examId: 1, studentId: 1 }, { unique: true });

ExamAttemptSchema.index({ examId: 1, status: 1, obtainedMarks: -1, totalTimeSpentSeconds: 1, _id: 1 });

export default mongoose.model('ExamAttempt', ExamAttemptSchema);
