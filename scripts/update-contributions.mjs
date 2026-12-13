import { readFile, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';

const CALENDAR_URL = 'https://github.com/users/vigeni/contributions';
const DAY_MS = 24 * 60 * 60 * 1000;
const LEVEL_COLORS = ['#1B1425', '#3B1764', '#6B21A8', '#9333EA', '#C084FC'];
const MONTH = new Intl.DateTimeFormat('en-US', { month: 'short', timeZone: 'UTC' });
const NUMBER = new Intl.NumberFormat('en-US');
const START = '<!-- contributions:start -->';
const END = '<!-- contributions:end -->';
const LAYOUTS = [
  { file: 'terminal.svg', x: 73, rows: [758], step: 13.3, totalX: 50, totalY: 871 },
  { file: 'terminal-compact.svg', x: 54, rows: [1066, 1185], step: 13, totalX: 38, totalY: 1294 },
];

function attributes(tag) {
  return Object.fromEntries(Array.from(
    tag.matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g),
    ([, name, doubleQuoted, singleQuoted]) => [name, doubleQuoted ?? singleQuoted],
  ));
}

function readCalendar(html) {
  // GitHub's public calendar stores dates and levels on cells and counts in associated tooltips.
  const labels = new Map();
  for (const [, tag, label] of html.matchAll(/<tool-tip\b([^>]*)>([^<]*)<\/tool-tip>/g)) {
    const id = attributes(tag).for;
    if (id?.startsWith('contribution-day-component-')) labels.set(id, label.trim());
  }

  const days = [];
  const ids = new Set();
  for (const [, tag] of html.matchAll(/<td\b([^>]*)>/g)) {
    const cell = attributes(tag);
    if (!cell.class?.split(/\s+/).includes('ContributionCalendar-day')) continue;
    if (!cell.id || ids.has(cell.id)) throw new Error('GitHub returned an invalid contribution cell ID');
    ids.add(cell.id);

    const day = cell['data-date'] ?? '';
    const date = new Date(day + 'T00:00:00Z');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(+date)
        || date.toISOString().slice(0, 10) !== day) {
      throw new Error('GitHub returned an invalid contribution date');
    }

    const match = /^(No|\d[\d,]*) contributions? on /.exec(labels.get(cell.id) ?? '');
    if (!match) throw new Error(`GitHub's contribution count is missing for ${day}`);
    const count = match[1] === 'No' ? 0 : Number(match[1].replaceAll(',', ''));
    const level = Number(cell['data-level']);
    if (!Number.isSafeInteger(count) || !/^[0-4]$/.test(cell['data-level'])
        || (count === 0) !== (level === 0)) {
      throw new Error(`GitHub returned an invalid contribution level or count for ${day}`);
    }
    days.push({ day, date, count, level });
  }
  days.sort((left, right) => left.date - right.date);

  if (days.length < 365 || days.length > 372
      || days.some(({ date }, index) => index > 0 && date - days[index - 1].date !== DAY_MS)) {
    throw new Error('GitHub did not return a complete, continuous contribution calendar');
  }

  const heading = Array.from(html.matchAll(/<h2\b([^>]*)>([^<]*)<\/h2>/g))
    .find(([, tag]) => attributes(tag).id === 'js-contribution-activity-description');
  const publishedTotal = /^\s*(\d[\d,]*)\s+contributions?\s+in the last year\s*$/.exec(heading?.[2] ?? '');
  const total = days.reduce((sum, day) => sum + day.count, 0);
  if (!publishedTotal || Number(publishedTotal[1].replaceAll(',', '')) !== total) {
    throw new Error('Daily counts do not match the total shown by GitHub');
  }
  return { days, total };
}

