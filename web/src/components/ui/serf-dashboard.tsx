import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, FocusEvent, KeyboardEvent, PointerEvent, ReactNode, SVGProps } from 'react';
import '../../index.css';
import './serf-dashboard.css';

const DAY_MS = 86_400_000;
const localToday = new Date();
const REPORT_YEAR = localToday.getFullYear();
const TODAY = Date.UTC(REPORT_YEAR, localToday.getMonth(), localToday.getDate());
const TODAY_ISO = new Date(TODAY).toISOString().slice(0, 10);

function monthsBefore(timestamp: number, months: number): number {
  const date = new Date(timestamp);
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth() - months;
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return Date.UTC(year, month, Math.min(date.getUTCDate(), lastDay));
}

const EPOCH = monthsBefore(TODAY, 24) - 28 * DAY_MS;
const indexOfDate = (timestamp: number): number => (timestamp - EPOCH) / DAY_MS;
const dayIndex = (y: number, m: number, d: number): number => indexOfDate(Date.UTC(y, m - 1, d));
const trailingStart = (months: number): number => indexOfDate(monthsBefore(TODAY, months)) + 1;

const FIRST_DAY = trailingStart(12);
const LAST_DAY = indexOfDate(TODAY);
const TOTAL_DAYS = LAST_DAY + 1;
const YEAR_DAYS = LAST_DAY - FIRST_DAY + 1;

interface DayInfo {
  y: number;
  m: number;
  d: number;
  dow: number;
}

const DAYS: DayInfo[] = Array.from({ length: TOTAL_DAYS }, (_, i) => {
  const t = new Date(EPOCH + i * DAY_MS);
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate(), dow: t.getUTCDay() };
});

const YEARS = [...new Set(DAYS.map(({ y }) => y))];
const TWIN = Int32Array.from(DAYS, (_, i) => indexOfDate(monthsBefore(EPOCH + i * DAY_MS, 12)));

function gregorianEaster(y: number): number {
  const cycle = y % 19;
  const century = Math.floor(y / 100);
  const year = y % 100;
  const correction = Math.floor((century - Math.floor((century + 8) / 25) + 1) / 3);
  const moon = (19 * cycle + century - Math.floor(century / 4) - correction + 15) % 30;
  const weekday = (32 + 2 * (century % 4) + 2 * Math.floor(year / 4) - moon - (year % 4)) % 7;
  const n = moon + weekday - 7 * Math.floor((cycle + 11 * moon + 22 * weekday) / 451) + 114;
  return dayIndex(y, Math.floor(n / 31), (n % 31) + 1);
}

interface Feast {
  day: number;
  name: string;
  rank: number;
}

const FEAST_RANK: Record<string, number> = {
  Michaelmas: 0,
  Christmas: 1,
  'Lady Day': 1,
  Midsummer: 1,
  Lammas: 2,
  Martinmas: 2,
  Candlemas: 2,
  Whitsun: 2,
  Easter: 3,
};

function feastsOf(y: number): Feast[] {
  const e = gregorianEaster(y);
  const list: [number, string][] = [
    [dayIndex(y, 1, 6), 'Epiphany'],
    [dayIndex(y, 2, 2), 'Candlemas'],
    [dayIndex(y, 3, 25), 'Lady Day'],
    [e, 'Easter'],
    [e + 49, 'Whitsun'],
    [dayIndex(y, 6, 24), 'Midsummer'],
    [dayIndex(y, 8, 1), 'Lammas'],
    [dayIndex(y, 8, 15), 'Assumption'],
    [dayIndex(y, 9, 29), 'Michaelmas'],
    [dayIndex(y, 11, 1), 'All Hallows'],
    [dayIndex(y, 11, 11), 'Martinmas'],
    [dayIndex(y, 12, 25), 'Christmas'],
  ];
  return list.map(([day, name]) => ({ day, name, rank: FEAST_RANK[name] ?? 9 }));
}

const ALL_FEASTS = YEARS.flatMap(feastsOf)
  .filter((f) => f.day >= 0 && f.day < TOTAL_DAYS)
  .sort((a, b) => a.day - b.day);
const FEAST_NAME = new Map<number, string>(ALL_FEASTS.map((f) => [f.day, f.name]));
const YEAR_FEASTS = ALL_FEASTS.filter((f) => f.day >= FIRST_DAY);

const HOLIDAY = new Uint8Array(TOTAL_DAYS);
{
  const mark = (i: number) => {
    if (i >= 0 && i < TOTAL_DAYS) HOLIDAY[i] = 1;
  };
  DAYS.forEach(({ m, d, dow }, i) => {
    if (dow === 0 || (m === 12 && d >= 25) || (m === 1 && d <= 6)) mark(i);
  });
  const rest = new Set(['All Hallows', 'Candlemas', 'Lady Day', 'Midsummer', 'Assumption', 'Michaelmas']);
  for (const f of ALL_FEASTS) {
    if (rest.has(f.name)) mark(f.day);
    if (f.name === 'Easter' || f.name === 'Whitsun') for (let k = 0; k < 7; k++) mark(f.day + k);
  }
}

const SEASON = Uint8Array.from(DAYS, ({ m, d }) => {
  const md = m * 100 + d;
  if (md >= 801 && md <= 929) return 7;
  if (md >= 930 && md <= 1110) return 0;
  if (md >= 1111) return 1;
  if (md <= 201) return 2;
  if (md <= 410) return 3;
  if (md <= 531) return 4;
  if (md <= 623) return 5;
  return 6;
});

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function fmtDay(i: number, opts: { year?: boolean; weekday?: boolean } = {}): string {
  const { y, m, d, dow } = DAYS[i];
  return `${opts.weekday ? `${WEEKDAYS[dow]} ` : ''}${d} ${MONTHS[m - 1]}${opts.year ? ` ${y}` : ''}`;
}

function fmtRange(a: number, b: number): string {
  const sameYear = DAYS[a].y === DAYS[b].y;
  return `${fmtDay(a, { year: !sameYear })} – ${fmtDay(b, { year: true })}`;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rng = mulberry32(0x53455246);
const between = (a: number, b: number) => a + rng() * (b - a);
const int = (a: number, b: number) => Math.floor(between(a, b + 1));
const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(rng() * xs.length)];
const weighted = (w: readonly number[]): number => {
  let total = 0;
  for (const x of w) total += x;
  let r = rng() * total;
  for (let i = 0; i < w.length; i++) {
    r -= w[i];
    if (r < 0) return i;
  }
  return w.length - 1;
};

const TENURES = [
  {
    label: 'Virgaters',
    one: 'Virgater',
    note: 'A full yardland of about 30 acres. Three works a week, five in harvest.',
  },
  {
    label: 'Half-virgaters',
    one: 'Half-virgater',
    note: 'Half a yardland. Two works a week, three in harvest.',
  },
  {
    label: 'Cottars',
    one: 'Cottar',
    note: 'A cottage and a few acres. One work each Monday, two in harvest.',
  },
  {
    label: 'Free tenants',
    one: 'Free tenant',
    note: 'Hold by money rent. Owe only boon-works at ploughing and harvest.',
  },
] as const;

const TASKS = [
  { label: 'Ploughing', note: 'Autumn and spring ploughing, and stirring the fallow.' },
  { label: 'Sowing & harrowing', note: 'Winter corn after Michaelmas, spring corn after Candlemas.' },
  { label: 'Threshing', note: 'Flail and winnowing fan, through the winter.' },
  { label: 'Hedging & ditching', note: 'Closing the fields and scouring the ditches.' },
  { label: 'Weeding', note: 'Hook and crotch among the growing corn.' },
  { label: 'Haymaking', note: 'Mowing, tedding and carrying, from Midsummer.' },
  { label: 'Reaping', note: 'Reaping and binding, Lammas to Michaelmas.' },
  { label: 'Carting', note: 'Dung, hay, sheaves and timber.' },
] as const;

const DUES = [
  { label: 'Rents of assize', note: 'Fixed rents, due on the four quarter days.' },
  { label: 'Mill toll', note: 'A sixteenth of all corn ground at the lord’s mill.' },
  { label: 'Court fines', note: 'Amercements at the three-weekly manor court.' },
  { label: 'Tallage', note: 'The lord’s yearly levy, taken at Candlemas.' },
  { label: 'Heriots & merchets', note: 'Death duties, entry fines and marriage fines.' },
  { label: 'Pannage', note: 'A penny a pig for mast in the lord’s wood, at Martinmas.' },
] as const;

const CROPS = [
  { label: 'Wheat', note: 'White bread, and the best price at market.' },
  { label: 'Rye', note: 'Dark bread; hardy on poor soil.' },
  { label: 'Barley', note: 'Bread and ale.' },
  { label: 'Oats', note: 'Pottage, and fodder for the plough-beasts.' },
  { label: 'Pease', note: 'Pottage; ground with the corn in lean months.' },
] as const;

const fresh = () => new Int32Array(TOTAL_DAYS + 1);
const column = (n: number) => Array.from({ length: n }, fresh);
const grid = (rows: number, cols: number) => Array.from({ length: rows }, () => column(cols));
const SEGS = TENURES.length;

const S = {
  owed: column(SEGS),
  done: column(SEGS),
  missed: column(SEGS),
  dues: column(SEGS),
  grain: column(SEGS),
  task: grid(SEGS, TASKS.length),
  due: grid(SEGS, DUES.length),
  crop: grid(SEGS, CROPS.length),
};

const H = {
  owed: [] as Int32Array[],
  done: [] as Int32Array[],
  dues: [] as Int32Array[],
  grain: [] as Int32Array[],
};

interface Household {
  id: number;
  name: string;
  tenure: number;
  end: string;
  acres: number;
}

const HOUSEHOLDS: Household[] = [];

const span = (p: Int32Array, a: number, b: number): number => p[b + 1] - p[a];

const NAMES: string[][] = [
  [
    'Walter atte Grene',
    'Richard le Bonde',
    'Godwin Bynorth',
    'Robert Carter',
    'Alice, Simon’s widow',
    'Thomas atte Well',
    'Ralph Shepherd',
    'Adam Underwood',
    'William Hayward',
    'Edric atte Brook',
    'Roger le Long',
    'Gilbert Akerman',
    'Henry atte Hill',
    'Osbert Godson',
    'John Newman',
    'Geoffrey atte Townsend',
  ],
  [
    'Maud Webster',
    'Stephen atte Lane',
    'Wulfric Bysouth',
    'Nicholas Thatcher',
    'Emma atte Stile',
    'Alan le Rede',
    'Peter Cooper',
    'Agnes Brewster',
    'Simon atte Ford',
    'Leofric Sweteman',
    'Reginald Wright',
    'Isabel atte Mere',
    'Elias Turner',
    'Martin atte Ash',
  ],
  [
    'Cecily Spinner',
    'Hamo Cotter',
    'Juliana atte Church',
    'Robin Swineherd',
    'Edith Goodenough',
    'Wat Ditcher',
    'Margery Potter',
    'Ailwin Hogg',
    'Joan le White',
    'Bart Tasker',
    'Goda atte Yate',
    'Jordan Mower',
  ],
  ['Robert fitz Alan', 'Thomas Franklin', 'Philip de Holme', 'Odo the Miller', 'William le Freman', 'Hawise fitz Warin'],
];

const ENDS = ['Upper End', 'Nether End', 'Churchgate', 'Millbrook'];
const LAGGARDS = new Set(['Roger le Long', 'Osbert Godson', 'Alan le Rede', 'Elias Turner', 'Wat Ditcher', 'Ailwin Hogg']);
const BREWERS = new Set(['Agnes Brewster', 'Alice, Simon’s widow', 'Edith Goodenough', 'Joan le White', 'Emma atte Stile']);

