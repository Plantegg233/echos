#!/usr/bin/env node
// tools/recommendations-test.mjs — zero-dependency tests for Echos author recommendations:
// time precision (HH:MM:SS Beijing + recommendedAt UTC), second-precision publication,
// legacy date-only records, per-album ordinal and the server/serverless API layers.
//
// Run: node tools/recommendations-test.mjs
// Every store/session/cache file is a throw-away under .cache/recs-test-*; real data is
// never read or written. The local server section starts a short-lived child process on
// a free port and always kills it before exit.
//
// Exit code 0 = every check passed, 1 = at least one failed / the suite crashed.

import fsp from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  RecommendationStoreError,
  beijingDateTimeToIso,
  decorateRecommendations,
  isPublished,
  isValidTime,
  normalizeRecommendationInput,
  publicRecommendations,
  readRecommendations,
  resolveRecommendedAt,
  sortRecommendations,
  todayBeijing,
  writeRecommendations,
} from '../serverless/recommendations.mjs';
import { handleRequest } from '../serverless/netease-api.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SERVER_PATH = path.join(ROOT, 'server.mjs');
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d:[0-5]\d$/;
const SECRET = 'echos-recs-test-secret-0123456789abcdef0123456789';

// --- tiny test harness -------------------------------------------------------
const checks = [];
function section(title) {
  console.log(`\n== ${title} ==`);
}
function check(name, ok, detail = '') {
  const pass = !!ok;
  checks.push({ name, pass });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${pass || !detail ? '' : `\n      -> ${String(detail).replace(/\s+/g, ' ').slice(0, 700)}`}`);
}
function summaryAndExit() {
  const failed = checks.filter((c) => !c.pass);
  console.log(`\n${checks.length - failed.length}/${checks.length} checks passed${failed.length ? `, ${failed.length} FAILED` : ''}.`);
  if (failed.length) {
    for (const f of failed) console.log(`  failed: ${f.name}`);
    process.exitCode = 1;
  }
}

// --- shared helpers ----------------------------------------------------------
function albumPayload(id, name = `Album ${id}`) {
  return {
    id: String(id),
    name,
    artist: 'Test Artist',
    cover: 'https://example.com/cover.jpg',
    year: 2024,
    releaseDate: '2024-01-01',
    trackCount: 1,
    company: 'Test Co',
    description: 'Test description',
    tracks: [{ id: '9001', no: 1, name: 'Track One', artist: 'Test Artist', durationMs: 200000 }],
  };
}
function byId(list, id) {
  return (Array.isArray(list) ? list : []).find((r) => r && String(r.id) === String(id)) || null;
}
function indexOfId(list, id) {
  return (Array.isArray(list) ? list : []).findIndex((r) => r && String(r.id) === String(id));
}
/** Beijing wall-clock date/time strings derived from a UTC instant (independent of the module). */
function bjDateOf(d) {
  const x = new Date(d.getTime() + 8 * 60 * 60 * 1000);
  const p = (n) => String(n).padStart(2, '0');
  return `${x.getUTCFullYear()}-${p(x.getUTCMonth() + 1)}-${p(x.getUTCDate())}`;
}
function bjTimeOf(d) {
  const x = new Date(d.getTime() + 8 * 60 * 60 * 1000);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(x.getUTCHours())}:${p(x.getUTCMinutes())}:${p(x.getUTCSeconds())}`;
}
function expectedAt(date, time) {
  return new Date(`${date}T${time}+08:00`).toISOString();
}
function validDecorated(rec) {
  return !!rec && typeof rec.time === 'string' && TIME_RE.test(rec.time) &&
    typeof rec.recommendedAt === 'string' && !Number.isNaN(Date.parse(rec.recommendedAt)) &&
    Number.isInteger(rec.ordinal) && rec.ordinal >= 1;
}

// --- shared time line relative to the real clock -----------------------------
const RUN_NOW = Date.now();
const T_PAST_A = new Date(RUN_NOW - 2 * 60 * 60 * 1000);
const T_PAST_B = new Date(RUN_NOW - 3 * 60 * 60 * 1000);
const T_PAST_EARLIER = new Date(RUN_NOW - 5 * 60 * 60 * 1000);
const T_FUTURE = new Date(RUN_NOW + 24 * 60 * 60 * 1000);
const T_YESTERDAY = new Date(RUN_NOW - 24 * 60 * 60 * 1000);

