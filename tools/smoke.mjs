// Drive the whole app, at a spread of dates, and fail on anything a reader
// would call broken.
//
//   node tools/smoke.mjs            (builds and serves the repo itself)
//
// Dates matter more than anything else here. Almost every fault that has
// reached a phone was one the app only develops once the calendar moves: work
// that fell off the end of a term, a figure that divides by a number of days
// that has become zero, a course that finished but kept being counted, a plan
// with a month of runway and one week's reading to spread over it. Clicking
// around on the day you wrote the code finds none of that, which is exactly why
// it kept shipping.
//
// Needs playwright and a Chromium.

import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { resolve, dirname, extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 9873;

const TYPES = {
  '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.pdf': 'application/pdf', '.webmanifest': 'application/manifest+json',
  '.txt': 'text/plain', '.wasm': 'application/wasm', '.traineddata': 'application/octet-stream'
};

const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  let p = normalize(decodeURIComponent(url.pathname));
  if (p.endsWith('/')) p += 'index.html';
  const file = resolve(ROOT, '.' + p);
  if (!file.startsWith(ROOT)) { res.writeHead(403).end(); return; }
  try {
    const body = await readFile(file);
    res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream' });
    res.end(body);
  } catch { res.writeHead(404).end('not found'); }
});

// Every view the app can be on, plus every course's own page.
const VIEWS = ['today', 'plan', 'schedule', 'files', 'settings'];
const data = JSON.parse(await readFile(resolve(ROOT, 'data/courses.json'), 'utf8'));
const COURSES = data.courses.map((c) => `course:${c.id}`);

// Chosen because each one broke something: before a term starts, the first week
// of one, mid-term, the last week, the gap between two terms, and long after
// everything has finished.
const DATES = [
  ['2026-08-15', 'before the first term'],
  ['2026-08-26', 'first weeks of term'],
  ['2026-10-27', 'mid-term, both courses running'],
  ['2026-12-07', 'last week of term'],
  ['2026-12-20', 'between terms'],
  ['2027-01-20', 'first week of the spring term'],
  ['2027-02-03', 'a week with no class but reading due'],
  ['2027-02-10', 'mid spring term'],
  ['2027-03-17', 'spring break'],
  ['2027-04-01', 'late spring term'],
  ['2027-05-05', 'the week the exegesis paper is due'],
  ['2027-05-20', 'after everything has finished']
];

const problems = [];
let checks = 0;
const check = (what, ok) => { checks += 1; if (!ok) problems.push(what); };

execFileSync('node', [resolve(ROOT, 'tools/build.mjs')], { cwd: ROOT, stdio: 'pipe' });
await new Promise((ok) => server.listen(PORT, ok));

// CI installs Playwright's own Chromium and it is found without being told.
// A machine that already has one keeps it at a fixed path, and Playwright will
// not look there — so try its own first, then fall back rather than making
// whoever runs this locally go and find an environment variable.
const ARGS = ['--no-sandbox', '--proxy-server=direct://', '--proxy-bypass-list=*'];
const launch = async () => {
  if (process.env.CHROMIUM) return chromium.launch({ executablePath: process.env.CHROMIUM, args: ARGS });
  try {
    return await chromium.launch({ args: ARGS });
  } catch (err) {
    for (const path of ['/opt/pw-browsers/chromium', '/usr/bin/chromium', '/usr/bin/chromium-browser']) {
      try {
        return await chromium.launch({ executablePath: path, args: ARGS });
      } catch {}
    }
    throw err;
  }
};
const browser = await launch();

