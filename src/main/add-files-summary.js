/**
 * ファイル追加結果のユーザー向け要約。
 */

function summarizeAddFilesResult(created = []) {
  const items = Array.isArray(created) ? created : [];
  const skipped = items.filter((item) => item.duplicate).length;
  const added = items.filter((item) => item.created).length;

  if (skipped > 0 && added === 0) {
    return {
      text: `同じファイルのため追加をスキップしました（${skipped} 件）。`
        + ' 一覧の既存ジョブを確認してください（完了済みは「履歴」またはフィルタ「すべて」）。',
      tone: 'warn',
    };
  }
  if (skipped > 0 && added > 0) {
    return {
      text: `新規 ${added} 件を追加し、重複 ${skipped} 件をスキップしました。新規分の解析を開始します。`,
      tone: 'warn',
    };
  }
  if (added > 0) {
    return {
      text: `追加完了（${added} 件）。解析を開始します。`,
      tone: 'ok',
    };
  }
  return {
    text: '追加するファイルがありませんでした。',
    tone: 'muted',
  };
}

module.exports = {
  summarizeAddFilesResult,
};
