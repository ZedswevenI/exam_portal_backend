import express from 'express';
import Exam from '../models/Exam.js';
import Question from '../models/Question.js';
import ExamAttempt from '../models/ExamAttempt.js';
import Bookmark from '../models/Bookmark.js';
import { requireAuth } from '../middleware/auth.js';
import { evaluateExamAttempts } from './admin.js';

const router = express.Router();
router.use(requireAuth);

function hasSchoolAccess(exam, user) {
  if (!exam?.schoolId || !user?.schoolId) return true;
  return exam.schoolId.toString() === user.schoolId.toString();
}

// Student Home Dashboard (matches PDF Page 2)
router.get('/dashboard', async (req, res) => {
  try {
    const examFilter = { status: { $ne: 'draft' } };
    if (req.user.schoolId) examFilter.schoolId = req.user.schoolId;
    const allExams = await Exam.find(examFilter).sort({ scheduledStart: -1, createdAt: -1 }).lean();
    const myIdStr = req.user._id.toString();
    const myBatch = req.user.batchName;
    const exams = allExams
      .filter((e) => !(e.removedStudents || []).some((id) => id.toString() === myIdStr))
      .filter((e) => !e.targetBatches?.length || !myBatch || e.targetBatches.includes(myBatch))
      .map((e) => ({
        ...e,
        isDisabledForMe: (e.disabledStudents || []).some((id) => id.toString() === myIdStr)
      }));
    const myAttempts = await ExamAttempt.find({ studentId: req.user._id }).sort({ createdAt: -1 }).lean();
    const attemptMap = new Map(myAttempts.map((a) => [a.examId.toString(), a]));

    // Next available / live / published / paused exam not yet submitted (prioritize live first)
    const eligible = exams.filter((e) => {
      const att = attemptMap.get(e._id.toString());
      const notSubmitted = !att || att.status === 'in_progress' || att.status === 'paused';
      return ['live', 'published', 'paused'].includes(e.status) && notSubmitted;
    });
    const nextTest =
      eligible.find((e) => e.status === 'live') ||
      eligible.find((e) => e.status === 'paused') ||
      eligible[0] ||
      null;

    // Last evaluated/submitted result
    const lastAttempt = myAttempts.find((a) => ['submitted', 'evaluated'].includes(a.status));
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
    const qIds = myAttempts.flatMap((a) => a.answers.map((ans) => ans.questionId));
    if (qIds.length > 0) {
      const qDocs = await Question.find({ _id: { $in: qIds } }).select('topic chapter subject').lean();
      const qDocMap = new Map(qDocs.map((q) => [q._id.toString(), q]));
      for (const att of myAttempts) {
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
      nextTest,
      lastResult,
      focusTopics,
      exams: exams.map((e) => ({
        ...e,
        myAttempt: attemptMap.get(e._id.toString()) || null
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
    const myBatch = req.user.batchName;
    const exams = allExams
      .filter((e) => !(e.removedStudents || []).some((id) => id.toString() === myIdStr))
      .filter((e) => !e.targetBatches?.length || !myBatch || e.targetBatches.includes(myBatch))
      .map((e) => ({
        ...e,
        isDisabledForMe: (e.disabledStudents || []).some((id) => id.toString() === myIdStr)
      }));
    const attempts = await ExamAttempt.find({ studentId: req.user._id }).select('-answers -violations').lean();
    const attemptMap = new Map(attempts.map((a) => [a.examId.toString(), a]));
    res.json({
      exams: exams.map((e) => ({
        ...e,
        myAttempt: attemptMap.get(e._id.toString()) || null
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
    if (!['live', 'published'].includes(exam.status)) {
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

    const { password: _pwd, ...safeExam } = exam;

    const questions = await Question.find({ examId: exam._id })
      .sort({ sortOrder: 1, createdAt: 1 })
      .select('-correctAnswer -solutionText -options.isCorrect')
      .lean();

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

    res.json({ exam: safeExam, questions, attempt });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// Save Answer & Sync Timer (also checks if admin paused the exam!)
router.post('/exams/:id/answer', async (req, res) => {
  try {
    const exam = await Exam.findById(req.params.id).select('status schoolId disabledStudents removedStudents').lean();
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
    if (['ended', 'result_published'].includes(exam.status)) {
      return res.status(400).json({ ended: true, message: 'Exam has ended.' });
    }

    const { questionId, selectedOptions, numericValue, markedForReview, visited, timeSpentSeconds, timeRemainingSeconds } = req.body || {};
    const attempt = await ExamAttempt.findOne({ examId: req.params.id, studentId: req.user._id });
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

    if (typeof timeRemainingSeconds === 'number') {
      attempt.timeRemainingSeconds = timeRemainingSeconds;
    }

    if (questionId) {
      const idx = attempt.answers.findIndex((a) => a.questionId.toString() === questionId);
      if (idx >= 0) {
        if (selectedOptions !== undefined) attempt.answers[idx].selectedOptions = selectedOptions;
        if (numericValue !== undefined) attempt.answers[idx].numericValue = numericValue;
        if (markedForReview !== undefined) attempt.answers[idx].markedForReview = markedForReview;
        if (visited !== undefined) attempt.answers[idx].visited = visited;
        if (typeof timeSpentSeconds === 'number') attempt.answers[idx].timeSpentSeconds = timeSpentSeconds;
      }
    }

    await attempt.save();
    res.json({ ok: true, examStatus: exam.status });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// Log proctoring violation / illegal move
// tab_switch / window_blur -> lock immediately on 1st occurrence
// fullscreen_exit -> 1st = warning, 2nd+ = lock exam until Admin resumes
router.post('/exams/:id/violation', async (req, res) => {
  try {
    const { type = 'tab_switch', detail = '' } = req.body || {};
    const attempt = await ExamAttempt.findOne({
      examId: req.params.id,
      studentId: req.user._id,
      status: { $in: ['in_progress', 'paused'] }
    });
    if (!attempt) return res.status(200).json({ ok: false });

    attempt.violations.push({ type, detail, timestamp: new Date() });
    attempt.violationCount = attempt.violations.length;
    const isTabOrBlur = type === 'tab_switch' || type === 'window_blur';
    const locked = isTabOrBlur || attempt.violationCount >= 2;
    if (locked) {
      attempt.status = 'paused';
    }
    await attempt.save();
    res.json({ ok: true, violationCount: attempt.violationCount, locked, reason: type });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// Check whether student's locked attempt has been resumed by Admin
router.get('/exams/:id/status', async (req, res) => {
  try {
    const [exam, attempt] = await Promise.all([
      Exam.findById(req.params.id).select('status').lean(),
      ExamAttempt.findOne({ examId: req.params.id, studentId: req.user._id }).select('status violationCount').lean()
    ]);
    res.json({
      examStatus: exam?.status || null,
      attemptStatus: attempt?.status || null,
      violationCount: attempt?.violationCount || 0
    });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// Submit Exam
router.post('/exams/:id/submit', async (req, res) => {
  try {
    const { answers, timeRemainingSeconds } = req.body || {};
    const attempt = await ExamAttempt.findOne({ examId: req.params.id, studentId: req.user._id });
    if (!attempt) return res.status(404).json({ message: 'Attempt not found' });
    if (attempt.status === 'paused') {
      return res.status(423).json({
        studentLocked: true,
        message: 'Your exam is locked. Waiting for Administrator to resume.'
      });
    }

    if (Array.isArray(answers)) {
      const incomingMap = new Map(answers.map((a) => [String(a.questionId), a]));
      attempt.answers = attempt.answers.map((existing) => {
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

    attempt.status = 'submitted';
    attempt.submittedAt = new Date();
    if (typeof timeRemainingSeconds === 'number') {
      attempt.timeRemainingSeconds = timeRemainingSeconds;
    }
    await attempt.save();

    await evaluateExamAttempts(req.params.id);
    const evaluated = await ExamAttempt.findById(attempt._id).lean();
    res.json({ attempt: evaluated });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// Detailed Result & Analysis (matches PDF Page 6)
router.get('/exams/:id/result', async (req, res) => {
  try {
    const exam = await Exam.findById(req.params.id).lean();
    if (!exam || !hasSchoolAccess(exam, req.user)) return res.status(404).json({ message: 'Exam not found' });

    const attemptDoc = await ExamAttempt.findOne({ examId: exam._id, studentId: req.user._id }).lean();
    if (!attemptDoc && exam.status !== 'result_published') {
      return res.status(404).json({ message: 'No attempt found for this exam' });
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

// Practice questions (PYQ / Topic-wise / Custom)
router.get('/practice', async (req, res) => {
  try {
    const { subject, topic, difficulty, limit = 10 } = req.query;
    const filter = {};
    if (req.user.schoolId) filter.schoolId = req.user.schoolId;
    if (subject) filter.subject = subject;
    if (topic) filter.topic = { $regex: String(topic).slice(0, 100), $options: 'i' };
    if (difficulty) filter.difficulty = difficulty;
    const safeLimit = Math.min(50, Math.max(1, Number(limit) || 10));
    const questions = await Question.find(filter).limit(safeLimit).lean();
    res.json({ questions });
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
      .populate('examId', 'examName examCode examCategory')
      .lean();

    const items = bookmarks
      .filter((b) => b.questionId)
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
    const { questionId, examId } = req.body || {};
    if (!questionId) return res.status(400).json({ message: 'questionId is required' });

    const existing = await Bookmark.findOne({ studentId: req.user._id, questionId });
    if (existing) {
      await Bookmark.deleteOne({ _id: existing._id });
      return res.json({ bookmarked: false });
    }

    const q = await Question.findById(questionId).select('subject examId').lean();
    if (!q) return res.status(404).json({ message: 'Question not found' });

    await Bookmark.create({
      studentId: req.user._id,
      questionId,
      examId: examId || q.examId || null,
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
