#!/usr/bin/env node
/**
 * Regenerates assets/stats-light.svg and assets/stats-dark.svg (the ranks dashboard at the top of the
 * profile README) from live data, keeps a snapshot in assets/stats.json, and refreshes the as-of date in
 * README.md between the stats-asof markers.
 *
 *   GITHUB_TOKEN=... node scripts/update-stats.mjs [--force] [--render-only]
 *
 * Node 20 or newer, no dependencies. Sources: the GitHub GraphQL API (the default Actions token is enough)
 * and LeetCode's public GraphQL endpoint.
 * Fails closed: if any value is missing, nothing is written and the previous card stays in place.
 * Writes only when a value changed (or with --force), so a scheduled run commits only real changes.
 * --render-only redraws the cards from assets/stats.json without fetching.
 */
import { readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const GH_USER = process.env.GH_USERNAME || 'Adilmunawar';
const LC_USER = process.env.LEETCODE_USERNAME || 'AdilMunawar';
const TOKEN = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
const FORCE = process.argv.includes('--force');
const RENDER_ONLY = process.argv.includes('--render-only');

const skip = (msg) => {
  console.log(`::warning::stats not updated: ${msg}`);
  process.exit(0);
};

// ------------------------------------------------------------------ fetch
async function gql(url, query, variables, headers) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({ query, variables }),
  });
  if (!res.ok) throw new Error(`${url} answered ${res.status}`);
  const body = await res.json();
  if (body.errors) throw new Error(`${url}: ${JSON.stringify(body.errors).slice(0, 300)}`);
  return body.data;
}

const day = (d) => d.toISOString().slice(0, 10);

function streaks(days) {
  // days: [{date, count}] sorted ascending, may span several years
  let longest = 0, run = 0;
  for (const d of days) {
    run = d.count > 0 ? run + 1 : 0;
    longest = Math.max(longest, run);
  }
  // current streak: count back from today; a quiet today does not break it yet
  let i = days.length - 1;
  if (i >= 0 && days[i].count === 0) i--;
  let current = 0;
  for (; i >= 0 && days[i].count > 0; i--) current++;
  return { current, longest };
}

