import Question from './models/Question.js';
import ExamAttempt from './models/ExamAttempt.js';

const reads = new Map();
export function answerKey(examId) {
  const id = String(examId);
  if (!reads.has(id)) reads.set(id, Question.find({ examId })
    .select('sectionId subject questionType positiveMarks negativeMarks numericMin numericMax correctAnswer hasPartialMarking partialMarkPerCorrect options.key options.isCorrect')
    .lean().exec().finally(() => reads.delete(id)));
  return reads.get(id);
}

export function grade(attempt, questions) {
  let obtainedMarks = 0;
  let totalMarks = 0;
  let correctCount = 0;
  let wrongCount = 0;
  let skippedCount = 0;
  let answeredCount = 0;
  const secMap = new Map();

  for (const q of questions) {
    totalMarks += Number(q.positiveMarks || 4);
    const secKey = q.sectionId || q.subject;
    if (!secMap.has(secKey)) {
      secMap.set(secKey, {
        sectionId: secKey,
        subject: q.subject,
        totalQuestions: 0,
        correctCount: 0,
        wrongCount: 0,
        skippedCount: 0,
        totalMarks: 0,
        obtainedMarks: 0,
        timeSpentSeconds: 0
      });
    }
    const s = secMap.get(secKey);
    s.totalQuestions += 1;
    s.totalMarks += Number(q.positiveMarks || 4);
  }

  const ansMap = new Map(attempt.answers.map((a) => [a.questionId.toString(), a]));
  const updatedAnswers = [];

  for (const q of questions) {
    const qIdStr = q._id.toString();
    const ans = ansMap.get(qIdStr) || {
      questionId: q._id,
      sectionId: q.sectionId || q.subject,
      subject: q.subject,
      selectedOptions: [],
      numericValue: '',
      markedForReview: false,
      visited: false,
      timeSpentSeconds: 0
    };
    const secKey = q.sectionId || q.subject;
    const s = secMap.get(secKey);
    s.timeSpentSeconds += Number(ans.timeSpentSeconds || 0);

    let isSkipped = true;
    let isCorrect = false;
    let marksAwarded = 0;
    const qt = q.questionType || 'mcq_single';

    if (qt === 'numeric' || qt === 'integer') {
      const val = String(ans.numericValue ?? '').trim();
      if (val !== '') {
        isSkipped = false;
        answeredCount += 1;
        const numVal = Number(val);
        if (
          qt === 'numeric' &&
          q.numericMin !== null &&
          q.numericMin !== undefined &&
          q.numericMax !== null &&
          q.numericMax !== undefined
        ) {
          isCorrect = Number.isFinite(numVal) && numVal >= Number(q.numericMin) && numVal <= Number(q.numericMax);
        } else {
          isCorrect = numVal === Number(q.correctAnswer) || val === String(q.correctAnswer).trim();
        }
        marksAwarded = isCorrect ? Number(q.positiveMarks || 4) : -Number(q.negativeMarks || 0);
      }
    } else if (qt === 'subjective') {
      const val = String(ans.numericValue ?? '').trim();
      if (val !== '') {
        isSkipped = false;
        answeredCount += 1;
        const manuallyGraded = typeof ans.marksAwarded === 'number' && ans.isCorrect !== null;
        isCorrect = manuallyGraded ? Boolean(ans.isCorrect) : true;
        marksAwarded = manuallyGraded ? Number(ans.marksAwarded) : Number(ans.marksAwarded || 0);
      }
    } else if (qt === 'true_false') {
      const selected = Array.isArray(ans.selectedOptions) ? ans.selectedOptions : [];
      if (selected.length > 0) {
        isSkipped = false;
        answeredCount += 1;
        isCorrect = String(selected[0]).toLowerCase() === String(q.correctAnswer).trim().toLowerCase();
        marksAwarded = isCorrect ? Number(q.positiveMarks || 2) : -Number(q.negativeMarks || 0);
      }
    } else if (qt === 'matrix') {
      const selected = Array.isArray(ans.selectedOptions) ? ans.selectedOptions : [];
      if (selected.length > 0) {
        isSkipped = false;
        answeredCount += 1;
        const targetPairs = String(q.correctAnswer || '')
          .split(',')
          .map((s) => s.trim().toUpperCase())
          .filter(Boolean)
          .sort();
        const selPairs = selected.map((s) => String(s).trim().toUpperCase()).filter(Boolean).sort();
        const exactMatch =
          targetPairs.length === selPairs.length && targetPairs.every((p, i) => p === selPairs[i]);
        if (exactMatch) {
          isCorrect = true;
          marksAwarded = Number(q.positiveMarks || 8);
        } else if (q.hasPartialMarking) {
          const wrongSelected = selPairs.some((p) => !targetPairs.includes(p));
          if (wrongSelected) {
            isCorrect = false;
            marksAwarded = -Number(q.negativeMarks || 0);
          } else {
            isCorrect = false;
            marksAwarded = selPairs.length * Number(q.partialMarkPerCorrect || 1);
          }
        } else {
          isCorrect = false;
          marksAwarded = -Number(q.negativeMarks || 0);
        }
      }
    } else {
      // mcq_single, mcq_multi, passage_qns
      const selected = Array.isArray(ans.selectedOptions) ? ans.selectedOptions : [];
      if (selected.length > 0) {
        isSkipped = false;
        answeredCount += 1;
        const correctKeys = q.options.filter((o) => o.isCorrect).map((o) => o.key).sort();
        const fallbackKeys = q.correctAnswer ? q.correctAnswer.split(',').map((k) => k.trim()).sort() : [];
        const targetKeys = correctKeys.length ? correctKeys : fallbackKeys;
        const selSorted = [...selected].sort();
        const exactMatch =
          targetKeys.length === selSorted.length && targetKeys.every((k, i) => k === selSorted[i]);

        if (exactMatch) {
          isCorrect = true;
          marksAwarded = Number(q.positiveMarks || 4);
        } else if (qt === 'mcq_multi' && q.hasPartialMarking) {
          const hasWrong = selSorted.some((k) => !targetKeys.includes(k));
          if (hasWrong) {
            isCorrect = false;
            marksAwarded = -Number(q.negativeMarks || 0);
          } else {
            isCorrect = false;
            marksAwarded = selSorted.length * Number(q.partialMarkPerCorrect || 1);
          }
        } else {
          isCorrect = false;
          marksAwarded = -Number(q.negativeMarks || 0);
        }
      }
    }

    if (isSkipped) {
      skippedCount += 1;
      s.skippedCount += 1;
    } else if (isCorrect) {
      correctCount += 1;
      s.correctCount += 1;
    } else {
      wrongCount += 1;
      s.wrongCount += 1;
    }

    obtainedMarks += marksAwarded;
    s.obtainedMarks += marksAwarded;

    updatedAnswers.push({
      ...ans.toObject ? ans.toObject() : ans,
      isCorrect: isSkipped ? null : isCorrect,
      isSkipped,
      marksAwarded
    });
  }

  return {
    answers: updatedAnswers, totalQuestions: questions.length, answeredCount,
    correctCount, wrongCount, skippedCount, totalMarks, obtainedMarks,
    accuracy: answeredCount ? Math.round(correctCount / answeredCount * 100) : 0,
    sectionSummary: Array.from(secMap.values()), status: 'evaluated',
    submittedAt: attempt.submittedAt || new Date()
  };
}