const TASK_W: number[][] = [
  [5, 4, 1, 0.5, 0, 0, 0, 2],
  [1.5, 0, 5, 3, 0, 0, 0, 2],
  [0, 0, 5, 3.5, 0, 0, 0, 2.5],
  [5, 4.5, 1.5, 1, 0, 0, 0, 1.5],
  [3.5, 1, 0, 2.5, 3, 0, 0, 2],
  [2, 0, 0, 1, 5, 0, 0, 1.5],
  [0, 0, 0, 0, 2.5, 6, 0, 2],
  [0.3, 0, 0.5, 0, 0, 0, 7, 3],
];

const BOON = new Uint8Array(TOTAL_DAYS);
{
  const set = (y: number, m: number, d: number, kind: number) => {
    let i = dayIndex(y, m, d);
    if (i < 0) return;
    while (i < TOTAL_DAYS && HOLIDAY[i]) i++;
    if (i < TOTAL_DAYS) BOON[i] = kind;
  };
  for (const y of YEARS) {
    for (const d of [6, 13, 20]) set(y, 10, d, 1);
    for (const d of [9, 16, 23]) set(y, 2, d, 1);
    set(y, 8, 6, 2);
    set(y, 8, 13, 3);
    set(y, 8, 20, 2);
    set(y, 8, 27, 3);
    set(y, 9, 3, 2);
  }
}

const QUARTER_DAYS = ALL_FEASTS.filter((f) => f.rank <= 1).map((f) => f.day);

const COURT_DAYS: number[] = [];
for (let i = DAYS.findIndex((d) => d.dow === 2); i <= LAST_DAY; i += 21) COURT_DAYS.push(i);

const latestYearFor = (m: number, d: number) => dayIndex(REPORT_YEAR, m, d) <= LAST_DAY ? REPORT_YEAR : REPORT_YEAR - 1;
const HARVEST_YEAR = latestYearFor(8, 1);
const POOR_HARVEST = dayIndex(HARVEST_YEAR - 1, 8, 1);
const LEAN_YEAR = dayIndex(HARVEST_YEAR - 1, 10, 1);
const GOOD_HARVEST = dayIndex(HARVEST_YEAR, 8, 1);

const zeal = (i: number, afflicted: boolean): number => {
  const { m, d } = DAYS[i];
  if (i < FIRST_DAY) return m === 7 ? 0.84 : 0.962;
  if (afflicted && ((m === 2 && d >= 18) || (m === 3 && d <= 22))) return 0.6;
  return 1;
};

const BIN = [1.0, 1.0, 0.98, 0.95, 0.88, 0.74, 0.7, 0.98, 1.2, 1.14, 1.12, 1.1];
const plenty = (i: number): number =>
  i < POOR_HARVEST ? 1 : i < LEAN_YEAR ? 0.9 : i < GOOD_HARVEST ? 0.93 : 1.1;

const CROP_W: number[][] = [
  [3, 2.5, 2.5, 1, 1],
  [2, 3, 3, 1.2, 1.2],
  [0.8, 2.5, 3, 2, 2],
  [5, 1.5, 2.5, 0.8, 0.5],
];
const PRICE = [24, 18, 16, 10, 16];

const cropWeights = (tenure: number, i: number): number[] => {
  const w = CROP_W[tenure].slice();
  const md = DAYS[i].m * 100 + DAYS[i].d;
  if (md >= 520 && md <= 731) {
    w[0] *= 0.5;
    w[3] *= 1.5;
    w[4] *= 1.8;
  } else if (md >= 810 && md <= 1130) {
    w[0] *= 1.3;
  }
  return w;
};

const addDue = (h: number, tenure: number, day: number, kind: number, farthings: number) => {
  if (day < 0 || day > LAST_DAY || farthings <= 0) return;
  H.dues[h][day + 1] += farthings;
  S.due[tenure][kind][day + 1] += farthings;
};

NAMES.forEach((names, tenure) => {
  for (const name of names) {
    const h = HOUSEHOLDS.length;
    const laggard = LAGGARDS.has(name);
    const brewer = BREWERS.has(name);

    const acres = [int(26, 32), int(12, 16), int(1, 5), int(22, 60)][tenure];
    const rentQ = [int(6, 9), int(3, 5), int(2, 3), int(24, 48)][tenure];
    const tallage = [int(12, 18), int(6, 10), int(2, 4), 0][tenure];
    const pigs = [int(1, 5), int(0, 3), int(0, 2), int(2, 8)][tenure];
    const appetite = [between(1.1, 1.55), between(0.85, 1.2), between(0.55, 0.85), between(1.3, 1.9)][tenure];
    const dil = laggard ? between(0.7, 0.84) : tenure === 3 ? between(0.93, 1) : 0.995 - 0.07 * rng() ** 2;
    const afflicted = rng() < 0.4;

    const normalDays = [pick([[1, 3, 5], [2, 4, 6], [1, 2, 4], [3, 5, 6]]), pick([[1, 4], [2, 5], [3, 6], [1, 3]]), [1], []][tenure];
    const harvestDays = [pick([[1, 2, 3, 4, 5], [2, 3, 4, 5, 6]]), [...normalDays, pick([2, 4, 6].filter((d) => !normalDays.includes(d)))], [1, 4], []][tenure];

    HOUSEHOLDS.push({ id: h, name, tenure, end: pick(ENDS), acres });
    H.owed.push(fresh());
    H.done.push(fresh());
    H.dues.push(fresh());
    H.grain.push(fresh());

    const owedRaw = new Uint8Array(TOTAL_DAYS);
    const doneRaw = new Uint8Array(TOTAL_DAYS);
    for (let i = 0; i < TOTAL_DAYS; i++) {
      if (HOLIDAY[i]) continue;
      const season = SEASON[i];
      const week = (season === 7 ? harvestDays : normalDays).includes(DAYS[i].dow) ? 1 : 0;
      const boon = BOON[i];
      const extra = boon === 1 ? (tenure === 2 ? 0 : 1) : boon === 2 ? 1 : boon === 3 ? 2 : 0;
      const owed = week + extra;
      if (!owed) continue;

      const p = Math.min(0.995, dil * zeal(i, afflicted));
      let done = 0;
      for (let k = 0; k < owed; k++) {
        if (rng() >= p) continue;
        done++;
        const task = k < week ? weighted(TASK_W[season]) : boon === 1 ? 0 : rng() < 0.8 ? 6 : 7;
        S.task[tenure][task][i + 1]++;
      }
      owedRaw[i] = owed;
      doneRaw[i] = done;
      H.owed[h][i + 1] = owed;
      H.done[h][i + 1] = done;
      S.owed[tenure][i + 1] += owed;
      S.done[tenure][i + 1] += done;
    }

    const lateness = () => Math.floor(rng() ** 2.2 * (4 + 26 * (1 - dil))) - 1;
    for (const q of QUARTER_DAYS) addDue(h, tenure, q + lateness(), 0, rentQ * 4);

    for (const y of YEARS) {
      const due = dayIndex(y, 2, 2);
      addDue(h, tenure, due + lateness() + 1, 3, Math.round(tallage * (due >= FIRST_DAY ? 1.2 : 1)) * 4);
    }

    for (const y of YEARS) {
      const due = dayIndex(y, 11, 11);
      const herd = Math.max(0, pigs + (due >= FIRST_DAY ? int(-1, 1) : 0));
      addDue(h, tenure, due + int(0, 3), 5, herd * 4);
    }

    for (const c of COURT_DAYS) {
      let missed = 0;
      for (let k = Math.max(0, c - 21); k < c; k++) missed += owedRaw[k] - doneRaw[k];
      const p = 0.035 + 0.45 * (1 - dil) + (brewer ? 0.32 : 0) + 0.05 * Math.min(missed, 6);
      if (rng() >= p) continue;
      let pence = brewer && rng() < 0.6 ? pick([2, 3, 4, 6]) : pick([2, 2, 3, 3, 4, 6, 12]);
      if (c >= FIRST_DAY) pence = Math.round(pence * 1.15);
      addDue(h, tenure, c, 2, pence * 4);
    }

    let d = int(0, 9);
    while (d <= LAST_DAY) {
      if (DAYS[d].dow === 0) d++;
      if (d > LAST_DAY) break;
      const gap = int(8, 16);
      const need = appetite * (gap / 7) * BIN[DAYS[d].m - 1] * plenty(d) * between(0.85, 1.15);
      const bushels = Math.max(1, Math.floor(need + rng()));
      const crop = weighted(cropWeights(tenure, d));
      H.grain[h][d + 1] += bushels;
      S.crop[tenure][crop][d + 1] += bushels;
      addDue(h, tenure, d, 1, Math.round((bushels * PRICE[crop]) / 16));
      d += gap;
    }
  }
});

const UNFREE = HOUSEHOLDS.filter((h) => h.tenure !== 3);
const LIFE_EVENTS: [number, number, number, number][] = [
  [11, 18, 32, 0], [1, 20, 80, 0], [4, 27, 120, 0], [7, 13, 24, 0],
  [10, 20, 0, 40], [12, 3, 0, 96], [12, 10, 0, 160], [3, 2, 0, 80],
  [3, 30, 0, 80], [6, 8, 0, 60], [9, 6, 0, 24],
];
for (const y of YEARS) {
  for (const [m, d, priorFee, currentFee] of LIFE_EVENTS) {
    const day = dayIndex(y, m, d);
    const fee = day < FIRST_DAY ? priorFee : currentFee;
    if (!fee || day < 0 || day > LAST_DAY) continue;
    const who = pick(UNFREE);
    addDue(who.id, who.tenure, day, 4, fee * 4);
  }
}

const cumulate = (a: Int32Array) => {
  for (let i = 1; i < a.length; i++) a[i] += a[i - 1];
};
[H.owed, H.done, H.dues, H.grain, S.owed, S.done, ...S.task, ...S.due, ...S.crop].forEach((list) => list.forEach(cumulate));

for (let s = 0; s < SEGS; s++) {
  for (let i = 0; i <= TOTAL_DAYS; i++) {
    S.missed[s][i] = S.owed[s][i] - S.done[s][i];
    let dues = 0;
    for (const k of S.due[s]) dues += k[i];
    S.dues[s][i] = dues;
    let grain = 0;
    for (const k of S.crop[s]) grain += k[i];
    S.grain[s][i] = grain;
  }
}

interface Part {
  n: string;
  u?: string;
  gap?: boolean;
}

const fmtInt = (n: number): string => Math.round(n).toLocaleString('en-GB');

const fmtPct = (x: number): string => {
  const v = Math.abs(x) * 100;
  return `${v >= 100 ? Math.round(v) : v.toFixed(1)}%`;
};

const signedPct = (cur: number, prev: number): string =>
  prev > 0 ? `${cur >= prev ? '+' : '−'}${fmtPct((cur - prev) / prev)}` : '—';

const FRACTION = ['', '¼', '½', '¾'];

function splitMoney(farthings: number) {
  const f = Math.max(0, Math.round(farthings));
  const pence = Math.floor(f / 4);
  return { l: Math.floor(pence / 240), s: Math.floor((pence % 240) / 12), d: pence % 12, q: f % 4 };
}