for (const [iso, why] of DATES) {
  for (const scheme of ['dark', 'light']) {
    const where = `${iso} (${why}, ${scheme})`;
    const page = await browser.newPage({ viewport: { width: 430, height: 900 }, colorScheme: scheme });
    const errs = [];
    page.on('pageerror', (e) => errs.push(`${e.message}`));
    page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });

    // Freeze the clock before any of the app's code runs.
    await page.addInitScript((d) => {
      const Real = Date;
      const fixed = new Real(`${d}T10:00:00`).getTime();
      class Frozen extends Real {
        constructor(...a) { return a.length ? new Real(...a) : new Real(fixed); }
        static now() { return fixed; }
      }
      globalThis.Date = Frozen;
    }, iso);

    await page.goto(`http://127.0.0.1:${PORT}/index.html`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(700);

    for (const view of [...VIEWS, ...COURSES]) {
      await page.evaluate((v) => { location.hash = v; }, view);
      await page.waitForTimeout(260);
      const text = await page.evaluate(() => document.getElementById('app')?.innerText ?? '');

      check(`${where} ${view}: renders something`, text.trim().length > 40);
      // A number that came out of arithmetic nobody guarded.
      const junk = text.match(/NaN|Infinity|\bundefined\b|\[object Object\]/);
      check(`${where} ${view}: no NaN/Infinity/undefined — saw "${junk?.[0]}"`, !junk);
      // A list item outside a list means the markup was nested wrongly and the
      // browser moved it; that is how every row once showed its title twice.
      const stray = await page.evaluate(() =>
        [...document.querySelectorAll('li')].filter((li) => !/^(UL|OL|MENU)$/.test(li.parentElement?.tagName)).length);
      check(`${where} ${view}: no list item outside a list (${stray})`, stray === 0);
      // Nothing should overflow a phone sideways.
      const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      check(`${where} ${view}: no sideways scroll (${over}px)`, over <= 1);
    }

    // The header named a term written into the markup, and went on naming it a
    // year after that term ended.
    const named = await page.evaluate(() => document.getElementById('brand-term')?.textContent?.trim());
    const expected = iso < '2026-12-09' ? 'Fall 2026' : 'Spring 2027';
    check(`${where}: header names ${expected}, not "${named}"`, named === expected);

    check(`${where}: no console or page errors — ${errs.slice(0, 2).join(' | ')}`, errs.length === 0);
    await page.close();
  }
}

/* ---------- state has to survive, which is the worst bug of the lot ---------- */

{
  const page = await browser.newPage({ viewport: { width: 430, height: 900 } });
  const errs = [];
  page.on('pageerror', (e) => errs.push(e.message));
  // Mid-term, so the home page certainly has work on it to tick. Between terms
  // everything is folded away and there is nothing visible to click.
  await page.addInitScript(() => {
    const Real = Date;
    const fixed = new Real('2026-10-27T10:00:00').getTime();
    class Frozen extends Real {
      constructor(...a) { return a.length ? new Real(...a) : new Real(fixed); }
      static now() { return fixed; }
    }
    globalThis.Date = Frozen;
  });
  await page.goto(`http://127.0.0.1:${PORT}/index.html`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(800);

  // Tick the first thing on the page, then reload and look for it again. A
  // mistake in how saved state is read once made this silently return nothing,
  // which reads as a fresh install and then overwrites a term's progress.
  const box = page.locator('li.task label.check').locator('visible=true').first();
  check('state: there is something to tick', (await box.count()) > 0);
  if (await box.count()) {
    await box.click();
    await page.waitForTimeout(400);
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('seminary.v1') || '{}').done || {});
    check('state: ticking saves', Object.keys(saved).length > 0);
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForTimeout(800);
    const after = await page.evaluate(() => JSON.parse(localStorage.getItem('seminary.v1') || '{}').done || {});
    check('state: a tick survives a reload', JSON.stringify(saved) === JSON.stringify(after));
    check('state: reading saved progress logs no warning', !errs.some((e) => /saved progress/i.test(e)));
  }
  await page.close();
}

await browser.close();
server.close();

if (problems.length) {
  console.error(`smoke: ${problems.length} of ${checks} checks failed\n`);
  for (const p of problems.slice(0, 40)) console.error(`  ✗ ${p}`);
  if (problems.length > 40) console.error(`  … and ${problems.length - 40} more`);
  process.exit(1);
}
console.log(`smoke: ${checks} checks passed across ${DATES.length} dates`);