export const rankOrder = { obtainedMarks: -1, totalTimeSpentSeconds: 1, _id: 1 };
export function assignRanks(rows) {
  const ranked = rows.filter(a => ['submitted', 'evaluated'].includes(a.status));
  ranked.forEach((a, i) => {
    a.rank = i + 1;
    a.percentile = ranked.length === 1 ? 100 :
      Number(((ranked.length - 1 - i) * 100 / (ranked.length - 1)).toFixed(1));
  });
}

export async function evaluateExamAttempts(examId, { includeInProgress = false, attemptId } = {}) {
  const statuses = includeInProgress ? ['submitted', 'in_progress', 'paused'] : ['submitted'];
  const filter = attemptId ? { examId, _id: attemptId, status: { $in: ['evaluated', 'submitted'] } }
    : { examId, status: { $in: statuses } };
  const questions = await answerKey(examId);
  while (true) {
    const batch = await ExamAttempt.find(filter).limit(40).lean();
    if (!batch.length) break;
    const result = await ExamAttempt.bulkWrite(batch.map(a => ({ updateOne: {
      filter: { _id: a._id, status: a.status, updatedAt: a.updatedAt },
      update: { $set: grade(a, questions) }
    } })));
    if (attemptId && result.matchedCount) break;
  }
  const ranked = await ExamAttempt.find({ examId, status: 'evaluated' })
    .select('_id rank percentile status').sort(rankOrder).lean();
  const previous = ranked.map(a => [a.rank, a.percentile]);
  assignRanks(ranked);
  const changes = ranked.flatMap(({ _id, rank, percentile }, i) =>
    rank === previous[i][0] && percentile === previous[i][1] ? [] :
      [{ updateOne: { filter: { _id }, update: { $set: { rank, percentile } } } }]);
  if (changes.length) await ExamAttempt.bulkWrite(changes);
}