function moneyParts(farthings: number): Part[] {
  const { l, s, d, q } = splitMoney(farthings);
  const hasPence = d > 0 || q > 0;
  const parts: Part[] = [];
  if (l > 0) parts.push({ n: `£${fmtInt(l)}` });
  if (s > 0 || (l > 0 && hasPence)) parts.push({ n: String(s), u: 's' });
  if (hasPence) parts.push({ n: `${d > 0 ? d : ''}${FRACTION[q]}`, u: 'd' });
  if (!parts.length) parts.push({ n: '0', u: 'd' });
  return parts;
}

const fmtMoney = (farthings: number): string =>
  moneyParts(farthings)
    .map((p) => p.n + (p.u ?? ''))
    .join(' ');

function moneyAxis(farthings: number): string {
  const pence = Math.round(farthings / 4);
  if (pence === 0) return '0';
  if (pence % 240 === 0) return `£${pence / 240}`;
  if (pence % 12 === 0) return `${pence / 12}s`;
  return `${pence}d`;
}

function moneyTicks(maxFarthings: number): number[] {
  const max = Math.max(1, maxFarthings / 4);
  const steps = [1, 2, 3, 6, 12, 24, 36, 60, 120, 240, 480, 1200, 2400, 4800, 12000];
  const step = steps.find((s) => max / s <= 4.2) ?? 24000;
  const out: number[] = [];
  for (let v = 0; ; v += step) {
    out.push(v * 4);
    if (v >= max) break;
  }
  return out;
}

const ROMAN: [number, string][] = [
  [1000, 'm'],
  [900, 'cm'],
  [500, 'd'],
  [400, 'cd'],
  [100, 'c'],
  [90, 'xc'],
  [50, 'l'],
  [40, 'xl'],
  [10, 'x'],
  [9, 'ix'],
  [5, 'v'],
  [4, 'iiii'],
  [1, 'i'],
];

function roman(n: number): string {
  let v = Math.floor(n);
  let out = '';
  for (const [k, s] of ROMAN) {
    while (v >= k) {
      out += s;
      v -= k;
    }
  }
  return out.replace(/i$/, 'j');
}

function clerkSum(farthings: number): string {
  const { l, s, d, q } = splitMoney(farthings);
  const bits: string[] = [];
  if (l) bits.push(`${roman(l)} li.`);
  if (s) bits.push(`${roman(s)} s.`);
  if (d) bits.push(`${roman(d)} d.`);
  if (q >= 2) bits.push('ob.');
  if (q % 2 === 1) bits.push('q.');
  return bits.length ? bits.join(' ') : 'nichil';
}

function grainParts(bushels: number): Part[] {
  const b = Math.max(0, Math.round(bushels));
  const q = Math.floor(b / 8);
  const r = b % 8;
  const parts: Part[] = [];
  if (q > 0) parts.push({ n: fmtInt(q), u: 'qr', gap: true });
  if (r > 0 || q === 0) parts.push({ n: String(r), u: 'bu', gap: true });
  return parts;
}

function niceTicks(max: number, count = 5): number[] {
  const m = Math.max(1, max);
  const raw = m / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const norm = raw / mag;
  const step = Math.max(1, Math.round((norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10) * mag));
  const out: number[] = [];
  for (let v = 0; ; v += step) {
    out.push(v);
    if (v >= m) break;
  }
  return out;
}

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

function resample(src: number[], n: number): number[] {
  if (src.length === n) return src;
  const out = new Array<number>(n).fill(0);
  if (src.length === 0 || n === 0) return out;
  if (n === 1 || src.length === 1) return out.fill(src[src.length - 1]);
  const k = (src.length - 1) / (n - 1);
  for (let i = 0; i < n; i++) {
    const p = i * k;
    const j = Math.floor(p);
    out[i] = j + 1 < src.length ? src[j] + (src[j + 1] - src[j]) * (p - j) : src[src.length - 1];
  }
  return out;
}

const r1 = (v: number) => Math.round(v * 10) / 10;

function linePath(xs: number[], ys: number[]): string {
  const n = xs.length;
  if (n === 0) return '';
  let p = `M${r1(xs[0])},${r1(ys[0])}`;
  if (n === 1) return p;

  if (n > 150) {
    for (let i = 1; i < n; i++) p += `L${r1(xs[i])},${r1(ys[i])}`;
    return p;
  }

  const d = new Array<number>(n - 1);
  const m = new Array<number>(n);
  for (let i = 0; i < n - 1; i++) d[i] = (ys[i + 1] - ys[i]) / (xs[i + 1] - xs[i] || 1);
  m[0] = d[0];
  m[n - 1] = d[n - 2];
  for (let i = 1; i < n - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2;
  for (let i = 0; i < n - 1; i++) {
    if (d[i] === 0) {
      m[i] = 0;
      m[i + 1] = 0;
      continue;
    }
    const a = m[i] / d[i];
    const b = m[i + 1] / d[i];
    const s = a * a + b * b;
    if (s > 9) {
      const t = 3 / Math.sqrt(s);
      m[i] = t * a * d[i];
      m[i + 1] = t * b * d[i];
    }
  }
  for (let i = 0; i < n - 1; i++) {
    const h = (xs[i + 1] - xs[i]) / 3;
    p += `C${r1(xs[i] + h)},${r1(ys[i] + m[i] * h)} ${r1(xs[i + 1] - h)},${r1(ys[i + 1] - m[i + 1] * h)} ${r1(xs[i + 1])},${r1(ys[i + 1])}`;
  }
  return p;
}

interface LabelIn {
  x: number;
  label: string;
  rank: number;
}

interface LabelOut extends LabelIn {
  anchor: 'start' | 'middle' | 'end';
  dx: number;
}

function placeLabels(items: LabelIn[], width: number, charWidth = 6.2, pad = 8): LabelOut[] {
  const boxes: [number, number][] = [];
  const out: LabelOut[] = [];
  const clear = (x0: number, w: number) => !boxes.some(([a, b]) => x0 < b + pad && x0 + w > a - pad);

  for (const it of [...items].sort((a, b) => a.rank - b.rank || a.x - b.x)) {
    const w = it.label.length * charWidth;
    let anchor: LabelOut['anchor'] = 'middle';
    let x0 = it.x - w / 2;
    if (x0 < 0) {
      anchor = 'start';
      x0 = 0;
    } else if (x0 + w > width) {
      anchor = 'end';
      x0 = width - w;
    }

    let dx = 0;
    if (!clear(x0, w)) {
      const nudge =
        anchor === 'middle'
          ? [-6, 6, -12, 12].find((d) => x0 + d >= 0 && x0 + d + w <= width && clear(x0 + d, w))
          : undefined;
      if (nudge === undefined) continue;
      dx = nudge;
    }
    boxes.push([x0 + dx, x0 + dx + w]);
    out.push({ ...it, anchor, dx });
  }
  return out;
}

function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  useEffect(() => {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const sync = () => setReduced(mq.matches);
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);
  return reduced;
}

function useTweenSeries(target: number[][], opts: { duration?: number; grow?: boolean } = {}): number[][] {
  const { duration = 450, grow = true } = opts;
  const reduced = usePrefersReducedMotion();
  const shown = useRef<number[][] | null>(null);
  if (shown.current === null) {
    shown.current = grow && !reduced ? target.map((s) => s.map(() => 0)) : target;
  }
  const [, bump] = useState(0);

  useEffect(() => {
    const start = shown.current ?? [];
    const from = target.map((s, k) => resample(start[k] ?? [], s.length));
    const settled = from.every((f, k) => f.every((v, i) => v === target[k][i]));
    if (reduced || settled) {
      if (shown.current !== target) {
        shown.current = target;
        bump((n) => n + 1);
      }
      return;
    }

    let raf = 0;
    const t0 = performance.now();
    const tick = (now: number) => {
      const t = Math.min(1, (now - t0) / duration);
      const e = 1 - (1 - t) ** 3;
      shown.current = t >= 1 ? target : target.map((s, k) => s.map((v, i) => from[k][i] + (v - from[k][i]) * e));
      bump((n) => n + 1);
      if (t < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [target, duration, reduced]);

  return shown.current;
}

function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setWidth(el.getBoundingClientRect().width);
    const ro = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, Math.round(width)] as const;
}

function useMounted(): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    const id = requestAnimationFrame(() => setOn(true));
    return () => cancelAnimationFrame(id);
  }, []);
  return on;
}

function useDebounced<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const id = window.setTimeout(() => setSettled(value), ms);
    return () => window.clearTimeout(id);
  }, [value, ms]);
  return settled;
}

type Theme = 'light' | 'dark';

function useTheme(): [Theme, (t: Theme) => void] {
  const [theme, setTheme] = useState<Theme>(() =>
    document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light',
  );

  useEffect(() => {
    const root = document.documentElement;
    if (root.dataset.theme) return;
    const prefers = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    root.dataset.theme = prefers;
    setTheme(prefers);
  }, []);

  const choose = useCallback((t: Theme) => {
    const root = document.documentElement;
    root.classList.add('srf-theme-anim');
    root.dataset.theme = t;
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', t === 'dark' ? '#141310' : '#f3f1eb');
    try {
      localStorage.setItem('serf-theme', t);
    } catch {
      /* storage unavailable: ignore */
    }
    window.setTimeout(() => root.classList.remove('srf-theme-anim'), 350);
    setTheme(t);
  }, []);

  return [theme, choose];
}

type MetricId = 'works' | 'missed' | 'dues' | 'grain';
const METRIC_ORDER: MetricId[] = ['works', 'missed', 'dues', 'grain'];

interface MetricConfig {
  label: string;
  chart: string;
  invert: boolean;
  parts: (v: number) => Part[];
  short: (v: number) => string;
  axis: (v: number) => string;
  ticks: (max: number) => number[];
  empty: string;
}

const count = (v: number): Part[] => [{ n: fmtInt(v) }];
const works = (v: number) => `${fmtInt(v)} ${Math.round(v) === 1 ? 'work' : 'works'}`;

const METRICS: Record<MetricId, MetricConfig> = {
  works: {
    label: 'Works rendered',
    chart: 'Works rendered, week by week',
    invert: false,
    parts: count,
    short: works,
    axis: fmtInt,
    ticks: niceTicks,
    empty: 'No works fell due from these tenants in this period.',
  },
  missed: {
    label: 'Works missed',
    chart: 'Works missed, week by week',
    invert: true,
    parts: count,
    short: works,
    axis: fmtInt,
    ticks: niceTicks,
    empty: 'Not one work was missed in this period.',
  },
  dues: {
    label: 'Dues collected',
    chart: 'Dues collected, week by week',
    invert: false,
    parts: moneyParts,
    short: fmtMoney,
    axis: moneyAxis,
    ticks: moneyTicks,
    empty: 'No dues were paid in this period.',
  },
  grain: {
    label: 'Grain milled',
    chart: 'Grain milled, week by week',
    invert: false,
    parts: grainParts,
    short: (v) => `${fmtInt(v)} bu`,
    axis: fmtInt,
    ticks: niceTicks,
    empty: 'No grain came to the mill in this period.',
  },
};

type Status = 'ok' | 'behind' | 'default' | 'none';

interface Pair {
  cur: number;
  prev: number;
}

interface Slice extends Pair {
  id: number;
  label: string;
  note: string;
}

interface TenantRow {
  id: number;
  name: string;
  end: string;
  tenure: number;
  acres: number;
  owed: number;
  done: number;
  rate: number | null;
  dues: number;
  grain: number;
  status: Status;
}

interface View {
  from: number;
  to: number;
  days: number;
  totals: Record<MetricId, Pair>;
  owed: Pair;
  rolling: Record<MetricId, { cur: number[]; prev: number[] }>;
  tasks: Slice[];
  dues: Slice[];
  crops: Slice[];
  rows: TenantRow[];
}

