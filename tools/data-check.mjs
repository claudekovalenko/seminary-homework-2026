// Everything about the data and the build that can be checked without a
// browser, and that has actually gone wrong at least once.
//
//   node tools/data-check.mjs
//
// Each check here exists because something shipped broken. A grading category
// whose matcher caught the wrong assignment and silently counted it under the
// wrong forty percent; a bundle that was a build behind its sources, so the
// page and the code it loaded disagreed; a version bumped in one of the three
// places it has to be bumped in. None of those throw. They all just quietly
// produce a wrong app, which is the kind of failure a human never catches by
// clicking around.

import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(resolve(ROOT, p), 'utf8');

// schedule.js reads settings out of store.js, which reaches for localStorage as
// it loads. Nothing under test here depends on what is in it.
const mem = new Map();
globalThis.localStorage = {
  getItem: (k) => (mem.has(k) ? mem.get(k) : null),
  setItem: (k, v) => mem.set(k, String(v)),
  removeItem: (k) => mem.delete(k)
};

const S = await import(resolve(ROOT, 'js/schedule.js'));

const problems = [];
const fail = (what) => problems.push(what);
let checks = 0;
const check = (what, ok) => {
  checks += 1;
  if (!ok) fail(what);
};

const data = JSON.parse(read('data/courses.json'));
const tasks = S.buildTasks(data);

/* ---------- the schedule itself ---------- */

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
for (const course of data.courses) {
  const dated = course.sessions.filter((s) => s.date);
  for (const s of dated) {
    const d = new Date(`${s.date}T12:00:00`);
    check(`${course.id} ${s.date} is a real date`, !Number.isNaN(d.getTime()));
    if (course.meetingDay) {
      check(
        `${course.id} ${s.date} (${s.topic}) falls on ${course.meetingDay}, not ${DAYS[d.getDay()]}`,
        DAYS[d.getDay()] === course.meetingDay
      );
    }
  }
  const order = dated.map((s) => s.date);
  check(`${course.id} sessions are in date order`, order.join() === [...order].sort().join());

  for (const s of course.sessions) {
    for (const r of s.readings || []) {
      for (const [a, b] of r.ranges || []) {
        check(`${course.id} ${s.date || s.id} "${r.source}" page range ${a}-${b} runs forwards`, a <= b);
      }
    }
  }
}

/* ---------- grading ---------- */

for (const course of data.courses) {
  const g = course.grading;
  if (!g) continue;
  const total = g.categories.reduce((n, c) => n + c.weight, 0);
  // A syllabus that does not add up is the syllabus's problem, not a bug — but
  // it must be declared, so the app can say so rather than quietly projecting
  // from a total it cannot trust.
  check(
    `${course.id} weights total ${total}%, which is fine only if the course declares it`,
    total === 100 || Boolean(g.warning)
  );

  const mine = tasks.filter((t) => t.courseId === course.id);
  const hits = new Map();
  for (const cat of g.categories) {
    if (!cat.match) continue;
    const matched = mine.filter((t) => S.matchesCategory(t, cat.match));
    check(`${course.id}/${cat.id} matches at least one task`, matched.length > 0);
    for (const t of matched) hits.set(t.key, [...(hits.get(t.key) || []), cat.id]);
  }
  // One piece of work counted under two weights is the bug that put a response
  // paper inside the research paper's forty percent as well as its own.
  for (const [key, cats] of hits) {
    check(`${course.id} task ${key} is counted once, not under ${cats.join(' and ')}`, cats.length === 1);
  }
}

/* ---------- the build ---------- */

const app = read('js/app.js');
const sw = read('sw.js');
const index = read('index.html');
const build = app.match(/^const BUILD = '(v\d+)/m)?.[1];
const cache = sw.match(/^const CACHE = 'seminary-(v\d+)'/m)?.[1];
const marked = index.match(/bundle\.js\?v=(v\d+)/)?.[1];
check('js/app.js declares a BUILD', Boolean(build));
check(`sw.js CACHE (${cache}) matches BUILD (${build})`, build && cache === build);
check(`index.html bundle version (${marked}) matches BUILD (${build})`, build && marked === build);

// The browser never sees js/*.js — it loads the bundle. A bundle a build behind
// its sources is an app running code nobody has read.
const before = { bundle: read('js/bundle.js'), dist: read('dist/seminary.html') };
execFileSync('node', [resolve(ROOT, 'tools/build.mjs')], { cwd: ROOT, stdio: 'pipe' });
check('js/bundle.js is in sync with js/*.js (run tools/build.mjs)', before.bundle === read('js/bundle.js'));
check('dist/seminary.html is in sync (run tools/build.mjs)', before.dist === read('dist/seminary.html'));

/* ---------- report ---------- */

if (problems.length) {
  console.error(`data-check: ${problems.length} of ${checks} checks failed\n`);
  for (const p of problems) console.error(`  ✗ ${p}`);
  process.exit(1);
}
console.log(`data-check: ${checks} checks passed`);
