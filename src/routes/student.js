import { eligible as hasSchoolAccess } from '../assignments.js';
import express from 'express';
import Exam from '../models/Exam.js';
import Question from '../models/Question.js';
import ExamAttempt from '../models/ExamAttempt.js';
import Bookmark from '../models/Bookmark.js';
import { requireAuth } from '../middleware/auth.js';
import { grade, answerKey } from '../grading.js';

// Coalesce concurrent starts without retaining papers between request waves.
const paperReads = new Map();
function studentPaper(examId) {
  const key = String(examId);
  if (!paperReads.has(key)) paperReads.set(key, Question.find({ examId })
    .sort({ sortOrder: 1, createdAt: 1 })
    .select('-correctAnswer -solutionText -options.isCorrect -options.partialMark -numericMin -numericMax')
    .lean().exec().finally(() => paperReads.delete(key)));
  return paperReads.get(key);
}

const router = express.Router();
router.use(requireAuth, (req, res, next) => {
  if (req.user.role !== 'student' || !req.user.schoolId) {
    return res.status(403).json({ message: 'A school student account is required.' });
  }
  next();
});

function attemptSummary(exam, attempt) {
  if (!attempt) return null;
  const { status, submittedAt, timeRemainingSeconds, obtainedMarks, totalMarks } = attempt;
  if (exam.status === 'result_published') return { status, submittedAt, obtainedMarks, totalMarks };
  return { status: status === 'evaluated' ? 'submitted' : status, submittedAt, timeRemainingSeconds };
}

async function completedExams(user) {
  const ids = await ExamAttempt.distinct('examId', { studentId: user._id, status: { $in: ['submitted', 'evaluated'] } });
  return new Set(ids.map(String));
}

async function canReview(exam, user) {
  if (!exam || String(exam.schoolId) !== String(user.schoolId)) return false;
  return hasSchoolAccess(exam, user) || await ExamAttempt.exists({
    studentId: user._id, examId: exam._id, status: { $in: ['submitted', 'evaluated'] }
  });
}