const STORE: Record<MetricId, Int32Array[]> = { works: S.done, missed: S.missed, dues: S.dues, grain: S.grain };

function rolling(metric: MetricId, segs: number[], from: number, to: number, yearBefore: boolean): number[] {
  const stores = segs.map((s) => STORE[metric][s]);
  const out = new Array<number>(to - from + 1);
  for (let d = from; d <= to; d++) {
    const end = yearBefore ? TWIN[d] : d;
    let v = 0;
    for (const p of stores) v += p[end + 1] - p[end - 6];
    out[d - from] = v;
  }
  return out;
}

const yearShape = (metric: MetricId, segs: number[]): number[] => rolling(metric, segs, FIRST_DAY, LAST_DAY, false);

function buildView(from: number, to: number, segs: number[]): View {
  const pFrom = TWIN[from];
  const pTo = TWIN[to];

  const total = (stores: Int32Array[]): Pair => {
    let cur = 0;
    let prev = 0;
    for (const s of segs) {
      cur += span(stores[s], from, to);
      prev += span(stores[s], pFrom, pTo);
    }
    return { cur, prev };
  };

  const slices = (labels: readonly { label: string; note: string }[], stores: Int32Array[][]): Slice[] =>
    labels.map((l, k) => {
      let cur = 0;
      let prev = 0;
      for (const s of segs) {
        cur += span(stores[s][k], from, to);
        prev += span(stores[s][k], pFrom, pTo);
      }
      return { id: k, label: l.label, note: l.note, cur, prev };
    });

  const rows: TenantRow[] = HOUSEHOLDS.filter((h) => segs.includes(h.tenure)).map((h) => {
    const owed = span(H.owed[h.id], from, to);
    const done = span(H.done[h.id], from, to);
    const rate = owed > 0 ? done / owed : null;
    const status: Status = rate === null ? 'none' : rate >= 0.95 ? 'ok' : rate >= 0.85 ? 'behind' : 'default';
    return {
      id: h.id,
      name: h.name,
      end: h.end,
      tenure: h.tenure,
      acres: h.acres,
      owed,
      done,
      rate,
      dues: span(H.dues[h.id], from, to),
      grain: span(H.grain[h.id], from, to),
      status,
    };
  });

  const both = (m: MetricId) => ({ cur: rolling(m, segs, from, to, false), prev: rolling(m, segs, from, to, true) });

  return {
    from,
    to,
    days: to - from + 1,
    totals: { works: total(S.done), missed: total(S.missed), dues: total(S.dues), grain: total(S.grain) },
    owed: total(S.owed),
    rolling: { works: both('works'), missed: both('missed'), dues: both('dues'), grain: both('grain') },
    tasks: slices(TASKS, S.task),
    dues: slices(DUES, S.due),
    crops: slices(CROPS, S.crop),
    rows,
  };
}

type IconProps = SVGProps<SVGSVGElement>;

const STROKE = {
  viewBox: '0 0 16 16',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.6,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
  'aria-hidden': true,
} as const;

const SunIcon = (p: IconProps) => (
  <svg {...STROKE} {...p}>
    <circle cx="8" cy="8" r="2.75" />
    <path d="M8 1.5V3M8 13v1.5M1.5 8H3M13 8h1.5M3.4 3.4l1.05 1.05M11.55 11.55l1.05 1.05M3.4 12.6l1.05-1.05M11.55 4.45l1.05-1.05" />
  </svg>
);

const MoonIcon = (p: IconProps) => (
  <svg {...STROKE} {...p}>
    <path d="M13.3 9.7A5.7 5.7 0 0 1 6.3 2.7a5.7 5.7 0 1 0 7 7Z" />
  </svg>
);

const SearchIcon = (p: IconProps) => (
  <svg {...STROKE} {...p}>
    <circle cx="7" cy="7" r="4.25" />
    <path d="m10.2 10.2 3.3 3.3" />
  </svg>
);

const CheckIcon = (p: IconProps) => (
  <svg {...STROKE} strokeWidth={2} {...p}>
    <path d="m3.5 8.4 3 3 6-6.6" />
  </svg>
);

const ArrowIcon = ({ up, ...p }: IconProps & { up: boolean }) => (
  <svg {...STROKE} strokeWidth={2} {...p}>
    <path d={up ? 'M8 12.5v-9M4 7.5l4-4 4 4' : 'M8 3.5v9M4 8.5l4 4 4-4'} />
  </svg>
);

const TallyMark = (p: IconProps) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" aria-hidden="true" {...p}>
    <path d="M5 5v14M9.7 5v14M14.4 5v14M19 5v14M2.5 16.5l19-9" />
  </svg>
);

function Parts({ parts }: { parts: Part[] }) {
  return (
    <>
      {parts.map((p, i) => (
        <span key={i}>
          {i > 0 && ' '}
          <span className="srf-nowrap">
            {p.n}
            {p.u && <span className={p.gap ? 'srf-u srf-u-gap' : 'srf-u'}>{p.u}</span>}
          </span>
        </span>
      ))}
    </>
  );
}

function Delta({ cur, prev, invert = false }: { cur: number; prev: number; invert?: boolean }) {
  if (!(prev > 0)) {
    return (
      <span className="srf-delta srf-muted">
        —<span className="srf-sr">nothing to compare in the year before</span>
      </span>
    );
  }
  const change = (cur - prev) / prev;
  if (Math.abs(change) < 0.005) {
    return (
      <span className="srf-delta srf-muted">
        Level<span className="srf-sr"> with the year before</span>
      </span>
    );
  }
  const up = change > 0;
  return (
    <span className={`srf-delta ${up !== invert ? 'srf-good' : 'srf-bad'}`}>
      <ArrowIcon up={up} />
      {fmtPct(change)}
      <span className="srf-sr">{up ? ' up' : ' down'} on the year before</span>
    </span>
  );
}

function ChartTip({
  show,
  x,
  y,
  boxWidth,
  width = 216,
  above = false,
  center = false,
  children,
}: {
  show: boolean;
  x: number;
  y: number;
  boxWidth: number;
  width?: number;
  above?: boolean;
  center?: boolean;
  children: ReactNode;
}) {
  const wasShown = useRef(false);
  const glide = show && wasShown.current;
  useEffect(() => {
    wasShown.current = show;
  }, [show]);

  const preferred = center ? x - width / 2 : x + 14 + width > boxWidth ? x - 14 - width : x + 14;
  const left = Math.round(Math.max(0, Math.min(preferred, boxWidth - width)));
  return (
    <div
      aria-hidden="true"
      className={`srf-tip${glide ? ' glide' : ''}${show ? ' show' : ''}`}
      style={{ width, transform: `translate(${left}px, ${Math.round(y)}px)${above ? ' translateY(-100%)' : ''}` }}
    >
      {children}
    </div>
  );
}

function YearKey({ kind = 'bar' }: { kind?: 'bar' | 'line' | 'mark' }) {
  return (
    <ul className="srf-key" aria-hidden="true">
      <li>
        <span className={kind === 'bar' ? 'srf-sw-bar' : 'srf-sw-line'} />
        This year
      </li>
      <li>
        {kind === 'bar' && <span className="srf-sw-bar dim" />}
        {kind === 'line' && <span className="srf-sw-dash" />}
        {kind === 'mark' && <span className="srf-sw-mark" />}
        Year before
      </li>
    </ul>
  );
}

function useTip() {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [tip, setTip] = useState<{ i: number; x: number; y: number } | null>(null);
  const last = useRef({ i: 0, x: 0, y: 0 });
  const timer = useRef(0);
  if (tip) last.current = tip;

  useEffect(() => () => window.clearTimeout(timer.current), []);

  const show = (i: number) => (e: PointerEvent) => {
    const box = ref.current?.getBoundingClientRect();
    if (!box) return;
    window.clearTimeout(timer.current);
    setTip({ i, x: e.clientX - box.left, y: e.clientY - box.top });
  };

  const hide = (e: PointerEvent) => {
    window.clearTimeout(timer.current);
    if (e.pointerType === 'touch') timer.current = window.setTimeout(() => setTip(null), 2200);
    else setTip(null);
  };

  return { ref, width, tip, at: last.current, show, hide };
}

function TipBody({ item, cur, prev, share }: { item: Slice; cur: string; prev: string; share?: string }) {
  return (
    <>
      <p className="srf-tip-title">{item.label}</p>
      <p className="srf-tip-note">{item.note}</p>
      <dl className="srf-tip-grid">
        <dt>This year</dt>
        <dd>{cur}</dd>
        <dt>Year before</dt>
        <dd>{prev}</dd>
        {share && (
          <>
            <dt>Share</dt>
            <dd>{share}</dd>
          </>
        )}
      </dl>
      <div className="srf-tip-foot">
        Change
        <Delta cur={item.cur} prev={item.prev} />
      </div>
    </>
  );
}

const TRACK = 52;
const MIN_SPAN = 7;
const RIBBON_MARKS = YEAR_FEASTS.filter((f) => f.rank <= 3);

const MONTH_STARTS: { off: number; m: number; y: number }[] = [];
for (let d = FIRST_DAY; d <= LAST_DAY; d++) {
  if (d === FIRST_DAY || DAYS[d].d === 1) MONTH_STARTS.push({ off: d - FIRST_DAY, m: DAYS[d].m, y: DAYS[d].y });
}

type Mode = 'start' | 'end' | 'pan';

