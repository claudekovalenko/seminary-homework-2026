// Turns the raw syllabus JSON into dated, measurable work:
// page counts, effort estimates, deadlines, and a day-by-day reading plan.

import { settings, overrideFor, isDone, progressFor, sessionDates, extensions } from './store.js';

/* ---------- dates ---------- */

export function parseDate(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d);
}

export function toISO(date) {
  const p = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}`;
}

export function startOfToday() {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d;
}

export const addDays = (date, n) => {
  const d = new Date(date);
  d.setDate(d.getDate() + n);
  return d;
};

export const daysBetween = (a, b) => Math.round((parseDay(b) - parseDay(a)) / 86400000);

function parseDay(d) {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x;
}

export function withTime(date, hhmm) {
  const [h, m] = (hhmm || '09:00').split(':').map(Number);
  const d = new Date(date);
  d.setHours(h, m, 0, 0);
  return d;
}

export function formatDate(date, opts = { weekday: 'short', month: 'short', day: 'numeric' }) {
  return parseDay(date).toLocaleDateString(undefined, opts);
}

export function relativeDay(date) {
  const n = daysBetween(startOfToday(), date);
  if (n === 0) return 'Today';
  if (n === 1) return 'Tomorrow';
  if (n === -1) return 'Yesterday';
  if (n < 0) return `${-n} days ago`;
  return `in ${n} days`;
}

/* ---------- page ranges ---------- */

export const rangePages = (ranges) => (ranges || []).reduce((sum, [lo, hi]) => sum + (hi - lo + 1), 0);

// Join ranges that touch or overlap, so "1–3" plus "4–6" prints as "1–6".
export function mergeRanges(ranges) {
  const out = [];
  for (const [lo, hi] of [...(ranges || [])].sort((a, b) => a[0] - b[0])) {
    const last = out[out.length - 1];
    if (last && lo <= last[1] + 1) last[1] = Math.max(last[1], hi);
    else out.push([lo, hi]);
  }
  return out;
}

export function formatRanges(ranges) {
  return mergeRanges(ranges)
    .map(([lo, hi]) => (lo === hi ? `${lo}` : `${lo}–${hi}`))
    .join('; ');
}

// Take the first `count` pages out of a list of ranges.
// Returns [taken, rest] so a long chunk can be spread across days as real page numbers.
export function sliceRanges(ranges, count) {
  const taken = [];
  const rest = [];
  let left = count;
  for (const [lo, hi] of ranges) {
    const size = hi - lo + 1;
    if (left <= 0) {
      rest.push([lo, hi]);
    } else if (size <= left) {
      taken.push([lo, hi]);
      left -= size;
    } else {
      taken.push([lo, lo + left - 1]);
      rest.push([lo + left, hi]);
      left = 0;
    }
  }
  return [taken, rest];
}

/* ---------- measuring one reading ---------- */

export function pagesOf(item, key) {
  const override = overrideFor(key);
  if (typeof override === 'number') return override;
  if (item.ranges && item.ranges.length) return rangePages(item.ranges);
  if (typeof item.pages === 'number') return item.pages;
  if (typeof item.estPages === 'number') return item.estPages;
  if (typeof item.chapters === 'number') return item.chapters * settings().defaultChapterPages;
  return 0;
}

export function minutesOf(item, key) {
  const s = settings();
  if (item.unit === 'verses') return (item.verses || 0) * s.minsPerGreekVerse;
  if (item.unit === 'chapters') return (item.chapters || 0) * s.minsPerBibleChapter;
  return pagesOf(item, key) * s.minsPerPage;
}

export function amountLabel(item, key) {
  if (item.unit === 'verses') return `${item.verses} verses`;
  if (item.unit === 'chapters') return `${item.chapters} ch.`;
  const p = pagesOf(item, key);
  const approx = isEstimated(item, key) ? '~' : '';
  return `${approx}${p} pp.`;
}

export function isEstimated(item, key) {
  if (typeof overrideFor(key) === 'number') return false;
  if (item.ranges && item.ranges.length) return false;
  return Boolean(item.estimated) || typeof item.chapters === 'number';
}

export const formatMinutes = (mins) => {
  const m = Math.round(mins);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  const r = m % 60;
  return r ? `${h}h ${r}m` : `${h}h`;
};

/* ---------- class times ---------- */

// Fallback used when a course's meeting time has not been confirmed yet.
export const ASSUMED_CLASS_TIME = '18:00';

/** The time a course meets: your setting first, then the syllabus, then a guess. */
export function classTimeFor(course) {
  return settings().classTimes?.[course.id] || course.classTime || ASSUMED_CLASS_TIME;
}

/** True when the meeting time is still an assumption rather than a known fact. */
export function classTimeIsAssumed(course) {
  return !settings().classTimes?.[course.id] && !course.classTime;
}

/**
 * The last day you can still read for a class. An evening class leaves the
 * class day itself usable; a morning one does not.
 */
export function lastStudyDay(deadline, from) {
  const eveningClass = deadline.getHours() >= 17;
  if (eveningClass && daysBetween(from, deadline) >= 0) return parseDay(deadline);
  return daysBetween(from, deadline) >= 1 ? addDays(deadline, -1) : from;
}

/* ---------- the weekly finish line ---------- */

/**
 * The weekday a week's work is meant to be finished on, or null when the
 * finish line is switched off. 0 = Sunday .. 6 = Saturday.
 */
export function finishDay() {
  const d = settings().finishDay;
  return Number.isInteger(d) && d >= 0 && d <= 6 ? d : null;
}

/**
 * The day the plan actually aims at.
 *
 * Class sets the hard deadline, but a deadline is not a plan: reading that may
 * legally be done up to Tuesday evening gets done on Tuesday evening. The
 * finish line pulls the week forward onto the last Saturday before class, so
 * Sunday and Monday are slack instead of being the plan. It only ever moves the
 * target earlier, and never behind today — a Saturday already gone is no use to
 * anyone, so in that case the class cutoff stands.
 */
export function targetDay(deadline, from = startOfToday()) {
  const last = lastStudyDay(deadline, from);
  const day = finishDay();
  if (day === null) return last;
  const back = (parseDay(last).getDay() - day + 7) % 7;
  const aim = addDays(last, -back);
  return daysBetween(from, aim) >= 0 ? aim : last;
}

/** True when it is the finish line, rather than the class, setting the target. */
export function finishLineApplies(deadline, from = startOfToday()) {
  return daysBetween(targetDay(deadline, from), lastStudyDay(deadline, from)) > 0;
}

/* ---------- Bible readings, passage by passage ---------- */

/**
 * Break a week's Bible reading into the passages it is actually made of.
 *
 *   "Ps 1; Ps 27; 1 Cor 13; Rev 22"  -> four passages
 *   "Isa 40–48"                      -> nine, one per chapter
 *   "Rom 1–2:15"                     -> "Rom 1" and "Rom 2:1–15"
 *   "Rom 5:12–21"                    -> one, since it is part of a chapter
 *
 * A syllabus writes a week's worth on one line; a day's reading is one chapter
 * of it. Anything unparseable is kept whole rather than mangled — better a
 * passage that does not split than one that comes out wrong.
 */
export function bibleUnits(ref) {
  const out = [];
  for (const piece of String(ref || '').split(/[;,]/)) {
    const segment = piece.trim();
    if (!segment) continue;

    const parts = segment.match(/^(.*[A-Za-z.])\s+([\d:–—-]+)$/);
    if (!parts) {
      out.push(segment);
      continue;
    }
    const book = parts[1].trim();
    const spec = parts[2];

    // Part of a single chapter: "5:12–21", "3:16".
    if (/^\d+:\d+([–—-]\d+)?$/.test(spec)) {
      out.push(`${book} ${spec}`);
      continue;
    }
    // Whole chapters, then part of the last: "1–2:15".
    const partial = spec.match(/^(\d+)[–—-](\d+):(\d+)$/);
    if (partial) {
      for (let n = Number(partial[1]); n < Number(partial[2]); n++) out.push(`${book} ${n}`);
      out.push(`${book} ${partial[2]}:1–${partial[3]}`);
      continue;
    }
    // A run of whole chapters: "40–48".
    const run = spec.match(/^(\d+)[–—-](\d+)$/);
    if (run && Number(run[2]) > Number(run[1])) {
      for (let n = Number(run[1]); n <= Number(run[2]); n++) out.push(`${book} ${n}`);
      continue;
    }
    out.push(segment);
  }
  return out;
}

/**
 * How many of `count` things to do on each of `days` days, heaviest first.
 * Six readings over five days is 2,1,1,1,1 — the extra goes at the front, where
 * there is still time to absorb it, rather than at the end against the deadline.
 */
export function spread(count, days) {
  if (days <= 0) return [];
  const each = Math.floor(count / days);
  const extra = count % days;
  return Array.from({ length: days }, (_, i) => each + (i < extra ? 1 : 0));
}

/* ---------- normalising the syllabus ---------- */

export const keyFor = (courseId, date, kind, idx) => `${courseId}|${date}|${kind}|${idx}`;

/**
 * When a session actually happens.
 *
 * Applied Theology is arranged between the student, the professor and a pastor,
 * so its meetings have no date in the syllabus at all. They keep a stable id
 * instead, and a date once you have set one in the app. Until then the work is
 * real and tickable but has no deadline, and nothing may pretend otherwise.
 */
export function sessionDate(course, session) {
  // A class the syllabus dated can be moved by an extension; the syllabus date
  // is kept underneath it, so giving the extension back restores the original.
  if (session.date) return extensions()[`${course.id}|${session.date}`] || session.date;
  // A meeting you arrange yourself has no date until you set one.
  return sessionDates()[`${course.id}|${session.id}`] || null;
}

/** The date a session was originally set for, whatever it has been moved to. */
export const originalDate = (session) => session.date || null;

/** How many days an extension moved a class, or 0 if it has not been moved. */
export function extensionDays(course, session) {
  if (!session.date) return 0;
  const moved = extensions()[`${course.id}|${session.date}`];
  return moved ? daysBetween(parseDate(session.date), parseDate(moved)) : 0;
}

/** The part of a task's key that identifies its session, dated or not. */
const sessionKey = (session) => session.date || session.id;

// How much of a task is left once completion and part-way progress are applied.
function applyProgress(task) {
  const s = settings();
  if (isDone(task.key)) {
    return { ...task, read: task.pages, baseRanges: task.ranges, remainingPages: 0, remainingRanges: [], remaining: 0, complete: true };
  }
  // For a project, progress is logged in minutes; for a reading, in pages.
  if (task.unit === 'project') {
    const logged = Math.min(progressFor(task.key), task.minutes);
    return {
      ...task,
      read: logged,
      remainingPages: 0,
      remainingRanges: null,
      remaining: Math.max(0, task.minutes - logged),
      complete: false
    };
  }
  // Bible reading is counted in chapters, not pages, but it is tracked exactly
  // the same way: how many of them you have got through so far.
  const counted = task.unit === 'pages' || task.unit === 'chapters';
  const read = counted ? Math.min(progressFor(task.key), task.pages) : 0;

  // A reading given only as "ch. 4" still has a length, so give it a notional
  // 1..n range. That lets it be split across days as "pages 1–8 of 22" instead
  // of being dumped whole onto one evening.
  const hasRealRanges = Boolean(task.ranges?.length);
  const baseRanges = hasRealRanges ? task.ranges : counted && task.pages > 0 ? [[1, task.pages]] : null;

  const remainingRanges = baseRanges ? sliceRanges(baseRanges, read)[1] : null;
  const remainingPages = baseRanges ? rangePages(remainingRanges) : Math.max(0, task.pages - read);
  const perUnit = task.unit === 'chapters' ? s.minsPerBibleChapter : s.minsPerPage;
  const remaining = counted ? remainingPages * perUnit : task.minutes;
  return { ...task, read, baseRanges, synthetic: !hasRealRanges, remainingPages, remainingRanges, remaining, complete: false };
}

/**
 * Long-run work (papers, projects): what to do about it today, given that the
 * remaining effort is spread evenly over the study days still available.
 */
export function projectPace(task, from = startOfToday()) {
  const s = settings();
  const start = task.startPlanning ? parseDate(task.startPlanning) : from;
  if (parseDay(from) < parseDay(start)) return null;
  const deadline = dueAt(task);
  if (!deadline) return null;
  const days = studyDaysBetween(from, lastStudyDay(deadline, from), s.studyDays);
  const perDay = task.remaining / days.length;
  const todayIsStudyDay = days.some((d) => daysBetween(d, from) === 0);
  return { perDay, days: days.length, todayIsStudyDay, deadline };
}

// One flat list of everything with a date attached.
export function buildTasks(data) {
  const tasks = [];
  for (const course of data.courses) {
    for (const session of course.sessions) {
      // A session you arrange yourself has no date until you set one. Its work
      // still exists; it simply has nothing to be due by.
      const when = sessionDate(course, session);
      const slot = sessionKey(session);
      const ctx = {
        courseId: course.id,
        course: course.short || course.name,
        courseName: course.name,
        color: course.color,
        sessionDate: slot,
        sessionId: session.id || session.date,
        undated: !when,
        arrangeBy: session.when || null,
        topic: session.topic,
        classTime: classTimeFor(course),
        classTimeAssumed: classTimeIsAssumed(course)
      };

      (session.readings || []).forEach((item, i) => {
        const key = keyFor(course.id, slot, 'r', i);
        tasks.push({
          ...ctx,
          key,
          kind: 'reading',
          order: item.order ?? i + 1,
          title: item.source,
          // The physical book/PDF this reading lives in — attachments key off it.
          material: item.material || item.source,
          detail: item.ref,
          format: item.format,
          driver: Boolean(item.driver),
          flag: item.flag,
          unit: item.unit || 'pages',
          ranges: item.ranges || null,
          verses: item.verses,
          raw: item,
          due: when,
          dueTime: classTimeFor(course),
          pages: pagesOf(item, key),
          minutes: minutesOf(item, key),
          estimated: isEstimated(item, key)
        });
      });

      if (session.bible) {
        const key = keyFor(course.id, slot, 'b', 0);
        // The passages themselves, so a day can be given one chapter rather
        // than "the Bible reading" whole. The syllabus's own count is a
        // fallback for anything the parser cannot make sense of.
        const units = bibleUnits(session.bible.ref);
        const chapters = units.length || session.bible.chapters || 0;
        const item = { unit: 'chapters', chapters };
        tasks.push({
          ...ctx,
          key,
          kind: 'bible',
          order: 99,
          title: 'Bible reading',
          detail: session.bible.ref,
          unit: 'chapters',
          chapters,
          units,
          raw: item,
          due: when,
          dueTime: classTimeFor(course),
          pages: chapters,
          minutes: minutesOf(item, key),
          estimated: false
        });
      }

      (session.assignments || []).forEach((a, i) => {
        const key = keyFor(course.id, slot, 'a', i);
        // Papers and projects are long-run work: they get their own planning
        // window rather than being crammed into the week they are due.
        const isProject = typeof a.effortMinutes === 'number';
        const sitting = a.type === 'quiz' || a.type === 'exam' ? 0 : 30;
        tasks.push({
          ...ctx,
          key,
          kind: 'assignment',
          type: a.type,
          unit: isProject ? 'project' : 'task',
          order: 100 + i,
          title: a.title,
          // A meeting you arrange yourself has no class to be before.
          detail:
            a.note ||
            (course.datesUnknown
              ? a.atClass
                ? 'When you meet'
                : 'Before you meet'
              : a.atClass
                ? 'At the beginning of class'
                : 'Due before class'),
          atClass: Boolean(a.atClass),
          startPlanning: a.startPlanning || null,
          raw: a,
          due: a.due || when,
          dueTime: a.dueTime || classTimeFor(course),
          pages: 0,
          minutes: isProject ? a.effortMinutes : sitting,
          estimated: isProject,
          project: isProject
        });
      });
    }
  }
  // Dated work first, in date order; anything you have yet to arrange sorts to
  // the end, where it waits rather than pretending to be imminent.
  const when = (t) => (t.due ? parseDate(t.due).getTime() : Infinity);
  return tasks
    .map(applyProgress)
    .sort((a, b) => when(a) - when(b) || a.courseId.localeCompare(b.courseId) || a.order - b.order);
}

/** When a task is due, or null for work you have not put a date on yet. */
export const dueAt = (task) => (task.due ? withTime(parseDate(task.due), task.dueTime) : null);

/* ---------- the week you are currently working toward ---------- */

// Every session whose work is still ahead of you, grouped by course.
export function upcomingSessions(data, from = startOfToday()) {
  const out = [];
  for (const course of data.courses) {
    for (const session of course.sessions) {
      const when = sessionDate(course, session);
      // Nothing to plan toward until a date exists.
      if (!when) continue;
      const d = parseDate(when);
      if (d < from) continue;
      out.push({ course, session, date: d });
    }
  }
  return out.sort((a, b) => a.date - b.date);
}

// The next class meeting for each course (what you're reading for right now).
export function nextSessionPerCourse(data, from = startOfToday()) {
  const map = new Map();
  for (const { course, session, date } of upcomingSessions(data, from)) {
    if (!map.has(course.id)) map.set(course.id, { course, session, date });
  }
  return [...map.values()].sort((a, b) => a.date - b.date);
}

/* ---------- falling behind ---------- */

/**
 * When the reading for a class meeting became yours to do: the day after the
 * course last met. That is the window an even pace is measured against, and
 * without it "behind" has nothing to be behind of.
 */
export function windowStartFor(course, session) {
  const start = sessionDate(course, session);
  if (!start) return null;
  const here = parseDate(start);
  let prev = null;
  for (const other of course.sessions) {
    const when = sessionDate(course, other);
    if (!when) continue;
    const d = parseDate(when);
    if (d < here && (!prev || d > prev)) prev = d;
  }
  return prev ? addDays(prev, 1) : addDays(here, -7);
}

/**
 * Whether you are keeping up, and by how much you are not.
 *
 * The plan already re-spreads whatever is left over the days that remain, so
 * missing a day silently raises every day after it. This works out by how much:
 * compare what is actually left against what an even pace from the start of the
 * week would have left by now. The difference is the reading you owe yourself.
 */
export function pace(tasks, deadline, { from = startOfToday(), windowStart = null } = {}) {
  const s = settings();
  const total = tasks.reduce((sum, t) => sum + t.minutes, 0);
  const remaining = tasks.reduce((sum, t) => sum + t.remaining, 0);
  const start = windowStart && windowStart < from ? windowStart : from;
  // Measured against the finish line, not the class: if the aim is Saturday,
  // being "on pace" on Sunday night has to mean finished, not nearly there.
  const whole = studyDaysBetween(start, targetDay(deadline, start), s.studyDays);
  const left = studyDaysBetween(from, targetDay(deadline, from), s.studyDays);

  const evenPerDay = total / whole.length;
  const perDayNow = remaining / left.length;
  // Where an even pace would have left you standing today.
  const shouldRemain = Math.min(total, evenPerDay * left.length);
  const behind = Math.max(0, remaining - shouldRemain);

  return {
    total,
    remaining,
    evenPerDay,
    perDayNow,
    behind,
    daysMissed: evenPerDay > 0 ? Math.round(behind / evenPerDay) : 0,
    daysLeft: left.length,
    days: whole.length,
    // Half a day's slippage is rounding, not a problem worth a banner.
    onTrack: behind < evenPerDay * 0.5
  };
}

/**
 * Unfinished work whose class has already met.
 *
 * The schedule moves on the moment a class is over, so without this the reading
 * you never got to simply disappears — no reminder, no plan, nothing ever asks
 * for it again.
 */
export function overdue(tasks, { from = new Date() } = {}) {
  return tasks.filter((t) => !t.complete && t.due && dueAt(t) < from).sort((a, b) => dueAt(a) - dueAt(b));
}

/* ---------- how long you have actually worked ---------- */

/** Monday of the week containing `date` — where a study week is taken to start. */
export function weekStart(date = new Date()) {
  const d = parseDay(date);
  // getDay() is 0 for Sunday, so Sunday belongs to the week that just ended.
  const back = (d.getDay() + 6) % 7;
  return addDays(d, -back);
}

/**
 * Time worked in a week, from the log of sittings plus whatever is on the clock
 * right now. Grouped by course and by day, because "how long this week" is only
 * useful next to where it went.
 */
export function weekOfWork(log, { from = weekStart(), running = null, now = new Date() } = {}) {
  const to = addDays(from, 7);
  const entries = (log || []).filter((e) => {
    const at = new Date(e.at);
    return at >= from && at < to;
  });

  // The sitting in progress counts toward today, so the total moves as you work.
  const live = running
    ? Math.max(0, Math.round((now.getTime() - new Date(running.startedAt).getTime()) / 60000))
    : 0;
  const all = live > 0 ? [...entries, { ...running, minutes: live, at: now.toISOString() }] : entries;

  const byCourse = new Map();
  const byDay = Array.from({ length: 7 }, (_, i) => ({ date: addDays(from, i), minutes: 0 }));
  for (const e of all) {
    byCourse.set(e.courseId || 'other', (byCourse.get(e.courseId || 'other') || 0) + e.minutes);
    const i = daysBetween(from, new Date(e.at));
    if (i >= 0 && i < 7) byDay[i].minutes += e.minutes;
  }

  return {
    from,
    total: all.reduce((sum, e) => sum + e.minutes, 0),
    live,
    sittings: all.length,
    byCourse,
    byDay,
    entries: entries.slice().sort((a, b) => new Date(b.at) - new Date(a.at))
  };
}

/** Minutes logged against one item, whenever they were worked. */
export function timeOn(log, key) {
  return (log || []).filter((e) => e.key === key).reduce((sum, e) => sum + e.minutes, 0);
}

/* ---------- the long game ---------- */

// Half an hour a day is about the pace a big piece of work is bearable at.
// Start later than that and it stops being planned and becomes a weekend.
const COMFORTABLE_DAILY = 30;

/**
 * The last day you could begin and still keep to half an hour a day.
 *
 * Counted in study days walked back from the deadline, so a week with only two
 * reading days in it demands an earlier start than a week with six. A date in
 * the past is a real answer: it means the comfortable start has gone and what
 * is left will be denser than that.
 */
function latestStart(minutes, deadline, studyDays) {
  const need = Math.max(1, Math.ceil(minutes / COMFORTABLE_DAILY));
  let d = parseDay(deadline);
  let counted = 0;
  for (let i = 0; i < 500; i++) {
    if (studyDays.includes(d.getDay())) counted += 1;
    if (counted >= need) return d;
    d = addDays(d, -1);
  }
  return d;
}

/** What slice of a course's grade one task belongs to, as a percentage. */
function weightOf(course, task) {
  const hit = (course?.grading?.categories || []).find((c) => c.match && inCategory(task, c.match));
  return hit ? hit.weight : null;
}

/**
 * The work that is genuinely large, across every course, ordered by when it has
 * to be *started* rather than when it is due.
 *
 * Those two orderings disagree, and the disagreement is the whole point: a
 * fifteen-hour paper due in six weeks needs starting before a two-hour one due
 * next Tuesday. A weekly reading announces itself — it is on the page every
 * day until it is done. The big things do the opposite: they sit silently at a
 * date far enough away to ignore, and then arrive all at once. Three of them
 * land in the same fortnight this term.
 *
 * Work that waits on somebody else's calendar counts as big however short it
 * is, because the task is not the hard part — getting the date is.
 */
export function bigTasks(data, tasks, { from = startOfToday(), minMinutes = 120 } = {}) {
  const s = settings();
  const out = [];
  for (const t of tasks) {
    if (t.complete) continue;
    const effort = t.raw?.effortMinutes ?? null;
    const needsOthers = Boolean(t.raw?.dependsOnOthers);
    if (!needsOthers && (effort == null || effort < minMinutes)) continue;

    const course = data.courses.find((c) => c.id === t.courseId) || null;
    const deadline = dueAt(t);
    // Work whose date has gone is not the long game any more, whatever its
    // size. It is late, and the home page already lists it where it can be
    // ticked off. This is for what is still coming.
    if (deadline && daysBetween(from, deadline) < 0) continue;
    const remaining = t.remaining ?? t.minutes ?? effort ?? 0;
    const startBy = deadline ? latestStart(remaining, deadline, s.studyDays) : null;

    out.push({
      task: t,
      course,
      weight: weightOf(course, t),
      effort,
      remaining,
      done: effort ? Math.max(0, effort - remaining) : 0,
      deadline,
      daysLeft: deadline ? daysBetween(from, deadline) : null,
      startBy,
      // Past its comfortable start, so every day from here is denser than planned.
      overdueStart: Boolean(startBy) && daysBetween(from, startBy) < 0,
      needsOthers,
      undated: !deadline
    });
  }
  return out.sort((a, b) => {
    // Work you have to arrange yourself has no date to sort by, but it is the
    // easiest to let slide, so it sits at the end rather than dropping off.
    if (a.undated !== b.undated) return a.undated ? 1 : -1;
    const ax = a.startBy ? a.startBy.getTime() : Infinity;
    const bx = b.startBy ? b.startBy.getTime() : Infinity;
    return ax - bx || (b.remaining || 0) - (a.remaining || 0);
  });
}

/* ---------- what the work is actually worth ---------- */

/**
 * Which tasks a grading category covers. Every field present has to match.
 *
 * Exported so tools/data-check.mjs can ask the real matcher whether a category
 * catches anything, and whether two of them catch the same piece of work. A
 * copy of this logic in the checker would drift from it, and then agree with
 * itself while disagreeing with the app.
 */
export function matchesCategory(task, m) {
  return inCategory(task, m);
}

function inCategory(task, m) {
  if (!m) return false;
  // A syllabus sometimes puts two unlike things under one weight — Ecclesial
  // Theology's 40% covers the reading log and the response papers together —
  // and the fields below can only narrow, never combine.
  if (m.any) return m.any.some((x) => inCategory(task, x));
  if (m.kind && !m.kind.includes(task.kind)) return false;
  if (m.type && !m.type.includes(task.type)) return false;
  if (m.unit && !m.unit.includes(task.unit)) return false;
  if (m.sessionIds && !m.sessionIds.includes(task.sessionId)) return false;
  if (m.titleIncludes && !String(task.title || '').includes(m.titleIncludes)) return false;
  return true;
}

/** Where a percentage lands on the syllabus's letter scale. */
export function letterFor(pct, scale) {
  if (!scale?.length || !Number.isFinite(pct)) return null;
  return (scale.find((row) => pct >= row.min) || scale[scale.length - 1]).grade;
}

/**
 * One course's grade, broken down by category.
 *
 * Two kinds of category, and the difference matters more than anything else
 * here. Where the syllabus gives credit for *doing* the work — reading before
 * class, uploading the diagram, spending the hour — ticking it off is the
 * grade, so the ticks already being made drive the figure. Where work is marked
 * on how good it is, no amount of ticking says anything, so it reads "not
 * marked" rather than inventing a number that would feel safer than it is.
 *
 * A mark you were actually given always wins, and settles that category.
 */
export function gradeReport(course, tasks, { scores = {}, effort = {}, target = 60, scale = [] } = {}) {
  const grading = course.grading;
  if (!grading) return null;
  const mine = tasks.filter((t) => t.courseId === course.id);

  const categories = grading.categories.map((cat) => {
    const items = cat.match ? mine.filter((t) => inCategory(t, cat.match)) : [];
    const done = items.filter((t) => t.complete).length;
    const left = items.length - done;

    // What is left to do, in minutes. Revision for a quiz or an exam costs time
    // the planner never counts, so the syllabus data carries a per-sitting
    // estimate; your own correction beats both.
    const override = effort[`${course.id}|${cat.id}`];
    const perItem = (t) => (cat.minutesPerItem != null ? cat.minutesPerItem : t.remaining ?? t.minutes ?? 0);
    const minutesLeft =
      override != null ? override : items.filter((t) => !t.complete).reduce((n, t) => n + perItem(t), 0);

    const marked = scores[`${course.id}|${cat.id}`];
    const hasMark = Number.isFinite(marked);
    const byTicks = cat.basis === 'completion' && items.length > 0;

    let earned, atStake;
    if (hasMark) {
      earned = (cat.weight * marked) / 100;
      atStake = 0;
    } else if (byTicks) {
      earned = (cat.weight * done) / items.length;
      atStake = (cat.weight * left) / items.length;
    } else {
      earned = 0;
      atStake = cat.weight;
    }

    return {
      ...cat,
      items: items.length,
      done,
      left,
      minutesLeft,
      marked: hasMark ? marked : null,
      source: hasMark ? 'marked' : byTicks ? 'ticks' : 'unknown',
      earned,
      atStake,
      // The number to sort a week by: how much of the final grade one hour of
      // this is still worth. Nothing to do, or no idea how long, is not a
      // bargain — it is incomparable, so it sorts out rather than to the top.
      perHour: atStake > 0 && minutesLeft > 0 ? atStake / (minutesLeft / 60) : null
    };
  });

  const weightTotal = categories.reduce((n, c) => n + c.weight, 0);
  const earned = categories.reduce((n, c) => n + c.earned, 0);
  const atStake = categories.reduce((n, c) => n + c.atStake, 0);
  const minutesLeft = categories.reduce((n, c) => n + c.minutesLeft, 0);
  const needed = atStake > 0 ? ((target - earned) / atStake) * 100 : null;

  return {
    course,
    categories,
    weightTotal,
    weightsOff: Math.abs(weightTotal - 100) > 0.5,
    source: grading.source || null,
    // A syllabus can be wrong in a way its own arithmetic hides: weights that
    // add to exactly 100 twice, by two different routes. That has to be said.
    warning: grading.warning || null,
    watch: grading.watch || [],
    earned,
    atStake,
    minutesLeft,
    max: earned + atStake,
    target,
    needed,
    secured: needed !== null && needed <= 0,
    lost: needed !== null && needed > 100,
    letter: letterFor(earned + atStake, scale)
  };
}

/* ---------- terms ---------- */

/**
 * The courses grouped by term, newest first, each marked finished or not.
 *
 * A term is finished once its last class has been and gone. That is not the
 * same as its work being done — Applied Theology's meetings never had dates to
 * miss — so a finished term keeps everything it is still owed, and keeps it
 * tickable. What it loses is the right to be quoted alongside the term you are
 * actually in: "187 hours left across four courses" is a useless number when
 * 119 of those hours belong to classes that stopped meeting a fortnight ago.
 */
export function terms(data, from = startOfToday()) {
  const byTerm = new Map();
  for (const course of data.courses) {
    const name = course.term || data.term || 'Term';
    const g = byTerm.get(name) || { name, courses: [], last: null };
    g.courses.push(course);
    for (const session of course.sessions) {
      const when = sessionDate(course, session);
      if (when && (!g.last || when > g.last)) g.last = when;
    }
    byTerm.set(name, g);
  }
  return [...byTerm.values()]
    .map((g) => ({ ...g, finished: Boolean(g.last) && daysBetween(from, parseDate(g.last)) < 0 }))
    .sort((a, b) => (a.last && b.last ? b.last.localeCompare(a.last) : 0));
}

/** The term you are actually in: the first one still to finish. */
export function currentTerm(data, from = startOfToday()) {
  const all = terms(data, from);
  // terms() sorts newest-last first, so the first unfinished one is the term
  // furthest out, not the one you are in. The term you are in is the unfinished
  // one that ends soonest; with none unfinished, the one that ended last.
  const live = all.filter((t) => !t.finished);
  if (live.length) {
    return live.reduce((soonest, t) => (!soonest.last || (t.last && t.last < soonest.last) ? t : soonest));
  }
  return all[0] || null;
}

/* ---------- the cheap points ---------- */

/**
 * Work that is graded on being *done* rather than on being good, still
 * outstanding, with what each piece is actually worth.
 *
 * This is the other half of the long game. Large work is dangerous because it
 * is quiet; this work is dangerous because it is small. A single week's reading
 * looks like an evening you can afford to skip, and it is — the cost only shows
 * up as a category quietly bleeding points all term. Naming the number on each
 * one puts the choice where it belongs: this reading is worth 1.2 points of
 * your final grade, and no part of that depends on how well you do it.
 *
 * A category's weight is split evenly across its items, which is how a syllabus
 * that says "credit for completing the assigned reading" actually behaves.
 */
export function quickWins(data, tasks, { from = startOfToday(), withinDays = 14 } = {}) {
  const out = [];
  for (const course of data.courses) {
    const cats = (course.grading?.categories || []).filter((c) => c.basis === 'completion' && c.match);
    if (!cats.length) continue;
    const mine = tasks.filter((t) => t.courseId === course.id);
    for (const cat of cats) {
      const items = mine.filter((t) => inCategory(t, cat.match));
      if (!items.length) continue;
      const perItem = cat.weight / items.length;
      for (const t of items) {
        if (t.complete) continue;
        const deadline = dueAt(t);
        // Undated work cannot be "this fortnight's"; it is in the long game's
        // list of things to arrange instead.
        if (!deadline) continue;
        const days = daysBetween(from, deadline);
        if (days < 0 || days > withinDays) continue;
        const minutes = t.remaining ?? t.minutes ?? 0;
        out.push({
          task: t,
          course,
          category: cat,
          points: perItem,
          minutes,
          days,
          deadline,
          perHour: minutes > 0 ? perItem / (minutes / 60) : null
        });
      }
    }
  }
  // Best value first — the whole point is which of these to do tonight.
  return out.sort((a, b) => (b.perHour ?? -1) - (a.perHour ?? -1) || a.days - b.days);
}

/* ---------- the daily rhythm ---------- */

/**
 * How the daily habits are going — today's boxes, and the week behind them.
 *
 * Deliberately forgiving, because the whole point of the thing is that it is
 * not another way to be behind. A day counts as kept if you touched it at all,
 * and today never breaks a streak: an untouched morning is a morning, not a
 * failure. Nothing here feeds the plan or the deadlines.
 */
export function rhythmProgress(log, habits, { from = startOfToday(), days = 7, timeLog = [] } = {}) {
  const ticks = log || {};
  const list = habits || [];
  const slotsOf = (habit) => (habit.slots?.length ? habit.slots : ['morning', 'afternoon', 'evening']);

  // One pass over the sittings, so a card with nine slots on it does not walk
  // the whole log nine times.
  const minutesByKey = new Map();
  for (const entry of timeLog || []) {
    minutesByKey.set(entry.key, (minutesByKey.get(entry.key) || 0) + entry.minutes);
  }

  const countFor = (date) => {
    let done = 0;
    let total = 0;
    for (const habit of list) {
      for (const slot of slotsOf(habit)) {
        total += 1;
        if (ticks[`${toISO(date)}|${habit.id}|${slot}`]) done += 1;
      }
    }
    return { done, total };
  };

  const today = list.map((habit) => {
    const burst = habit.minutes > 0 ? habit.minutes : 0;
    const slots = slotsOf(habit).map((slot) => {
      const key = `${toISO(from)}|${habit.id}|${slot}`;
      const minutes = minutesByKey.get(key) || 0;
      return { slot, key, minutes, done: Boolean(ticks[key]), met: burst > 0 && minutes >= burst };
    });
    return {
      habit,
      slots,
      burst,
      done: slots.filter((s) => s.done).length,
      total: slots.length,
      minutes: slots.reduce((sum, s) => sum + s.minutes, 0),
      target: burst * slots.length
    };
  });

  const week = [];
  for (let i = days - 1; i >= 0; i -= 1) {
    const date = addDays(from, -i);
    week.push({ date, ...countFor(date) });
  }

  // Walk backwards until a day was missed. Today is only counted once it has
  // something on it, so the streak reads the same at breakfast as at bedtime.
  let streak = 0;
  for (let i = 0; i < 400; i += 1) {
    const { done, total } = countFor(addDays(from, -i));
    if (!total) break;
    if (done > 0) streak += 1;
    else if (i > 0) break;
  }

  const todayDone = today.reduce((sum, h) => sum + h.done, 0);
  const todayTotal = today.reduce((sum, h) => sum + h.total, 0);
  const todayMinutes = today.reduce((sum, h) => sum + h.minutes, 0);
  const todayTarget = today.reduce((sum, h) => sum + h.target, 0);
  return { today, todayDone, todayTotal, todayMinutes, todayTarget, week, streak };
}

/* ---------- the day-by-day plan ---------- */

function allDaysBetween(from, to) {
  const days = [];
  for (let d = new Date(from); d <= to; d = addDays(d, 1)) days.push(new Date(d));
  if (!days.length) days.push(new Date(from));
  return days;
}

function studyDaysBetween(from, to, studyDays) {
  const days = [];
  for (let d = new Date(from); d <= to; d = addDays(d, 1)) {
    if (studyDays.includes(d.getDay())) days.push(new Date(d));
  }
  // If none of the remaining days are marked as reading days, you still have to
  // read — fall back to every remaining day rather than showing an empty plan.
  if (!days.length) return allDaysBetween(from, to);
  return days;
}

/**
 * The next day you have set aside for reading, today included.
 *
 * Used to say "your next block is Monday" rather than leaving a quiet Tuesday
 * looking like there is nothing to do all week.
 */
export function nextBlockDay(from = startOfToday(), studyDays = settings().studyDays) {
  if (!studyDays?.length) return null;
  for (let i = 0; i < 7; i += 1) {
    const day = addDays(from, i);
    if (studyDays.includes(day.getDay())) return day;
  }
  return null;
}

/**
 * Spread the outstanding work for one class meeting across the days you have
 * left. Long page ranges get split at real page boundaries, so a day says
 * "Bavinck pp. 530–547", not "a third of Bavinck".
 */
export function planFor(tasks, deadline, opts = {}) {
  const s = settings();
  const today = opts.from || startOfToday();
  // Projects are paced separately by projectPace(), so they stay out of here.
  const pending = tasks.filter((t) => !t.complete && t.remaining > 0 && t.unit !== 'project');

  // Work is due before class, so the last useful study day is normally the day
  // before — but an evening class leaves that day open too. A weekly finish
  // line pulls that in further, to the last Saturday (or whichever day you set)
  // before the class.
  const until = targetDay(deadline, today);
  // Two different rhythms share one plan. Books are read in blocks: whatever
  // days you have set aside, even if that is only Monday, and the whole week's
  // reading lands there in one sitting. Scripture is read a chapter a day, so
  // it is placed on every day whether or not it is a reading day.
  const blocks = studyDaysBetween(today, until, s.studyDays);
  const days = allDaysBetween(today, until);
  const isBlock = new Set(blocks.map((d) => toISO(d)));

  const totalMinutes = pending.reduce((sum, t) => sum + t.remaining, 0);
  const perDay = totalMinutes / blocks.length;

  const chunkLabel = (task, ranges) =>
    task.synthetic ? `pages ${formatRanges(ranges)} of ${task.pages}` : `pp. ${formatRanges(ranges)}`;

  // Bible reading is paced by the day rather than by the minute: a chapter a
  // day is the point of it, not an even division of effort. It is placed
  // directly onto days further down, so it stays out of the general packing.
  const scripture = pending.filter((t) => t.kind === 'bible' && t.units?.length);

  // Chop anything much bigger than one day's share into page-accurate chunks.
  const atoms = [];
  for (const task of pending) {
    if (scripture.includes(task)) continue;
    const splittable =
      task.unit === 'pages' && task.remainingRanges?.length && task.remaining > perDay * 1.2 && perDay > 0;

    if (!splittable) {
      const partial = task.read > 0 && task.remainingRanges?.length;
      atoms.push({
        task,
        minutes: task.remaining,
        ranges: task.remainingRanges,
        label: partial || !task.synthetic ? chunkLabel(task, task.remainingRanges || []) : task.detail,
        whole: true,
        from: task.read,
        through: task.pages
      });
      continue;
    }

    const chunks = Math.max(2, Math.ceil(task.remaining / perDay));
    const per = Math.ceil(task.remainingPages / chunks);
    let rest = task.remainingRanges;
    let cumulative = task.read;
    while (rest.length) {
      const [taken, remainder] = sliceRanges(rest, per);
      const from = cumulative;
      cumulative += rangePages(taken);
      atoms.push({
        task,
        minutes: rangePages(taken) * s.minsPerPage,
        ranges: taken,
        label: chunkLabel(task, taken),
        whole: false,
        from,
        through: cumulative
      });
      rest = remainder;
    }
  }

  const plan = days.map((date) => ({ date, items: [], minutes: 0, block: isBlock.has(toISO(date)) }));
  // Books go into the reading days only, so `slot` walks that subset rather
  // than the calendar.
  const reading = plan.map((day, idx) => (day.block ? idx : -1)).filter((idx) => idx >= 0);
  const slots = reading.length ? reading : plan.map((_, idx) => idx);
  let slot = 0;
  for (const atom of atoms) {
    // Move on once this chunk would push the day well past its share — but
    // never leave a day empty, or a single long reading would have nowhere to go.
    let i = slots[slot];
    while (slot < slots.length - 1 && plan[i].minutes > 0 && plan[i].minutes + atom.minutes > perDay * 1.35) {
      slot += 1;
      i = slots[slot];
    }
    const last = plan[i].items[plan[i].items.length - 1];
    // Two chunks of the same book landing on the same day read as one stretch.
    if (last && last.task.key === atom.task.key) {
      last.ranges = [...(last.ranges || []), ...(atom.ranges || [])];
      last.minutes += atom.minutes;
      last.through = atom.through;
      last.label = chunkLabel(atom.task, last.ranges);
      last.whole = last.through >= atom.task.pages && last.from === 0;
    } else {
      plan[i].items.push({ ...atom });
    }
    plan[i].minutes += atom.minutes;
  }

  // A chapter a day, as far as it goes — and one line per chapter, never
  // several welded into one. With more chapters left than days the extra fall
  // on the earliest days, but they are still listed and ticked off singly:
  // "Isa 40, Isa 41, Isa 42" on one line behind one box can only be finished
  // all at once, and a chapter is not read all at once. Each passage is its
  // own row, its own tick and its own stopwatch.
  for (const task of scripture) {
    const left = task.units.slice(task.read);
    const share = spread(left.length, days.length);
    let taken = 0;
    share.forEach((count, i) => {
      for (let n = 0; n < count; n += 1) {
        const at = task.read + taken + n;
        plan[i].items.push({
          task,
          minutes: s.minsPerBibleChapter,
          ranges: null,
          label: left[taken + n],
          passages: [left[taken + n]],
          // True only where the week's Bible reading is a single chapter, which
          // is the one case where this row is the whole of it.
          whole: task.pages === 1 && at === 0,
          from: at,
          through: at + 1
        });
        plan[i].minutes += s.minsPerBibleChapter;
      }
      taken += count;
    });
  }

  // A day off with nothing on it is not worth a row. A reading day with nothing
  // on it is: it says the block is clear.
  const shown = plan.filter((day) => day.block || day.items.length);

  return {
    plan: shown,
    totalMinutes,
    perDay,
    days: blocks.length,
    blocks,
    pending,
    deadline,
    // What the plan is aimed at, and whether that is the finish line or class.
    target: until,
    finishLine: finishLineApplies(deadline, today)
  };
}

/* ---------- deadlines & reminders ---------- */

/** How far into a single reading you are, 0–100. Pages-only; other units are all-or-nothing. */
export function itemPct(task) {
  if (task.complete) return 100;
  // Pages and chapters are both simply counted through.
  if ((task.unit !== 'pages' && task.unit !== 'chapters') || !task.pages) return 0;
  return Math.min(100, Math.round((task.read / task.pages) * 100));
}

/** How much of a group of tasks is done, in minutes and as a percentage. */
export function workload(tasks) {
  const total = tasks.reduce((sum, t) => sum + t.minutes, 0);
  const remaining = tasks.reduce((sum, t) => sum + t.remaining, 0);
  const done = Math.max(0, total - remaining);
  const pct = total ? Math.round((done / total) * 100) : tasks.length ? 100 : 0;
  const allDone = tasks.length > 0 && tasks.every((t) => t.complete);
  return { total, remaining, done, pct, allDone };
}

export function deadlines(tasks, { from = startOfToday(), withinDays = 21, includeDone = false } = {}) {
  const groups = new Map();
  for (const t of tasks) {
    if (!includeDone && t.complete) continue;
    const when = dueAt(t);
    if (!when) continue;
    const delta = daysBetween(from, when);
    if (delta < 0 || delta > withinDays) continue;
    const gkey = `${t.courseId}|${t.due}`;
    if (!groups.has(gkey)) {
      groups.set(gkey, {
        key: gkey,
        courseId: t.courseId,
        course: t.course,
        courseName: t.courseName,
        color: t.color,
        topic: t.topic,
        date: when,
        iso: t.due,
        time: t.dueTime,
        timeAssumed: Boolean(t.classTimeAssumed) && !t.raw?.dueTime,
        daysUntil: delta,
        tasks: []
      });
    }
    groups.get(gkey).tasks.push(t);
  }
  return [...groups.values()].sort((a, b) => a.date - b.date);
}
