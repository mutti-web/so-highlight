const assert = require('node:assert/strict');
const test = require('node:test');
const {
  decideDirtyLeave,
  finalizeDirtyLeave,
  shouldWarnBeforeUnload,
} = require('../src/main/review-leave');

test('decideDirtyLeave: clean leaves without prompts', () => {
  assert.equal(decideDirtyLeave({ dirty: false }), 'leave_clean');
  assert.equal(
    decideDirtyLeave({ dirty: false, leaveConfirmed: true, saveConfirmed: true }),
    'leave_clean',
  );
});

test('decideDirtyLeave: stay when leave is cancelled', () => {
  assert.equal(
    decideDirtyLeave({ dirty: true, leaveConfirmed: false, saveConfirmed: true }),
    'stay',
  );
});

test('decideDirtyLeave: save or discard after leave confirmed', () => {
  assert.equal(
    decideDirtyLeave({ dirty: true, leaveConfirmed: true, saveConfirmed: true }),
    'save_then_leave',
  );
  assert.equal(
    decideDirtyLeave({ dirty: true, leaveConfirmed: true, saveConfirmed: false }),
    'discard_then_leave',
  );
});

test('finalizeDirtyLeave: commit failure keeps user on review', () => {
  const failed = finalizeDirtyLeave('save_then_leave', { ok: false, message: 'boom' });
  assert.deepEqual(failed, {
    leave: false,
    saved: false,
    commitFailed: true,
    message: 'boom',
  });

  const ok = finalizeDirtyLeave('save_then_leave', { ok: true });
  assert.equal(ok.leave, true);
  assert.equal(ok.saved, true);
  assert.equal(ok.commitFailed, false);

  assert.equal(finalizeDirtyLeave('stay').leave, false);
  assert.equal(finalizeDirtyLeave('discard_then_leave').leave, true);
  assert.equal(finalizeDirtyLeave('leave_clean').leave, true);
});

test('shouldWarnBeforeUnload only for dirty review', () => {
  assert.equal(shouldWarnBeforeUnload({ currentView: 'review', dirty: true }), true);
  assert.equal(shouldWarnBeforeUnload({ currentView: 'review', dirty: false }), false);
  assert.equal(shouldWarnBeforeUnload({ currentView: 'home', dirty: true }), false);
});
