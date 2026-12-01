import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, student } from '../helpers.js';
import { createStudentSession, studentFromToken, STUDENT_IDLE_MINUTES } from '../../src/services/student.js';

test('shared computers: a student is signed out after 15 minutes without activity; using the page keeps them signed in', () => {
  const { db } = setup();
  db.prepare(`INSERT INTO settings (key, value) VALUES ('student_portal_enabled', 'true') ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run();
  const id = student(db, 'Zoe', 'Shared');
  const token = createStudentSession(db, id, 'code', null);
  const t0 = Date.now(), at = (min: number) => new Date(t0 + min * 60_000);
  assert.equal(STUDENT_IDLE_MINUTES, 15);
  assert.equal(studentFromToken(db, token, at(1))?.id, id);
  assert.equal(studentFromToken(db, token, at(14))?.id, id, 'still using it');
  assert.equal(studentFromToken(db, token, at(28))?.id, id, '14 minutes after the last use: still signed in');
  assert.equal(studentFromToken(db, token, at(44)), null, '16 minutes idle: signed out');
  assert.equal(studentFromToken(db, token, at(45)), null, 'and stays signed out');
  assert.equal((db.prepare('SELECT COUNT(*) n FROM student_sessions').get() as any).n, 0, 'the sign-in is removed');
});
