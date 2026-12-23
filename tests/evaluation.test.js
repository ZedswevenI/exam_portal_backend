import test from 'node:test';
import assert from 'node:assert/strict';
import { signToken } from '../src/middleware/auth.js';

test('signToken issues a valid 3-part JWT payload', () => {
  const token = signToken({
    _id: '507f1f77bcf86cd799439011',
    role: 'student',
    email: 'test@sps01.edu'
  });
  const parts = token.split('.');
  assert.equal(parts.length, 3);
  const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  assert.equal(payload.id, '507f1f77bcf86cd799439011');
  assert.equal(payload.role, 'student');
  assert.equal(payload.email, 'test@sps01.edu');
});

test('Exam lifecycle scheduler exports runExamLifecycleTick and startExamScheduler', async () => {
  const mod = await import('../src/jobs/examScheduler.js');
  assert.equal(typeof mod.runExamLifecycleTick, 'function');
  assert.equal(typeof mod.startExamScheduler, 'function');
});