async function getFreePort() {
  return await new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

export async function run() {
  const tmpParent = path.join(ROOT, '.cache');
  await fsp.mkdir(tmpParent, { recursive: true });
  const tmpDir = await fsp.mkdtemp(path.join(tmpParent, 'recs-test-'));
  try {
    await timeSection();
    await pureSection();
    await storeSection(tmpDir);
    await serverlessSection(tmpDir);
    await localServerSection(tmpDir);
    await sourceSection();
  } finally {
    await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

// ============================================================================
// 1. time validation & normalization
// ============================================================================
async function timeSection() {
  section('time validation & normalization');
  check('accepts 00:00:00 and 23:59:59', isValidTime('00:00:00') && isValidTime('23:59:59'));
  check('rejects 25:00:00', !isValidTime('25:00:00'));
  check('rejects 12:60:00 and 12:00:60', !isValidTime('12:60:00') && !isValidTime('12:00:60'));
  check('rejects HH:MM and single-digit hour', !isValidTime('12:34') && !isValidTime('9:00:00') && !isValidTime(''));
  check('beijingDateTimeToIso 08:00:00 -> UTC midnight', beijingDateTimeToIso('2026-12-17', '08:00:00') === '2026-12-17T00:00:00.000Z');
  check('beijingDateTimeToIso midnight -> previous UTC day', beijingDateTimeToIso('2026-12-17', '00:00:00') === '2026-12-16T16:00:00.000Z');
  check('beijingDateTimeToIso handles day rollover', beijingDateTimeToIso('2026-01-01', '07:30:15') === '2025-12-31T23:30:15.000Z');

  let badTimeErr = null;
  try {
    normalizeRecommendationInput({ album: albumPayload('100'), reason: '理由', date: '2026-12-17', time: '25:00:00' }, null);
  } catch (err) {
    badTimeErr = err;
  }
  check('normalize rejects 25:00:00 with a Chinese time error',
    badTimeErr instanceof RecommendationStoreError && /时间/.test(badTimeErr.message), badTimeErr && badTimeErr.message);

  let badTimeErr2 = null;
  try {
    normalizeRecommendationInput({ album: albumPayload('100'), reason: '理由', date: '2026-12-17', time: '12:60:00' }, null);
  } catch (err) {
    badTimeErr2 = err;
  }
  check('normalize rejects 12:60:00', badTimeErr2 instanceof RecommendationStoreError, badTimeErr2 && badTimeErr2.message);

  const withTime = normalizeRecommendationInput(
    { album: albumPayload('100'), reason: '理由', date: '2026-12-17', time: '08:00:00' }, null);
  check('normalize stores time + recommendedAt', withTime.time === '08:00:00' && withTime.recommendedAt === '2026-12-17T00:00:00.000Z' && withTime.date === '2026-12-17', JSON.stringify(withTime));

  const noTime = normalizeRecommendationInput(
    { album: albumPayload('100'), reason: '理由', date: '2026-12-17' }, null);
  check('normalize defaults missing time to 00:00:00 (legacy clients)',
    noTime.time === '00:00:00' && noTime.recommendedAt === '2026-12-16T16:00:00.000Z', JSON.stringify(noTime));

  const legacyExisting = {
    id: 'rec_legacy_x', album: albumPayload('100'), reason: '旧理由', date: '2026-12-16',
    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
  };
  const editLegacy = normalizeRecommendationInput(
    { album: albumPayload('100'), reason: '改理由', date: '2026-12-17' }, legacyExisting);
  check('editing a legacy record without time falls back to 00:00:00 and keeps id/createdAt',
    editLegacy.time === '00:00:00' && editLegacy.id === 'rec_legacy_x' &&
    editLegacy.createdAt === '2026-01-01T00:00:00.000Z' &&
    editLegacy.recommendedAt === '2026-12-16T16:00:00.000Z', JSON.stringify(editLegacy));

  const timedExisting = {
    id: 'rec_timed_x', album: albumPayload('100'), reason: '旧理由', date: '2026-12-16', time: '10:20:30',
    recommendedAt: '2026-12-16T02:20:30.000Z',
    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
  };
  const editTimedNoTime = normalizeRecommendationInput(
    { album: albumPayload('100'), reason: '改理由', date: '2026-12-18' }, timedExisting);
  check('editing a timed record without time keeps existing.time',
    editTimedNoTime.time === '10:20:30' && editTimedNoTime.recommendedAt === '2026-12-18T02:20:30.000Z', JSON.stringify(editTimedNoTime));

  const editTimedOverride = normalizeRecommendationInput(
    { album: albumPayload('100'), reason: '改理由', date: '2026-12-18', time: '06:00:00' }, timedExisting);
  check('provided time overrides existing.time',
    editTimedOverride.time === '06:00:00' && editTimedOverride.recommendedAt === '2026-12-17T22:00:00.000Z', JSON.stringify(editTimedOverride));

  const ignoreAt = normalizeRecommendationInput(
    { album: albumPayload('100'), reason: '理由', date: '2026-12-17', time: '08:00:00', recommendedAt: '1999-01-01T00:00:00.000Z' }, null);
  check('client-supplied recommendedAt is derived from date+time, not trusted',
    ignoreAt.recommendedAt === '2026-12-17T00:00:00.000Z');
}

// ============================================================================
// 2. decorate / ordinal / visibility (pure)
// ============================================================================
async function pureSection() {
  section('decorate / ordinal / visibility (pure)');
  const NOW1 = new Date('2026-12-17T04:00:00.000Z'); // Beijing 2026-12-17 12:00:00
  const NOW2 = new Date('2026-12-18T02:00:00.000Z'); // Beijing 2026-12-18 10:00:00

  const albumA = albumPayload('100');
  const albumB = albumPayload('200');
  const recA1 = normalizeRecommendationInput(
    { album: albumA, reason: '第一次推荐', date: '2026-12-17', time: '10:00:00' }, null);
  const recA2 = normalizeRecommendationInput(
    { album: albumA, reason: '第二次推荐', date: '2026-12-18', time: '09:30:00' }, null);
  const legacyRaw = {
    id: 'rec_legacy_b', album: albumB, reason: '旧记录', date: '2026-12-17',
    note: '', catalogCode: '',
    createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z',
  };
  const all = [legacyRaw, recA1, recA2];

  check('legacy date-only resolves to previous UTC day 16:00Z',
    resolveRecommendedAt(legacyRaw) === '2026-12-16T16:00:00.000Z', resolveRecommendedAt(legacyRaw));
  check('valid stored recommendedAt wins over date/time',
    resolveRecommendedAt({ date: '2026-12-17', time: '08:00:00', recommendedAt: '2026-12-17T03:00:00.000Z' }) === '2026-12-17T03:00:00.000Z');
  check('invalid stored recommendedAt falls back to date/time',
    resolveRecommendedAt({ date: '2026-12-17', time: '08:00:00', recommendedAt: 'not-a-date' }) === '2026-12-17T00:00:00.000Z');

  const decorated = decorateRecommendations(all);
  const dLegacy = byId(decorated, 'rec_legacy_b');
  const dA1 = byId(decorated, recA1.id);
  const dA2 = byId(decorated, recA2.id);
  check('decorate preserves input order and returns copies',
    decorated.length === 3 && decorated[0].id === 'rec_legacy_b' && decorated[1].id === recA1.id && decorated[2].id === recA2.id);
  check('legacy copy gets time 00:00:00 + recommendedAt fallback',
    dLegacy && dLegacy.time === '00:00:00' && dLegacy.recommendedAt === '2026-12-16T16:00:00.000Z' && dLegacy.ordinal === 1, JSON.stringify(dLegacy));
  check('original records are not mutated (no migration in memory either)',
    !('time' in legacyRaw) && !('recommendedAt' in legacyRaw) && !('ordinal' in legacyRaw) &&
    !('ordinal' in recA1) && !('ordinal' in recA2));
  check('same-album ordinal: first=1, second=2 (all records, incl. unpublished)',
    dA1 && dA2 && dA1.ordinal === 1 && dA2.ordinal === 2 && dA1.time === '10:00:00' && dA2.time === '09:30:00',
    JSON.stringify([dA1 && dA1.ordinal, dA2 && dA2.ordinal]));

  const pub1 = publicRecommendations(all, NOW1);
  check('public at NOW1: only records already published (legacy date-only still public)',
    pub1.length === 2 && indexOfId(pub1, recA1.id) >= 0 && indexOfId(pub1, 'rec_legacy_b') >= 0 && indexOfId(pub1, recA2.id) < 0,
    pub1.map((r) => `${r.id}@${r.recommendedAt}`).join(', '));
  check('public at NOW1 is sorted by recommendedAt desc and carries ordinal',
    pub1.length === 2 && pub1[0].id === recA1.id && pub1[0].ordinal === 1 && pub1[1].id === 'rec_legacy_b' && pub1[1].ordinal === 1 && !('published' in pub1[0]),
    pub1.map((r) => `${r.id}:${r.ordinal}`).join(', '));

  const pub2 = publicRecommendations(all, NOW2);
  check('public at NOW2: future record now published, newest first with ordinal 2 ahead',
    pub2.length === 3 && pub2[0].id === recA2.id && pub2[0].ordinal === 2 &&
    pub2[1].id === recA1.id && pub2[1].ordinal === 1 && pub2[2].id === 'rec_legacy_b' && pub2[2].ordinal === 1,
    pub2.map((r) => `${r.id}:${r.ordinal}`).join(', '));

  const pubLegacyString = publicRecommendations(all, '2026-12-17');
  check('public with YYYY-MM-DD string keeps legacy date-only comparison',
    pubLegacyString.length === 2 && indexOfId(pubLegacyString, recA2.id) < 0 &&
    pubLegacyString[0].id === recA1.id && pubLegacyString[1].id === 'rec_legacy_b',
    pubLegacyString.map((r) => r.id).join(', '));

  check('isPublished: second-precision gate (false before, true at/after)',
    isPublished(recA2, NOW1) === false && isPublished(recA2, NOW2) === true &&
    isPublished(recA2, '2026-12-17') === false && isPublished(recA2, '2026-12-18') === true);
  const exactAt = { date: '2026-12-17', time: '12:00:00' }; // == NOW1
  check('isPublished: exact recommendedAt boundary is inclusive',
    isPublished(exactAt, NOW1) === true &&
    isPublished(exactAt, new Date(NOW1.getTime() - 1)) === false);
  check('isPublished: legacy date-only day boundary (16:00Z)',
    isPublished(legacyRaw, new Date('2026-12-16T15:59:59.999Z')) === false &&
    isPublished(legacyRaw, new Date('2026-12-16T16:00:00.000Z')) === true);
  check('isPublished: invalid / missing records are not public',
    isPublished(null, NOW1) === false && isPublished({}, NOW1) === false && isPublished({ date: 'bad' }, NOW1) === false);

  const sorted = sortRecommendations(all);
  check('sortRecommendations: recommendedAt desc, legacy fallback used',
    sorted.length === 3 && sorted[0].id === recA2.id && sorted[1].id === recA1.id && sorted[2].id === 'rec_legacy_b',
    sorted.map((r) => r.id).join(', '));

  // tie-breaking: same recommendedAt, createdAt then id decide ordinal (ascending)
  const tieAt = '2025-05-01T02:00:00.000Z';
  const tieAlbum = albumPayload('900');
  const tieBase = { album: tieAlbum, reason: 'x', date: '2025-05-01', time: '10:00:00', recommendedAt: tieAt };
  const t1 = { ...tieBase, id: 'rec_t1', createdAt: '2025-04-01T00:00:00.000Z' };
  const t2 = { ...tieBase, id: 'rec_t2', createdAt: '2025-04-02T00:00:00.000Z' };
  const t3 = { ...tieBase, id: 'rec_t3', createdAt: '2025-04-02T00:00:00.000Z' };
  const tieDecorated = decorateRecommendations([t3, t1, t2]);
  check('ordinal tie-break: recommendedAt asc, then createdAt asc, then id asc',
    byId(tieDecorated, 'rec_t1').ordinal === 1 && byId(tieDecorated, 'rec_t2').ordinal === 2 && byId(tieDecorated, 'rec_t3').ordinal === 3,
    tieDecorated.map((r) => `${r.id}:${r.ordinal}`).join(', '));
  const tieSorted = sortRecommendations([t1, t3, t2]);
  check('sort tie-break: createdAt desc, then id desc',
    tieSorted[0].id === 'rec_t3' && tieSorted[1].id === 'rec_t2' && tieSorted[2].id === 'rec_t1',
    tieSorted.map((r) => r.id).join(', '));
}

// ============================================================================
// 3. persistent store with a temp ECHOS_RECS_FILE
// ============================================================================
async function storeSection(tmpDir) {
  section('temp ECHOS_RECS_FILE store');
  const storeFile = path.join(tmpDir, 'store-recs.json');
  const env = { ECHOS_RECS_FILE: storeFile };

  check('missing file reads as an empty list', (await readRecommendations(env)).length === 0);

  // Raw legacy record written straight to disk: no time, no recommendedAt, no ordinal.
  const legacyRaw = {
    id: 'rec_legacy_file', album: albumPayload('200'), reason: '旧数据', date: '2026-12-17',
    createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z',
  };
  const rawText = JSON.stringify([legacyRaw], null, 2);
  await fsp.writeFile(storeFile, rawText, 'utf8');

  const all = await readRecommendations(env);
  const pub = publicRecommendations(all, new Date('2026-12-17T04:00:00.000Z'));
  check('legacy date-only record is public and decorated without rewriting storage',
    all.length === 1 && pub.length === 1 && pub[0].id === 'rec_legacy_file' &&
    pub[0].time === '00:00:00' && pub[0].recommendedAt === '2026-12-16T16:00:00.000Z' && pub[0].ordinal === 1,
    JSON.stringify(pub[0]));
  const afterRead = await fsp.readFile(storeFile, 'utf8');
  check('reading/decorating never rewrites the stored legacy data', afterRead === rawText);

  // Round-trip new records through the same temp file.
  const recA1 = normalizeRecommendationInput(
    { album: albumPayload('100'), reason: '第一次', date: '2026-12-17', time: '10:00:00' }, null);
  const recA2 = normalizeRecommendationInput(
    { album: albumPayload('100'), reason: '第二次', date: '2026-12-18', time: '09:30:00' }, null);
  await writeRecommendations(env, [legacyRaw, recA1, recA2]);
  const loaded = await readRecommendations(env);
  const pubNow1 = publicRecommendations(loaded, new Date('2026-12-17T04:00:00.000Z'));
  const pubNow2 = publicRecommendations(loaded, new Date('2026-12-18T02:00:00.000Z'));
  check('round-trip persists time/recommendedAt and ordinal across reads',
    loaded.length === 3 && pubNow1.length === 2 && pubNow2.length === 3 &&
    pubNow2[0].id === recA2.id && pubNow2[0].ordinal === 2 &&
    pubNow2[1].id === recA1.id && pubNow2[1].ordinal === 1,
    JSON.stringify({ pubNow1: pubNow1.map((r) => `${r.id}:${r.ordinal}`), pubNow2: pubNow2.map((r) => `${r.id}:${r.ordinal}`) }));
}

// ============================================================================
// 4. serverless handler end-to-end (temp ECHOS_RECS_FILE + forged admin session)
// ============================================================================
async function serverlessSection(tmpDir) {
  section('serverless handler end-to-end');
  const recsFile = path.join(tmpDir, 'handler-recs.json');
  const handlerEnv = {
    ECHOS_RECS_FILE: recsFile,
    ECHOS_SESSION_SECRET: SECRET,
  };

  async function call(method, pathname, { body, token } = {}) {
    const headers = { Accept: 'application/json' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (token) headers.Authorization = `Bearer ${token}`;
    const request = new Request(`http://localhost${pathname}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const response = await handleRequest(request, handlerEnv);
    const text = await response.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { /* non-JSON */ }
    return { status: response.status, json, text };
  }

  const health = await call('GET', '/health');
  check('serverless /health reports version 3 and file store',
    health.status === 200 && health.json && health.json.version === 3 && health.json.recommendations === 'file',
    health.text);

  const adminToken = await forgeSession(SECRET, 1339611742);
  const otherToken = await forgeSession(SECRET, 42);
  const bodyFor = (albumId, when, label) => ({
    album: albumPayload(albumId),
    reason: `推荐 ${label}`,
    date: bjDateOf(when),
    time: bjTimeOf(when),
    note: '',
    catalogCode: '',
  });

  // create: A past, A future, B past
  const pA = await call('POST', '/recommendations', { token: adminToken, body: bodyFor('100', T_PAST_A, 'A1') });
  const pA1 = pA.json && pA.json.recommendation;
  check('POST create (A, past): 201 with time/recommendedAt/ordinal 1/published true',
    pA.status === 201 && validDecorated(pA1) && pA1.time === bjTimeOf(T_PAST_A) &&
    pA1.recommendedAt === expectedAt(bjDateOf(T_PAST_A), bjTimeOf(T_PAST_A)) &&
    pA1.ordinal === 1 && pA1.published === true && typeof pA.json.today === 'string',
    pA.text);

  const pA2res = await call('POST', '/recommendations', { token: adminToken, body: bodyFor('100', T_FUTURE, 'A2') });
  const pA2 = pA2res.json && pA2res.json.recommendation;
  check('POST create (A, future): ordinal 2, published false, recommendedAt in the future',
    pA2res.status === 201 && validDecorated(pA2) && pA2.ordinal === 2 && pA2.published === false &&
    Date.parse(pA2.recommendedAt) > Date.now(),
    pA2res.text);

  const pB = await call('POST', '/recommendations', { token: adminToken, body: bodyFor('200', T_PAST_B, 'B1') });
  const pB1 = pB.json && pB.json.recommendation;
  check('POST create (B, past): ordinal restarts at 1 per album',
    pB.status === 201 && validDecorated(pB1) && pB1.ordinal === 1 && pB1.published === true, pB.text);

  // public GET: only published, decorated, today preserved
  const pub = await call('GET', '/recommendations');
  const pubList = (pub.json && pub.json.recommendations) || [];
  check('serverless public GET keeps today and returns only published records',
    pub.status === 200 && pub.json && pub.json.ok === true && typeof pub.json.today === 'string' &&
    pubList.length === 2 && byId(pubList, pA1.id) && byId(pubList, pB1.id) && !byId(pubList, pA2.id),
    pub.text);
  check('serverless public GET records carry time/recommendedAt/ordinal, newest first',
    pubList.every(validDecorated) && pubList[0].id === pA1.id && pubList[0].ordinal === 1 &&
    pubList[1].id === pB1.id && pubList[1].ordinal === 1,
    pubList.map((r) => `${r.id}:${r.ordinal}@${r.recommendedAt}`).join(', '));

  // admin GET: all records + published computed from now
  const admin = await call('GET', '/recommendations/admin', { token: adminToken });
  const adminList = (admin.json && admin.json.recommendations) || [];
  const a1 = byId(adminList, pA1.id);
  const a2 = byId(adminList, pA2.id);
  const b1 = byId(adminList, pB1.id);
  check('serverless admin GET lists all with ordinal + published (now-based)',
    admin.status === 200 && adminList.length === 3 && typeof admin.json.today === 'string' &&
    a1 && a1.ordinal === 1 && a1.published === true &&
    a2 && a2.ordinal === 2 && a2.published === false &&
    b1 && b1.ordinal === 1 && b1.published === true,
    admin.text);
  check('serverless admin GET order uses recommendedAt desc',
    adminList[0].id === pA2.id, adminList.map((r) => r.id).join(', '));

  // admin gate unchanged
  const forbidden = await call('GET', '/recommendations/admin', { token: otherToken });
  check('serverless admin filter still rejects non-admin userId (403)',
    forbidden.status === 403 && forbidden.json && forbidden.json.error === 'forbidden', forbidden.text);

  // invalid time rejected with Chinese error, store untouched
  const bad = await call('POST', '/recommendations', {
    token: adminToken,
    body: { album: albumPayload('100'), reason: '坏时间', date: bjDateOf(T_PAST_A), time: '25:00:00' },
  });
  const afterBad = await call('GET', '/recommendations/admin', { token: adminToken });
  check('serverless POST rejects 25:00:00 with a Chinese message and does not write',
    bad.status === 400 && bad.json && /时间/.test(String(bad.json.message || '')) &&
    afterBad.status === 200 && afterBad.json.recommendations.length === 3,
    bad.text);

  // PUT: move the future A record to an earlier past time -> becomes ordinal 1, published
  const putBody = {
    album: albumPayload('100'), reason: '改时间后的推荐',
    date: bjDateOf(T_PAST_EARLIER), time: bjTimeOf(T_PAST_EARLIER), note: '', catalogCode: '',
  };
  const put = await call('PUT', `/recommendations/${encodeURIComponent(pA2.id)}`, { token: adminToken, body: putBody });
  const moved = put.json && put.json.recommendation;
  check('PUT response carries decorated fields (ordinal recomputed to 1, published true)',
    put.status === 200 && validDecorated(moved) && moved.id === pA2.id &&
    moved.ordinal === 1 && moved.published === true &&
    moved.recommendedAt === expectedAt(bjDateOf(T_PAST_EARLIER), bjTimeOf(T_PAST_EARLIER)),
    put.text);

  const pubAfterPut = await call('GET', '/recommendations');
  const afterList = (pubAfterPut.json && pubAfterPut.json.recommendations) || [];
  check('PUT time change reorders public list and shifts ordinals',
    pubAfterPut.status === 200 && afterList.length === 3 &&
    indexOfId(afterList, pA1.id) === 0 && indexOfId(afterList, pB1.id) === 1 && indexOfId(afterList, pA2.id) === 2 &&
    byId(afterList, pA1.id).ordinal === 2 && byId(afterList, pB1.id).ordinal === 1 && byId(afterList, pA2.id).ordinal === 1,
    afterList.map((r) => `${r.id}:${r.ordinal}@${r.recommendedAt}`).join(', '));

  // legacy date-only record appended to the file stays readable + public + un-rewritten
  const stored = await readRecommendations(handlerEnv);
  const legacyRaw = {
    id: 'rec_legacy_handler', album: albumPayload('300'), reason: '旧数据', date: bjDateOf(T_YESTERDAY),
    createdAt: '2025-01-01T00:00:00.000Z', updatedAt: '2025-01-01T00:00:00.000Z',
  };
  await writeRecommendations(handlerEnv, [...stored, legacyRaw]);
  const fileBeforeGet = await fsp.readFile(recsFile, 'utf8');
  const pubLegacy = await call('GET', '/recommendations');
  const legacyOut = byId((pubLegacy.json && pubLegacy.json.recommendations) || [], 'rec_legacy_handler');
  const fileAfterGet = await fsp.readFile(recsFile, 'utf8');
  check('legacy date-only record still public through serverless GET with fallback time/recommendedAt/ordinal',
    pubLegacy.status === 200 && legacyOut && legacyOut.time === '00:00:00' &&
    legacyOut.recommendedAt === expectedAt(legacyOut.date, '00:00:00') && legacyOut.ordinal === 1,
    pubLegacy.text);
  check('serverless GET never rewrites the stored data file', fileBeforeGet === fileAfterGet);
}

// ============================================================================
// 5. local server.mjs end-to-end (short-lived child on a free port)
// ============================================================================
async function localServerSection(tmpDir) {
  section('local server.mjs end-to-end (short-lived child)');
  const recsFile = path.join(tmpDir, 'local-recs.json');
  const sessionFile = path.join(tmpDir, 'local-session.json');
  const cacheDir = path.join(tmpDir, 'local-cache');
  await fsp.mkdir(path.dirname(sessionFile), { recursive: true });
  await fsp.writeFile(sessionFile, JSON.stringify({
    version: 1,
    savedAt: Date.now(),
    verifiedAt: Date.now(),
    profile: { userId: 1339611742, nickname: 'Test Admin', vipType: 0 },
    cookies: { MUSIC_U: 'TEST_SESSION_COOKIE' },
  }), 'utf8');

  const port = await getFreePort();
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [SERVER_PATH], {
    env: {
      ...process.env,
      PORT: String(port),
      ECHOS_RECS_FILE: recsFile,
      ECHOS_NETEASE_SESSION_FILE: sessionFile,
      ECHOS_CACHE_DIR: cacheDir,
    },
    // 'ignore' keeps the child independent of sandbox-piped stdio; health polling detects readiness.
    stdio: 'ignore',
    windowsHide: true,
  });

  let childError = null;
  child.once('error', (err) => { childError = err; });

  try {
    let ready = false;
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      if (child.exitCode !== null || childError) break;
      try {
        const res = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(1000) });
        const json = await res.json().catch(() => null);
        if (res.status === 200 && json && json.ok) { ready = true; break; }
      } catch { /* not up yet */ }
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    check('local server child starts and /api/health responds', ready, childError && childError.message);
    if (!ready) return;

    async function call(method, pathname, { body, token } = {}) {
      const headers = { Accept: 'application/json' };
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      if (token) headers.Authorization = `Bearer ${token}`;
      const response = await fetch(`${base}${pathname}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(10000),
      });
      const text = await response.text();
      let json = null;
      try { json = text ? JSON.parse(text) : null; } catch { /* non-JSON */ }
      return { status: response.status, json, text };
    }
    const bodyFor = (albumId, when, label) => ({
      album: albumPayload(albumId), reason: `推荐 ${label}`,
      date: bjDateOf(when), time: bjTimeOf(when), note: '', catalogCode: '',
    });

    const pA = await call('POST', '/api/recommendations', { body: bodyFor('500', T_PAST_A, 'LA1') });
    const pA1 = pA.json && pA.json.recommendation;
    check('local POST (A, past): 201 with time/recommendedAt/ordinal 1/published true',
      pA.status === 201 && validDecorated(pA1) && pA1.time === bjTimeOf(T_PAST_A) &&
      pA1.recommendedAt === expectedAt(bjDateOf(T_PAST_A), bjTimeOf(T_PAST_A)) &&
      pA1.ordinal === 1 && pA1.published === true, pA.text);

    const pA2res = await call('POST', '/api/recommendations', { body: bodyFor('500', T_FUTURE, 'LA2') });
    const pA2 = pA2res.json && pA2res.json.recommendation;
    check('local POST (A, future): ordinal 2, published false',
      pA2res.status === 201 && validDecorated(pA2) && pA2.ordinal === 2 && pA2.published === false, pA2res.text);

    const pB = await call('POST', '/api/recommendations', { body: bodyFor('600', T_PAST_B, 'LB1') });
    const pB1 = pB.json && pB.json.recommendation;
    check('local POST (B, past): ordinal resets to 1',
      pB.status === 201 && validDecorated(pB1) && pB1.ordinal === 1 && pB1.published === true, pB.text);

    const pub = await call('GET', '/api/recommendations');
    const pubList = (pub.json && pub.json.recommendations) || [];
    check('local public GET keeps today, hides future, carries decorated fields',
      pub.status === 200 && pub.json && pub.json.ok === true && typeof pub.json.today === 'string' &&
      pubList.length === 2 && byId(pubList, pA1.id) && byId(pubList, pB1.id) && !byId(pubList, pA2.id) &&
      pubList.every(validDecorated),
      pub.text);

    const admin = await call('GET', '/api/recommendations/admin');
    const adminList = (admin.json && admin.json.recommendations) || [];
    const a1 = byId(adminList, pA1.id);
    const a2 = byId(adminList, pA2.id);
    const b1 = byId(adminList, pB1.id);
    check('local admin GET lists all with ordinal + published (now-based)',
      admin.status === 200 && adminList.length === 3 && typeof admin.json.today === 'string' &&
      a1 && a1.ordinal === 1 && a1.published === true &&
      a2 && a2.ordinal === 2 && a2.published === false &&
      b1 && b1.ordinal === 1 && b1.published === true,
      admin.text);

    const bad = await call('POST', '/api/recommendations', {
      body: { album: albumPayload('500'), reason: '坏时间', date: bjDateOf(T_PAST_A), time: '25:00:00' },
    });
    const afterBad = await call('GET', '/api/recommendations/admin');
    check('local POST rejects 25:00:00 with a Chinese message and does not write',
      bad.status === 400 && bad.json && /时间/.test(String(bad.json.message || '')) &&
      afterBad.status === 200 && afterBad.json.recommendations.length === 3,
      bad.text);

    const put = await call('PUT', `/api/recommendations/${encodeURIComponent(pA2.id)}`, {
      body: {
        album: albumPayload('500'), reason: '改时间后的推荐',
        date: bjDateOf(T_PAST_EARLIER), time: bjTimeOf(T_PAST_EARLIER), note: '', catalogCode: '',
      },
    });
    const moved = put.json && put.json.recommendation;
    check('local PUT response carries decorated fields (ordinal 1, published true)',
      put.status === 200 && validDecorated(moved) && moved.id === pA2.id &&
      moved.ordinal === 1 && moved.published === true &&
      moved.recommendedAt === expectedAt(bjDateOf(T_PAST_EARLIER), bjTimeOf(T_PAST_EARLIER)),
      put.text);

    const pubAfterPut = await call('GET', '/api/recommendations');
    const afterList = (pubAfterPut.json && pubAfterPut.json.recommendations) || [];
    check('local PUT time change reorders public list and shifts ordinals',
      pubAfterPut.status === 200 && afterList.length === 3 &&
      indexOfId(afterList, pA1.id) === 0 && indexOfId(afterList, pB1.id) === 1 && indexOfId(afterList, pA2.id) === 2 &&
      byId(afterList, pA1.id).ordinal === 2 && byId(afterList, pB1.id).ordinal === 1 && byId(afterList, pA2.id).ordinal === 1,
      afterList.map((r) => `${r.id}:${r.ordinal}@${r.recommendedAt}`).join(', '));
  } finally {
    if (child.exitCode === null) {
      try { child.kill(); } catch { /* ignore */ }
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, 3000);
        child.once('exit', () => { clearTimeout(timer); resolve(); });
      });
      if (child.exitCode === null) {
        try { child.kill('SIGKILL'); } catch { /* ignore */ }
      }
    }
  }
}

