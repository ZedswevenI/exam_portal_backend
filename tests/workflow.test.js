import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import app from '../app.js';
import User from '../src/models/User.js';
import Exam from '../src/models/Exam.js';
import Question from '../src/models/Question.js';
import { runExamLifecycleTick } from '../src/jobs/examScheduler.js';

// RUN_LOCAL_E2E=1 npm test requires local MongoDB. Never use the application's DB.
test('school creation, scheduling, pause, resume, grading, publication and revision', {
  skip: process.env.RUN_LOCAL_E2E !== '1', timeout: 45000
}, async t => {
  const database = 'competeedu_test_' + randomUUID().replaceAll('-', '');
  await mongoose.connect('mongodb://127.0.0.1:27017/' + database, { serverSelectionTimeoutMS: 3000 });
  const server = app.listen(0, '127.0.0.1');
  t.after(async () => {
    server.close();
    try {
      if (mongoose.connection.name === database) await mongoose.connection.dropDatabase();
    } finally {
      await mongoose.disconnect();
    }
  });
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port + '/api/';
  async function request(path, token, body, expected, method) {
    const response = await fetch(base + path, {
      method: method || (body ? 'POST' : 'GET'),
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify(body)
    });
    const data = await response.json().catch(() => ({}));
    assert.ok(expected ? response.status === expected : response.ok, path + ' ' + response.status + ' ' + data.message);
    return data;
  }
  const password = randomUUID();
  await User.create({ name: 'Super', email: 'super@example.test', role: 'super_admin', passwordHash: await bcrypt.hash(password, 4) });
  const adminLogin = async email => (await request('auth/admin/login', null, { email, password })).token;
  const root = await adminLogin('super@example.test');
  const { school } = await request('super-admin/schools', root, {
    schoolCode: 'QA', schoolName: 'Test School', adminName: 'Coordinator',
    adminEmail: 'coordinator@example.test', adminPassword: password
  });
  const admin = await adminLogin('coordinator@example.test');
  const schoolPath = 'super-admin/schools/' + school._id;
  await request(schoolPath, root, { isActive: false }, 200, 'PUT');
  await request('admin/overview', admin, undefined, 403);
  await request(schoolPath, root, { isActive: true }, 200, 'PUT');
  const { batch } = await request('admin/batches', admin, { batchName: 'Physics 12', batchCode: 'PH12' });
  const { student } = await request('admin/students', admin, { name: 'Student', email: 'student@example.test', password });
  const createBatch = async (batchName, classLevel, targetExam) =>
    (await request('admin/batches', admin, { batchName, classLevel, targetExam })).batch;
  const other = await createBatch('Physics 12 B', 'Class 12', 'JEE Main');
  const junior = await createBatch('Physics 11', 'Class 11', 'JEE Main');
  const neet = await createBatch('Biology 12', 'Class 12', 'NEET');
  const mapPath = b => 'admin/batches/' + b._id + '/map-students';
  await request(mapPath(junior), admin, { studentIds: [student._id] }, 400);
  await request('admin/students', admin, { name: 'Mismatched', email: 'wrong@example.test',
    classLevel: 'Class 12', preparingFor: ['JEE Main'], batchName: junior.batchName }, 400);
  await request('admin/batches/' + batch._id + '/map-students', admin, { studentIds: [student._id] });
  await request(mapPath(neet), admin, { studentIds: [student._id] }, 400);
  await request(mapPath(other), admin, { studentIds: [student._id] }, 409);
  const { student: peer } = await request('admin/students', admin, { name: 'Peer', email: 'peer@example.test',
    classLevel: 'Class 12', preparingFor: ['JEE Main'], batchName: other.batchName, password });
  await request('admin/exams', admin, { examName: 'Wrong group', classNo: 12, targetBatches: [junior.batchName] }, 400);
  const unassigned = (await request('admin/exams', admin, { examName: 'No audience' })).exam;
  await request('admin/exams/' + unassigned._id + '/publish', admin, {}, 400);
  // Legacy records should behave exactly like other students after approval is retired.
  await User.collection.updateOne({ _id: new mongoose.Types.ObjectId(student._id) }, { $set: { approvalStatus: 'pending' } });
  await User.collection.updateOne({ _id: new mongoose.Types.ObjectId(peer._id) }, { $set: { approvalStatus: 'rejected' } });
  const { token, user: signedIn } = await request('auth/student/login', null, { identifier: student.rollNo, password });
  assert.equal(signedIn.approvalStatus, undefined);
  assert.equal((await request('auth/me', token)).user.approvalStatus, undefined);
  await request('auth/student/login', null, { identifier: peer.rollNo, password });
  await request('admin/students/' + student._id + '/approve', admin, {}, 404);
  await request('admin/students/' + peer._id + '/reject', admin, {}, 404);
  const roster = await request('admin/students', admin);
  assert.ok(roster.students.some(st => st._id === peer._id && st.approvalStatus === undefined));
  const { exam } = await request('admin/exams', admin, {
    examName: 'Physics', scheduledStart: new Date(Date.now() + 86400000),
    targetBatches: [batch.batchName, other.batchName], password: 'sample12', durationMinutes: 15
  });
  const manage = 'admin/exams/' + exam._id;
  const play = 'student/exams/' + exam._id;
  await request(manage + '/publish', admin, {}, 400);
  const { question } = await request('admin/questions', admin, {
    examId: exam._id, subject: 'Physics', questionType: 'integer', questionText: 'How many seconds in a minute?',
    correctAnswer: '60', solutionText: 'One minute is 60 seconds.'
  });
  const preview = await request(manage + '/audience', admin);
  await request(play + '/status', token, undefined, 404);
  assert.deepEqual(preview.students.map(st => st._id).sort(), [student._id, peer._id].sort());
  assert.equal(preview.totalMarks, 4);
  await request(manage + '/publish', admin, { reviewedIds: [student._id] }, 409);
  const reviewedIds = preview.students.map(st => st._id);
  assert.equal((await request(manage + '/publish', admin, { reviewedIds })).exam.status, 'published');
  await request('admin/batches/' + batch._id, admin, undefined, 409, 'DELETE');
  await request(play + '/start', token, {}, 400);
  await Exam.updateOne({ _id: exam._id }, { scheduledStart: new Date(Date.now() - 5000) });
  await runExamLifecycleTick();
  const { student: outside } = await request('admin/students', admin, { name: 'Outside batch', email: 'outside@example.test',
    classLevel: 'Class 12', preparingFor: ['JEE Main'], batchName: 'Unassigned', password });
  const outsideLogin = await request('auth/student/login', null, { identifier: outside.rollNo, password });
  await request(play + '/status', outsideLogin.token, undefined, 404);
  await request(play + '/start', outsideLogin.token, {}, 404);
  const dashboard = await request('student/dashboard', token);
  assert.equal(dashboard.nextTest.status, 'live');
  assert.equal(dashboard.nextTest.password, undefined);
  await request(play + '/start', token, {}, 403);
  const start = await request(play + '/start', token, { passcode: 'sample12' });
  await request(mapPath(batch), admin, { studentIds: [] }, 409);
  assert.equal(start.questions[0].correctAnswer, undefined);
  const answer = { questionId: question._id, numericValue: '60', visited: true };
  await request(play + '/answer', token, { ...answer, timeRemainingSeconds: 850 });
  await request(play + '/answer', token, { ...answer, timeRemainingSeconds: 870 });
  assert.equal((await request(play + '/status', token)).timeRemainingSeconds, 850);
  const firstExit = { type: 'fullscreen_exit', eventId: 'exit-1', proctoringRound: 0 };
  assert.equal((await request(play + '/violation', token, firstExit)).locked, false);
  assert.equal((await request(play + '/violation', token, firstExit)).violationCount, 1);
  assert.equal((await request(play + '/violation', token, { ...firstExit, eventId: 'exit-2' })).locked, true);
  await request(play + '/answer', token, answer, 423);
  await request(manage + '/students/' + student._id + '/unlock', admin, {});
  const resumed = await request(play + '/status', token);
  assert.equal(resumed.attemptStatus, 'in_progress');
  assert.equal(resumed.proctoringRound, 1);
  assert.equal((await request(play + '/violation', token, { ...firstExit, eventId: 'late' })).violationCount, 2);
  await request(play + '/answer', token, { ...answer, numericValue: '0', proctoringRound: 0 }, 409);
  const afterUnlock = { ...firstExit, eventId: 'exit-after-unlock', proctoringRound: 1 };
  assert.equal((await request(play + '/violation', token, afterUnlock)).locked, true);
  assert.equal((await request(play + '/violation', token, afterUnlock)).violationCount, 3);
  await request(play + '/answer', token, answer, 423);
  await request(manage + '/students/' + student._id + '/unlock', admin, {});
  assert.equal((await request(play + '/status', token)).proctoringRound, 2);
  assert.equal((await request(play + '/violation', token, afterUnlock)).violationCount, 3);
  const nextExit = { ...firstExit, eventId: 'exit-after-second-unlock', proctoringRound: 2 };
  assert.equal((await request(play + '/violation', token, nextExit)).locked, true);
  await request(manage + '/students/' + student._id + '/unlock', admin, {});
  await request(manage + '/pause', admin, {});
  await request(play + '/submit', token, {}, 423);
  await request(manage + '/resume', admin, {});
  assert.equal((await request(play + '/start', token, {})).attempt.answers[0].numericValue, '60');
  const round = (await request(play + '/status', token)).proctoringRound;
  await request(play + '/answer', token, { answers: [answer], proctoringRound: round - 1 }, 409);
  await request(play + '/answer', token, { answers: [{ ...answer, numericValue: '61' }], proctoringRound: round });
  const monitor = await request(manage + '/monitor?page=1&size=1&filter=in_progress', admin);
  assert.equal(monitor.roster[0].answeredCount, 1);
  assert.equal(monitor.roster[0].studentId, student._id);
  await request(play + '/submit', token, { answers: [answer], proctoringRound: round });
  await request(play + '/submit', token, {}, 409);
  assert.equal((await request(manage + '/results', admin)).attempts[0].obtainedMarks, 4);
  await request(manage + '/end', admin, {});
  const pending = await request(play + '/result', token);
  assert.equal((await request(play + '/status', token)).attemptStatus, 'submitted');
  assert.equal(pending.responses[0].numericValue, '60');
  assert.doesNotMatch(JSON.stringify(pending), /solutionText|correctAnswer|obtainedMarks|isCorrect|marksAwarded/);
  assert.equal((await request('student/dashboard', token)).lastResult, null);
  await request(manage + '/publish-result', admin, {});
  assert.equal((await request(play + '/result', token)).attempt.obtainedMarks, 4);
  const copy = (await request(manage + '/duplicate', admin, {})).exam;
  assert.equal(copy.scheduledStart, null);
  const copyPath = 'admin/exams/' + copy._id;
  await Question.init();
  const richQuestion = {
    questionCode: 'QA-RICH', subject: 'Physics', classNo: 11, questionType: 'matrix',
    questionText: 'Match the measurements.', correctAnswer: 'A-P',
    leftColumn: [{ key: 'A', text: 'Force' }], rightColumn: [{ key: 'P', text: 'Newton' }],
    enablePassage: true, passageText: 'Use SI units.', enableInstruction: true, instructionText: 'Choose one match.',
    numericMin: 3, numericMax: 5, hasPartialMarking: true, partialMarkPerCorrect: 2,
    topicCode: 'SI', tags: ['units'], positiveMarks: 6, solutionText: 'Match force to newton.'
  };
  const fileImport = { questions: [richQuestion, richQuestion] };
  const bankImport = await request('admin/questions/import', admin, fileImport);
  assert.equal(bankImport.importedCount, 1);
  assert.equal(bankImport.skippedCount, 1);
  assert.equal((await request('admin/questions/import', admin, fileImport)).importedCount, 0);
  const [source] = bankImport.questions;
  const bankPayload = { questionIds: [source._id] };
  const assignments = await Promise.all(Array.from({ length: 2 }, () =>
    request(copyPath + '/assign-questions', admin, bankPayload)));
  assert.equal(assignments.reduce((count, result) => count + result.assigned, 0), 1);
  await request('admin/questions/' + source._id, admin, { questionText: 'Updated reusable source.' }, 200, 'PUT');
  assert.equal((await request(copyPath + '/assign-questions', admin, bankPayload)).assigned, 0);
  assert.equal((await request('admin/questions/import', admin, { ...fileImport, examId: copy._id })).importedCount, 0);
  const copiedPaper = await request(copyPath, admin);
  assert.equal(copiedPaper.questions.length, 2);
  assert.equal(copiedPaper.exam.totalMarks, 10);
  const assigned = copiedPaper.questions.find(q => q.sourceBankQuestionId === source._id);
  for (const field of ['classNo', 'leftColumn', 'rightColumn', 'passageText', 'instructionText',
    'numericMin', 'numericMax', 'hasPartialMarking', 'partialMarkPerCorrect', 'topicCode', 'tags', 'solutionText']) {
    assert.deepEqual(assigned[field], richQuestion[field], field);
  }
  await request('admin/questions', admin, { ...richQuestion, examId: exam._id }, 409);
  await request('admin/questions/import', admin, { ...fileImport, examId: exam._id }, 409);
  await request(manage + '/assign-questions', admin, bankPayload, 409);
  await request('admin/questions/' + question._id, admin, { questionText: 'Changed' }, 409, 'PUT');
  await request('admin/questions/' + question._id, admin, undefined, 409, 'DELETE');
  await request(manage, admin, undefined, 409, 'DELETE');
  await request(manage, admin, { sections: [{ sectionId: 'changed' }] }, 409, 'PUT');
  await request('student/bookmarks/toggle', token, { questionId: question._id });
  const saved = (await request('student/bookmarks', token)).bookmarks;
  assert.equal(saved.length, 1);
  assert.equal(saved[0].exam._id, exam._id);
  assert.equal(saved[0].question.solutionText, question.solutionText);
  const destination = await createBatch('New batch', 'Class 12', 'JEE Main');
  await request(mapPath(destination), admin, { studentIds: [student._id],
    transfers: [{ id: student._id, from: batch.batchName }] });
  assert.equal((await request(play + '/result', token)).attempt.obtainedMarks, 4);
  await request('admin/batches/' + destination._id, admin, undefined, 200, 'DELETE');
  assert.equal((await User.findById(student._id)).batchName, 'Unassigned');
  assert.equal((await request('student/dashboard', token)).lastResult.obtainedMarks, 4);
});