// Student Home Dashboard (matches PDF Page 2)
router.get('/dashboard', async (req, res) => {
  try {
    const examFilter = { status: { $ne: 'draft' } };
    if (req.user.schoolId) examFilter.schoolId = req.user.schoolId;
    const allExams = await Exam.find(examFilter).sort({ scheduledStart: -1, createdAt: -1 }).lean();
    const myIdStr = req.user._id.toString();
    const history = await completedExams(req.user);
    const exams = allExams
      .filter((e) => !(e.removedStudents || []).some((id) => id.toString() === myIdStr))
      .filter(e => hasSchoolAccess(e, req.user) || history.has(String(e._id)))
      .map((e) => ({
        ...e,
        password: undefined, disabledStudents: undefined, removedStudents: undefined,
        isDisabledForMe: (e.disabledStudents || []).some((id) => id.toString() === myIdStr)
      }));
    const myAttempts = await ExamAttempt.find({ studentId: req.user._id }).sort({ createdAt: -1 }).lean();
    const attemptMap = new Map(myAttempts.map((a) => [a.examId.toString(), a]));

    // Next available / live / published / paused exam not yet submitted (prioritize live first)
    const eligible = exams.filter((e) => {
      const att = attemptMap.get(e._id.toString());
      const notSubmitted = !att || att.status === 'in_progress' || att.status === 'paused';
      return !e.isDisabledForMe && ['live', 'published', 'paused'].includes(e.status) && notSubmitted;
    });
    const nextTest =
      eligible.find(e => e.status === 'live' && attemptMap.has(String(e._id))) ||
      eligible.find((e) => e.status === 'live') ||
      eligible.find((e) => e.status === 'paused') ||
      eligible.sort((a,b) => new Date(a.scheduledStart) - new Date(b.scheduledStart))[0] ||
      null;

    const publishedIds = new Set(exams.filter(e => e.status === 'result_published').map(e => String(e._id)));
    const publishedAttempts = myAttempts.filter(a => publishedIds.has(String(a.examId)));
    const lastAttempt = publishedAttempts.find((a) => ['submitted', 'evaluated'].includes(a.status));
    let lastResult = null;
    if (lastAttempt) {
      const ex = exams.find((e) => e._id.toString() === lastAttempt.examId.toString());
      const totalParticipants = await ExamAttempt.countDocuments({
        examId: lastAttempt.examId,
        status: { $in: ['submitted', 'evaluated'] }
      });
      lastResult = {
        examId: lastAttempt.examId,
        examName: ex?.examName || 'Mock Test',
        obtainedMarks: lastAttempt.obtainedMarks,
        totalMarks: lastAttempt.totalMarks || ex?.totalMarks || 300,
        rank: lastAttempt.rank || 1,
        totalParticipants: totalParticipants || 1,
        percentile: lastAttempt.percentile ?? 0,
        accuracy: lastAttempt.accuracy || 0,
        sectionSummary: lastAttempt.sectionSummary || []
      };
    }

    // Compute focus topics (lowest accuracy topics across my attempts)
    const topicStats = new Map();
    const qIds = publishedAttempts.flatMap((a) => a.answers.map((ans) => ans.questionId));
    if (qIds.length > 0) {
      const qDocs = await Question.find({ _id: { $in: qIds } }).select('topic chapter subject').lean();
      const qDocMap = new Map(qDocs.map((q) => [q._id.toString(), q]));
      for (const att of publishedAttempts) {
        for (const ans of att.answers) {
          if (ans.isSkipped) continue;
          const q = qDocMap.get(ans.questionId.toString());
          if (!q || !q.topic) continue;
          if (!topicStats.has(q.topic)) {
            topicStats.set(q.topic, { topic: q.topic, chapter: q.chapter, subject: q.subject, attempted: 0, correct: 0 });
          }
          const st = topicStats.get(q.topic);
          st.attempted += 1;
          if (ans.isCorrect) st.correct += 1;
        }
      }
    }
    const focusTopics = Array.from(topicStats.values())
      .map((t) => ({ ...t, accuracy: Math.round((t.correct / t.attempted) * 100) }))
      .sort((a, b) => a.accuracy - b.accuracy)
      .slice(0, 4);

    res.json({
      student: req.user,
      nextTest: nextTest && { ...nextTest, myAttempt: attemptSummary(nextTest, attemptMap.get(String(nextTest._id))) },
      lastResult,
      focusTopics,
      exams: exams.map((e) => ({
        ...e,
        myAttempt: attemptSummary(e, attemptMap.get(e._id.toString()))
      }))
    });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// List Exams for Student
router.get('/exams', async (req, res) => {
  try {
    const examFilter = { status: { $ne: 'draft' } };
    if (req.user.schoolId) examFilter.schoolId = req.user.schoolId;
    const allExams = await Exam.find(examFilter).sort({ createdAt: -1 }).lean();
    const myIdStr = req.user._id.toString();
    const history = await completedExams(req.user);
    const exams = allExams
      .filter((e) => !(e.removedStudents || []).some((id) => id.toString() === myIdStr))
      .filter(e => hasSchoolAccess(e, req.user) || history.has(String(e._id)))
      .map((e) => ({
        ...e,
        password: undefined, disabledStudents: undefined, removedStudents: undefined,
        isDisabledForMe: (e.disabledStudents || []).some((id) => id.toString() === myIdStr)
      }));
    const attempts = await ExamAttempt.find({ studentId: req.user._id }).select('-answers -violations').lean();
    const attemptMap = new Map(attempts.map((a) => [a.examId.toString(), a]));
    res.json({
      exams: exams.map((e) => ({
        ...e,
        myAttempt: attemptSummary(e, attemptMap.get(e._id.toString()))
      }))
    });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// Start or Resume CBT Exam
router.post('/exams/:id/start', async (req, res) => {
  try {
    const exam = await Exam.findById(req.params.id).lean();
    if (!exam || !hasSchoolAccess(exam, req.user)) return res.status(404).json({ message: 'Exam not found' });

    const myIdStr = req.user._id.toString();
    if ((exam.removedStudents || []).some((id) => id.toString() === myIdStr)) {
      return res.status(403).json({ removed: true, message: 'You have been removed from this examination by the Administrator.' });
    }
    if ((exam.disabledStudents || []).some((id) => id.toString() === myIdStr)) {
      return res.status(403).json({ disabledForStudent: true, message: 'Your access to this examination has been disabled by the Administrator.' });
    }

    if (exam.status === 'paused') {
      return res.status(423).json({
        paused: true,
        message: 'This examination has been paused by the Administrator. Please wait until it is resumed.'
      });
    }
    if (exam.status !== 'live' || (exam.scheduledEnd && exam.scheduledEnd <= new Date())) {
      return res.status(400).json({ message: `Exam is currently ${exam.status} and cannot be attempted.` });
    }

    let attempt = await ExamAttempt.findOne({ examId: exam._id, studentId: req.user._id });
    if (attempt && ['submitted', 'evaluated'].includes(attempt.status)) {
      return res.status(400).json({ alreadySubmitted: true, message: 'You have already submitted this examination.' });
    }
    if (attempt && attempt.status === 'paused') {
      return res.status(423).json({
        studentLocked: true,
        message: 'Your exam is locked due to screen-lock violations. Ask your Administrator to resume it.'
      });
    }

    if (!attempt && exam.password && String(exam.password).trim() !== '') {
      const provided = String(req.body?.passcode || '').trim();
      if (provided !== String(exam.password).trim()) {
        return res.status(403).json({
          requiresPasscode: true,
          message: provided ? 'Incorrect exam passcode.' : 'This exam requires an access passcode.'
        });
      }
    }

    const { password: _pwd, disabledStudents, removedStudents, ...safeExam } = exam;

    const questions = await studentPaper(exam._id);

    if (!attempt) {
      try {
        attempt = await ExamAttempt.create({
          examId: exam._id,
          studentId: req.user._id,
          status: 'in_progress',
          startedAt: new Date(),
          timeRemainingSeconds: (exam.durationMinutes || 180) * 60,
          totalQuestions: questions.length,
          totalMarks: exam.totalMarks || questions.length * 4,
          answers: questions.map((q) => ({
            questionId: q._id,
            sectionId: q.sectionId || q.subject,
            subject: q.subject,
            selectedOptions: [],
            numericValue: '',
            markedForReview: false,
            visited: false,
            timeSpentSeconds: 0
          }))
        });
      } catch (createErr) {
        if (createErr.code === 11000) {
          attempt = await ExamAttempt.findOne({ examId: exam._id, studentId: req.user._id });
        } else {
          throw createErr;
        }
      }
    }

    res.json({ exam: safeExam, questions, attempt: {
      ...attemptSummary(exam, attempt),
      attemptId: attempt._id,
      violationCount: attempt.violationCount,
      proctoringRound: attempt.proctoringRound || 0,
      answers: attempt.answers.map(({ questionId, selectedOptions, numericValue, markedForReview, visited, timeSpentSeconds }) =>
        ({ questionId, selectedOptions, numericValue, markedForReview, visited, timeSpentSeconds }))
    } });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// Save Answer & Sync Timer (also checks if admin paused the exam!)
router.post('/exams/:id/answer', async (req, res) => {
  try {
    const exam = await Exam.findById(req.params.id).select('status schoolId disabledStudents removedStudents classNo examCategory targetBatches').lean();
    if (!exam || !hasSchoolAccess(exam, req.user)) return res.status(404).json({ message: 'Exam not found' });

    const myIdStr = req.user._id.toString();
    if ((exam.removedStudents || []).some((id) => id.toString() === myIdStr)) {
      return res.status(403).json({ removed: true, message: 'You have been removed from this examination by the Administrator.' });
    }
    if ((exam.disabledStudents || []).some((id) => id.toString() === myIdStr)) {
      return res.status(403).json({ disabledForStudent: true, message: 'Your access to this examination has been disabled by the Administrator.' });
    }

    if (exam.status === 'paused') {
      return res.status(423).json({
        paused: true,
        message: 'Exam has been paused by the Administrator.'
      });
    }
    if (exam.status !== 'live') {
      return res.status(409).json({ ended: ['ended', 'result_published'].includes(exam.status), message: 'Exam is not live.' });
    }

    const { timeRemainingSeconds, answers } = req.body || {};
    const changes = answers ?? (req.body?.questionId ? [req.body] : []);
    if (!Array.isArray(changes)) return res.status(400).json({ message: 'Invalid answer batch.' });
    const attempt = await ExamAttempt.findOne({ examId: req.params.id, studentId: req.user._id })
      .select('status proctoringRound answers.questionId').lean();
    if (!attempt) return res.status(404).json({ message: 'Attempt not found' });
    if (attempt.status === 'paused') {
      return res.status(423).json({
        studentLocked: true,
        message: 'Your exam is locked. Waiting for Administrator to resume.'
      });
    }
    if (['submitted', 'evaluated'].includes(attempt.status)) {
      return res.status(409).json({
        forceSubmitted: true,
        message: 'Your examination was submitted by the Administrator.'
      });
    }

    const set = {};
    const positions = new Map(attempt.answers.map((a, i) => [String(a.questionId), i]));
    const guards = {};
    for (const change of changes) {
      const i = positions.get(change?.questionId);
      if (i === undefined) return res.status(400).json({ message: 'Question is not in this attempt.' });
      const prefix = 'answers.' + i + '.';
      guards[prefix + 'questionId'] = change.questionId;
      if (Array.isArray(change.selectedOptions)) set[prefix + 'selectedOptions'] = change.selectedOptions;
      if (typeof change.numericValue === 'string') set[prefix + 'numericValue'] = change.numericValue;
      if (typeof change.markedForReview === 'boolean') set[prefix + 'markedForReview'] = change.markedForReview;
      if (typeof change.visited === 'boolean') set[prefix + 'visited'] = change.visited;
      if (Number.isFinite(change.timeSpentSeconds)) set[prefix + 'timeSpentSeconds'] = Math.max(0, Math.floor(change.timeSpentSeconds));
    }

    const round = attempt.proctoringRound || 0;
    if (req.body?.proctoringRound !== undefined && req.body.proctoringRound !== round) {
      return res.status(409).json({ staleRound: true, message: 'The attempt was resumed. Retrying with its current state.' });
    }
    const filter = { _id: attempt._id, status: 'in_progress', $expr: { $eq: [{ $ifNull: ['$proctoringRound', 0] }, round] } };
    Object.assign(filter, guards);
    const update = { $set: { ...set, updatedAt: new Date() } };
    if (Number.isFinite(timeRemainingSeconds)) update.$min = { timeRemainingSeconds: Math.max(0, Math.floor(timeRemainingSeconds)) };
    const saved = await ExamAttempt.updateOne(filter, update);
    if (!saved.matchedCount) return res.status(409).json({ staleRound: true, message: 'Attempt state changed. Rechecking status.' });
    res.json({ ok: true, examStatus: exam.status });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// Log proctoring violation / illegal move
// tab_switch / window_blur -> lock immediately on 1st occurrence
// Only the initial round allows one fullscreen or clipboard warning.
router.post('/exams/:id/violation', async (req, res) => {
  try {
    const exam = await Exam.findById(req.params.id).lean();
    if (!exam || !hasSchoolAccess(exam, req.user)) return res.status(404).json({ message: 'Exam not found' });
    const { type, detail = '', eventId, proctoringRound } = req.body || {};
    if (!['tab_switch', 'fullscreen_exit', 'window_blur', 'copy_paste'].includes(type)) {
      return res.status(400).json({ message: 'Unknown proctoring event' });
    }
    const filter = { examId: exam._id, studentId: req.user._id };
    const attempt = await ExamAttempt.findOne(filter).lean();
    if (!attempt) return res.status(404).json({ message: 'Attempt not found' });
    const round = attempt.proctoringRound || 0;
    if (exam.status !== 'live' || proctoringRound !== undefined && proctoringRound !== round) {
      return res.json({ ok: false, proctoringRound: round, violationCount: attempt.violationCount });
    }
    const event = { type, detail: String(detail).slice(0, 200), timestamp: new Date() };
    if (typeof eventId === 'string' && eventId.length <= 80) {
      event.eventId = eventId;
      filter['violations.eventId'] = { $ne: eventId };
    }
    const lockImmediately = round > 0 || type === 'tab_switch' || type === 'window_blur';
    filter.status = 'in_progress';
    filter.$expr = { $eq: [{ $ifNull: ['$proctoringRound', 0] }, round] };
    const updated = await ExamAttempt.findOneAndUpdate(filter, [
      { $set: {
        violations: { $concatArrays: [{ $ifNull: ['$violations', []] }, [{ $literal: event }]] },
        violationCount: { $add: [{ $ifNull: ['$violationCount', 0] }, 1] }
      } },
      { $set: { status: { $cond: [
        lockImmediately || { $gte: ['$violationCount', 2] },
        'paused', 'in_progress'
      ] } } }
    ], { new: true }).lean();
    const latest = updated || await ExamAttempt.findById(attempt._id).lean() || attempt;
    res.json({ ok: Boolean(updated), violationCount: latest.violationCount, locked: latest.status === 'paused',
      proctoringRound: latest.proctoringRound || 0 });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// Check whether student's locked attempt has been resumed by Admin
router.get('/exams/:id/status', async (req, res) => {
  try {
    const [exam, attempt] = await Promise.all([
      Exam.findById(req.params.id).select('status schoolId targetBatches classNo examCategory removedStudents disabledStudents').lean(),
      ExamAttempt.findOne({ examId: req.params.id, studentId: req.user._id }).select('status violationCount proctoringRound timeRemainingSeconds').lean()
    ]);
    if (!exam || exam.status === 'draft' || !hasSchoolAccess(exam, req.user)) {
      return res.status(404).json({ message: 'Exam not found' });
    }
    if ((exam.disabledStudents || []).some(id => String(id) === String(req.user._id))) {
      return res.status(403).json({ disabledForStudent: true, message: 'Your access to this examination has been disabled by the Administrator.' });
    }
    res.json({
      examStatus: exam.status,
      attemptStatus: attemptSummary(exam, attempt)?.status || null,
      proctoringRound: attempt?.proctoringRound || 0,
      timeRemainingSeconds: attempt?.timeRemainingSeconds,
      violationCount: attempt?.violationCount || 0
    });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// Submit Exam
router.post('/exams/:id/submit', async (req, res) => {
  try {
    const exam = await Exam.findById(req.params.id).lean();
    if (!exam || !hasSchoolAccess(exam, req.user)) return res.status(404).json({ message: 'Exam not found' });
    if (exam.status === 'paused') return res.status(423).json({ message: 'Exam is paused' });
    if (exam.status !== 'live') return res.status(409).json({ ended: ['ended', 'result_published'].includes(exam.status), message: 'Exam is closed' });
    if ([...(exam.disabledStudents || []), ...(exam.removedStudents || [])].some(id => String(id) === String(req.user._id))) {
      return res.status(403).json({ message: 'Exam access disabled' });
    }
    const { answers, timeRemainingSeconds } = req.body || {};
    const attempt = await ExamAttempt.findOne({ examId: req.params.id, studentId: req.user._id });
    if (!attempt) return res.status(404).json({ message: 'Attempt not found' });
    if (attempt.status === 'paused') {
      return res.status(423).json({
        studentLocked: true,
        message: 'Your exam is locked. Waiting for Administrator to resume.'
      });
    }

    if (attempt.status !== 'in_progress') return res.status(409).json({ forceSubmitted: true, message: 'Already submitted' });
    const round = attempt.proctoringRound || 0;
    if (req.body?.proctoringRound !== undefined && req.body.proctoringRound !== round) {
      return res.status(409).json({ staleRound: true, message: 'Attempt state changed. Rechecking status.' });
    }

    const update = { $set: { status: 'submitted', submittedAt: new Date() } };
    if (Array.isArray(answers)) {
      const incomingMap = new Map(answers.map((a) => [String(a.questionId), a]));
      update.$set.answers = attempt.answers.map((existing) => {
        const inc = incomingMap.get(existing.questionId.toString());
        if (!inc) return existing;
        return {
          ...existing.toObject(),
          selectedOptions: inc.selectedOptions ?? existing.selectedOptions,
          numericValue: inc.numericValue ?? existing.numericValue,
          markedForReview: inc.markedForReview ?? existing.markedForReview,
          visited: inc.visited ?? existing.visited,
          timeSpentSeconds: inc.timeSpentSeconds ?? existing.timeSpentSeconds
        };
      });
    }

    if (Number.isFinite(timeRemainingSeconds)) {
      update.$min = { timeRemainingSeconds: Math.max(0, Math.floor(timeRemainingSeconds)) };
    }
    update.$set = grade({ answers: update.$set.answers || attempt.answers }, await answerKey(exam._id));
    const submitted = await ExamAttempt.findOneAndUpdate(
      { _id: attempt._id, status: 'in_progress', $expr: { $eq: [{ $ifNull: ['$proctoringRound', 0] }, round] } },
      update, { new: true }
    ).select('submittedAt').lean();
    if (!submitted) return res.status(409).json({ staleRound: true, message: 'Attempt state changed. Rechecking status.' });

    res.json({ attempt: { status: 'submitted', submittedAt: submitted.submittedAt } });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// Detailed Result & Analysis (matches PDF Page 6)
router.get('/exams/:id/result', async (req, res) => {
  try {
    const exam = await Exam.findById(req.params.id).lean();
    if (!await canReview(exam, req.user)) return res.status(404).json({ message: 'Exam not found' });

    delete exam.password;
    delete exam.disabledStudents;
    delete exam.removedStudents;
    const attemptDoc = await ExamAttempt.findOne({ examId: exam._id, studentId: req.user._id }).lean();
    if (!attemptDoc && exam.status !== 'result_published') {
      return res.status(404).json({ message: 'No attempt found for this exam' });
    }
    if (exam.status !== 'result_published') {
      if (!['submitted', 'evaluated'].includes(attemptDoc.status)) {
        return res.status(409).json({ message: 'Exam not submitted yet' });
      }
      const questions = await Question.find({ examId: exam._id })
        .select('questionText subject options.key options.text passageText leftColumn rightColumn')
        .sort({ sortOrder: 1, createdAt: 1 }).lean();
      const byId = new Map(attemptDoc.answers.map(a => [String(a.questionId), a]));
      return res.json({
        pendingPublication: true,
        examName: exam.examName,
        responses: questions.map(q => {
          const answer = byId.get(String(q._id));
          return { ...q, selectedOptions: answer?.selectedOptions || [], numericValue: answer?.numericValue ?? '' };
        })
      });
    }
    const attempt = attemptDoc || {
      examId: exam._id,
      studentId: req.user._id,
      status: 'evaluated',
      answers: [],
      totalQuestions: exam.totalQuestions || 0,
      answeredCount: 0,
      correctCount: 0,
      wrongCount: 0,
      skippedCount: exam.totalQuestions || 0,
      totalMarks: exam.totalMarks || 0,
      obtainedMarks: 0,
      accuracy: 0,
      percentile: 0,
      rank: null,
      sectionSummary: []
    };

    const allAttempts = await ExamAttempt.find({ examId: exam._id, status: { $in: ['submitted', 'evaluated'] } })
      .select('studentId obtainedMarks totalMarks rank percentile accuracy')
      .populate('studentId', 'name rollNo batchName classLevel')
      .sort({ obtainedMarks: -1 })
      .lean();

    const leaderboard = allAttempts.map((a, idx) => ({
      rank: a.rank || idx + 1,
      studentId: a.studentId?._id || a.studentId,
      studentName: a.studentId?.name || 'Student',
      rollNo: a.studentId?.rollNo || '',
      batchName: a.studentId?.batchName || '',
      obtainedMarks: a.obtainedMarks || 0,
      totalMarks: a.totalMarks || exam.totalMarks || 0,
      percentile: a.percentile || 0,
      accuracy: a.accuracy || 0
    }));

    const scores = allAttempts.map((a) => a.obtainedMarks).sort((a, b) => a - b);
    const schoolMedian = scores.length ? scores[Math.floor(scores.length / 2)] : attempt.obtainedMarks;
    const top10Idx = Math.max(0, Math.floor(scores.length * 0.9));
    const top10Threshold = scores.length ? scores[top10Idx] : attempt.obtainedMarks;

    const [questions, myBookmarks] = await Promise.all([
      Question.find({ examId: exam._id }).sort({ sortOrder: 1 }).lean(),
      Bookmark.find({ studentId: req.user._id }).select('questionId').lean()
    ]);
    const bookmarkedSet = new Set(myBookmarks.map((b) => b.questionId.toString()));

    const detailedQuestions = questions.map((q, index) => {
      const ans = attempt.answers.find((a) => a.questionId.toString() === q._id.toString());
      return {
        qNo: index + 1,
        ...q,
        isBookmarked: bookmarkedSet.has(q._id.toString()),
        studentAnswer: ans?.selectedOptions?.length ? ans.selectedOptions.join(', ') : (ans?.numericValue || ''),
        isCorrect: ans?.isCorrect ?? null,
        isSkipped: ans?.isSkipped ?? true,
        marksAwarded: ans?.marksAwarded ?? 0,
        timeSpentSeconds: ans?.timeSpentSeconds ?? 0
      };
    });

    const slowestQuestions = [...detailedQuestions]
      .filter((q) => q.timeSpentSeconds > 0)
      .sort((a, b) => b.timeSpentSeconds - a.timeSpentSeconds)
      .slice(0, 4);

    const topicsToFix = detailedQuestions
      .filter((q) => q.isCorrect === false && q.topic)
      .reduce((acc, q) => {
        const existing = acc.find((item) => item.topic === q.topic);
        if (existing) {
          existing.wrongQNos.push(`Q${q.qNo}`);
        } else {
          acc.push({ topic: q.topic, chapter: q.chapter, subject: q.subject, wrongQNos: [`Q${q.qNo}`] });
        }
        return acc;
      }, [])
      .slice(0, 4);

    res.json({
      exam,
      attempt,
      student: {
        _id: req.user._id,
        name: req.user.name,
        rollNo: req.user.rollNo,
        batchName: req.user.batchName,
        classLevel: req.user.classLevel
      },
      leaderboard,
      benchmarks: {
        you: attempt.obtainedMarks,
        top10Threshold,
        schoolMedian,
        totalParticipants: allAttempts.length
      },
      detailedQuestions,
      slowestQuestions,
      topicsToFix
    });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// Bookmarked questions for revision (subject-wise)
router.get('/bookmarks', async (req, res) => {
  try {
    const bookmarks = await Bookmark.find({ studentId: req.user._id })
      .sort({ createdAt: -1 })
      .populate('questionId')
      .populate({
        path: 'examId',
        match: { status: 'result_published', schoolId: req.user.schoolId },
        select: 'examName examCode examCategory'
      })
      .lean();

    const items = bookmarks
      .filter(b => b.examId && b.questionId && String(b.questionId.examId) === String(b.examId._id))
      .map((b) => ({
        _id: b._id,
        bookmarkedAt: b.createdAt,
        exam: b.examId || null,
        question: b.questionId,
        subject: b.subject || b.questionId.subject || 'General'
      }));

    res.json({ bookmarks: items });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// Toggle bookmark on a question
router.post('/bookmarks/toggle', async (req, res) => {
  try {
    const { questionId } = req.body || {};
    if (!questionId) return res.status(400).json({ message: 'questionId is required' });

    const existing = await Bookmark.findOne({ studentId: req.user._id, questionId });
    if (existing) {
      await Bookmark.deleteOne({ _id: existing._id });
      return res.json({ bookmarked: false });
    }

    const q = await Question.findById(questionId).select('subject examId').lean();
    const source = q?.examId && await Exam.findById(q.examId).lean();
    if (!source || source.status !== 'result_published' || !await canReview(source, req.user)) {
      return res.status(404).json({ message: 'Published question not found' });
    }

    await Bookmark.create({
      studentId: req.user._id,
      questionId,
      examId: q.examId,
      subject: q.subject || ''
    });

    res.json({ bookmarked: true });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// Remove bookmark
router.delete('/bookmarks/:questionId', async (req, res) => {
  try {
    await Bookmark.deleteOne({ studentId: req.user._id, questionId: req.params.questionId });
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

export default router;
