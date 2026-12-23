import express from 'express';
import bcrypt from 'bcryptjs';
import Exam from '../models/Exam.js';
import Question from '../models/Question.js';
import ExamAttempt from '../models/ExamAttempt.js';
import User from '../models/User.js';
import Batch from '../models/Batch.js';
import Category from '../models/Category.js';
import Subject from '../models/Subject.js';
import { requireAuth, requireAdmin } from '../middleware/auth.js';

const router = express.Router();
router.use(requireAuth, requireAdmin);

function hasSchoolAccess(doc, user) {
  if (!doc?.schoolId || !user?.schoolId) return true;
  return doc.schoolId.toString() === user.schoolId.toString();
}

// Helper: evaluate an exam's attempts & compute ranks/percentiles
export async function evaluateExamAttempts(examId, { includeInProgress = false } = {}) {
  const questions = await Question.find({ examId }).lean();
  const statuses = includeInProgress ? ['submitted', 'evaluated', 'in_progress'] : ['submitted', 'evaluated'];
  const attempts = await ExamAttempt.find({ examId, status: { $in: statuses } });

  for (const attempt of attempts) {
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

    attempt.answers = updatedAnswers;
    attempt.totalQuestions = questions.length;
    attempt.answeredCount = answeredCount;
    attempt.correctCount = correctCount;
    attempt.wrongCount = wrongCount;
    attempt.skippedCount = skippedCount;
    attempt.totalMarks = totalMarks;
    attempt.obtainedMarks = obtainedMarks;
    attempt.accuracy = answeredCount > 0 ? Math.round((correctCount / answeredCount) * 100) : 0;
    attempt.sectionSummary = Array.from(secMap.values());
    attempt.status = 'evaluated';
    if (!attempt.submittedAt) attempt.submittedAt = new Date();
    await attempt.save();
  }

  // Compute Ranks & Percentiles in a single bulkWrite
  const ranked = await ExamAttempt.find({ examId, status: { $in: ['submitted', 'evaluated'] } })
    .select('_id obtainedMarks totalTimeSpentSeconds')
    .sort({ obtainedMarks: -1, totalTimeSpentSeconds: 1 })
    .lean();
  const totalParticipants = ranked.length;
  if (totalParticipants > 0) {
    const bulkOps = ranked.map((a, i) => ({
      updateOne: {
        filter: { _id: a._id },
        update: {
          $set: {
            rank: i + 1,
            percentile:
              totalParticipants > 1
                ? Number((((totalParticipants - 1 - i) / (totalParticipants - 1)) * 100).toFixed(1))
                : 100
          }
        }
      }
    }));
    await ExamAttempt.bulkWrite(bulkOps);
  }
}

