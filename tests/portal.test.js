import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import app from '../app.js';
import School from '../src/models/School.js';
import User from '../src/models/User.js';
import Question from '../src/models/Question.js';
import { signToken } from '../src/middleware/auth.js';

async function client(t, role) {
  const user = { _id: '507f1f77bcf86cd799439011', role, approvalStatus: 'approved', schoolId: '507f1f77bcf86cd799439012', email: 'fixture@example.test' };
  t.mock.method(School, 'findById', () => ({ select: () => ({ lean: async () => ({ isActive: true }) }) }));
  t.mock.method(User, 'findById', () => ({ select: () => ({ lean: async () => user }) }));
  t.mock.method(User, 'updateOne', async () => ({}));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  return path => fetch('http://127.0.0.1:' + server.address().port + '/api/' + path, {
    headers: { Authorization: 'Bearer ' + signToken(user) }
  });
}

test('student practice endpoint has been removed', async t => {
  const get = await client(t, 'student');
  assert.equal((await get('student/practice')).status, 404);
});

test('bank search uses literal text and clamps page after filtering', async t => {
  const get = await client(t, 'admin');
  let offset, size, criteria;
  t.mock.method(Question, 'countDocuments', async () => 12);
  t.mock.method(Question, 'find', filter => {
    criteria = filter;
    return {
      sort() { return this; },
      skip(value) { offset = value; return this; },
      limit(value) { size = value; return this; },
      async lean() { return []; }
    };
  });
  const response = await get('admin/questions?bankOnly=true&page=99&size=5&search=%5B&questionType=integer');
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { total: 12, page: 3, questions: [] });
  assert.equal(criteria.isBankQuestion, true);
  assert.equal(criteria.questionType, 'integer');
  assert.equal(criteria.$and[1].$or[0].questionText.$regex, '\\[');
  assert.equal(offset, 10);
  assert.equal(size, 5);
});
