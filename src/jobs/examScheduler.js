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

    const candidates = await Exam.find({ $or: [
      { status: 'published', scheduledStart: { $ne: null, $lte: now } },
      { status: { $in: ['live', 'published'] }, scheduledEnd: { $ne: null, $lte: now } },
      { status: { $in: ['live', 'paused', 'ended'] }, autoPublishAt: { $ne: null, $lte: now } },
      { status: 'ended', gradingPending: true }
    ] }).select('_id').lean();

    for (const { _id } of candidates) {
      const unlock = await acquire('paper:' + _id);
      if (!unlock) continue;
      try {
        const exam = await Exam.findById(_id);
        if (!exam) continue;
        const started = exam.scheduledStart && exam.scheduledStart <= now;
        const ended = exam.scheduledEnd && exam.scheduledEnd <= now;
        if (exam.status === 'published' && started && !ended) {
          exam.status = 'live';
          exam.publishedAt = now;
          await exam.save();
        }

        const publish = ['live', 'paused', 'ended'].includes(exam.status)
          && exam.autoPublishAt && exam.autoPublishAt <= now;
        if (!publish && !(ended && ['live', 'published'].includes(exam.status))
          && !(exam.status === 'ended' && exam.gradingPending)) continue;

        exam.status = 'ended';
        exam.gradingPending = true;
        await exam.save();
        await evaluateExamAttempts(_id, { includeInProgress: true });
        if (publish) {
          exam.status = 'result_published';
          exam.resultPublishedAt = now;
        }
        exam.gradingPending = false;
        await exam.save();
      } finally {
        await unlock();
      }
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
