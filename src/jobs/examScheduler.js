import Exam from '../models/Exam.js';
import { evaluateExamAttempts } from '../routes/admin.js';

let running = false;

export async function runExamLifecycleTick() {
  if (running) return;
  running = true;
  try {
    const now = new Date();

    // 1. Auto-start published exams when scheduledStart is reached
    const toStart = await Exam.find({
      status: 'published',
      scheduledStart: { $ne: null, $lte: now },
      $or: [{ scheduledEnd: null }, { scheduledEnd: { $gt: now } }]
    }).select('_id');

    if (toStart.length > 0) {
      await Exam.updateMany(
        { _id: { $in: toStart.map((e) => e._id) } },
        { $set: { status: 'live', publishedAt: now } }
      );
    }

    // 2. Auto-end live/published exams when scheduledEnd has passed
    const toEnd = await Exam.find({
      status: { $in: ['live', 'published'] },
      scheduledEnd: { $ne: null, $lte: now }
    }).select('_id');

    for (const ex of toEnd) {
      await Exam.updateOne({ _id: ex._id }, { $set: { status: 'ended' } });
      await evaluateExamAttempts(ex._id, { includeInProgress: true });
    }

    // 3. Auto-publish results when autoPublishAt is reached
    const toPublishResult = await Exam.find({
      status: { $in: ['live', 'paused', 'ended'] },
      autoPublishAt: { $ne: null, $lte: now }
    }).select('_id');

    for (const ex of toPublishResult) {
      await evaluateExamAttempts(ex._id, { includeInProgress: true });
      await Exam.updateOne(
        { _id: ex._id },
        { $set: { status: 'result_published', resultPublishedAt: now } }
      );
    }
  } catch (err) {
    console.error('[Scheduler Error]', err.message);
  } finally {
    running = false;
  }
}

export function startExamScheduler(intervalMs = 30000) {
  runExamLifecycleTick();
  return setInterval(runExamLifecycleTick, intervalMs);
}