async function github() {
  if (!TOKEN) throw new Error('GITHUB_TOKEN is not set');
  const headers = { Authorization: `bearer ${TOKEN}`, 'User-Agent': 'profile-stats' };
  const API = 'https://api.github.com/graphql';
  const now = new Date();
  const year = now.getUTCFullYear();
  const from = new Date(now.getTime() - 364 * 864e5);
  const base = await gql(
    API,
    `query($login:String!,$from:DateTime!,$to:DateTime!,$ys:DateTime!){user(login:$login){
      followers{totalCount}
      allRepos:repositories(privacy:PUBLIC,ownerAffiliations:OWNER){totalCount}
      repositories(privacy:PUBLIC,ownerAffiliations:OWNER,first:100,isFork:false,orderBy:{field:PUSHED_AT,direction:DESC}){
        totalCount
        nodes{stargazerCount languages(first:10,orderBy:{field:SIZE,direction:DESC}){edges{size node{name color}}}}
      }
      year:contributionsCollection(from:$ys,to:$to){contributionCalendar{totalContributions}}
      last:contributionsCollection(from:$from,to:$to){
        contributionYears
        totalCommitContributions totalPullRequestContributions totalIssueContributions totalPullRequestReviewContributions
        contributionCalendar{totalContributions weeks{contributionDays{date contributionCount}}}
      }
    }}`,
    { login: GH_USER, from: from.toISOString(), to: now.toISOString(), ys: `${year}-01-01T00:00:00Z` },
    headers,
  );
  const u = base.user;
  const years = u.last.contributionYears;
  const alias = years.map(
    (y) => `y${y}:contributionsCollection(from:"${y}-01-01T00:00:00Z",to:"${y}-12-31T23:59:59Z"){contributionCalendar{totalContributions weeks{contributionDays{date contributionCount}}}}`,
  );
  const all = await gql(API, `query($login:String!){user(login:$login){${alias.join(' ')}}}`, { login: GH_USER }, headers);
  let allTime = 0;
  const allDays = [];
  for (const y of years) {
    const cal = all.user[`y${y}`].contributionCalendar;
    allTime += cal.totalContributions;
    for (const w of cal.weeks) for (const d of w.contributionDays) allDays.push({ date: d.date, count: d.contributionCount });
  }
  const today = day(now);
  const seen = new Set();
  const daysSorted = allDays
    .filter((d) => d.date <= today && !seen.has(d.date) && seen.add(d.date))
    .sort((a, b) => (a.date < b.date ? -1 : 1));
  const st = streaks(daysSorted);

  // heatmap: the last 53 weeks, each week Sunday..Saturday
  const heat = u.last.contributionCalendar.weeks.map((w) => w.contributionDays.map((d) => [d.date, d.contributionCount]));

  const lang = new Map();
  let stars = 0;
  for (const r of u.repositories.nodes) {
    stars += r.stargazerCount;
    for (const e of r.languages.edges) {
      const k = e.node.name;
      const prev = lang.get(k) || { size: 0, color: e.node.color || '#8a93a3' };
      prev.size += e.size;
      lang.set(k, prev);
    }
  }
  const total = [...lang.values()].reduce((s, v) => s + v.size, 0) || 1;
  const languages = [...lang.entries()]
    .sort((a, b) => b[1].size - a[1].size)
    .slice(0, 6)
    .map(([name, v]) => ({ name, color: v.color, pct: Math.round((v.size / total) * 1000) / 10 }));

  return {
    year,
    contributions: u.year.contributionCalendar.totalContributions,
    lastYear: u.last.contributionCalendar.totalContributions,
    allTime,
    currentStreak: st.current,
    longestStreak: st.longest,
    commits: u.last.totalCommitContributions,
    pullRequests: u.last.totalPullRequestContributions,
    reviews: u.last.totalPullRequestReviewContributions,
    issues: u.last.totalIssueContributions,
    publicRepos: u.allRepos.totalCount,
    stars,
    followers: u.followers.totalCount,
    languages,
    heat,
  };
}

async function leetcode() {
  const d = await gql(
    'https://leetcode.com/graphql',
    `query($u:String!){
      allQuestionsCount{ difficulty count }
      matchedUser(username:$u){
        profile{ ranking }
        badges{ id }
        userCalendar{ streak totalActiveDays }
        submitStatsGlobal{ acSubmissionNum{ difficulty count } }
      }
      userContestRanking(username:$u){ attendedContestsCount rating topPercentage globalRanking totalParticipants }
    }`,
    { u: LC_USER },
    { Referer: `https://leetcode.com/u/${LC_USER}/`, 'User-Agent': 'Mozilla/5.0 (profile-stats)' },
  );
  const m = d.matchedUser;
  const ac = Object.fromEntries((m?.submitStatsGlobal?.acSubmissionNum || []).map((x) => [x.difficulty, x.count]));
  const all = Object.fromEntries((d.allQuestionsCount || []).map((x) => [x.difficulty, x.count]));
  const c = d.userContestRanking;
  return {
    ranking: m?.profile?.ranking,
    solved: ac.All,
    easy: ac.Easy,
    medium: ac.Medium,
    hard: ac.Hard,
    totalQuestions: all.All,
    totalEasy: all.Easy,
    totalMedium: all.Medium,
    totalHard: all.Hard,
    badges: m?.badges?.length,
    maxStreak: m?.userCalendar?.streak,
    activeDays: m?.userCalendar?.totalActiveDays,
    contestRating: c ? Math.round(c.rating) : undefined,
    contestTop: c?.topPercentage,
    contests: c?.attendedContestsCount,
    contestRank: c?.globalRanking,
    contestParticipants: c?.totalParticipants,
  };
}