// Admin Overview Dashboard (scoped to school)
router.get('/overview', async (req, res) => {
  try {
    const schoolFilter = req.user.schoolId ? { schoolId: req.user.schoolId } : {};
    const qFilter = req.user.schoolId ? { $or: [{ schoolId: req.user.schoolId }, { schoolId: null }] } : {};
    const [totalStudents, pendingApprovals, exams, totalQuestions, schoolBatches] = await Promise.all([
      User.countDocuments({ role: 'student', approvalStatus: 'approved', ...schoolFilter }),
      User.countDocuments({ role: 'student', approvalStatus: 'pending', ...schoolFilter }),
      Exam.find(schoolFilter).sort({ createdAt: -1 }).lean(),
      Question.countDocuments(qFilter),
      Batch.find(schoolFilter).lean()
    ]);
    const examIds = exams.map((e) => e._id);
    const attempts = await ExamAttempt.find({
      examId: { $in: examIds },
      status: { $in: ['submitted', 'evaluated'] }
    }).populate('studentId', 'name batchName rollNo').lean();

    const liveOrPublished = exams.filter((e) => ['live', 'published', 'paused'].includes(e.status)).length;
    const latestResultExam = exams.find((e) => e.status === 'result_published') || exams[0];

    let lastTestAverage = 0;
    let scoreDistribution = [
      { label: '0–60', count: 0 },
      { label: '60–120', count: 0 },
      { label: '120–180', count: 0 },
      { label: '180–240', count: 0 },
      { label: '240–300', count: 0 }
    ];
    let schoolMedian = 0;
    let highestScore = 0;

    if (latestResultExam) {
      const examAttempts = attempts.filter((a) => a.examId.toString() === latestResultExam._id.toString());
      if (examAttempts.length > 0) {
        const scores = examAttempts.map((a) => a.obtainedMarks).sort((a, b) => a - b);
        const total = latestResultExam.totalMarks || 300;
        const avg = scores.reduce((sum, s) => sum + s, 0) / scores.length;
        lastTestAverage = Number(((avg / total) * 100).toFixed(1));
        schoolMedian = scores[Math.floor(scores.length / 2)];
        highestScore = scores[scores.length - 1];

        for (const s of scores) {
          const pct = (s / total) * 300;
          if (pct < 60) scoreDistribution[0].count++;
          else if (pct < 120) scoreDistribution[1].count++;
          else if (pct < 180) scoreDistribution[2].count++;
          else if (pct < 240) scoreDistribution[3].count++;
          else scoreDistribution[4].count++;
        }
      }
    }

    // Batch performance summary (computed strictly from DB records)
    const batches = schoolBatches.map((b) => b.batchName);
    const studentsList = await User.find({ role: 'student', ...schoolFilter }).lean();
    const batchPerformance = batches.map((batch) => {
      const batchStudents = studentsList.filter((s) => s.batchName === batch);
      const batchAttempts = attempts.filter((a) => a.studentId?.batchName === batch);
      const avgPct = batchAttempts.length
        ? Number((batchAttempts.reduce((acc, a) => acc + (a.totalMarks ? (a.obtainedMarks / a.totalMarks) * 100 : 0), 0) / batchAttempts.length).toFixed(1))
        : 0;
      const avgPercentile = batchAttempts.length
        ? Number((batchAttempts.reduce((acc, a) => acc + Number(a.percentile || 0), 0) / batchAttempts.length).toFixed(1))
        : null;
      const participation = batchStudents.length && batchAttempts.length
        ? Math.min(100, Math.round((batchAttempts.length / batchStudents.length) * 100))
        : 0;

      // Real trend across up to last 5 exams for this batch
      const trend = exams
        .slice(0, 5)
        .reverse()
        .map((ex) => {
          const exAtts = batchAttempts.filter((a) => a.examId?.toString() === ex._id.toString());
          if (!exAtts.length) return null;
          return Number(
            (exAtts.reduce((acc, a) => acc + (a.totalMarks ? (a.obtainedMarks / a.totalMarks) * 100 : 0), 0) / exAtts.length).toFixed(1)
          );
        })
        .filter((v) => v !== null);

      return {
        batch,
        students: batchStudents.length,
        lastTest: latestResultExam?.examName || '—',
        average: avgPct,
        percentile: avgPercentile,
        participation,
        trend
      };
    });

    const uniqueParticipants = new Set(
      attempts.map((a) => a.studentId?._id?.toString() || a.studentId?.toString()).filter(Boolean)
    ).size;
    const participation = totalStudents > 0 && uniqueParticipants > 0
      ? Math.min(100, Math.round((uniqueParticipants / totalStudents) * 100))
      : 0;

    res.json({
      stats: {
        activeStudents: totalStudents,
        pendingApprovals,
        totalExams: exams.length,
        activeExams: liveOrPublished,
        totalQuestions,
        lastTestAverage,
        participation
      },
      exams,
      batchPerformance,
      lastTestSummary: latestResultExam ? {
        examName: latestResultExam.examName,
        totalMarks: latestResultExam.totalMarks || 300,
        schoolMedian,
        highestScore,
        attemptedCount: attempts.filter((a) => a.examId.toString() === latestResultExam._id.toString()).length,
        distribution: scoreDistribution
      } : null
    });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// List & Create Exam Categories (scoped to school)
router.get('/categories', async (req, res) => {
  try {
    const schoolFilter = req.user.schoolId ? { schoolId: req.user.schoolId } : {};
    const [customCats, examCats] = await Promise.all([
      Category.find(schoolFilter).sort({ name: 1 }).lean(),
      Exam.distinct('examCategory', schoolFilter)
    ]);
    const merged = Array.from(
      new Set([...customCats.map((c) => c.name), ...examCats.filter(Boolean)])
    );
    res.json({ categories: merged });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

router.post('/categories', async (req, res) => {
  try {
    const name = String(req.body?.name || '').trim();
    if (!name) return res.status(400).json({ message: 'Category name is required' });
    const schoolId = req.user.schoolId || null;
    const existing = await Category.findOne({ schoolId, name: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') });
    if (existing) {
      return res.status(200).json({ category: existing, message: 'Category already exists' });
    }
    const category = await Category.create({ schoolId, name });
    res.status(201).json({ category });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// List & Create Subjects (scoped to school)
router.get('/subjects', async (req, res) => {
  try {
    const schoolFilter = req.user.schoolId ? { schoolId: req.user.schoolId } : {};
    const [customSubs, qSubs] = await Promise.all([
      Subject.find(schoolFilter).sort({ name: 1 }).lean(),
      Question.distinct('subject', schoolFilter)
    ]);
    const defaults = ['Physics', 'Chemistry', 'Mathematics', 'Biology'];
    const merged = Array.from(
      new Set([...defaults, ...customSubs.map((s) => s.name), ...qSubs.filter(Boolean)])
    );
    res.json({ subjects: merged });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

router.post('/subjects', async (req, res) => {
  try {
    const name = String(req.body?.name || '').trim();
    if (!name) return res.status(400).json({ message: 'Subject name is required' });
    const schoolId = req.user.schoolId || null;
    const existing = await Subject.findOne({ schoolId, name: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') });
    if (existing) {
      return res.status(200).json({ subject: existing, message: 'Subject already exists' });
    }
    const subject = await Subject.create({ schoolId, name });
    res.status(201).json({ subject });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// List all exams
router.get('/exams', async (req, res) => {
  try {
    const schoolFilter = req.user.schoolId ? { schoolId: req.user.schoolId } : {};
    const exams = await Exam.find(schoolFilter).sort({ createdAt: -1 }).lean();
    const counts = await ExamAttempt.aggregate([
      { $group: { _id: '$examId', count: { $sum: 1 } } }
    ]);
    const countMap = new Map(counts.map((c) => [c._id.toString(), c.count]));
    const qCounts = await Question.aggregate([
      { $match: { examId: { $ne: null } } },
      { $group: { _id: '$examId', count: { $sum: 1 } } }
    ]);
    const qMap = new Map(qCounts.map((c) => [c._id.toString(), c.count]));

    const enriched = exams.map((e) => ({
      ...e,
      attemptCount: countMap.get(e._id.toString()) || 0,
      linkedQuestionCount: qMap.get(e._id.toString()) || e.totalQuestions || 0
    }));
    res.json({ exams: enriched });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// Create new exam
router.post('/exams', async (req, res) => {
  try {
    const {
      examName,
      examCode,
      examCategory,
      testType,
      medium,
      password,
      calculatorType,
      classNo,
      description,
      durationMinutes,
      sections,
      targetBatches,
      scheduledStart,
      scheduledEnd,
      autoPublishAt,
      instructions
    } = req.body || {};

    if (!examName) {
      return res.status(400).json({ message: 'Exam name is required' });
    }
    const code = (examCode || `EX-${Date.now().toString().slice(-6)}`).trim().toUpperCase();
    const normalizedSections = Array.isArray(sections) ? sections.map((s, idx) => ({
      sectionId: s.sectionId || `SEC-${idx + 1}`,
      sectionCode: s.sectionCode || s.sectionId || `S${idx + 1}`,
      sectionName: s.sectionName || `${s.subject} Section`,
      subject: s.subject || 'Physics',
      questionType: s.questionType || 'mcq_single',
      positiveMarks: Number(s.positiveMarks ?? 4),
      negativeMarks: Number(s.negativeMarks ?? 1),
      numberOfQuestions: Number(s.numberOfQuestions ?? 0),
      sortOrder: idx + 1,
      status: s.status || 'active'
    })) : [];

    const totalQuestions = normalizedSections.reduce((sum, s) => sum + (s.numberOfQuestions || 0), 0);
    const totalMarks = normalizedSections.reduce((sum, s) => sum + (s.numberOfQuestions || 0) * (s.positiveMarks || 4), 0);

    const exam = await Exam.create({
      examCode: code,
      examName: String(examName).trim(),
      examCategory: examCategory || 'JEE Main',
      testType: testType || 'practice',
      medium: medium || 'en',
      password: password ? String(password).trim() : '',
      calculatorType: calculatorType || 'none',
      classNo: Number(classNo) || 12,
      description: description || '',
      durationMinutes: Number(durationMinutes) || 180,
      sections: normalizedSections,
      totalQuestions,
      totalMarks,
      targetBatches: Array.isArray(targetBatches) ? targetBatches : [],
      scheduledStart: scheduledStart ? new Date(scheduledStart) : new Date(),
      scheduledEnd: scheduledEnd ? new Date(scheduledEnd) : null,
      autoPublishAt: autoPublishAt ? new Date(autoPublishAt) : null,
      instructions: Array.isArray(instructions) && instructions.length ? instructions : undefined,
      status: 'draft',
      schoolId: req.user.schoolId || null,
      createdBy: req.user._id
    });

    res.status(201).json({ exam });
  } catch (err) {
    if (err.code === 11000) {
      return res.status(409).json({ message: 'Exam code already exists' });
    }
    res.status(500).json({ message: err.message });
  }
});

// Get single exam with questions
router.get('/exams/:id', async (req, res) => {
  try {
    const exam = await Exam.findById(req.params.id).lean();
    if (!exam || !hasSchoolAccess(exam, req.user)) return res.status(404).json({ message: 'Exam not found' });
    const questions = await Question.find({ examId: exam._id }).sort({ sortOrder: 1, createdAt: 1 }).lean();
    res.json({ exam, questions });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// Update exam
router.put('/exams/:id', async (req, res) => {
  try {
    const existing = await Exam.findById(req.params.id).select('schoolId').lean();
    if (!existing || !hasSchoolAccess(existing, req.user)) {
      return res.status(404).json({ message: 'Exam not found' });
    }
    const updateData = { ...(req.body || {}) };
    if (updateData.password !== undefined) {
      updateData.password = String(updateData.password || '').trim();
    }
    const exam = await Exam.findByIdAndUpdate(req.params.id, updateData, { new: true });
    res.json({ exam });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// Duplicate exam (with or without questions)
router.post('/exams/:id/duplicate', async (req, res) => {
  try {
    const { withQuestions = true } = req.body || {};
    const orig = await Exam.findById(req.params.id).lean();
    if (!orig || !hasSchoolAccess(orig, req.user)) return res.status(404).json({ message: 'Exam not found' });

    const newCode = `${orig.examCode}-COPY-${Date.now().toString().slice(-4)}`;
    const copy = await Exam.create({
      ...orig,
      _id: undefined,
      examCode: newCode,
      examName: `${orig.examName} (Copy)`,
      status: 'draft',
      publishedAt: null,
      resultPublishedAt: null,
      createdAt: undefined,
      updatedAt: undefined
    });

    if (withQuestions) {
      const origQs = await Question.find({ examId: orig._id }).lean();
      if (origQs.length) {
        await Question.insertMany(
          origQs.map((q, idx) => ({
            ...q,
            _id: undefined,
            questionCode: `${q.questionCode}-CP-${Date.now().toString().slice(-4)}-${idx}`,
            examId: copy._id,
            createdAt: undefined,
            updatedAt: undefined
          }))
        );
      }
    } else {
      copy.totalQuestions = 0;
      copy.totalMarks = 0;
      await copy.save();
    }

    res.status(201).json({ exam: copy });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// Delete exam
router.delete('/exams/:id', async (req, res) => {
  try {
    const existing = await Exam.findById(req.params.id).select('schoolId').lean();
    if (!existing || !hasSchoolAccess(existing, req.user)) {
      return res.status(404).json({ message: 'Exam not found' });
    }
    await Question.deleteMany({ examId: req.params.id, isBankQuestion: false });
    await Question.updateMany({ examId: req.params.id }, { $set: { examId: null, sectionId: null } });
    await ExamAttempt.deleteMany({ examId: req.params.id });
    await Exam.findByIdAndDelete(req.params.id);
    res.json({ message: 'Exam deleted' });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// Lifecycle: Publish exam (makes it visible & live/scheduled for students)
router.post('/exams/:id/publish', async (req, res) => {
  try {
    const { goLiveNow = true } = req.body || {};
    const exam = await Exam.findById(req.params.id);
    if (!exam) return res.status(404).json({ message: 'Exam not found' });

    const qCount = await Question.countDocuments({ examId: exam._id });
    if (qCount === 0) {
      return res.status(400).json({ message: 'Add at least 1 question before publishing this exam' });
    }
    const questions = await Question.find({ examId: exam._id }).lean();
    exam.totalQuestions = questions.length;
    exam.totalMarks = questions.reduce((s, q) => s + Number(q.positiveMarks || 4), 0);
    exam.status = goLiveNow ? 'live' : 'published';
    exam.publishedAt = new Date();
    await exam.save();
    res.json({ exam, message: goLiveNow ? 'Exam published and is now LIVE' : 'Exam published' });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// Lifecycle: Pause exam
router.post('/exams/:id/pause', async (req, res) => {
  try {
    const exam = await Exam.findById(req.params.id);
    if (!exam) return res.status(404).json({ message: 'Exam not found' });
    if (exam.status === 'paused') {
      return res.status(400).json({ message: 'Exam is already paused' });
    }
    exam.previousStatusBeforePause = exam.status;
    exam.status = 'paused';
    exam.pausedAt = new Date();
    await exam.save();
    res.json({ exam, message: 'Exam has been paused' });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// Lifecycle: Resume exam
router.post('/exams/:id/resume', async (req, res) => {
  try {
    const exam = await Exam.findById(req.params.id);
    if (!exam) return res.status(404).json({ message: 'Exam not found' });
    exam.status = exam.previousStatusBeforePause && exam.previousStatusBeforePause !== 'paused'
      ? exam.previousStatusBeforePause
      : 'live';
    exam.previousStatusBeforePause = null;
    exam.pausedAt = null;
    await exam.save();
    res.json({ exam, message: `Exam resumed (${exam.status})` });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// Lifecycle: End exam
router.post('/exams/:id/end', async (req, res) => {
  try {
    const exam = await Exam.findById(req.params.id);
    if (!exam) return res.status(404).json({ message: 'Exam not found' });
    exam.status = 'ended';
    await exam.save();
    await evaluateExamAttempts(exam._id);
    await evaluateExamAttempts(exam._id, { includeInProgress: true });
    res.json({ exam, message: 'Exam ended and attempts evaluated' });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// Lifecycle: Publish Results
router.post('/exams/:id/publish-result', async (req, res) => {
  try {
    const exam = await Exam.findById(req.params.id);
    if (!exam) return res.status(404).json({ message: 'Exam not found' });
    await evaluateExamAttempts(exam._id);
    await evaluateExamAttempts(exam._id, { includeInProgress: true });
    exam.status = 'result_published';
    exam.resultPublishedAt = new Date();
    await exam.save();
    res.json({ exam, message: 'Results evaluated and published to students' });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// Exam Results Leaderboard for Admin
router.get('/exams/:id/results', async (req, res) => {
  try {
    const exam = await Exam.findById(req.params.id).lean();
    if (!exam) return res.status(404).json({ message: 'Exam not found' });
    const attempts = await ExamAttempt.find({ examId: exam._id })
      .populate('studentId', 'name email rollNo batchName')
      .sort({ obtainedMarks: -1 })
      .lean();
    res.json({ exam, attempts });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// Individual Student Detailed Result & Performance Report (for Admin)
router.get('/exams/:id/students/:studentId/result', async (req, res) => {
  try {
    const examFilter = { _id: req.params.id };
    if (req.user.schoolId) examFilter.schoolId = req.user.schoolId;
    const exam = await Exam.findOne(examFilter).lean();
    if (!exam) return res.status(404).json({ message: 'Exam not found' });

    const student = await User.findById(req.params.studentId).select('name email rollNo batchName classLevel').lean();
    if (!student) return res.status(404).json({ message: 'Student not found' });

    const attempt = await ExamAttempt.findOne({ examId: exam._id, studentId: student._id }).lean();
    if (!attempt) return res.status(404).json({ message: 'No attempt found for this student' });

    const allAttempts = await ExamAttempt.find({ examId: exam._id, status: { $in: ['submitted', 'evaluated'] } })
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

    const questions = await Question.find({ examId: exam._id }).sort({ sortOrder: 1 }).lean();
    const detailedQuestions = questions.map((q, index) => {
      const ans = attempt.answers.find((a) => a.questionId.toString() === q._id.toString());
      return {
        qNo: index + 1,
        ...q,
        studentAnswer: ans?.selectedOptions?.length ? ans.selectedOptions.join(', ') : (ans?.numericValue || ''),
        isCorrect: ans?.isCorrect ?? null,
        isSkipped: ans?.isSkipped ?? true,
        marksAwarded: ans?.marksAwarded ?? 0,
        timeSpentSeconds: ans?.timeSpentSeconds ?? 0
      };
    });

    res.json({
      exam,
      attempt,
      student,
      leaderboard,
      benchmarks: {
        you: attempt.obtainedMarks,
        top10Threshold,
        schoolMedian,
        totalParticipants: allAttempts.length
      },
      detailedQuestions
    });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// Live Exam Monitor: started, logged-in-not-started, submitted, disabled
router.get('/exams/:id/monitor', async (req, res) => {
  try {
    const exam = await Exam.findById(req.params.id).lean();
    if (!exam) return res.status(404).json({ message: 'Exam not found' });

    const [students, attempts] = await Promise.all([
      User.find({ role: 'student', approvalStatus: 'approved' }).select('-passwordHash').sort({ name: 1 }).lean(),
      ExamAttempt.find({ examId: exam._id }).lean()
    ]);

    const attemptMap = new Map(attempts.map((a) => [a.studentId.toString(), a]));
    const disabledSet = new Set((exam.disabledStudents || []).map((id) => id.toString()));
    const removedSet = new Set((exam.removedStudents || []).map((id) => id.toString()));
    const onlineCutoff = Date.now() - 5 * 60 * 1000; // active within 5 mins

    const targetSet = new Set(exam.targetBatches || []);
    const roster = students
      .filter((s) => !removedSet.has(s._id.toString()))
      .filter((s) => targetSet.size === 0 || targetSet.has(s.batchName))
      .map((s) => {
        const sid = s._id.toString();
        const att = attemptMap.get(sid);
        const isDisabled = disabledSet.has(sid);
        const isLoggedIn = Boolean(s.lastSeenAt && new Date(s.lastSeenAt).getTime() >= onlineCutoff);

        let examState = 'not_started';
        if (isDisabled) {
          examState = 'disabled';
        } else if (att) {
          if (['submitted', 'evaluated'].includes(att.status)) examState = 'submitted';
          else if (att.status === 'paused') examState = 'locked';
          else examState = 'in_progress';
        }

        const answeredCount = att
          ? (att.answers || []).filter(
            (a) => (a.selectedOptions && a.selectedOptions.length > 0) || String(a.numericValue || '').trim() !== ''
          ).length
          : 0;

        return {
          studentId: s._id,
          name: s.name,
          email: s.email,
          rollNo: s.rollNo,
          batchName: s.batchName,
          isLoggedIn,
          lastSeenAt: s.lastSeenAt,
          examState,
          isDisabled,
          answeredCount,
          totalQuestions: att?.totalQuestions || exam.totalQuestions || 0,
          timeRemainingSeconds: att?.timeRemainingSeconds ?? null,
          obtainedMarks: att?.obtainedMarks ?? null,
          accuracy: att?.accuracy ?? null,
          submittedByAdmin: Boolean(att?.submittedByAdmin),
          violationCount: att?.violationCount || 0,
          violations: att?.violations || [],
          startedAt: att?.startedAt || null,
          submittedAt: att?.submittedAt || null
        };
      });

    const isLiveMode = exam.status === 'live' || exam.status === 'paused';
    const writtenCount = roster.filter((r) => r.examState === 'submitted').length;
    const notWrittenCount = roster.filter((r) => r.examState === 'not_started' || r.examState === 'disabled').length;
    const illegalMovesStudentsCount = roster.filter((r) => r.violationCount > 0).length;
    const totalViolations = roster.reduce((sum, r) => sum + (r.violationCount || 0), 0);

    const summary = {
      isLiveMode,
      startedCount: roster.filter((r) => r.examState === 'in_progress').length,
      lockedCount: roster.filter((r) => r.examState === 'locked').length,
      loggedInNotStartedCount: roster.filter((r) => r.examState === 'not_started' && r.isLoggedIn).length,
      submittedCount: writtenCount,
      disabledCount: roster.filter((r) => r.examState === 'disabled').length,
      writtenCount,
      notWrittenCount,
      illegalMovesStudentsCount,
      totalViolations,
      totalStudents: roster.length
    };

    res.json({ exam, isLiveMode, summary, roster });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// Disable a student from taking/continuing this exam
router.post('/exams/:id/students/:studentId/disable', async (req, res) => {
  try {
    const exam = await Exam.findByIdAndUpdate(
      req.params.id,
      { $addToSet: { disabledStudents: req.params.studentId } },
      { new: true }
    );
    if (!exam) return res.status(404).json({ message: 'Exam not found' });
    res.json({ message: 'Student disabled for this exam', exam });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// Enable a previously disabled/removed student for this exam
router.post('/exams/:id/students/:studentId/enable', async (req, res) => {
  try {
    const exam = await Exam.findByIdAndUpdate(
      req.params.id,
      { $pull: { disabledStudents: req.params.studentId, removedStudents: req.params.studentId } },
      { new: true }
    );
    if (!exam) return res.status(404).json({ message: 'Exam not found' });
    res.json({ message: 'Student enabled for this exam', exam });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// Resume/unlock a student's exam that was locked after violations
router.post('/exams/:id/students/:studentId/unlock', async (req, res) => {
  try {
    const attempt = await ExamAttempt.findOneAndUpdate(
      { examId: req.params.id, studentId: req.params.studentId, status: 'paused' },
      { $set: { status: 'in_progress' } },
      { new: true }
    );
    if (!attempt) return res.status(404).json({ message: 'No locked attempt found for this student' });
    res.json({ message: 'Student exam unlocked and resumed', attempt });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// Remove a student from this exam (deletes attempt & hides exam from student)
router.post('/exams/:id/students/:studentId/remove', async (req, res) => {
  try {
    await ExamAttempt.deleteMany({ examId: req.params.id, studentId: req.params.studentId });
    const exam = await Exam.findByIdAndUpdate(
      req.params.id,
      {
        $addToSet: { removedStudents: req.params.studentId },
        $pull: { disabledStudents: req.params.studentId }
      },
      { new: true }
    );
    if (!exam) return res.status(404).json({ message: 'Exam not found' });
    res.json({ message: 'Student removed from this exam', exam });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// Force auto-submit a student's active exam attempt
router.post('/exams/:id/students/:studentId/force-submit', async (req, res) => {
  try {
    const attempt = await ExamAttempt.findOne({ examId: req.params.id, studentId: req.params.studentId });
    if (!attempt) {
      return res.status(404).json({ message: 'Student has not started this exam yet' });
    }
    if (['submitted', 'evaluated'].includes(attempt.status)) {
      return res.status(400).json({ message: 'Attempt is already submitted' });
    }
    attempt.status = 'submitted';
    attempt.submittedAt = new Date();
    attempt.submittedByAdmin = true;
    await attempt.save();

    await evaluateExamAttempts(req.params.id);
    const evaluated = await ExamAttempt.findById(attempt._id).lean();
    res.json({ message: 'Student exam auto-submitted and evaluated', attempt: evaluated });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// Question Bank: List & Filter
router.get('/questions', async (req, res) => {
  try {
    const { subject, difficulty, examId, search, bankOnly } = req.query;
    const filter = {};
    if (req.user.schoolId) {
      filter.$or = [{ schoolId: req.user.schoolId }, { schoolId: null }];
    }
    if (bankOnly === 'true') filter.isBankQuestion = true;
    if (subject) filter.subject = subject;
    if (difficulty) filter.difficulty = difficulty;
    if (examId) filter.examId = examId;
    if (search) {
      const searchOr = [
        { questionText: { $regex: search, $options: 'i' } },
        { topic: { $regex: search, $options: 'i' } },
        { questionCode: { $regex: search, $options: 'i' } }
      ];
      if (filter.$or) {
        filter.$and = [{ $or: filter.$or }, { $or: searchOr }];
        delete filter.$or;
      } else {
        filter.$or = searchOr;
      }
    }
    const questions = await Question.find(filter).sort({ createdAt: -1 }).limit(200).lean();
    res.json({ questions });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// Create Question (either in bank or directly inside an exam — also saved to Question Bank)
router.post('/questions', async (req, res) => {
  try {
    const payload = req.body || {};
    const questionCode = payload.questionCode || `Q-${Date.now().toString().slice(-6)}-${Math.floor(Math.random() * 90 + 10)}`;
    const hasExam = Boolean(payload.examId);
    const q = await Question.create({
      ...payload,
      schoolId: req.user.schoolId || null,
      isBankQuestion: !hasExam,
      questionCode
    });

    if (hasExam) {
      // Also save a copy in the Question Bank
      await Question.create({
        ...payload,
        examId: null,
        sectionId: null,
        schoolId: req.user.schoolId || null,
        isBankQuestion: true,
        questionCode: `${questionCode}-BANK`
      }).catch(() => { });

      const qs = await Question.find({ examId: q.examId }).lean();
      await Exam.findByIdAndUpdate(q.examId, {
        totalQuestions: qs.length,
        totalMarks: qs.reduce((s, item) => s + Number(item.positiveMarks || 4), 0)
      });
    }
    res.status(201).json({ question: q });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// Bulk Import Questions (CRM-compatible JSON / CSV-parsed payload)
router.post('/questions/import', async (req, res) => {
  try {
    const { questions = [], examId = null, sectionId = null } = req.body || {};
    if (!Array.isArray(questions) || !questions.length) {
      return res.status(400).json({ message: 'questions[] array is required and must be non-empty' });
    }

    const VALID_SUBJECTS = ['Physics', 'Chemistry', 'Mathematics', 'Biology'];
    const VALID_TYPES = ['mcq_single', 'mcq_multi', 'integer', 'numeric', 'true_false', 'subjective', 'passage_qns', 'matrix'];
    const docs = [];
    const errors = [];

    questions.forEach((raw, idx) => {
      const qText = String(raw.questionHtml ?? raw.questionText ?? '').trim();
      if (!qText) {
        errors.push(`Row ${idx + 1}: questionHtml/questionText is required`);
        return;
      }
      const subjRaw = String(raw.subject || raw.subjectName || 'Physics').trim();
      const subject = VALID_SUBJECTS.find((s) => s.toLowerCase() === subjRaw.toLowerCase()) || subjRaw || 'Physics';
      const qtRaw = String(raw.questionType || 'mcq_single').trim().toLowerCase();
      const questionType = VALID_TYPES.includes(qtRaw) ? qtRaw : 'mcq_single';

      const rawOpts = Array.isArray(raw.questionOptions)
        ? raw.questionOptions
        : Array.isArray(raw.options)
          ? raw.options
          : [];
      const correctStr = String(raw.correctAnswer ?? '').trim();
      const correctKeys = correctStr.split(',').map((k) => k.trim().toUpperCase()).filter(Boolean);

      const options = rawOpts
        .map((opt, oIdx) => {
          const key = String(opt.key || opt.optionKey || String.fromCharCode(65 + oIdx)).trim().toUpperCase();
          const text = String(opt.text ?? opt.optionHtml ?? opt.value ?? '').trim();
          const isCorrect = opt.isCorrect === true || correctKeys.includes(key);
          return { key, text, isCorrect, partialMark: Number(opt.partialMark || 0) };
        })
        .filter((o) => o.text !== '');

      const code = String(raw.questionCode || raw.questionId || '').trim() ||
        `IMP-${Date.now().toString().slice(-6)}-${idx + 1}-${Math.floor(Math.random() * 90 + 10)}`;

      docs.push({
        questionCode: code,
        examId: examId || null,
        sectionId: sectionId || null,
        isBankQuestion: !examId,
        schoolId: req.user.schoolId || null,
        subject,
        classNo: Math.min(13, Math.max(6, Number(raw.classNo) || 12)),
        chapter: String(raw.chapter || '').trim(),
        topic: String(raw.topic || raw.topicId || 'General').trim(),
        subTopic: String(raw.subTopic || raw.subTopicId || '').trim(),
        questionType,
        difficulty: ['easy', 'medium', 'hard'].includes(String(raw.difficulty || '').toLowerCase())
          ? String(raw.difficulty).toLowerCase()
          : 'medium',
        positiveMarks: Number(raw.positiveMarks ?? 4),
        negativeMarks: Number(raw.negativeMarks ?? 1),
        hasPartialMarking: raw.hasPartialMarking === true || Number(raw.partialMarkPerCorrect || 0) > 0,
        partialMarkPerCorrect: Number(raw.partialMarkPerCorrect ?? 1),
        numericMin: raw.numericMin !== undefined && raw.numericMin !== null && raw.numericMin !== '' ? Number(raw.numericMin) : null,
        numericMax: raw.numericMax !== undefined && raw.numericMax !== null && raw.numericMax !== '' ? Number(raw.numericMax) : null,
        enablePassage: Boolean(raw.enablePassage || raw.passageHtml || raw.passageText),
        passageText: String(raw.passageHtml ?? raw.passageText ?? ''),
        enableInstruction: Boolean(raw.enableInstruction || raw.instructionHtml || raw.instructionText),
        instructionText: String(raw.instructionHtml ?? raw.instructionText ?? ''),
        enableSolution: raw.enableSolution !== false,
        questionText: qText,
        options,
        leftColumn: Array.isArray(raw.leftColumn) ? raw.leftColumn : [],
        rightColumn: Array.isArray(raw.rightColumn) ? raw.rightColumn : [],
        correctAnswer: correctStr,
        solutionText: String(raw.solutionHtml ?? raw.solutionText ?? ''),
        tags: Array.isArray(raw.tags) ? raw.tags.map((t) => String(t).trim()).filter(Boolean) : [],
        sortOrder: Number(raw.sortOrder ?? idx)
      });
    });

    if (errors.length && !docs.length) {
      return res.status(400).json({ message: errors[0], errors });
    }

    const inserted = await Question.insertMany(docs, { ordered: false });

    if (examId) {
      // Also save copies in the Question Bank
      const bankDocs = docs.map((d) => ({
        ...d,
        examId: null,
        sectionId: null,
        isBankQuestion: true,
        questionCode: `${d.questionCode}-BANK`
      }));
      await Question.insertMany(bankDocs, { ordered: false }).catch(() => { });

      const qs = await Question.find({ examId }).lean();
      await Exam.findByIdAndUpdate(examId, {
        totalQuestions: qs.length,
        totalMarks: qs.reduce((s, item) => s + Number(item.positiveMarks || 4), 0)
      });
    }

    res.status(201).json({
      message: `Imported ${inserted.length} question(s) successfully`,
      importedCount: inserted.length,
      errors,
      questions: inserted
    });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// Assign existing bank questions to an exam
router.post('/exams/:id/assign-questions', async (req, res) => {
  try {
    const { questionIds = [], sectionId = '' } = req.body || {};
    const exam = await Exam.findById(req.params.id);
    if (!exam) return res.status(404).json({ message: 'Exam not found' });

    const bankQuestions = await Question.find({ _id: { $in: questionIds } }).lean();
    let createdCount = 0;

    for (const bq of bankQuestions) {
      if (bq.examId && bq.examId.toString() === exam._id.toString()) continue;
      await Question.create({
        questionCode: `${bq.questionCode}-${exam.examCode}-${Math.floor(Math.random() * 900 + 100)}`,
        examId: exam._id,
        sectionId: sectionId || bq.subject,
        subject: bq.subject,
        chapter: bq.chapter,
        topic: bq.topic,
        topicCode: bq.topicCode,
        questionType: bq.questionType,
        difficulty: bq.difficulty,
        positiveMarks: bq.positiveMarks,
        negativeMarks: bq.negativeMarks,
        questionText: bq.questionText,
        options: bq.options,
        correctAnswer: bq.correctAnswer,
        solutionText: bq.solutionText,
        sortOrder: createdCount + 1,
        isBankQuestion: false
      });
      createdCount++;
    }

    const allQs = await Question.find({ examId: exam._id }).lean();
    exam.totalQuestions = allQs.length;
    exam.totalMarks = allQs.reduce((s, q) => s + Number(q.positiveMarks || 4), 0);
    await exam.save();

    res.json({ exam, assigned: createdCount });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// Update Question
router.put('/questions/:id', async (req, res) => {
  try {
    const schoolFilter = req.user.schoolId ? { schoolId: req.user.schoolId } : {};
    const existing = await Question.findOne({ _id: req.params.id, ...schoolFilter });
    if (!existing) return res.status(404).json({ message: 'Question not found' });

    const payload = { ...(req.body || {}) };
    delete payload._id;
    delete payload.schoolId;
    Object.assign(existing, payload);
    await existing.save();

    if (existing.examId) {
      const allQs = await Question.find({ examId: existing.examId }).lean();
      await Exam.findByIdAndUpdate(existing.examId, {
        totalQuestions: allQs.length,
        totalMarks: allQs.reduce((s, item) => s + Number(item.positiveMarks || 4), 0)
      });
    }
    res.json({ question: existing });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// Delete Question
router.delete('/questions/:id', async (req, res) => {
  try {
    const q = await Question.findByIdAndDelete(req.params.id);
    if (q?.examId) {
      const allQs = await Question.find({ examId: q.examId }).lean();
      await Exam.findByIdAndUpdate(q.examId, {
        totalQuestions: allQs.length,
        totalMarks: allQs.reduce((s, item) => s + Number(item.positiveMarks || 4), 0)
      });
    }
    res.json({ message: 'Question deleted' });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// Students & Approvals (scoped to school)
router.get('/students', async (req, res) => {
  try {
    const filter = { role: 'student' };
    if (req.user.schoolId) filter.schoolId = req.user.schoolId;
    const students = await User.find(filter).select('-passwordHash').sort({ createdAt: -1 }).lean();
    res.json({ students });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

router.post('/students', async (req, res) => {
  try {
    const { name, email, mobile, password, classLevel, preparingFor, batchName } = req.body || {};
    if (!name || !email) {
      return res.status(400).json({ message: 'Name and email are required' });
    }
    const normalizedEmail = String(email).trim().toLowerCase();
    const exists = await User.findOne({ email: normalizedEmail });
    if (exists) return res.status(409).json({ message: 'Student with this email already exists' });

    const passwordHash = await bcrypt.hash(password || 'Student@123', 10);
    const count = await User.countDocuments({ role: 'student' });
    const rollNo = `ZN${new Date().getFullYear()}${String(count + 1).padStart(4, '0')}`;

    const student = await User.create({
      name: String(name).trim(),
      email: normalizedEmail,
      mobile: String(mobile || '').trim(),
      passwordHash,
      role: 'student',
      schoolId: req.user.schoolId || null,
      schoolName: req.user.schoolName || '',
      rollNo,
      classLevel: classLevel || 'Class 12',
      preparingFor: Array.isArray(preparingFor) ? preparingFor : [],
      batchName: batchName || '',
      approvalStatus: 'approved'
    });
    const { passwordHash: _ph, ...safe } = student.toObject();
    res.status(201).json({ student: safe });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// Bulk Import Students (CSV / JSON)
router.post('/students/import', async (req, res) => {
  try {
    const { students = [] } = req.body || {};
    if (!Array.isArray(students) || !students.length) {
      return res.status(400).json({ message: 'students[] array is required' });
    }

    let baseCount = await User.countDocuments({ role: 'student' });
    const created = [];
    const errors = [];
    const ensuredBatches = new Set();
    const schoolId = req.user.schoolId || null;

    for (let i = 0; i < students.length; i++) {
      const row = students[i] || {};
      const name = String(row.name || '').trim();
      if (!name) {
        errors.push(`Row ${i + 1}: name is required`);
        continue;
      }

      baseCount += 1;
      const rollNo = String(row.rollNo || row['roll no'] || row.roll_no || '').trim() || `ZN${new Date().getFullYear()}${String(baseCount).padStart(4, '0')}`;
      const rawEmail = String(row.email || '').trim().toLowerCase();
      const email = rawEmail || `${rollNo.toLowerCase().replace(/[^a-z0-9]/g, '') || 'student'}.${baseCount}@student.local`;

      if (rawEmail) {
        const exists = await User.findOne({ email: rawEmail }).lean();
        if (exists) {
          errors.push(`Row ${i + 1}: ${rawEmail} already exists (skipped)`);
          continue;
        }
      }
      const passwordHash = await bcrypt.hash(String(row.password || 'Student@123'), 10);
      const classSec = String(row['class-sec'] || row.classSec || row.classLevel || 'Class 12').trim();

      if (classSec && !ensuredBatches.has(classSec)) {
        ensuredBatches.add(classSec);
        const existingBatch = await Batch.findOne({ schoolId, batchName: classSec }).lean();
        if (!existingBatch) {
          const code = classSec.replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 8) || `B${Date.now().toString().slice(-4)}`;
          await Batch.create({
            schoolId,
            batchName: classSec,
            batchCode: code,
            classLevel: classSec,
            description: `Auto-created from student import (${classSec})`
          }).catch(() => { });
        }
      }

      const doc = await User.create({
        name,
        email,
        mobile: String(row.mobile || '').trim(),
        passwordHash,
        role: 'student',
        schoolId,
        schoolName: req.user.schoolName || 'SPS school',
        rollNo,
        classLevel: classSec,
        preparingFor: [],
        batchName: classSec,
        approvalStatus: 'approved'
      });
      const { passwordHash: _ph, ...safe } = doc.toObject();
      created.push(safe);
    }

    res.status(201).json({
      message: `Imported ${created.length} student(s)`,
      importedCount: created.length,
      skippedCount: errors.length,
      errors,
      students: created
    });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// Update Student Details (scoped to school)
router.put('/students/:id', async (req, res) => {
  try {
    const filter = { _id: req.params.id, role: 'student' };
    if (req.user.schoolId) filter.schoolId = req.user.schoolId;

    const existing = await User.findOne(filter);
    if (!existing) return res.status(404).json({ message: 'Student not found' });

    const { name, email, mobile, rollNo, classLevel, batchName, approvalStatus, password } = req.body || {};

    if (email !== undefined) {
      const normEmail = String(email).trim().toLowerCase();
      if (!normEmail) return res.status(400).json({ message: 'Email cannot be empty' });
      if (normEmail !== existing.email) {
        const dup = await User.findOne({ email: normEmail, _id: { $ne: existing._id } }).lean();
        if (dup) return res.status(409).json({ message: 'Another account already uses this email' });
        existing.email = normEmail;
      }
    }

    if (name !== undefined) existing.name = String(name).trim();
    if (mobile !== undefined) existing.mobile = String(mobile).trim();
    if (rollNo !== undefined) existing.rollNo = String(rollNo).trim();
    if (classLevel !== undefined) existing.classLevel = String(classLevel).trim();
    if (batchName !== undefined) existing.batchName = String(batchName).trim();
    if (approvalStatus !== undefined && ['approved', 'pending', 'rejected'].includes(approvalStatus)) {
      existing.approvalStatus = approvalStatus;
    }
    if (password && String(password).trim()) {
      existing.passwordHash = await bcrypt.hash(String(password).trim(), 10);
    }

    await existing.save();
    const { passwordHash: _ph, ...safe } = existing.toObject();
    res.json({ student: safe });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// Batches & Student Mapping (scoped to school)
router.get('/batches', async (req, res) => {
  try {
    const schoolFilter = req.user.schoolId ? { schoolId: req.user.schoolId } : {};
    const [batches, students] = await Promise.all([
      Batch.find(schoolFilter).sort({ batchName: 1 }).lean(),
      User.find({ role: 'student', approvalStatus: 'approved', ...schoolFilter }).select('name email rollNo batchName classLevel preparingFor').lean()
    ]);

    const enriched = batches.map((b) => {
      const mapped = students.filter((s) => s.batchName === b.batchName);
      return {
        ...b,
        studentCount: mapped.length,
        students: mapped
      };
    });
    res.json({ batches: enriched });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

router.post('/batches', async (req, res) => {
  try {
    const { batchName, batchCode, targetExam, classLevel, description } = req.body || {};
    if (!batchName) return res.status(400).json({ message: 'Batch name is required' });
    const code = (batchCode || batchName.replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 8) || `B${Date.now().toString().slice(-4)}`);
    const batch = await Batch.create({
      schoolId: req.user.schoolId || null,
      batchName: String(batchName).trim(),
      batchCode: code,
      targetExam: targetExam || 'JEE Main',
      classLevel: classLevel || 'Class 12',
      description: description || ''
    });
    res.status(201).json({ batch });
  } catch (err) {
    if (err.code === 11000) return res.status(409).json({ message: 'Batch name or code already exists' });
    res.status(500).json({ message: err.message });
  }
});

router.put('/batches/:id', async (req, res) => {
  try {
    const schoolFilter = req.user.schoolId ? { schoolId: req.user.schoolId } : {};
    const existing = await Batch.findOne({ _id: req.params.id, ...schoolFilter });
    if (!existing) return res.status(404).json({ message: 'Batch not found' });

    const { batchName, batchCode, targetExam, classLevel, description } = req.body || {};
    const trimmedName = batchName !== undefined ? String(batchName).trim() : existing.batchName;
    if (!trimmedName) return res.status(400).json({ message: 'Batch name is required' });

    const oldName = existing.batchName;
    existing.batchName = trimmedName;
    if (batchCode !== undefined) {
      const trimmedCode = String(batchCode).trim();
      if (trimmedCode) existing.batchCode = trimmedCode;
    }
    if (targetExam !== undefined) existing.targetExam = targetExam;
    if (classLevel !== undefined) existing.classLevel = classLevel;
    if (description !== undefined) existing.description = description;

    await existing.save();

    if (oldName !== trimmedName) {
      await Promise.all([
        User.updateMany(
          { role: 'student', batchName: oldName, ...schoolFilter },
          { $set: { batchName: trimmedName } }
        ),
        Exam.updateMany(
          { targetBatches: oldName, ...schoolFilter },
          { $set: { 'targetBatches.$[el]': trimmedName } },
          { arrayFilters: [{ el: oldName }] }
        )
      ]);
    }

    res.json({ batch: existing });
  } catch (err) {
    if (err.code === 11000) return res.status(409).json({ message: 'Batch name or code already exists' });
    res.status(500).json({ message: err.message });
  }
});

router.delete('/batches/:id', async (req, res) => {
  try {
    await Batch.findByIdAndDelete(req.params.id);
    res.json({ message: 'Batch deleted' });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

router.post('/batches/:id/map-students', async (req, res) => {
  try {
    const { studentIds = [] } = req.body || {};
    const batch = await Batch.findById(req.params.id);
    if (!batch) return res.status(404).json({ message: 'Batch not found' });

    // Unmap students previously in this batch who are not in studentIds
    await User.updateMany(
      { role: 'student', batchName: batch.batchName, _id: { $nin: studentIds } },
      { $set: { batchName: 'Unassigned' } }
    );
    // Map selected students to this batch
    if (studentIds.length > 0) {
      await User.updateMany(
        { role: 'student', _id: { $in: studentIds } },
        { $set: { batchName: batch.batchName } }
      );
    }

    res.json({ message: `Mapped ${studentIds.length} student(s) to ${batch.batchName}`, batch });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

router.post('/students/:id/approve', async (req, res) => {
  try {
    const { batchName } = req.body || {};
    const update = { approvalStatus: 'approved' };
    if (batchName) update.batchName = batchName;
    const student = await User.findByIdAndUpdate(req.params.id, update, { new: true }).select('-passwordHash');
    res.json({ student });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

router.post('/students/:id/reject', async (req, res) => {
  try {
    const student = await User.findByIdAndUpdate(req.params.id, { approvalStatus: 'rejected' }, { new: true }).select('-passwordHash');
    res.json({ student });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// Admin User Management (scoped to school)
router.get('/users', async (req, res) => {
  try {
    const filter = { role: 'admin' };
    if (req.user.schoolId) filter.schoolId = req.user.schoolId;
    const users = await User.find(filter).select('-passwordHash').sort({ createdAt: -1 }).lean();
    res.json({ users });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

router.post('/users', async (req, res) => {
  try {
    const { name, email, password, adminRole, allowedMenus } = req.body || {};
    if (!name || !email) return res.status(400).json({ message: 'Name and email are required' });
    const normEmail = String(email).trim().toLowerCase();
    const exists = await User.findOne({ email: normEmail }).lean();
    if (exists) return res.status(409).json({ message: 'Account with this email already exists' });

    const passwordHash = await bcrypt.hash(password || 'Admin@123', 10);
    const user = await User.create({
      name: String(name).trim(),
      email: normEmail,
      passwordHash,
      role: 'admin',
      adminRole: adminRole || 'Exam Manager',
      allowedMenus: Array.isArray(allowedMenus) ? allowedMenus : ['overview'],
      schoolId: req.user.schoolId || null,
      schoolName: req.user.schoolName || ''
    });
    const { passwordHash: _ph, ...safe } = user.toObject();
    res.status(201).json({ user: safe });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

router.put('/users/:id/menus', async (req, res) => {
  try {
    const filter = { _id: req.params.id, role: 'admin' };
    if (req.user.schoolId) filter.schoolId = req.user.schoolId;
    const { adminRole, allowedMenus } = req.body || {};
    const update = {};
    if (adminRole !== undefined) update.adminRole = adminRole;
    if (Array.isArray(allowedMenus)) update.allowedMenus = allowedMenus;
    const user = await User.findOneAndUpdate(filter, { $set: update }, { new: true }).select('-passwordHash');
    if (!user) return res.status(404).json({ message: 'Admin user not found' });
    res.json({ user });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

router.delete('/users/:id', async (req, res) => {
  try {
    if (req.params.id === req.user._id.toString()) {
      return res.status(400).json({ message: 'Cannot delete your own account' });
    }
    const filter = { _id: req.params.id, role: 'admin' };
    if (req.user.schoolId) filter.schoolId = req.user.schoolId;
    await User.findOneAndDelete(filter);
    res.json({ message: 'Admin user deleted' });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// Grade a subjective question in a student's attempt and recalculate ranks
router.put('/exams/:examId/attempts/:attemptId/grade', async (req, res) => {
  try {
    const exam = await Exam.findById(req.params.examId).select('schoolId').lean();
    if (!exam || !hasSchoolAccess(exam, req.user)) {
      return res.status(404).json({ message: 'Exam not found' });
    }
    const { questionId, marksAwarded } = req.body || {};
    if (!questionId || typeof marksAwarded !== 'number' || !Number.isFinite(marksAwarded)) {
      return res.status(400).json({ message: 'questionId and numeric marksAwarded are required' });
    }
    const attempt = await ExamAttempt.findOne({ _id: req.params.attemptId, examId: req.params.examId });
    if (!attempt) return res.status(404).json({ message: 'Attempt not found' });

    const ans = attempt.answers.find((a) => a.questionId.toString() === String(questionId));
    if (!ans) return res.status(404).json({ message: 'Answer not found in attempt' });

    ans.marksAwarded = marksAwarded;
    ans.isCorrect = marksAwarded > 0;
    ans.isSkipped = false;
    await attempt.save();

    await evaluateExamAttempts(req.params.examId);
    const updated = await ExamAttempt.findById(attempt._id).lean();
    res.json({ attempt: updated });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

export default router;