// ============================================================================
// 6. source-level wiring checks (both API layers import/return the new fields)
// ============================================================================
async function sourceSection() {
  section('API layer source wiring');
  const localSrc = await fsp.readFile(SERVER_PATH, 'utf8');
  const serverlessSrc = await fsp.readFile(path.join(ROOT, 'serverless', 'netease-api.mjs'), 'utf8');
  const wiring = (src) => ({
    imports: /decorateRecommendations/.test(src),
    admin: /sortRecommendations\(decorateRecommendations\(/.test(src) &&
      /published:\s*isPublished\(rec,\s*now\)/.test(src),
    pub: /publicRecommendations\(all,\s*now\)/.test(src),
    postPut: (src.match(/recommendation:\s*\{\s*\.\.\.recommendation,\s*published:\s*isPublished\(recommendation,\s*now\)\s*\}/g) || []).length >= 2,
    today: /today:\s*todayBeijing\(now\)/.test(src),
  });
  for (const [label, src] of [['server.mjs', localSrc], ['netease-api.mjs', serverlessSrc]]) {
    const w = wiring(src);
    check(`${label} imports decorate + uses decorate/now in GET public/admin and POST/PUT responses`,
      w.imports && w.admin && w.pub && w.postPut && w.today, JSON.stringify(w));
  }
}

// --- forged admin session token (mirrors netease-api.mjs sealToken for 'session') ---
async function forgeSession(secret, userId) {
  const b64url = (bytes) => Buffer.from(bytes).toString('base64')
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const digest = await crypto.webcrypto.subtle.digest(
    'SHA-256', new TextEncoder().encode(`echos-online-auth:v1:session:${secret}`));
  const key = await crypto.webcrypto.subtle.importKey('raw', digest, { name: 'AES-GCM' }, false, ['encrypt']);
  const iv = crypto.webcrypto.getRandomValues(new Uint8Array(12));
  const payload = {
    v: 1, typ: 's', exp: Date.now() + 60 * 60 * 1000,
    profile: { userId, nickname: `User ${userId}` },
  };
  const cipher = new Uint8Array(await crypto.webcrypto.subtle.encrypt(
    { name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify(payload))));
  const out = new Uint8Array(iv.length + cipher.length);
  out.set(iv, 0);
  out.set(cipher, iv.length);
  return b64url(out);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  run()
    .catch((err) => {
      console.error(`\nSuite crashed: ${err && err.stack ? err.stack : err}`);
      process.exitCode = 1;
    })
    .finally(summaryAndExit);
}
