import { acquire } from './lease.js';
import { createHash, randomUUID } from 'node:crypto';
import Exam from './models/Exam.js';
import Question from './models/Question.js';

export const lockedPaperMessage = 'This paper is locked after publication. Duplicate the exam to edit its questions.';

export function serializePaperWrite(getExamId) {
  return async (req, res, next) => {
    try {
      const examId = await getExamId(req);
      if (!examId) return next();
      let unlock;
      for (let i = 0; i < 100 && !res.destroyed; i++) {
        unlock = await acquire('paper:' + examId);
        if (unlock) break;
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      if (!unlock) return res.status(409).json({ message: 'Paper is busy. Please retry.' });
      const done = () => {
        res.off('finish', done);
        res.off('close', done);
        unlock().catch(err => console.error('Paper release failed', err.message));
      };
      if (res.destroyed) return done();
      res.once('finish', done);
      res.once('close', done);
      next();
    } catch (error) {
      next(error);
    }
  };
}

export async function requireDraftPaper(examId, user) {
  if (!examId) return null;
  const filter = { _id: examId };
  if (user.schoolId) filter.schoolId = user.schoolId;
  const exam = await Exam.findOne(filter).lean();
  if (!exam) throw Object.assign(new Error('Exam not found'), { status: 404 });
  if (exam.status !== 'draft') throw Object.assign(new Error(lockedPaperMessage), { status: 409 });
  return exam;
}

const clean = value => String(value ?? '').trim().replace(/\s+/g, ' ');
const items = values => (values || []).map(item => [clean(item.key), clean(item.text)]);

export function questionKey(question) {
  const content = [
    clean(question.subject).toLowerCase(), question.questionType || 'mcq_single',
    clean(question.questionText), clean(question.passageText), clean(question.instructionText),
    items(question.options), items(question.leftColumn), items(question.rightColumn)
  ];
  return createHash('sha256').update(JSON.stringify(content)).digest('hex');
}

export function copyQuestion(question, overrides) {
  const { _id, __v, createdAt, updatedAt, contentKey, ...fields } = question;
  return { ...fields, ...overrides };
}

export async function appendQuestions(docs, filter) {
  const existing = await Question.find(filter).lean();
  const keys = new Set(existing.map(questionKey));
  const bankIds = new Set(existing.filter(q => q.sourceBankQuestionId).map(q => String(q.sourceBankQuestionId)));
  let order = existing.reduce((last, q) => Math.max(last, q.sortOrder || 0), 0);
  const inserted = [];
  for (const doc of docs) {
    const contentKey = questionKey(doc);
    const bankId = doc.sourceBankQuestionId && String(doc.sourceBankQuestionId);
    if (keys.has(contentKey) || (bankId && bankIds.has(bankId))) continue;
    try {
      const saved = await Question.create({ ...doc, sortOrder: ++order, contentKey });
      inserted.push(saved);
      keys.add(contentKey);
      if (bankId) bankIds.add(bankId);
    } catch (error) {
      if (error.code !== 11000) throw error;
      if (error.keyPattern?.questionCode) {
        // Codes are globally unique, while the same content can be reused across papers.
        const retry = await Question.create({ ...doc, questionCode: `${doc.questionCode}-${randomUUID().slice(0, 8)}`, sortOrder: order, contentKey })
          .catch(retryError => {
            if (retryError.code !== 11000) throw retryError;
          });
        if (retry) {
          inserted.push(retry);
          keys.add(contentKey);
          if (bankId) bankIds.add(bankId);
        }
      }
    }
  }
  return inserted;
}

export async function refreshPaperTotals(examId) {
  const questions = await Question.find({ examId }).select('positiveMarks').lean();
  return Exam.findByIdAndUpdate(examId, {
    totalQuestions: questions.length,
    totalMarks: questions.reduce((sum, q) => sum + (q.positiveMarks ?? 4), 0)
  }, { new: true });
}