async function fetchCalendar() {
  const response = await fetch(CALENDAR_URL, {
    headers: { 'Accept-Language': 'en-US', 'User-Agent': 'vigeni-profile-readme' },
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`GitHub returned HTTP ${response.status}`);

  const calendar = readCalendar(await response.text());
  const today = new Date(new Date().toISOString().slice(0, 10));
  if (Math.abs(today - calendar.days.at(-1).date) > DAY_MS) {
    throw new Error('GitHub returned an outdated contribution calendar');
  }
  return calendar;
}

function contributionCount(count) {
  return `${NUMBER.format(count)} ${count === 1 ? 'contribution' : 'contributions'}`;
}

function renderGrid(weeks, x, y, step, latestActive) {
  const lines = [];
  const decimals = Number.isInteger(step) ? 0 : 1;
  const size = (step - 3).toFixed(decimals);
  const label = (left, top, text) =>
    `<text x="${left}" y="${top}" font-size="11" fill="#9683AD">${text}</text>`;
  let lastLabel = -3;
  for (const [column, week] of weeks.entries()) {
    const firstOfMonth = week.find(({ date }) => date.getUTCDate() === 1);
    if (firstOfMonth && column - lastLabel >= 3) {
      lines.push(label((x + column * step).toFixed(decimals), y - 9, MONTH.format(firstOfMonth.date)));
      lastLabel = column;
    }
  }
  for (const [row, name] of [[1, 'M'], [3, 'W'], [5, 'F']]) {
    lines.push(label(x - 18, (y + row * step + 9).toFixed(decimals), name));
  }

  for (const [column, week] of weeks.entries()) {
    const left = (x + column * step).toFixed(decimals);
    for (const day of week) {
      const top = (y + day.date.getUTCDay() * step).toFixed(decimals);
      const geometry = `x="${left}" y="${top}" width="${size}" height="${size}" rx="2"`;
      const unit = day.count === 1 ? 'contribution' : 'contributions';
      lines.push(`<rect ${geometry} fill="${LEVEL_COLORS[day.level]}"><title>${day.day}: ${day.count} ${unit}</title></rect>`);
      if (day === latestActive) {
        lines.push(`<rect ${geometry} class="calendar-pulse" fill="#F0D5FF" opacity="0"/>`);
      }
    }
  }
  return lines;
}

function renderCalendar({ days, total }, { x, rows, step, totalX, totalY }) {
  const weeks = [];
  for (const day of days) {
    if (weeks.length === 0 || day.date.getUTCDay() === 0) weeks.push([]);
    weeks.at(-1).push(day);
  }
  const latestActive = days.findLast(({ count }) => count > 0);
  const columns = Math.ceil(weeks.length / rows.length);
  const grids = rows.flatMap((y, row) =>
    renderGrid(weeks.slice(row * columns, (row + 1) * columns), x, y, step, latestActive));
  const count = contributionCount(total);
  return [
    `<title>${count} from ${days[0].day} through ${days.at(-1).day}</title>`,
    ...grids,
    `<text x="${totalX}" y="${totalY}" font-size="13" fill="#D8CDE8">${count}</text>`,
  ].map(line => '    ' + line).join('\n');
}

async function main() {
  const { values } = parseArgs({ options: { 'calendar-html': { type: 'string' } } });
  const input = values['calendar-html'];
  const calendar = input === undefined ? await fetchCalendar() : readCalendar(await readFile(input, 'utf8'));

  // Prepare both replacements before writing so a malformed asset stops the refresh.
  const updates = await Promise.all(LAYOUTS.map(async layout => {
    const path = new URL(`../assets/${layout.file}`, import.meta.url);
    const previous = await readFile(path, 'utf8');
    const [before, middle, unexpectedStart] = previous.split(START);
    const [oldData, after, unexpectedEnd] = middle?.split(END) ?? [];
    if (!oldData || after === undefined || before.includes(END)
        || unexpectedStart !== undefined || unexpectedEnd !== undefined) {
      throw new Error(`Contribution markers are missing or duplicated in ${layout.file}`);
    }
    const next = `${before}${START}\n${renderCalendar(calendar, layout)}\n    ${END}${after}`;
    return { path, previous, next };
  }));
  for (const { path, previous, next } of updates) {
    if (next !== previous) await writeFile(path, next, 'utf8');
  }
  const { days, total } = calendar;
  console.log(`Rendered ${contributionCount(total)} from ${days[0].day} through ${days.at(-1).day}.`);
}

try {
  await main();
} catch (error) {
  console.error(`Contribution refresh stopped: ${error.message}`);
  process.exitCode = 1;
}