// ------------------------------------------------------------------ render
const THEMES = {
  dark: {
    bg0: '#0d1026', bg1: '#161b3d', frame: '#26306a', panel: '#121738', panelLine: '#232c62', ink: '#FFFFFF', muted: '#9aa6d1', faint: '#6c78a8',
    accent: '#7e9bff', accent2: '#4d6cff', easy: '#7fe0c4', medium: '#7e9bff', hard: '#c58bff', track: '#1e2650',
    heat: ['#1a2149', '#26378f', '#3550d4', '#5b7cff', '#a9bcff'], hex: '#6f86ff',
  },
  light: {
    bg0: '#ffffff', bg1: '#f3f6ff', frame: '#dfe5f5', panel: '#ffffff', panelLine: '#e6ebf7', ink: '#0b1426', muted: '#56627a', faint: '#8a93a3',
    accent: '#2f56ff', accent2: '#2f56ff', easy: '#13a983', medium: '#2f56ff', hard: '#8a3ffc', track: '#edf1fb',
    heat: ['#ebeff9', '#c3d0ff', '#8aa3ff', '#4d6cff', '#1f3fd6'], hex: '#2f56ff',
  },
};
const SANS = "Inter, 'Segoe UI', -apple-system, BlinkMacSystemFont, 'Helvetica Neue', Arial, sans-serif";
const MONO = "'JetBrains Mono', 'IBM Plex Mono', ui-monospace, SFMono-Regular, Consolas, 'Liberation Mono', monospace";
const n = (v) => Number(v).toLocaleString('en-US');
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const longDate = (iso) => {
  const [y, m, d] = iso.split('-').map(Number);
  return `${d} ${MONTHS[m - 1]} ${y}`;
};
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
const hexPts = (cx, cy, r) => {
  const p = [];
  for (let i = 0; i < 6; i++) {
    const a = (Math.PI / 180) * (60 * i - 90);
    p.push(`${(cx + r * Math.cos(a)).toFixed(1)},${(cy + r * Math.sin(a)).toFixed(1)}`);
  }
  return p.join(' ');
};
const arc = (cx, cy, r, a0, a1) => {
  // angles in turns (0 = top), clockwise
  const P = (t) => [cx + r * Math.sin(t * 2 * Math.PI), cy - r * Math.cos(t * 2 * Math.PI)];
  const [x0, y0] = P(a0), [x1, y1] = P(a1);
  const large = a1 - a0 > 0.5 ? 1 : 0;
  return `M${x0.toFixed(2)} ${y0.toFixed(2)} A${r} ${r} 0 ${large} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
};

function render(s, theme) {
  const t = THEMES[theme];
  const W = 1000, H = 470;
  const lc = s.leetcode, gh = s.github;
  const o = [];
  const a = (x) => o.push(x);
  a(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="Ranks and stats as of ${longDate(s.asOf)}. LeetCode global ranking ${n(lc.ranking)}, ${n(lc.solved)} of ${n(lc.totalQuestions)} problems solved (${lc.easy} easy, ${lc.medium} medium, ${lc.hard} hard), contest rating ${n(lc.contestRating)}, top ${lc.contestTop}%, ${lc.badges} badges. GitHub: ${n(gh.contributions)} contributions in ${gh.year}, ${n(gh.allTime)} all time, current streak ${gh.currentStreak} days, longest ${gh.longestStreak} days, ${gh.publicRepos} public repositories, ${gh.followers} followers.">`);
  a(`<title>Ranks and stats, as of ${longDate(s.asOf)}</title>`);
  a('<defs>');
  a(`<linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${t.bg1}"/><stop offset="1" stop-color="${t.bg0}"/></linearGradient>`);
  a(`<radialGradient id="glow" cx=".5" cy="0" r=".7"><stop offset="0" stop-color="${t.accent2}" stop-opacity="${theme === 'dark' ? '.22' : '.08'}"/><stop offset="1" stop-color="${t.accent2}" stop-opacity="0"/></radialGradient>`);
  a(`<linearGradient id="ring" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${t.accent}"/><stop offset="1" stop-color="${t.accent2}"/></linearGradient>`);
  a(`<clipPath id="card"><rect x="0" y="0" width="${W}" height="${H}" rx="16"/></clipPath>`);
  a('</defs>');
  a('<style>');
  a('.f{animation:up .9s cubic-bezier(.16,1,.3,1) both}');
  a('@keyframes up{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}');
  a('.d1{animation-delay:.08s}.d2{animation-delay:.16s}.d3{animation-delay:.24s}.d4{animation-delay:.32s}.d5{animation-delay:.4s}.d6{animation-delay:.48s}');
  a('.arc{stroke-dasharray:var(--l) 2000;stroke-dashoffset:0;animation:draw 1.4s cubic-bezier(.16,1,.3,1) backwards}');
  a('@keyframes draw{from{stroke-dashoffset:var(--l)}to{stroke-dashoffset:0}}');
  a('.c{animation:pop .5s ease-out both}');
  a('@keyframes pop{from{opacity:0}to{opacity:1}}');
  a('.bar{transform-box:fill-box;transform-origin:0 50%;animation:sweep 1.1s cubic-bezier(.16,1,.3,1) both}');
  a('@keyframes sweep{from{transform:scaleX(0)}to{transform:none}}');
  a('.live{animation:pulse 2.4s ease-in-out infinite}');
  a('@keyframes pulse{0%,100%{opacity:1}50%{opacity:.25}}');
  a('</style>');

  // card
  a(`<g clip-path="url(#card)"><rect width="${W}" height="${H}" fill="url(#bg)"/><rect width="${W}" height="${H}" fill="url(#glow)"/>`);
  // faint honeycomb in the top-right corner, the same motif as the banner
  const hw = 34, hh = hw * 2 / Math.sqrt(3);
  for (let r = 0; r < 4; r++) for (let c = 0; c < 7; c++) {
    const cx = W - 20 - c * (hw + 4) - (r & 1 ? (hw + 4) / 2 : 0), cy = 14 + r * (hh * 0.75 + 3.5);
    const op = Math.max(0, 0.22 - (c * 0.03 + r * 0.05));
    if (op > 0.02) a(`<polygon points="${hexPts(cx, cy, hh / 2)}" fill="none" stroke="${t.hex}" stroke-opacity="${op.toFixed(3)}"/>`);
  }
  a('</g>');
  a(`<rect x="0.5" y="0.5" width="${W - 1}" height="${H - 1}" rx="16" fill="none" stroke="${t.frame}"/>`);

  // header
  a(`<g class="f"><circle class="live" cx="34" cy="38" r="4" fill="${t.easy}"/><text x="48" y="43" font-family="${MONO}" font-size="12.5" letter-spacing="2" fill="${t.muted}">RANKS AND STATS · UPDATED DAILY</text></g>`);
  a(`<text class="f" x="${W - 30}" y="43" text-anchor="end" font-family="${MONO}" font-size="12" fill="${t.faint}">as of ${longDate(s.asOf)}</text>`);

  const panel = (x, y, w, h, title, sub) => {
    a(`<g class="f d1"><rect x="${x}" y="${y}" width="${w}" height="${h}" rx="12" fill="${t.panel}" fill-opacity="${theme === 'dark' ? '.55' : '1'}" stroke="${t.panelLine}"/>`);
    a(`<text x="${x + 22}" y="${y + 32}" font-family="${SANS}" font-size="15" font-weight="700" fill="${t.ink}">${title}</text>`);
    a(`<text x="${x + w - 22}" y="${y + 32}" text-anchor="end" font-family="${MONO}" font-size="11.5" fill="${t.faint}">${sub}</text></g>`);
  };
  const stat = (x, y, value, label, cls, color = t.ink, size = 26) =>
    a(`<g class="f ${cls}"><text x="${x}" y="${y}" font-family="${SANS}" font-size="${size}" font-weight="700" fill="${color}" style="font-variant-numeric:tabular-nums">${value}</text>` +
      `<text x="${x}" y="${y + 19}" font-family="${SANS}" font-size="12" fill="${t.muted}">${label}</text></g>`);

  // ------------------------------------------------ LeetCode panel
  const PX = 24, PY = 66, PW = 440, PH = 340;
  panel(PX, PY, PW, PH, 'LeetCode', `@${LC_USER}`);
  // ring: solved by difficulty, out of all problems
  const cx = PX + 104, cy = PY + 150, r = 66, sw = 11;
  a(`<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${t.track}" stroke-width="${sw}"/>`);
  let at = 0;
  const parts = [['Easy', lc.easy, lc.totalEasy, t.easy], ['Medium', lc.medium, lc.totalMedium, t.medium], ['Hard', lc.hard, lc.totalHard, t.hard]];
  parts.forEach(([, v, , col], i) => {
    const frac = v / lc.totalQuestions;
    const a1 = at + frac - 0.006;
    if (frac > 0.01) {
      const len = (2 * Math.PI * r * (a1 - at)).toFixed(1);
      a(`<path class="arc" style="--l:${len};animation-delay:${0.25 + i * 0.25}s" d="${arc(cx, cy, r, at, a1)}" fill="none" stroke="${col}" stroke-width="${sw}" stroke-linecap="round"/>`);
    }
    at += frac;
  });
  a(`<g class="f d2"><text x="${cx}" y="${cy + 4}" text-anchor="middle" font-family="${SANS}" font-size="30" font-weight="800" fill="${t.ink}" style="font-variant-numeric:tabular-nums">${n(lc.solved)}</text>` +
    `<text x="${cx}" y="${cy + 24}" text-anchor="middle" font-family="${SANS}" font-size="11.5" fill="${t.muted}">of ${n(lc.totalQuestions)} solved</text></g>`);

  const sx = PX + 210;
  stat(sx, PY + 92, `#${n(lc.ranking)}`, 'global ranking', 'd2', t.accent, 28);
  stat(sx, PY + 150, n(lc.contestRating), `contest rating · top ${lc.contestTop}%`, 'd3');
  stat(sx, PY + 208, `${n(lc.badges)}`, `badges · ${n(lc.maxStreak)} day best streak`, 'd4');

  // difficulty bars
  const by = PY + 262;
  parts.forEach(([k, v, tot, col], i) => {
    const x = PX + 22 + i * 136, w = 124;
    const pct = tot ? v / tot : 0;
    a(`<g class="f d${4 + i}"><text x="${x}" y="${by}" font-family="${SANS}" font-size="12" fill="${t.muted}">${k}</text>` +
      `<text x="${x + w}" y="${by}" text-anchor="end" font-family="${MONO}" font-size="12" fill="${t.ink}">${n(v)}<tspan fill="${t.faint}">/${n(tot)}</tspan></text>` +
      `<rect x="${x}" y="${by + 10}" width="${w}" height="6" rx="3" fill="${t.track}"/>` +
      `<rect class="bar" style="animation-delay:${0.5 + i * 0.12}s" x="${x}" y="${by + 10}" width="${Math.max(6, w * pct).toFixed(1)}" height="6" rx="3" fill="${col}"/>` +
      `<text x="${x}" y="${by + 36}" font-family="${MONO}" font-size="11" fill="${t.faint}">${(pct * 100).toFixed(1)}%</text></g>`);
  });

  // ------------------------------------------------ GitHub panel
  const GX = 480, GY = 66, GW = 496, GH = 340;
  panel(GX, GY, GW, GH, 'GitHub', `@${GH_USER}`);
  const cols = [GX + 22, GX + 142, GX + 262, GX + 382];
  stat(cols[0], GY + 76, n(gh.contributions), `contributions, ${gh.year}`, 'd2', t.accent);
  stat(cols[1], GY + 76, n(gh.allTime), 'all time', 'd2');
  stat(cols[2], GY + 76, `${n(gh.currentStreak)}d`, 'current streak', 'd3');
  stat(cols[3], GY + 76, `${n(gh.longestStreak)}d`, 'longest streak', 'd3');

  // heatmap, last 53 weeks
  const weeks = gh.heat.slice(-53);
  // quartiles of active days, as GitHub's own calendar does
  const act = weeks.flat().map((d) => d[1]).filter((v) => v > 0).sort((x, y) => x - y);
  const qt = (p) => act[Math.min(act.length - 1, Math.floor(act.length * p))] || 1;
  const [q1, q2, q3] = [qt(0.25), qt(0.5), qt(0.75)];
  const q = (v) => (v === 0 ? 0 : v <= q1 ? 1 : v <= q2 ? 2 : v <= q3 ? 3 : 4);
  const hx = GX + 22, hy = GY + 128, cell = 7.2, gap = 1.6;
  let lastMonth = '';
  weeks.forEach((w, i) => {
    const m = w[0][0].slice(5, 7);
    if (m !== lastMonth && w[0][0].slice(8, 10) <= '07') {
      if (i < 51) a(`<text x="${(hx + i * (cell + gap)).toFixed(1)}" y="${hy - 7}" font-family="${MONO}" font-size="9.5" fill="${t.faint}">${MONTHS[Number(m) - 1].slice(0, 3)}</text>`);
      lastMonth = m;
    }
    const dow0 = new Date(w[0][0] + 'T00:00:00Z').getUTCDay();
    w.forEach(([, v], j) => {
      const row = dow0 + j;
      a(`<rect class="c" style="animation-delay:${(0.3 + i * 0.012 + row * 0.01).toFixed(3)}s" x="${(hx + i * (cell + gap)).toFixed(1)}" y="${(hy + row * (cell + gap)).toFixed(1)}" width="${cell}" height="${cell}" rx="1.6" fill="${t.heat[q(v)]}"/>`);
    });
  });
  const ly = hy + 7 * (cell + gap) + 16;
  a(`<g class="f d4" font-family="${MONO}" font-size="10.5" fill="${t.faint}"><text x="${hx}" y="${ly}">${n(gh.lastYear)} contributions in the last year</text>` +
    `<text x="${GX + GW - 22 - 5 * (cell + gap) - 34}" y="${ly}">Less</text>` +
    t.heat.map((c, i) => `<rect x="${(GX + GW - 22 - 5 * (cell + gap) + i * (cell + gap) - 2).toFixed(1)}" y="${ly - 8}" width="${cell}" height="${cell}" rx="1.6" fill="${c}"/>`).join('') +
    `<text x="${GX + GW - 22 + 6}" y="${ly}">More</text></g>`);

  // languages
  const lyb = GY + 252;
  a(`<text class="f d5" x="${hx}" y="${lyb}" font-family="${SANS}" font-size="12" fill="${t.muted}">Top languages, public repositories</text>`);
  const lw = GW - 44;
  let lx = hx;
  a(`<g class="bar" style="animation-delay:.6s"><rect x="${hx}" y="${lyb + 10}" width="${lw}" height="8" rx="4" fill="${t.track}"/>`);
  const langTotal = gh.languages.reduce((s2, l) => s2 + l.pct, 0) || 1;
  gh.languages.forEach((l) => {
    const w = (lw * l.pct) / langTotal;
    a(`<rect x="${lx.toFixed(1)}" y="${lyb + 10}" width="${Math.max(0, w - 2).toFixed(1)}" height="8" fill="${l.color}"/>`);
    lx += w;
  });
  a('</g>');
  a(`<g class="f d6" font-family="${SANS}" font-size="11.5">`);
  gh.languages.forEach((l, i) => {
    const x = hx + (i % 3) * 152, y = lyb + 38 + Math.floor(i / 3) * 20;
    a(`<circle cx="${x + 4}" cy="${y - 4}" r="4" fill="${l.color}"/><text x="${x + 13}" y="${y}" fill="${t.ink}">${esc(l.name)} <tspan fill="${t.faint}">${((l.pct / langTotal) * 100).toFixed(1)}%</tspan></text>`);
  });
  a('</g>');

  // footer strip
  const fy = 432;
  const chips = [
    [n(gh.publicRepos), 'public repos'], [n(gh.stars), 'stars'], [n(gh.followers), 'followers'],
    [n(gh.commits), 'commits, last year'], [n(lc.contests), 'LeetCode contests'], [n(lc.activeDays), `LeetCode active days, ${gh.year}`],
  ];
  let fx = 30;
  a(`<g class="f d6" font-family="${MONO}" font-size="12">`);
  chips.forEach(([v, k], i) => {
    if (i) { a(`<circle cx="${fx - 11}" cy="${fy - 4}" r="2" fill="${t.faint}"/>`); }
    a(`<text x="${fx}" y="${fy}" fill="${t.muted}"><tspan fill="${t.ink}" font-weight="700">${v}</tspan> ${k}</text>`);
    fx += (v.length + k.length + 1) * 7.22 + 26;
  });
  a('</g>');
  a('</svg>');
  return o.join('\n') + '\n';
}