function YearRibbon({ from, to, shape, onChange }: { from: number; to: number; shape: number[]; onChange: (f: number, t: number) => void }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const drag = useRef<{ mode: Mode; grab: number; span: number } | null>(null);
  const [dragging, setDragging] = useState(false);

  const a = from - FIRST_DAY;
  const b = to - FIRST_DAY;
  const px = (off: number) => (off / YEAR_DAYS) * width;
  const left = px(a);
  const selWidth = px(b + 1) - left;

  const target = useMemo(() => [shape], [shape]);
  const [anim] = useTweenSeries(target);
  const peak = Math.max(1, ...anim);
  const area =
    `M0,${TRACK}` +
    anim
      .map((v, i) => `L${(((i + 0.5) / anim.length) * width).toFixed(1)},${(TRACK - 3 - (v / peak) * (TRACK - 13)).toFixed(1)}`)
      .join('') +
    `L${width},${TRACK}Z`;

  const labels = useMemo(
    () =>
      placeLabels(
        RIBBON_MARKS.map((f) => ({ x: ((f.day - FIRST_DAY + 0.5) / YEAR_DAYS) * width, label: f.name, rank: f.rank })),
        width,
      ),
    [width],
  );

  const dayAt = (clientX: number) => {
    const box = ref.current?.getBoundingClientRect();
    if (!box) return 0;
    return clamp(Math.floor(((clientX - box.left) / box.width) * YEAR_DAYS), 0, YEAR_DAYS - 1);
  };

  const begin = (mode: Mode) => (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { mode, grab: dayAt(e.clientX) - (mode === 'end' ? b : a), span: b - a };
    setDragging(true);
  };

  const jump = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || e.pointerType === 'touch') return;
    const span = b - a;
    const day = dayAt(e.clientX);
    const start = clamp(day - Math.floor(span / 2), 0, YEAR_DAYS - 1 - span);
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { mode: 'pan', grab: day - start, span };
    setDragging(true);
    if (start !== a) onChange(FIRST_DAY + start, FIRST_DAY + start + span);
  };

  const move = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    const day = dayAt(e.clientX) - d.grab;
    if (d.mode === 'start') {
      const next = clamp(day, 0, b - MIN_SPAN + 1);
      if (next !== a) onChange(FIRST_DAY + next, to);
    } else if (d.mode === 'end') {
      const next = clamp(day, a + MIN_SPAN - 1, YEAR_DAYS - 1);
      if (next !== b) onChange(from, FIRST_DAY + next);
    } else {
      const next = clamp(day, 0, YEAR_DAYS - 1 - d.span);
      if (next !== a) onChange(FIRST_DAY + next, FIRST_DAY + next + d.span);
    }
  };

  const release = () => {
    drag.current = null;
    setDragging(false);
  };

  const onKey = (which: 'start' | 'end') => (e: KeyboardEvent<HTMLDivElement>) => {
    const steps: Record<string, number> = {
      ArrowLeft: -1,
      ArrowDown: -1,
      ArrowRight: 1,
      ArrowUp: 1,
      PageDown: -30,
      PageUp: 30,
      Home: -YEAR_DAYS,
      End: YEAR_DAYS,
    };
    let step = steps[e.key];
    if (!step) return;
    e.preventDefault();
    if (e.shiftKey && Math.abs(step) === 1) step *= 7;
    if (which === 'start') onChange(FIRST_DAY + clamp(a + step, 0, b - MIN_SPAN + 1), to);
    else onChange(from, FIRST_DAY + clamp(b + step, a + MIN_SPAN - 1, YEAR_DAYS - 1));
  };

  const glide = !dragging ? ' glide' : '';

  const handle = (which: 'start' | 'end') => (
    <div
      role="slider"
      tabIndex={0}
      aria-label={which === 'start' ? 'First day of the period' : 'Last day of the period'}
      aria-orientation="horizontal"
      aria-valuemin={which === 'start' ? 0 : a + MIN_SPAN - 1}
      aria-valuemax={which === 'start' ? b - MIN_SPAN + 1 : YEAR_DAYS - 1}
      aria-valuenow={which === 'start' ? a : b}
      aria-valuetext={fmtDay(which === 'start' ? from : to, { weekday: true, year: true })}
      onKeyDown={onKey(which)}
      onPointerDown={begin(which)}
      className={`srf-handle${glide}`}
      style={{ transform: `translateX(${which === 'start' ? left : left + selWidth}px)` }}
    >
      <span className="srf-grip" />
    </div>
  );

  const wide = width >= 620;

  return (
    <div className="srf-ribbon">
      <div className="srf-feasts" aria-hidden="true">
        {labels.map((l) => (
          <span
            key={`${l.label}-${l.x}`}
            className={`srf-feast${l.anchor === 'middle' ? ' mid' : ''}${l.rank <= 1 ? ' q' : ''}`}
            style={l.anchor === 'end' ? { right: 0 } : { left: l.anchor === 'start' ? 0 : l.x + l.dx }}
          >
            {l.label}
          </span>
        ))}
      </div>

      <div
        ref={ref}
        className="srf-track"
        style={{ height: TRACK }}
        onPointerDown={jump}
        onPointerMove={move}
        onPointerUp={release}
        onPointerCancel={release}
        onLostPointerCapture={release}
      >
        {width > 0 && (
          <>
            <svg width={width} height={TRACK} className="srf-layer" aria-hidden="true">
              <path d={area} className="srf-ribbon-dim" />
            </svg>

            <div onPointerDown={begin('pan')} className={`srf-sel${glide}`} style={{ width: selWidth, transform: `translateX(${left}px)` }}>
              <svg width={width} height={TRACK} className={`srf-sel-svg${glide}`} style={{ transform: `translateX(${-left}px)` }} aria-hidden="true">
                <path d={area} className="srf-ribbon-lit" />
              </svg>
              <span className="srf-sel-ring" />
            </div>

            <svg width={width} height={TRACK} className="srf-marks" aria-hidden="true">
              {MONTH_STARTS.map((m) => (
                <line key={m.off} x1={px(m.off)} x2={px(m.off)} y1={TRACK - 5} y2={TRACK} className="srf-month-tick" />
              ))}
              {RIBBON_MARKS.map((f) => {
                const x = px(f.day - FIRST_DAY + 0.5);
                return (
                  <g key={`${f.name}-${f.day}`}>
                    <line x1={x} x2={x} y1={0} y2={TRACK} className="srf-feast-rule" />
                    <rect x={x - 3} y={-3} width={6} height={6} transform={`rotate(45 ${x} 0)`} className="srf-feast-gem" />
                  </g>
                );
              })}
            </svg>

            {handle('start')}
            {handle('end')}
          </>
        )}
      </div>

      <div className="srf-months" aria-hidden="true">
        {MONTH_STARTS.map((m, i) => {
          const next = MONTH_STARTS[i + 1]?.off ?? YEAR_DAYS;
          const name = MONTHS[m.m - 1];
          const space = px(next - m.off);
          const label = !wide ? name[0] : m.m === 1 && width >= 900 && space >= 52 ? `${name} ${m.y}` : name;
          if (space < label.length * 6 + 2) return null;
          return (
            <span
              key={m.off}
              className="srf-month"
              style={{ left: px((m.off + next) / 2) }}
            >
              {label}
            </span>
          );
        })}
      </div>
    </div>
  );
}

const selectableHarvestYear = latestYearFor(8, MIN_SPAN);
const PRESETS = [
  { label: 'Full year', from: FIRST_DAY, to: LAST_DAY, hint: 'Last 12 months, including today' },
  { label: 'Half year', from: trailingStart(6), to: LAST_DAY, hint: 'Last 6 months, including today' },
  { label: 'Quarter', from: trailingStart(3), to: LAST_DAY, hint: 'Last 3 months, including today' },
  {
    label: 'Harvest',
    from: Math.max(FIRST_DAY, dayIndex(selectableHarvestYear, 8, 1)),
    to: Math.min(LAST_DAY, dayIndex(selectableHarvestYear, 9, 29)),
    hint: 'Most recent available harvest in the reporting period',
  },
  { label: '30 days', from: LAST_DAY - 29, to: LAST_DAY, hint: 'Last 30 days, including today' },
];

const COUNTS = TENURES.map((_, i) => HOUSEHOLDS.filter((h) => h.tenure === i).length);

interface RangeProps {
  from: number;
  to: number;
  onRange: (from: number, to: number) => void;
}

interface SegProps {
  segs: number[];
  onSegs: (segs: number[]) => void;
}

function PeriodPresets({ from, to, onRange }: RangeProps) {
  return (
    <div role="group" aria-label="Period" className="srf-seg">
      {PRESETS.map((p) => (
        <button
          key={p.label}
          type="button"
          title={p.hint}
          aria-pressed={from === p.from && to === p.to}
          onClick={() => onRange(p.from, p.to)}
        >
          {p.label}
        </button>
      ))}
    </div>
  );
}

function TenantChips({ segs, onSegs }: SegProps) {
  const toggle = (i: number) => {
    const next = segs.includes(i) ? segs.filter((s) => s !== i) : [...segs, i].sort();
    onSegs(next.length === TENURES.length ? [] : next);
  };

  return (
    <div role="group" aria-label="Tenants" className="srf-chips">
      <button type="button" aria-pressed={segs.length === 0} onClick={() => onSegs([])} className="srf-chip">
        All
        <span className="srf-chip-n">{HOUSEHOLDS.length}</span>
      </button>
      {TENURES.map((t, i) => (
        <button
          key={t.label}
          type="button"
          title={t.note}
          aria-pressed={segs.includes(i)}
          onClick={() => toggle(i)}
          className={`srf-chip${segs.includes(i) ? ' on' : ''}`}
        >
          {segs.includes(i) && <CheckIcon />}
          {t.label}
          <span className="srf-chip-n">{COUNTS[i]}</span>
        </button>
      ))}
    </div>
  );
}

function FilterPanel({ from, to, segs, shape, onRange, onSegs }: RangeProps & SegProps & { shape: number[] }) {
  const changed = from !== FIRST_DAY || to !== LAST_DAY || segs.length > 0;
  const days = to - from + 1;

  return (
    <section aria-label="Filters" className="srf-card srf-pad srf-reveal" style={{ '--i': 1 } as CSSProperties}>
      <div className="srf-filters-top">
        <div className="srf-field">
          <p className="srf-flabel">Period</p>
          <div className="srf-xscroll">
            <PeriodPresets from={from} to={to} onRange={onRange} />
          </div>
        </div>
        <div className="srf-field">
          <p className="srf-flabel">Tenants</p>
          <TenantChips segs={segs} onSegs={onSegs} />
        </div>
      </div>

      <div className="srf-range-line">
        <p>
          <strong className="srf-range">{fmtRange(from, to)}</strong>
          <span> · {days} days, set against the same dates a year before</span>
        </p>
        {changed && (
          <button
            type="button"
            onClick={() => {
              onRange(FIRST_DAY, LAST_DAY);
              onSegs([]);
            }}
            className="srf-reset"
          >
            Reset filters
          </button>
        )}
      </div>

      <div className="srf-ribbon-wrap">
        <YearRibbon from={from} to={to} shape={shape} onChange={onRange} />
      </div>
      <p className="srf-hint">Drag either handle to change the period, or drag the lit window to move it.</p>
    </section>
  );
}

function SlimFilters({ from, to, segs, onRange, onSegs }: RangeProps & SegProps) {
  return (
    <div className="srf-slim">
      <div className="srf-slim-in">
        <p className="srf-slim-range">{fmtRange(from, to)}</p>
        <PeriodPresets from={from} to={to} onRange={onRange} />
        <span aria-hidden="true" className="srf-vr" />
        <TenantChips segs={segs} onSegs={onSegs} />
      </div>
    </div>
  );
}

