const assert = require('node:assert/strict');
const test = require('node:test');
const {
  filterJobs,
  historyJobs,
  normalizeJobFilter,
  thumbTimeSecForCandidate,
  thumbTimeSecForJob,
} = require('../src/main/job-filters');
const {
  createManualCandidate,
  nextCandidateId,
} = require('../src/main/candidate-patch');
const { buildThumbnailArgs } = require('../src/main/thumbnails');
const { buildVideoFilters } = require('../src/main/exporter');
const { validateAndNormalizeExportPatch } = require('../src/main/export-settings');

test('normalizeJobFilter defaults to active', () => {
  assert.equal(normalizeJobFilter('nope'), 'active');
  assert.equal(normalizeJobFilter('completed'), 'completed');
});

test('filterJobs and historyJobs separate work from archive', () => {
  const jobs = [
    { id: '1', status: 'ready_for_review' },
    { id: '2', status: 'completed' },
    { id: '3', status: 'failed' },
    { id: '4', status: 'analyzing' },
  ];
  assert.deepEqual(filterJobs(jobs, 'active').map((j) => j.id), ['1', '4']);
  assert.deepEqual(filterJobs(jobs, 'completed').map((j) => j.id), ['2']);
  assert.deepEqual(historyJobs(jobs).map((j) => j.id), ['2', '3']);
});

test('thumbTimeSecForCandidate uses midpoint', () => {
  assert.equal(thumbTimeSecForCandidate({ start_sec: 10, end_sec: 20 }), 15);
});

test('thumbTimeSecForJob prefers selected candidate', () => {
  const job = {
    candidates: [
      { id: 'c01', selected: false, start_sec: 0, end_sec: 10 },
      { id: 'c02', selected: true, start_sec: 40, end_sec: 50 },
    ],
  };
  assert.equal(thumbTimeSecForJob(job), 45);
});

test('nextCandidateId and createManualCandidate', () => {
  assert.equal(nextCandidateId([{ id: 'c01' }, { id: 'c03' }]), 'c04');
  const created = createManualCandidate([{ id: 'c02' }], {
    start_sec: 1,
    end_sec: 5,
  });
  assert.equal(created.id, 'c03');
  assert.equal(created.manual, true);
  assert.equal(created.selected, true);
  assert.throws(
    () => createManualCandidate([], { start_sec: 5, end_sec: 1 }),
    (error) => error.code === 'invalid_range',
  );
});

test('normalizeTimelineDragRange accepts either drag direction', () => {
  const { normalizeTimelineDragRange, isDragGesture } = require('../src/main/timeline-range');
  assert.deepEqual(
    normalizeTimelineDragRange(12, 5, 60),
    { start_sec: 5, end_sec: 12 },
  );
  assert.equal(normalizeTimelineDragRange(1, 1.2, 60), null);
  assert.equal(normalizeTimelineDragRange(-2, 100, 10).end_sec, 10);
  assert.equal(isDragGesture(10, 15), false);
  assert.equal(isDragGesture(10, 20), true);
});

test('buildThumbnailArgs seeks and outputs jpeg', () => {
  const args = buildThumbnailArgs('/tmp/a.mkv', 12.5, '/tmp/t.jpg');
  assert.ok(args.includes('-ss'));
  assert.ok(args.includes('12.500'));
  assert.equal(args.at(-1), '/tmp/t.jpg');
});

test('buildVideoFilters respects crop_mode', () => {
  const center = buildVideoFilters({
    aspect_ratio: '9:16',
    target_size_9x16: '1080x1920',
    crop_mode: 'center',
  });
  const top = buildVideoFilters({
    aspect_ratio: '9:16',
    target_size_9x16: '1080x1920',
    crop_mode: 'top',
  });
  const bottom = buildVideoFilters({
    aspect_ratio: '9:16',
    target_size_9x16: '1080x1920',
    crop_mode: 'bottom',
  });
  assert.match(center, /crop=1080:1920:\(iw-1080\)\/2:\(ih-1920\)\/2/);
  assert.match(top, /crop=1080:1920:\(iw-1080\)\/2:0/);
  assert.match(bottom, /crop=1080:1920:\(iw-1080\)\/2:ih-1920/);
});

test('validateAndNormalizeExportPatch accepts crop_mode', () => {
  const next = validateAndNormalizeExportPatch(
    { aspect_ratio: 'source', crop_mode: 'center' },
    { crop_mode: 'top', aspect_ratio: '16:9' },
  );
  assert.equal(next.crop_mode, 'top');
  assert.equal(next.aspect_ratio, '16:9');
  assert.throws(
    () => validateAndNormalizeExportPatch({}, { crop_mode: 'left' }),
    /クロップ位置/,
  );
});
