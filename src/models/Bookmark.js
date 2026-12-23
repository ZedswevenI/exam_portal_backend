import mongoose from 'mongoose';

const BookmarkSchema = new mongoose.Schema(
  {
    studentId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    questionId: { type: mongoose.Schema.Types.ObjectId, ref: 'Question', required: true },
    examId: { type: mongoose.Schema.Types.ObjectId, ref: 'Exam', default: null },
    subject: { type: String, trim: true, default: '' }
  },
  { timestamps: true }
);

BookmarkSchema.index({ studentId: 1, questionId: 1 }, { unique: true });

export default mongoose.model('Bookmark', BookmarkSchema);
