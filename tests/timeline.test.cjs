const test = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const { window } = new JSDOM('');
globalThis.document = window.document;
globalThis.HTMLImageElement = window.HTMLImageElement;
const {
  buildTimeline, openDocument, sectionsFromEditor, sectionsFromScript,
} = require('../.test-output/lib/script-document.js');

const section = (timestamp, content = 'One', title = 'Intro') => ({ timestamp, content, section: title });
const bounds = entries => entries.map(({ start, end, estimated }) => [start, end, estimated]);

test('editing a generated script preserves its headings, timestamps and paragraph boundaries', () => {
  const script = [
    section('0:00-0:15', 'One\nTwo', 'Hook & context'),
    section('0:15–1:00', 'Closing line', 'The end — credits'),
  ];
  const generated = openDocument({ script });
  assert.deepEqual(sectionsFromEditor(generated.content), script);
  const html = generated.content.replace('One', '<strong>Edited</strong>')
    .replace('Two</p>', 'Two</p><p>More &amp; more</p>')
    .replace('The end', '<i>Close</i>');
  const reopened = openDocument({ script, content: html });
  assert.deepEqual(sectionsFromEditor(reopened.content), [
    section('0:00-0:15', 'Edited\nTwo\n\nMore & more', 'Hook & context'),
    section('0:15–1:00', 'Closing line', 'Close — credits'),
  ]);
  assert.deepEqual(sectionsFromEditor('<p><br></p>'), []);
});

test('named scenes in the advanced generator stay together across multiline narration', () => {
  const script = '0-15 seconds: (Cold open)\nCamera moves.\n\nNARRATION:\nFirst line.\n\n' +
    '15-70 seconds: (Interview)\nCamera stops.';
  const { content, sections } = openDocument({ script });
  assert.deepEqual(sections, [
    section('0-15 seconds', 'Camera moves.\n\nNARRATION:\nFirst line.', 'Cold open'),
    section('15-70 seconds', 'Camera stops.', 'Interview'),
  ]);
  assert.deepEqual(sectionsFromEditor(content), sections);
  assert.deepEqual(bounds(buildTimeline(sections, 90).entries), [[0, 15, false], [15, 70, false]]);
});

test('markdown and untimed prose keep their text and use an explicit weighted estimate', () => {
  const script = '## Opening\nOne\n\n## Ending\nA longer passage';
  const sections = sectionsFromScript(script);
  assert.deepEqual(sections, [section('', 'One', 'Opening'), section('', 'A longer passage', 'Ending')]);
  const { entries } = buildTimeline(sections, 80);
  assert.deepEqual(bounds(entries), [[0, 20, true], [20, 80, true]]);
  assert.ok(entries.every(entry => !entry.suppliedStart));
  assert.deepEqual(sectionsFromEditor('<p>One</p><p>Two &amp; three</p>').map(s => s.content),
    ['One', 'Two & three']);
});

test('only unused time is estimated between supplied ranges, including leading and trailing text', () => {
  const sections = [
    section(''), section('00:10 - 00:20'), section(''), section('', 'Two words'),
    section('00:50–01:00'), section(''),
  ];
  assert.deepEqual(bounds(buildTimeline(sections, 75).entries), [
    [0, 10, true], [10, 20, false], [20, 30, true], [30, 50, true], [50, 60, false], [60, 75, true],
  ]);
});

test('start-only cues keep their original starts and distinguish inferred ends', () => {
  const sections = sectionsFromEditor('<p>00:05: Intro<br>00:14: Next</p>');
  const { entries } = buildTimeline(sections, 25);
  assert.deepEqual(bounds(entries), [[5, 14, true], [14, 25, true]]);
  assert.ok(entries.every(entry => entry.suppliedStart));
  const generated = openDocument({ script: [section(12, 'Test')] });
  assert.equal(buildTimeline(sectionsFromEditor(generated.content), 30).entries[0].start, 12);
});

test('explicit times outside the target stay visible and no gap yields no invented range', () => {
  const { duration, target, entries } = buildTimeline([
    section('00:00-00:15'), section(''), section('00:15-01:01:05'), section('01:01:05'),
  ], 20);
  assert.equal(duration, 3665);
  assert.equal(target, 20);
  assert.deepEqual(bounds(entries), [
    [0, 15, false], [null, null, false], [15, 3665, false], [3665, null, false],
  ]);
});

test('invalid, reversed or missing timings do not produce negative or nonfinite bar lengths', () => {
  const input = ['00:99', '8-1 seconds', 'n/a'].map(stamp => section(stamp));
  for (const duration of [NaN, Infinity, -1, 0]) {
    const plan = buildTimeline(input, duration);
    assert.equal(plan.duration, 0);
    assert.ok(plan.entries.every(entry => entry.start === null && entry.end === null));
  }
  const plan = buildTimeline(input, 1);
  assert.ok(plan.entries.every(entry => entry.estimated && entry.start >= 0 &&
    entry.end > entry.start && entry.end <= plan.duration));
  assert.equal(plan.entries.at(-1).end, 1);
});
