import { acquire } from '../lease.js';
import Exam from '../models/Exam.js';
import { evaluateExamAttempts } from '../grading.js';

let running = false;

export async function runExamLifecycleTick() {
  if (running) return;
  running = true;
  let release;
  try {
    release = await acquire('scheduler');
    if (!release) return;
    const now = new Date();

    // 1. Auto-start published exams when scheduledStart is reached
    const toStart = await Exam.find({
      status: 'published',
      scheduledStart: { $ne: null, $lte: now },
      $or: [{ scheduledEnd: null }, { scheduledEnd: { $gt: now } }]
    }).select('_id');

    if (toStart.length > 0) {
      await Exam.updateMany(
        { status: 'published', _id: { $in: toStart.map((e) => e._id) } },
        { $set: { status: 'live', publishedAt: now } }
      );
    }

    // 2. Auto-end live/published exams when scheduledEnd has passed
    await Exam.updateMany({
      status: { $in: ['live', 'published'] },
      scheduledEnd: { $ne: null, $lte: now }
    }, { $set: { status: 'ended', gradingPending: true } });
    // Keep unfinished work discoverable after a restart.
    for (const ex of await Exam.find({ status: 'ended', gradingPending: true }).select('_id')) {
      await evaluateExamAttempts(ex._id, { includeInProgress: true });
      await Exam.updateOne({ _id: ex._id }, { $set: { gradingPending: false } });
    }

    // 3. Auto-publish results when autoPublishAt is reached
    const toPublishResult = await Exam.find({
      status: { $in: ['live', 'paused', 'ended'] },
      autoPublishAt: { $ne: null, $lte: now }
    }).select('_id');

    for (const ex of toPublishResult) {
      const closed = await Exam.updateOne({ _id: ex._id, status: { $in: ['live', 'paused', 'ended'] } },
        { $set: { status: 'ended', gradingPending: true } });
      if (!closed.matchedCount) continue;
      await evaluateExamAttempts(ex._id, { includeInProgress: true });
      await Exam.updateOne(
        { _id: ex._id, status: 'ended' },
        { $set: { status: 'result_published', gradingPending: false, resultPublishedAt: now } }
      );
    }
  } catch (err) {
    console.error('[Scheduler Error]', err.message);
  } finally {
    if (release) await release().catch(err => console.error('Scheduler release failed', err.message));
    running = false;
  }
}

export function startExamScheduler(intervalMs = 30000) {
  runExamLifecycleTick();
  return setInterval(runExamLifecycleTick, intervalMs);
}
