import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import http from 'node:http';
import { performance } from 'node:perf_hooks';
import test from 'node:test';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import app from '../app.js';
import Exam from '../src/models/Exam.js';
import ExamAttempt from '../src/models/ExamAttempt.js';
import Question from '../src/models/Question.js';
import School from '../src/models/School.js';
import User from '../src/models/User.js';
import { signToken } from '../src/middleware/auth.js';
import { acquire } from '../src/lease.js';

test('1,000 students can save and submit a 40-question paper in concurrent bursts', {
  skip: process.env.RUN_LOCAL_LOAD !== '1', timeout: 180000
}, async t => {
  const database = 'competeedu_load_' + randomUUID().replaceAll('-', '');
  await mongoose.connect('mongodb://127.0.0.1:27017/' + database, { serverSelectionTimeoutMS: 5000 });
  const agent = new http.Agent({ keepAlive: true, maxSockets: 200 });
  const server = app.listen({ port: 0, host: '127.0.0.1', backlog: 4096 });
  t.after(async () => {
    agent.destroy();
    server.close();
    try {
      if (mongoose.connection.name === database) await mongoose.connection.dropDatabase();
    } finally {
      await mongoose.disconnect();
    }
  });
  await once(server, 'listening');
  await Promise.all([Exam, ExamAttempt, Question, School, User].map(model => model.init()));

  const school = await School.create({ schoolName: 'Load test', schoolCode: 'LOAD' });
  const common = { schoolId: school._id, lastSeenAt: new Date() };
  // Low-cost fixture so this test measures shared-IP coordination and exam traffic.
  const password = randomUUID();
  const passwordHash = await bcrypt.hash(password, 4);
  const admin = await User.create({ ...common, role: 'admin', name: 'Load admin', email: 'admin@load.test', passwordHash });
  const students = await User.insertMany(Array.from({ length: 1000 }, (_, i) => ({
    ...common, role: 'student', name: 'Student ' + i, email: i + '@load.test', passwordHash,
    batchName: 'Load', classLevel: 'Class 12', preparingFor: ['JEE Main']
  })));
  const exam = await Exam.create({
    ...common, examName: 'Load paper', examCode: 'LOAD1', examCategory: 'JEE Main',
    targetBatches: ['Load'], status: 'live', classNo: 12, totalQuestions: 40, totalMarks: 160
  });
  const questions = await Question.insertMany(Array.from({ length: 40 }, (_, i) => ({
    ...common, examId: exam._id, questionCode: 'LOAD' + i, subject: 'Physics', questionType: 'integer',
    questionText: 'Enter the number four.', correctAnswer: '4', solutionText: 'Four is 4.', sortOrder: i
  })));
  const changes = questions.map(q => ({ questionId: String(q._id), numericValue: '4', visited: true }));
  const paper = 'student/exams/' + exam._id;
  const adminPath = 'admin/exams/' + exam._id;
  const tokens = students.map(signToken);
  const adminToken = signToken(admin);
  const url = 'http://127.0.0.1:' + server.address().port + '/api/';

  async function send(path, token, body, status = 200) {
    const started = performance.now();
    return new Promise((resolve, reject) => {
      const request = http.request(url + path, {
        agent, method: body ? 'POST' : 'GET', signal: AbortSignal.timeout(45000),
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }
      }, async response => {
        try {
          const chunks = [];
          for await (const chunk of response) chunks.push(chunk);
          const data = JSON.parse(Buffer.concat(chunks).toString());
          assert.equal(response.statusCode, status, path + ' ' + data.message);
          resolve({ data, elapsed: performance.now() - started });
        } catch (err) { reject(err); }
      });
      request.on('error', reject);
      request.end(body ? JSON.stringify(body) : undefined);
    });
  }
  async function wave(label, run, items = tokens) {
    const responses = await Promise.allSettled(items.map(run));
    const errors = responses.filter(result => result.status === 'rejected');
    assert.equal(errors.length, 0, label + ': ' + (errors[0]?.reason?.cause || errors[0]?.reason?.stack || ''));
    const times = responses.map(r => r.value.elapsed).sort((a, b) => a - b);
    t.diagnostic(label + ' p95 ' + Math.round(times[Math.ceil(times.length * .95) - 1]) + ' ms');
  }

  const leases = (await Promise.all(Array.from({ length: 10 }, () => acquire('concurrency-test')))).filter(Boolean);
  assert.equal(leases.length, 1);
  await leases[0]();
  await wave('Login on one IP', student =>
    send('auth/student/login', null, { identifier: student.email, password }), students);
  await wave('Start', token => send(paper + '/start', token, {}));
  await wave('Save', token => send(paper + '/answer', token, {
    answers: changes, proctoringRound: 0, timeRemainingSeconds: 480
  }));
  await wave('Status', token => send(paper + '/status', token));
  const monitor = (await send(adminPath + '/monitor?page=1&size=25', adminToken)).data;
  assert.equal(monitor.summary.startedCount, 1000);
  assert.equal(monitor.roster.length, 25);
  assert.ok(monitor.roster.every(row => row.answeredCount === 40));
  await wave('Submit', token => send(paper + '/submit', token, { proctoringRound: 0 }));
  const pending = (await send(paper + '/result', tokens[0])).data;
  assert.equal(pending.responses.length, 40);
  assert.doesNotMatch(JSON.stringify(pending), /solutionText|correctAnswer|obtainedMarks|marksAwarded/);
  await send(paper + '/submit', tokens[0], {}, 409);
  await send(adminPath + '/publish-result', adminToken, {});
  const attempts = await ExamAttempt.find({ examId: exam._id }).select('obtainedMarks rank percentile').lean();
  assert.equal(attempts.length, 1000);
  assert.equal(new Set(attempts.map(a => a.rank)).size, 1000);
  assert.ok(attempts.every(a => a.obtainedMarks === 160));
  const published = (await send(paper + '/result', tokens[0])).data;
  assert.equal(published.attempt.obtainedMarks, 160);
});
