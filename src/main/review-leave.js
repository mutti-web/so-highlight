/**
 * 確認画面の dirty 離脱方針（F7 / Q3）。
 * confirm は 2 択なので「離れるか」→「保存するか」の順。
 */

/**
 * @param {{
 *   dirty?: boolean,
 *   leaveConfirmed?: boolean,
 *   saveConfirmed?: boolean,
 * }} input
 * @returns {'leave_clean'|'stay'|'save_then_leave'|'discard_then_leave'}
 */
function decideDirtyLeave({
  dirty = false,
  leaveConfirmed = false,
  saveConfirmed = false,
} = {}) {
  if (!dirty) {
    return 'leave_clean';
  }
  if (!leaveConfirmed) {
    return 'stay';
  }
  if (saveConfirmed) {
    return 'save_then_leave';
  }
  return 'discard_then_leave';
}

/**
 * commit 結果を踏まえた最終アクション。
 * @param {'leave_clean'|'stay'|'save_then_leave'|'discard_then_leave'} decision
 * @param {{ ok?: boolean, message?: string }|null} commitResult
 * @returns {{
 *   leave: boolean,
 *   saved: boolean,
 *   commitFailed: boolean,
 *   message: string|null,
 * }}
 */
function finalizeDirtyLeave(decision, commitResult = null) {
  if (decision === 'stay') {
    return {
      leave: false,
      saved: false,
      commitFailed: false,
      message: null,
    };
  }
  if (decision === 'leave_clean' || decision === 'discard_then_leave') {
    return {
      leave: true,
      saved: false,
      commitFailed: false,
      message: null,
    };
  }
  // save_then_leave
  if (commitResult && commitResult.ok) {
    return {
      leave: true,
      saved: true,
      commitFailed: false,
      message: null,
    };
  }
  return {
    leave: false,
    saved: false,
    commitFailed: true,
    message: (commitResult && commitResult.message) || '保存に失敗しました',
  };
}

function shouldWarnBeforeUnload({ currentView = '', dirty = false } = {}) {
  return currentView === 'review' && Boolean(dirty);
}

module.exports = {
  decideDirtyLeave,
  finalizeDirtyLeave,
  shouldWarnBeforeUnload,
};