function Spark({ values, lit }: { values: number[]; lit: boolean }) {
  const target = useMemo(() => [resample(values, 48)], [values]);
  const [shown] = useTweenSeries(target);
  const peak = Math.max(1e-6, ...shown);
  const xs = shown.map((_, i) => (i / (shown.length - 1)) * 100);
  const ys = shown.map((v) => 30 - (v / peak) * 26);
  const line = linePath(xs, ys);
  return (
    <svg viewBox="0 0 100 32" preserveAspectRatio="none" className={`srf-spark${lit ? ' lit' : ''}`} aria-hidden="true">
      <path d={`${line}L100,32L0,32Z`} className="srf-spark-fill" />
      <path d={line} className="srf-spark-line" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

function Kpi({
  id,
  index,
  view,
  context,
  selected,
  onSelect,
}: {
  id: MetricId;
  index: number;
  view: View;
  context: string;
  selected: boolean;
  onSelect: (id: MetricId) => void;
}) {
  const cfg = METRICS[id];
  const { cur, prev } = view.totals[id];
  const target = useMemo(() => [[cur]], [cur]);
  const [[shown]] = useTweenSeries(target);

  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={() => onSelect(id)}
      style={{ '--i': index + 2 } as CSSProperties}
      className={`srf-kpi srf-reveal${selected ? ' on' : ''}`}
    >
      <span className="srf-kpi-top">
        <span className="srf-kpi-label">{cfg.label}</span>
        <span aria-hidden="true" className={`srf-kpi-radio${selected ? ' on' : ''}`}>
          <span className="srf-kpi-radio-dot" />
        </span>
      </span>

      <span className="srf-kpi-value">
        <Parts parts={cfg.parts(shown)} />
      </span>

      <span className="srf-kpi-foot">
        <Delta cur={cur} prev={prev} invert={cfg.invert} />
        <span>{context}</span>
      </span>

      <Spark values={view.rolling[id].cur} lit={selected} />
      <span className="srf-sr">{selected ? 'Shown in the chart below.' : 'Show in the chart below.'}</span>
    </button>
  );
}

function KpiRow({ view, metric, onSelect }: { view: View; metric: MetricId; onSelect: (id: MetricId) => void }) {
  const { totals, owed, rows, days } = view;
  const context: Record<MetricId, string> = {
    works: `of ${fmtInt(owed.cur)} owed`,
    missed: owed.cur > 0 ? `${fmtPct(totals.missed.cur / owed.cur)} of works owed` : 'none fell due',
    dues: rows.length ? `${fmtMoney(totals.dues.cur / rows.length)} a household` : '',
    grain: `${fmtInt((totals.grain.cur / days) * 7)} bu a week`,
  };

  return (
    <section aria-label="Key figures. Choose one to chart it." className="srf-kpis">
      {METRIC_ORDER.map((id, i) => (
        <Kpi key={id} id={id} index={i} view={view} context={context[id]} selected={metric === id} onSelect={onSelect} />
      ))}
    </section>
  );
}

interface Tick {
  i: number;
  label: string;
}

function dateTicks(from: number, n: number, innerWidth: number): Tick[] {
  const all: Tick[] = [];
  for (let i = 0; i < n; i++) {
    const { d, m, y, dow } = DAYS[from + i];
    const mon = MONTHS[m - 1];
    if (n > 110) {
      if (d === 1) all.push({ i, label: m === 1 ? `${mon} ${y}` : mon });
    } else if (n > 45) {
      if (d === 1 || d === 15) all.push({ i, label: `${d} ${mon}` });
    } else if (n > 14) {
      if (dow === 1) all.push({ i, label: `${d} ${mon}` });
    } else {
      all.push({ i, label: `${d} ${mon}` });
    }
  }
  const kept: Tick[] = [];
  let lastX = -Infinity;
  for (const t of all) {
    const x = n > 1 ? (t.i / (n - 1)) * innerWidth : 0;
    if (x - lastX < 62) continue;
    kept.push(t);
    lastX = x;
  }
  return kept;
}

function TrendChart({ metric, cur, prev, from }: { metric: MetricId; cur: number[]; prev: number[]; from: number }) {
  const cfg = METRICS[metric];
  const uid = useId().replace(/[^a-zA-Z0-9]/g, '');
  const [ref, width] = useWidth<HTMLDivElement>();
  const compact = width < 560;
  const height = compact ? 250 : 330;
  const m = { t: 26, r: 10, b: 30, l: compact ? 38 : 48 };
  const iw = Math.max(40, width - m.l - m.r);
  const ih = height - m.t - m.b;
  const base = m.t + ih;
  const n = cur.length;

  const peak = useMemo(() => Math.max(...cur, ...prev), [cur, prev]);
  const ticks = useMemo(() => cfg.ticks(peak), [cfg, peak]);
  const top = ticks[ticks.length - 1];

  const seriesTarget = useMemo(() => [cur, prev], [cur, prev]);
  const topTarget = useMemo(() => [[top]], [top]);
  const [aCur, aPrev] = useTweenSeries(seriesTarget);
  const [[aTop]] = useTweenSeries(topTarget, { grow: false });
  const yMax = Math.max(aTop, 1e-6);

  const px = (i: number, len: number) => m.l + (len > 1 ? (i / (len - 1)) * iw : iw / 2);
  const py = (v: number) => base - (Math.max(0, v) / yMax) * ih;

  const line = linePath(
    aCur.map((_, i) => px(i, aCur.length)),
    aCur.map(py),
  );
  const area = line ? `${line}L${m.l + iw},${base}L${m.l},${base}Z` : '';
  const ghost = linePath(
    aPrev.map((_, i) => px(i, aPrev.length)),
    aPrev.map(py),
  );

  const xTicks = useMemo(() => dateTicks(from, n, iw), [from, n, iw]);
  const feasts = useMemo(() => {
    const inRange = YEAR_FEASTS.filter((f) => f.rank <= 3 && f.day >= from && f.day <= from + n - 1).map((f) => ({
      x: n > 1 ? ((f.day - from) / (n - 1)) * iw : 0,
      label: f.name,
      rank: f.rank,
    }));
    return { all: inRange, labelled: placeLabels(inRange, iw) };
  }, [from, n, iw]);

  const [hover, setHover] = useState<number | null>(null);
  const lastHover = useRef(n - 1);
  if (hover !== null) lastHover.current = hover;
  const hi = clamp(lastHover.current, 0, n - 1);
  const day = from + hi;
  const feast = FEAST_NAME.get(day);

  const hideTimer = useRef(0);
  useEffect(() => () => window.clearTimeout(hideTimer.current), []);

  const scrub = (e: PointerEvent<SVGRectElement>) => {
    window.clearTimeout(hideTimer.current);
    const box = e.currentTarget.getBoundingClientRect();
    setHover(clamp(Math.round(((e.clientX - box.left) / box.width) * (n - 1)), 0, n - 1));
  };

  const leave = (e: PointerEvent<SVGRectElement>) => {
    window.clearTimeout(hideTimer.current);
    if (e.pointerType === 'touch') hideTimer.current = window.setTimeout(() => setHover(null), 2600);
    else setHover(null);
  };

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') return setHover(null);
    const steps: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, Home: -n, End: n };
    const step = steps[e.key];
    if (!step) return;
    e.preventDefault();
    setHover(clamp((hover ?? n - 1) + (e.shiftKey && Math.abs(step) === 1 ? step * 7 : step), 0, n - 1));
  };

  const onFocus = (e: FocusEvent<HTMLDivElement>) => {
    if (e.currentTarget.matches(':focus-visible')) setHover((h) => h ?? n - 1);
  };

  const summary = `${cfg.chart}, ${fmtDay(from, { year: true })} to ${fmtDay(from + n - 1, { year: true })}. The busiest seven days: ${cfg.short(Math.max(...cur))}.`;

  return (
    <div ref={ref} className="srf-chart">
      {width > 0 && (
        <div
          role="group"
          tabIndex={0}
          aria-label={`${summary} Use the left and right arrow keys to read it day by day.`}
          onKeyDown={onKey}
          onFocus={onFocus}
          onBlur={() => setHover(null)}
          className="srf-chart-box"
        >
          <svg width={width} height={height} className="srf-svg" aria-hidden="true">
            <defs>
              <linearGradient id={`srf-fill-${uid}`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="var(--srf-accent)" stopOpacity="0.2" />
                <stop offset="100%" stopColor="var(--srf-accent)" stopOpacity="0" />
              </linearGradient>
              <clipPath id={`srf-clip-${uid}`}>
                <rect x={m.l - 2} y={m.t - 6} width={iw + 4} height={ih + 7} />
              </clipPath>
            </defs>

            {ticks.map((t) => {
              const y = py(t);
              if (y < m.t - 1) return null;
              return (
                <g key={t}>
                  <line x1={m.l} x2={m.l + iw} y1={y} y2={y} className={t === 0 ? 'srf-grid0' : 'srf-grid'} />
                  <text x={m.l - 8} y={y} dy="0.32em" textAnchor="end" className="srf-ylab">
                    {cfg.axis(t)}
                  </text>
                </g>
              );
            })}

            {feasts.all.map((f) => (
              <g key={`${f.label}-${f.x}`}>
                <line x1={m.l + f.x} x2={m.l + f.x} y1={m.t - 4} y2={base} className="srf-feast-rule" />
                <rect x={m.l + f.x - 2.5} y={base - 2.5} width={5} height={5} transform={`rotate(45 ${m.l + f.x} ${base})`} className="srf-feast-gem" />
              </g>
            ))}
            {feasts.labelled.map((f) => (
              <text
                key={`${f.label}-${f.x}`}
                x={m.l + (f.anchor === 'start' ? 0 : f.anchor === 'end' ? iw : f.x + f.dx)}
                y={m.t - 11}
                textAnchor={f.anchor}
                className={`srf-flab${f.rank <= 1 ? ' q' : ''}`}
              >
                {f.label}
              </text>
            ))}

            {xTicks.map((t) => (
              <text key={t.i} x={px(t.i, n)} y={base + 19} textAnchor="middle" className="srf-xlab">
                {t.label}
              </text>
            ))}

            <g clipPath={`url(#srf-clip-${uid})`}>
              <path d={area} fill={`url(#srf-fill-${uid})`} />
              <path d={ghost} className="srf-ghost" />
              <path d={line} className="srf-line" />
            </g>

            <g className={`srf-readout${hover === null ? ' off' : ''}`}>
              <line x1={px(hi, n)} x2={px(hi, n)} y1={m.t} y2={base} className="srf-cross" />
              <circle cx={px(hi, n)} cy={py(prev[hi])} r={3.5} className="srf-ptp" />
              <circle cx={px(hi, n)} cy={py(cur[hi])} r={4.5} className="srf-ptc" />
            </g>

            <rect x={m.l} y={m.t} width={iw} height={ih} fill="transparent" className="srf-hit" onPointerDown={scrub} onPointerMove={scrub} onPointerLeave={leave} />
          </svg>

          {peak === 0 && <p className="srf-empty">{cfg.empty}</p>}
        </div>
      )}

      <ChartTip show={hover !== null} x={px(hi, n)} y={compact ? m.t - 8 : m.t} boxWidth={width} above={compact} center={compact}>
        <p className="srf-tip-k">Seven days to</p>
        <p className="srf-tip-title">{fmtDay(day, { weekday: true, year: true })}</p>
        {feast && <p className="srf-tip-feast">{feast}</p>}
        <div className="srf-tip-grid srf-tip-cols">
          <span className="srf-sw-line" />
          <span>This year</span>
          <span className="srf-tip-num">{cfg.short(cur[hi])}</span>
          <span className="srf-sw-dash" />
          <span>Year before</span>
          <span>{cfg.short(prev[hi])}</span>
        </div>
        <div className="srf-tip-foot">
          Change
          <Delta cur={cur[hi]} prev={prev[hi]} invert={cfg.invert} />
        </div>
      </ChartTip>

      <p className="srf-sr" aria-live="polite">
        {hover !== null &&
          `Seven days to ${fmtDay(day, { weekday: true })}${feast ? `, ${feast}` : ''}: ${cfg.short(cur[hi])} this year, ${cfg.short(prev[hi])} the year before.`}
      </p>
    </div>
  );
}

const SIZE = 220;
const C = SIZE / 2;
const R_OUT = 100;
const R_IN = 69;
const TAU = Math.PI * 2;

function sector(a0: number, a1: number, rOut: number): string {
  const large = a1 - a0 > Math.PI ? 1 : 0;
  const pt = (r: number, a: number) => `${(C + r * Math.cos(a)).toFixed(2)},${(C + r * Math.sin(a)).toFixed(2)}`;
  return `M${pt(rOut, a0)}A${rOut},${rOut} 0 ${large} 1 ${pt(rOut, a1)}L${pt(R_IN, a1)}A${R_IN},${R_IN} 0 ${large} 0 ${pt(R_IN, a0)}Z`;
}

