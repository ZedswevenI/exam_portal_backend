import { availableParallelism } from 'node:os';
import { isMainThread, parentPort, Worker } from 'node:worker_threads';
import bcrypt from 'bcryptjs';

if (!isMainThread) {
  parentPort.on('message', ({ password, hash }) => {
    try {
      parentPort.postMessage({ valid: bcrypt.compareSync(password, hash) });
    } catch (error) {
      parentPort.postMessage({ error: error.message });
    }
  });
}

const limit = Math.max(1, Math.min(4, availableParallelism() - 1));
const queue = [];
const workers = new Set();

function dispatch() {
  while (queue.length) {
    let slot = [...workers].find(candidate => !candidate.job);
    if (!slot) {
      if (workers.size >= limit) return;
      const worker = new Worker(new URL(import.meta.url));
      slot = { worker, job: null };
      workers.add(slot);
      const remove = error => {
        if (!workers.delete(slot)) return;
        slot.job?.reject(error);
        dispatch();
      };
      worker.on('error', remove);
      worker.on('exit', () => remove(new Error('Password verification worker exited')));
      worker.on('message', ({ valid, error }) => {
        const { job } = slot;
        slot.job = null;
        worker.unref();
        if (error) job.reject(new Error(error));
        else job.resolve(valid);
        dispatch();
      });
    }
    slot.job = queue.shift();
    slot.worker.ref();
    slot.worker.postMessage(slot.job.input);
  }
}

export function verifyPassword(password, hash) {
  if (queue.length >= 2000) {
    const error = new Error('Login is busy. Please try again shortly.');
    error.status = 503;
    return Promise.reject(error);
  }
  return new Promise((resolve, reject) => {
    queue.push({ input: { password, hash }, resolve, reject });
    dispatch();
  });
}