// ------------------------------------------------------------------ main
const snapPath = join(ROOT, 'assets', 'stats.json');
const prev = existsSync(snapPath) ? JSON.parse(await readFile(snapPath, 'utf8')) : null;

if (RENDER_ONLY) {
  if (!prev) skip('no assets/stats.json to render from');
  for (const theme of Object.keys(THEMES)) await writeFile(join(ROOT, 'assets', `stats-${theme}.svg`), render(prev, theme));
  console.log('cards redrawn from assets/stats.json');
  process.exit(0);
}

const check = (obj, path) => {
  for (const [k, v] of Object.entries(obj)) {
    if (k === 'heat') {
      if (!Array.isArray(v) || v.length < 50) throw new Error(`${path}.heat is incomplete`);
    } else if (k === 'languages') {
      if (!Array.isArray(v)) throw new Error(`${path}.languages is missing`);
    } else if (!Number.isFinite(v)) throw new Error(`${path}.${k} is missing`);
  }
};

let lc, gh;
try {
  [lc, gh] = await Promise.all([leetcode(), github()]);
  check(lc, 'leetcode');
  check(gh, 'github');
  if (lc.ranking <= 0 || lc.solved <= 0 || gh.contributions < 0) throw new Error('implausible values');
} catch (e) {
  skip(e.message);
}

const same = prev && JSON.stringify({ leetcode: prev.leetcode, github: prev.github }) === JSON.stringify({ leetcode: lc, github: gh });
if (same && !FORCE && existsSync(join(ROOT, 'assets', 'stats-light.svg'))) {
  console.log('stats unchanged, nothing written');
  process.exit(0);
}

const asOf = new Date().toISOString().slice(0, 10);
const snap = { asOf, leetcode: lc, github: gh };
await writeFile(snapPath, JSON.stringify(snap, null, 2) + '\n');
for (const theme of Object.keys(THEMES)) await writeFile(join(ROOT, 'assets', `stats-${theme}.svg`), render(snap, theme));

const readmePath = join(ROOT, 'README.md');
const readme = await readFile(readmePath, 'utf8');
const next = readme.replace(/(<!--stats-asof-->)[^<]*(<!--\/stats-asof-->)/, `$1${longDate(asOf)}$2`);
if (next !== readme) await writeFile(readmePath, next);
console.log(`stats written for ${asOf}:`, JSON.stringify({ leetcode: lc, github: { ...gh, heat: `${gh.heat.length} weeks` } }));