function DuesDonut({ items, households }: { items: Slice[]; households: number }) {
  const target = useMemo(() => [items.map((i) => i.cur)], [items]);
  const [shown] = useTweenSeries(target);
  const sweepTarget = useMemo(() => [[1]], []);
  const [[sweepIn]] = useTweenSeries(sweepTarget, { duration: 800 });

  const { ref, width, tip, at, show, hide } = useTip();
  const [hot, setHot] = useState<number | null>(null);
  const [pinned, setPinned] = useState<number | null>(null);
  const active = tip?.i ?? hot ?? pinned;

  const total = items.reduce((s, i) => s + i.cur, 0);
  const shownTotal = shown.reduce((s, v) => s + v, 0);
  const share = (v: number) => (total > 0 ? fmtPct(v / total) : '—');

  let angle = -Math.PI / 2;
  const arcs = shown.map((v) => {
    const sweep = shownTotal > 0 ? Math.min((v / shownTotal) * TAU * sweepIn, TAU - 0.001) : 0;
    const a0 = angle;
    angle += sweep;
    const pad = sweep > 0.1 ? 0.012 : 0;
    return { a0: a0 + pad, a1: angle - pad, sweep };
  });

  const focus = active !== null ? items[active] : null;
  const tipItem = items[at.i];
  const upper = at.y < C;

  return (
    <div ref={ref} className="srf-donut">
      <div className="srf-donut-c" style={{ width: SIZE, height: SIZE }}>
        <svg
          width={SIZE}
          height={SIZE}
          viewBox={`0 0 ${SIZE} ${SIZE}`}
          className="srf-svg"
          role="img"
          aria-label={`Dues by kind: ${items.map((i) => `${i.label} ${fmtMoney(i.cur)}`).join('; ')}.`}
        >
          {total === 0 && <circle cx={C} cy={C} r={(R_OUT + R_IN) / 2} fill="none" strokeWidth={R_OUT - R_IN} className="srf-ring" />}
          {arcs.map(
            (arc, i) =>
              arc.sweep > 0.004 && (
                <path
                  key={items[i].id}
                  d={sector(arc.a0, arc.a1, active === i ? R_OUT + 5 : R_OUT)}
                  fill={`var(--srf-cat-${i + 1})`}
                  className={`srf-arc${active !== null && active !== i ? ' dim' : ''}`}
                  onPointerDown={show(i)}
                  onPointerMove={show(i)}
                  onPointerLeave={hide}
                  onClick={() => setPinned(pinned === i ? null : i)}
                />
              ),
          )}
        </svg>
        <div className="srf-hole">
          <span className="srf-hole-k">{focus ? focus.label : 'All dues'}</span>
          <span className="srf-hole-v">
            <Parts parts={moneyParts(focus ? focus.cur : shownTotal)} />
          </span>
          <span className="srf-hole-s">
            {total === 0 ? 'none paid' : focus ? `${share(focus.cur)} of dues` : `from ${households} households`}
          </span>
        </div>
      </div>

      <ul className="srf-legend">
        {items.map((it, i) => (
          <li key={it.id}>
            <button
              type="button"
              aria-pressed={pinned === i}
              title={it.note}
              onClick={() => setPinned(pinned === i ? null : i)}
              onPointerEnter={() => setHot(i)}
              onPointerLeave={() => setHot(null)}
              onFocus={() => setHot(i)}
              onBlur={() => setHot(null)}
              className={`srf-li${active === i ? ' on' : ''}${active !== null && active !== i ? ' dim' : ''}`}
            >
              <span aria-hidden="true" className="srf-li-sw" style={{ background: `var(--srf-cat-${i + 1})` }} />
              <span className="srf-li-name">{it.label}</span>
              <span className="srf-li-val">{fmtMoney(it.cur)}</span>
              <span className="srf-li-pct">{share(it.cur)}</span>
            </button>
          </li>
        ))}
      </ul>

      <p className="srf-sum">
        <span className="srf-summa">Summa {clerkSum(total)}</span>
        The sum as the clerk enters it on the roll.
      </p>

      <ChartTip show={tip !== null} x={at.x} y={upper ? 0 : SIZE} boxWidth={width} width={208} above={upper} center>
        <div className="srf-tip-row">
          <p className="srf-tip-title">{tipItem.label}</p>
          <Delta cur={tipItem.cur} prev={tipItem.prev} />
        </div>
        <p className="srf-tip-note">{tipItem.note}</p>
        <p className="srf-tip-prev">
          Year before <span>{fmtMoney(tipItem.prev)}</span>
        </p>
      </ChartTip>
    </div>
  );
}

function TaskBars({ items }: { items: Slice[] }) {
  const on = useMounted();
  const { ref, width, tip, at, show, hide } = useTip();
  const peak = Math.max(1, ...items.map((i) => Math.max(i.cur, i.prev)));
  const total = items.reduce((s, i) => s + i.cur, 0);
  const roomy = width >= 340;
  const tipItem = items[at.i];

  return (
    <div ref={ref} className="srf-tasks">
      <ul>
        {items.map((t, i) => (
          <li
            key={t.id}
            onPointerDown={show(i)}
            onPointerMove={show(i)}
            onPointerLeave={hide}
            className={`srf-task${tip?.i === i ? ' on' : ''}`}
          >
            <span className="srf-t-name">{t.label}</span>
            <span aria-hidden="true" className="srf-t-bar">
              <span className="srf-t-fill" style={{ width: on ? `${(t.cur / peak) * 100}%` : 0 }} />
              {t.prev > 0 && <span className="srf-t-mark" style={{ left: on ? `calc(${(t.prev / peak) * 100}% - 1px)` : 0 }} />}
            </span>
            <span className="srf-t-nums">
              <span className="srf-t-n">{fmtInt(t.cur)}</span>
              {roomy && <span className="srf-t-d">{signedPct(t.cur, t.prev)}</span>}
            </span>
            <span className="srf-sr">works this period; {fmtInt(t.prev)} in the year before.</span>
          </li>
        ))}
      </ul>
      {total === 0 && <p className="srf-hint">No works were rendered in this period.</p>}

      <ChartTip show={tip !== null} x={at.x} y={at.y - 14} boxWidth={width} above>
        <TipBody item={tipItem} cur={`${fmtInt(tipItem.cur)} works`} prev={`${fmtInt(tipItem.prev)} works`} share={total > 0 ? fmtPct(tipItem.cur / total) : undefined} />
      </ChartTip>
    </div>
  );
}

function GrainBars({ items }: { items: Slice[] }) {
  const on = useMounted();
  const { ref, width, tip, at, show, hide } = useTip();
  const ticks = niceTicks(Math.max(...items.map((i) => Math.max(i.cur, i.prev))), 4);
  const top = ticks[ticks.length - 1];
  const tall = (v: number) => (on ? `${Math.max(v > 0 ? 1.2 : 0, (v / top) * 100)}%` : '0%');
  const tipItem = items[at.i];

  return (
    <div ref={ref} className="srf-grain">
      <div className="srf-g-plot">
        {ticks.map((t) => (
          <div key={t} aria-hidden="true" className="srf-g-tick" style={{ bottom: `${(t / top) * 100}%` }}>
            <span className={`srf-g-lab${t === 0 ? ' zero' : ''}`}>{fmtInt(t)}</span>
            <span className={`srf-g-line${t === 0 ? ' zero' : ''}`} />
          </div>
        ))}
        <ul className="srf-g-cols">
          {items.map((c, i) => (
            <li
              key={c.id}
              onPointerDown={show(i)}
              onPointerMove={show(i)}
              onPointerLeave={hide}
              className={`srf-g-col${tip?.i === i ? ' on' : ''}`}
            >
              <span aria-hidden="true" className="srf-g-bar cur" style={{ height: tall(c.cur) }} />
              <span aria-hidden="true" className="srf-g-bar prev" style={{ height: tall(c.prev) }} />
              <span className="srf-sr">
                {c.label}: {fmtInt(c.cur)} bushels this period, {fmtInt(c.prev)} in the year before.
              </span>
            </li>
          ))}
        </ul>
      </div>
      <ul aria-hidden="true" className="srf-g-labels">
        {items.map((c) => (
          <li key={c.id} className="srf-g-label">
            {c.label}
          </li>
        ))}
      </ul>

      <ChartTip show={tip !== null} x={at.x} y={at.y - 14} boxWidth={width} above>
        <TipBody item={tipItem} cur={`${fmtInt(tipItem.cur)} bu`} prev={`${fmtInt(tipItem.prev)} bu`} />
      </ChartTip>
    </div>
  );
}

type SortKey = 'name' | 'tenure' | 'acres' | 'done' | 'rate' | 'dues' | 'grain' | 'status';

const COLUMNS: { key: SortKey; label: string; right?: boolean; first: 1 | -1 }[] = [
  { key: 'name', label: 'Tenant', first: 1 },
  { key: 'tenure', label: 'Holding', first: 1 },
  { key: 'acres', label: 'Acres', right: true, first: -1 },
  { key: 'done', label: 'Works', right: true, first: -1 },
  { key: 'rate', label: 'Rendered', first: 1 },
  { key: 'dues', label: 'Dues paid', right: true, first: -1 },
  { key: 'grain', label: 'Grain milled', right: true, first: -1 },
  { key: 'status', label: 'Standing', first: 1 },
];

const STATUS: Record<Status, { label: string; tone: string }> = {
  ok: { label: 'Up to date', tone: 'ok' },
  behind: { label: 'Behind', tone: 'behind' },
  default: { label: 'In default', tone: 'bad' },
  none: { label: 'No works due', tone: 'none' },
};

const STATUS_ORDER: Record<Status, number> = { default: 0, behind: 1, ok: 2, none: 3 };
const STATUS_FILTERS: ('all' | Status)[] = ['all', 'ok', 'behind', 'default'];
const PAGE = 10;

function compare(a: TenantRow, b: TenantRow, key: SortKey): number {
  switch (key) {
    case 'name':
      return a.name.localeCompare(b.name);
    case 'tenure':
      return a.tenure - b.tenure || b.acres - a.acres;
    case 'status':
      return STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || (a.rate ?? 1) - (b.rate ?? 1);
    case 'rate':
      return (a.rate ?? 0) - (b.rate ?? 0);
    default:
      return a[key] - b[key];
  }
}

function SortGlyph({ dir }: { dir: 1 | -1 | 0 }) {
  return (
    <svg viewBox="0 0 8 12" className="srf-glyph" aria-hidden="true">
      <path d="M4 1 7 5H1Z" className={dir === 1 ? 'on' : ''} />
      <path d="M4 11 1 7h6Z" className={dir === -1 ? 'on' : ''} />
    </svg>
  );
}

