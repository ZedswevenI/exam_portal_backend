import mongoose from 'mongoose';

const OptionSchema = new mongoose.Schema(
  {
    key: { type: String, required: true }, // 'A', 'B', 'C', 'D'
    text: { type: String, required: true },
    isCorrect: { type: Boolean, default: false },
    partialMark: { type: Number, default: 0 }
  },
  { _id: false }
);

const MatrixItemSchema = new mongoose.Schema(
  {
    key: { type: String, required: true },
    text: { type: String, default: '' }
  },
  { _id: false }
);

const QuestionSchema = new mongoose.Schema(
  {
    questionCode: { type: String, required: true, unique: true, trim: true },
    examId: { type: mongoose.Schema.Types.ObjectId, ref: 'Exam', default: null, index: true },
    sectionId: { type: String, default: null, trim: true },
    subject: {
      type: String,
      required: true,
      trim: true,
      index: true
    },
    classNo: { type: Number, default: 12, min: 5, max: 13 },
    chapter: { type: String, trim: true, default: '' },
    topic: { type: String, trim: true, default: '' },
    subTopic: { type: String, trim: true, default: '' },
    topicCode: { type: String, trim: true, default: '' },
    questionType: {
      type: String,
      enum: ['mcq_single', 'mcq_multi', 'integer', 'numeric', 'true_false', 'subjective', 'passage_qns', 'matrix'],
      default: 'mcq_single'
    },
    difficulty: {
      type: String,
      enum: ['easy', 'medium', 'hard'],
      default: 'medium'
    },
    positiveMarks: { type: Number, default: 4 },
    negativeMarks: { type: Number, default: 1 },
    hasPartialMarking: { type: Boolean, default: false },
    partialMarkPerCorrect: { type: Number, default: 1 },
    numericMin: { type: Number, default: null },
    numericMax: { type: Number, default: null },
    enablePassage: { type: Boolean, default: false },
    passageText: { type: String, default: '' },
    enableInstruction: { type: Boolean, default: false },
    instructionText: { type: String, default: '' },
    enableSolution: { type: Boolean, default: true },
    questionText: { type: String, required: true },
    options: { type: [OptionSchema], default: [] },
    leftColumn: { type: [MatrixItemSchema], default: [] },
    rightColumn: { type: [MatrixItemSchema], default: [] },
    correctAnswer: { type: String, default: '' }, // 'B', 'A,C', '8', 'True', 'A-P,B-Q', etc.
    solutionText: { type: String, default: '' },
    tags: { type: [String], default: [] },
    sortOrder: { type: Number, default: 0 },
    sourceBankQuestionId: { type: mongoose.Schema.Types.ObjectId, ref: 'Question' },
    contentKey: { type: String, select: false },
    isBankQuestion: { type: Boolean, default: true },
    schoolId: { type: mongoose.Schema.Types.ObjectId, ref: 'School', default: null, index: true }
  },
  { timestamps: true }
);

QuestionSchema.index({ schoolId: 1, examId: 1, contentKey: 1 }, {
  unique: true, partialFilterExpression: { contentKey: { $type: 'string' } }
});
QuestionSchema.index({ examId: 1, sourceBankQuestionId: 1 }, {
  unique: true, partialFilterExpression: { sourceBankQuestionId: { $type: 'objectId' } }
});

export default mongoose.model('Question', QuestionSchema);