function TenantTable({ rows }: { rows: TenantRow[] }) {
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: 'rate', dir: 1 });
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState<'all' | Status>('all');
  const [page, setPage] = useState(0);

  const q = query.trim().toLowerCase();
  const matched = useMemo(
    () => (q ? rows.filter((r) => `${r.name} ${r.end} ${TENURES[r.tenure].one}`.toLowerCase().includes(q)) : rows),
    [rows, q],
  );

  const counts = useMemo(() => {
    const c: Record<string, number> = { all: matched.length, ok: 0, behind: 0, default: 0, none: 0 };
    for (const r of matched) c[r.status]++;
    return c;
  }, [matched]);

  const sorted = useMemo(() => {
    const list = status === 'all' ? [...matched] : matched.filter((r) => r.status === status);
    return list.sort((a, b) => {
      if (sort.key === 'rate' && (a.rate === null) !== (b.rate === null)) return a.rate === null ? 1 : -1;
      return compare(a, b, sort.key) * sort.dir || a.name.localeCompare(b.name);
    });
  }, [matched, status, sort]);

  const pages = Math.max(1, Math.ceil(sorted.length / PAGE));
  const current = Math.min(page, pages - 1);
  const visible = sorted.slice(current * PAGE, current * PAGE + PAGE);
  const filtered = q !== '' || status !== 'all';

  const sortBy = (key: SortKey, first: 1 | -1) => {
    setSort((s) => (s.key === key ? { key, dir: s.dir === 1 ? -1 : 1 } : { key, dir: first }));
    setPage(0);
  };

  return (
    <section className="srf-card srf-reveal srf-table-card" style={{ '--i': 8 } as CSSProperties}>
      <div className="srf-t-toolbar">
        <header className="srf-chead">
          <div>
            <h2 className="srf-ctitle">Tenants</h2>
            <p className="srf-csub">Each household’s standing for the chosen period. Choose a column heading to sort by it.</p>
          </div>
        </header>
        <div className="srf-t-tools">
          <label className="srf-search">
            <span className="srf-sr">Find a tenant by name, holding or end of the village</span>
            <SearchIcon />
            <input
              type="search"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setPage(0);
              }}
              placeholder="Find a tenant"
            />
          </label>
          <div className="srf-xscroll">
            <div role="group" aria-label="Standing" className="srf-seg">
              {STATUS_FILTERS.map((s) => (
                <button
                  key={s}
                  type="button"
                  aria-pressed={status === s}
                  onClick={() => {
                    setStatus(s);
                    setPage(0);
                  }}
                >
                  {s === 'all' ? 'All' : STATUS[s].label}
                  <span className="srf-chip-n">{counts[s]}</span>
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>

      <div className="srf-t-wrap">
        <table className="srf-table">
          <caption className="srf-sr">
            Tenants in view, with holding, works rendered, dues paid, grain milled and standing for the chosen period
          </caption>
          <thead>
            <tr>
              {COLUMNS.map((c, i) => {
                const active = sort.key === c.key;
                return (
                  <th
                    key={c.key}
                    scope="col"
                    aria-sort={active ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none'}
                    className={`srf-th${c.right ? ' r' : ''}${i === 0 ? ' c1' : ''}${i === COLUMNS.length - 1 ? ' cl' : ''}`}
                  >
                    <button type="button" onClick={() => sortBy(c.key, c.first)} className={`srf-sort${active ? ' on' : ''}${c.right ? ' r' : ''}`}>
                      {c.label}
                      <SortGlyph dir={active ? sort.dir : 0} />
                    </button>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {visible.map((r) => (
              <tr key={r.id}>
                <th scope="row" className="srf-cell-name">
                  <span className="srf-name-t">{r.name}</span>
                  <span className="srf-end">{r.end}</span>
                </th>
                <td className="srf-td">{TENURES[r.tenure].one}</td>
                <td className="srf-td r num">{r.acres}</td>
                <td className="srf-td r">
                  {r.owed > 0 ? (
                    <>
                      <span className="srf-strong">{r.done}</span>
                      <span className="srf-dim"> / {r.owed}</span>
                    </>
                  ) : (
                    <span className="srf-dim">—</span>
                  )}
                </td>
                <td className="srf-td">
                  {r.rate === null ? (
                    <span className="srf-dim">—</span>
                  ) : (
                    <span className="srf-rate">
                      <span aria-hidden="true" className="srf-r-bar">
                        <span className={`srf-r-fill ${STATUS[r.status].tone}`} style={{ width: `${r.rate * 100}%` }} />
                      </span>
                      <span className="srf-r-n">{Math.round(r.rate * 100)}%</span>
                    </span>
                  )}
                </td>
                <td className="srf-td r num">{fmtMoney(r.dues)}</td>
                <td className="srf-td r">
                  {r.grain}
                  <span className="srf-dim"> bu</span>
                </td>
                <td className="srf-td cl">
                  <span className="srf-stand">
                    <span aria-hidden="true" className={`srf-dot ${STATUS[r.status].tone}`} />
                    {STATUS[r.status].label}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>

        {sorted.length === 0 && (
          <div className="srf-empty-box">
            <p className="srf-empty-t">No tenant answers to that</p>
            <p className="srf-empty-s">
              {filtered
                ? 'Nothing matches the search and standing you chose. Clear them to see every household in view.'
                : 'No households fall within the filters above.'}
            </p>
            {filtered && (
              <button
                type="button"
                onClick={() => {
                  setQuery('');
                  setStatus('all');
                  setPage(0);
                }}
                className="srf-clear"
              >
                Clear search and standing
              </button>
            )}
          </div>
        )}
      </div>

      <div className="srf-t-foot">
        <p className="srf-count" aria-live="polite">
          {sorted.length === 0
            ? 'No households'
            : `${current * PAGE + 1}–${current * PAGE + visible.length} of ${sorted.length} ${sorted.length === 1 ? 'household' : 'households'}`}
        </p>
        <div className="srf-pages">
          <span className="srf-page-n">
            Page {current + 1} of {pages}
          </span>
          <button type="button" disabled={current === 0} onClick={() => setPage(current - 1)} className="srf-pager">
            Previous
          </button>
          <button type="button" disabled={current >= pages - 1} onClick={() => setPage(current + 1)} className="srf-pager">
            Next
          </button>
        </div>
      </div>
    </section>
  );
}

const EVERYONE = TENURES.map((_, i) => i);
const order = (i: number) => ({ '--i': i }) as CSSProperties;

function ThemeSwitch({ theme, onChange }: { theme: Theme; onChange: (t: Theme) => void }) {
  const options = [
    { id: 'light', label: 'Day theme', text: 'Day', Icon: SunIcon },
    { id: 'dark', label: 'Night theme', text: 'Night', Icon: MoonIcon },
  ] as const;
  return (
    <div role="group" aria-label="Colour theme" className="srf-seg srf-theme">
      {options.map(({ id, label, text, Icon }) => (
        <button key={id} type="button" aria-pressed={theme === id} aria-label={label} onClick={() => onChange(id)}>
          <Icon />
          <span className="srf-lbl">{text}</span>
        </button>
      ))}
    </div>
  );
}

function Lede({ view }: { view: View }) {
  const { owed, totals, rows, days, to, tasks } = view;
  const until = fmtDay(to, { year: true });
  const lead = days === YEAR_DAYS ? 'Across the whole year' : `In the ${days} days to ${until}`;
  const n = rows.length;

  if (owed.cur === 0) {
    return (
      <>
        {lead}, no works fell due from these {n} households. They paid <b>{fmtMoney(totals.dues.cur)}</b> in dues and
        brought <b>{fmtGrainShort(totals.grain.cur)}</b> of corn to the mill.
      </>
    );
  }

  const inDefault = rows.filter((r) => r.status === 'default').length;
  const busiest = tasks.reduce((a, b) => (b.cur > a.cur ? b : a));
  return (
    <>
      {lead}, {n} households rendered <b>{fmtInt(totals.works.cur)}</b> of the <b>{fmtInt(owed.cur)}</b> works they owed
      ({fmtPct(totals.works.cur / owed.cur)}). {busiest.label} took the most labour, and{' '}
      {inDefault === 0 ? 'no household is' : inDefault === 1 ? 'one household is' : `${inDefault} households are`} in
      default.
    </>
  );
}

const fmtGrainShort = (bushels: number): string =>
  grainParts(bushels)
    .map((p) => `${p.n} ${p.u}`)
    .join(' ');

export default function SerfDashboard() {
  const [theme, setTheme] = useTheme();
  const [range, setRange] = useState({ from: FIRST_DAY, to: LAST_DAY });
  const [segs, setSegs] = useState<number[]>([]);
  const [metric, setMetric] = useState<MetricId>('works');

  const inView = useMemo(() => (segs.length ? segs : EVERYONE), [segs]);
  const view = useMemo(() => buildView(range.from, range.to, inView), [range, inView]);
  const shape = useMemo(() => yearShape(metric, inView), [metric, inView]);
  const onRange = useCallback((from: number, to: number) => setRange({ from, to }), []);

  const settled = useDebounced(view, 700);

  const panel = useRef<HTMLDivElement>(null);
  const [pinned, setPinned] = useState(false);
  useEffect(() => {
    const el = panel.current;
    if (!el) return;
    const io = new IntersectionObserver(([entry]) => setPinned(!entry.isIntersecting && entry.boundingClientRect.top < 0));
    io.observe(el);
    return () => io.disconnect();
  }, []);

  const cfg = METRICS[metric];

  return (
    <div className="srf">
      <header className="srf-top">
        <div className="srf-top-in">
          <div className="srf-brand">
            <span className="srf-logo">
              <TallyMark />
            </span>
            <span className="srf-name">Serf</span>
            <span aria-hidden="true" className="srf-vr" />
            <span className="srf-tag">The reeve’s account</span>
          </div>
          <ThemeSwitch theme={theme} onChange={setTheme} />
        </div>
      </header>

      {pinned && <SlimFilters from={range.from} to={range.to} segs={segs} onRange={onRange} onSegs={setSegs} />}

      <main className="srf-main">
        <div className="srf-reveal" style={order(0)}>
          <p className="srf-eyebrow">
            Account as of <time dateTime={TODAY_ISO}>{fmtDay(LAST_DAY, { year: true })}</time>
          </p>
          <h1 className="srf-h1">Manor of Elmswick</h1>
          <p aria-hidden="true" className="srf-lede">
            <Lede view={view} />
          </p>
          <p className="srf-sr" aria-live="polite">
            <Lede view={settled} />
          </p>
        </div>

        <div className="srf-panel" ref={panel}>
          <FilterPanel from={range.from} to={range.to} segs={segs} shape={shape} onRange={onRange} onSegs={setSegs} />
        </div>

        <KpiRow view={view} metric={metric} onSelect={setMetric} />

        <section className="srf-card srf-pad srf-reveal srf-trend-card" style={order(6)}>
          <header className="srf-chead">
            <div>
              <h2 className="srf-ctitle">{cfg.chart}</h2>
              <p className="srf-csub">Each point totals the seven days before it. Choose another figure above to chart it.</p>
            </div>
            <YearKey kind="line" />
          </header>
          <TrendChart metric={metric} cur={view.rolling[metric].cur} prev={view.rolling[metric].prev} from={view.from} />
        </section>

        <div className="srf-cards3">
          <section className="srf-card srf-pad srf-reveal srf-col" style={order(7)}>
            <header className="srf-chead">
              <div>
                <h2 className="srf-ctitle">Dues by kind</h2>
                <p className="srf-csub">Money paid to the lord. Choose a kind to hold it in view.</p>
              </div>
            </header>
            <DuesDonut items={view.dues} households={view.rows.length} />
          </section>

          <section className="srf-card srf-pad srf-reveal srf-col" style={order(7)}>
            <header className="srf-chead">
              <div>
                <h2 className="srf-ctitle">Works by task</h2>
                <p className="srf-csub">Days of labour on the lord’s demesne.</p>
              </div>
              <YearKey kind="mark" />
            </header>
            <TaskBars items={view.tasks} />
          </section>

          <section className="srf-card srf-pad srf-reveal srf-col srf-grain-card" style={order(7)}>
            <header className="srf-chead">
              <div>
                <h2 className="srf-ctitle">Grain by kind</h2>
                <p className="srf-csub">Bushels ground at the lord’s mill.</p>
              </div>
              <YearKey />
            </header>
            <GrainBars items={view.crops} />
          </section>
        </div>

        <TenantTable rows={view.rows} />

        <footer className="srf-note">
          <p>
            Sample figures, invented for a manor that never was. A work is one day’s labour owed on the lord’s demesne.
            Money is reckoned at four farthings to the penny, 12d to the shilling and 20s to the pound; grain at eight
            bushels to the quarter. Each figure is compared with the same dates one year earlier.
          </p>
        </footer>
      </main>
    </div>
  );
}
