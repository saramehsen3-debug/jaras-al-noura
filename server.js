// جرس آل نورة — خادم Game Show Buzzer
// بدون أي مكتبات خارجية: Node.js فقط (الإصدار 18 أو أحدث).
// المزامنة اللحظية عبر Server-Sent Events، والضغطات عبر POST.
// الخادم وحده يحدد أول ضغطة حسب ترتيب وصولها إليه.

'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = Number(process.env.PORT) || 3000;
let ADMIN_KEY = (process.env.ADMIN_KEY || '').trim();
if (!ADMIN_KEY) {
  ADMIN_KEY = crypto.randomBytes(4).toString('hex');
  console.log('⚠️  لم يُحدَّد ADMIN_KEY، تم توليد مفتاح مؤقت: ' + ADMIN_KEY);
}

// نافذة قصيرة بعد أول ضغطة لتسجيل الضغطات التي كانت في الطريق (للترتيب فقط)
const LATE_WINDOW_MS = Number(process.env.LATE_WINDOW_MS) || 1500;

const TEAMS = [
  { id: 'sally',    name: 'سالي',      color: '#E53935', ink: '#ffffff' },
  { id: 'nawal',    name: 'نوال',      color: '#F57C00', ink: '#ffffff' },
  { id: 'jawaher',  name: 'جواهر',     color: '#FBC02D', ink: '#2b1d00' },
  { id: 'salwa',    name: 'سلوى',      color: '#2E9E4F', ink: '#ffffff' },
  { id: 'mona',     name: 'منى',       color: '#00A3B4', ink: '#ffffff' },
  { id: 'albandari',name: 'البندري',   color: '#1E63D6', ink: '#ffffff' },
  { id: 'mama',     name: 'ماما نوره', color: '#8E2DB0', ink: '#ffffff' },
];
const TEAM_IDS = new Set(TEAMS.map(t => t.id));

// ---------- حالة اللعبة (في الذاكرة) ----------
const game = {
  status: 'locked',     // locked | open | buzzed
  round: 0,             // يزيد مع كل فتح للأزرار
  question: 1,          // رقم السؤال (يزيد مع إعادة الضبط)
  openedAtMs: 0,        // Date.now() لحظة الفتح
  openedAtHr: 0n,       // process.hrtime لحظة الفتح (للدقة)
  winnerAtHr: 0n,
  buzzes: [],           // [{team, player, ms, behindMs, late}]
  excluded: new Set(),
};

// ---------- العملاء المتصلون ----------
// clientId -> { res, role, team, player, lastSeen }
const streams = new Map();
let streamSeq = 0;

function nowHr() { return process.hrtime.bigint(); }
function hrToMs(d) { return Number(d / 1000n) / 1000; } // ميلي ثانية بدقة 0.001

function presence() {
  const counts = {};
  const players = {};
  for (const t of TEAMS) { counts[t.id] = 0; players[t.id] = []; }
  const seen = new Set();
  let admins = 0;
  for (const s of streams.values()) {
    if (s.role === 'admin') { admins++; continue; }
    if (!s.team || !TEAM_IDS.has(s.team)) continue;
    const key = s.team + '|' + s.clientId;
    if (seen.has(key)) continue;
    seen.add(key);
    counts[s.team]++;
    if (s.player) players[s.team].push(s.player);
  }
  return { counts, players, admins, total: seen.size };
}

function publicState() {
  return {
    status: game.status,
    round: game.round,
    question: game.question,
    excluded: [...game.excluded],
    buzzes: game.buzzes,
    winner: game.buzzes.length ? game.buzzes[0] : null,
    serverNow: Date.now(),
    openElapsedMs: game.status === 'open' ? Date.now() - game.openedAtMs : 0,
    presence: presence(),
  };
}

function send(s, event, data) {
  try {
    s.res.write('event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n');
  } catch (_) { /* سيتم التنظيف عند الإغلاق */ }
}

let broadcastPending = false;
function broadcast() {
  const st = publicState();
  for (const s of streams.values()) send(s, 'state', st);
}
// تجميع تحديثات الحضور لتخفيف الضغط (الحالة المهمة تُبث فوراً عبر broadcast)
function broadcastSoon() {
  if (broadcastPending) return;
  broadcastPending = true;
  setTimeout(() => { broadcastPending = false; broadcast(); }, 150);
}

// نبضة كل 15 ثانية تبقي الاتصال حياً عبر الشبكات والوكلاء
setInterval(() => {
  for (const s of streams.values()) {
    try { s.res.write('event: ping\ndata: ' + Date.now() + '\n\n'); } catch (_) {}
  }
}, 15000);

// ---------- منطق اللعبة ----------
function openButtons() {
  game.status = 'open';
  game.round++;
  game.buzzes = [];
  game.openedAtMs = Date.now();
  game.openedAtHr = nowHr();
  game.winnerAtHr = 0n;
}

function resetForNext() {
  game.status = 'locked';
  game.round++;
  game.buzzes = [];
  game.excluded.clear();
  game.question++;
}

function lockButtons() {
  if (game.status === 'open') game.status = 'locked';
  game.round++;
}

function handleBuzz({ team, player, round }) {
  if (!TEAM_IDS.has(team)) return { ok: false, reason: 'bad_team' };
  if (game.excluded.has(team)) return { ok: false, reason: 'excluded' };
  if (round !== game.round) return { ok: false, reason: 'stale_round' };
  const t = nowHr();
  if (game.buzzes.some(b => b.team === team)) return { ok: false, reason: 'already' };

  if (game.status === 'open') {
    game.status = 'buzzed';
    game.winnerAtHr = t;
    const b = { team, player: player || '', ms: hrToMs(t - game.openedAtHr), behindMs: 0, late: false };
    game.buzzes.push(b);
    broadcast(); // فوراً لكل الأجهزة
    return { ok: true, first: true, position: 1 };
  }
  if (game.status === 'buzzed' && hrToMs(t - game.winnerAtHr) <= LATE_WINDOW_MS) {
    const b = {
      team, player: player || '',
      ms: hrToMs(t - game.openedAtHr),
      behindMs: hrToMs(t - game.winnerAtHr),
      late: true,
    };
    game.buzzes.push(b);
    broadcastSoon();
    return { ok: true, first: false, position: game.buzzes.length };
  }
  return { ok: false, reason: game.status === 'buzzed' ? 'too_late' : 'not_open' };
}

// ---------- أدوات HTTP ----------
const PUBLIC_DIR = path.join(__dirname, 'public');
const pages = {
  '/': 'player.html',
  '/admin': 'admin.html',
};
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json' };

function readBody(req, limit = 4096) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', c => { data += c; if (data.length > limit) { reject(new Error('too big')); req.destroy(); } });
    req.on('end', () => { try { resolve(data ? JSON.parse(data) : {}); } catch (e) { reject(e); } });
    req.on('error', reject);
  });
}

function json(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}

function isAdmin(req, url) {
  const k = req.headers['x-admin-key'] || url.searchParams.get('key') || '';
  const a = Buffer.from(String(k)); const b = Buffer.from(ADMIN_KEY);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function cleanName(s) {
  return String(s || '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 24);
}
function cleanId(s) {
  return String(s || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
}

// ---------- الخادم ----------
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;

  try {
    // البث اللحظي
    if (p === '/events' && req.method === 'GET') {
      const role = url.searchParams.get('role') === 'admin' ? 'admin' : 'player';
      if (role === 'admin' && !isAdmin(req, url)) return json(res, 403, { error: 'forbidden' });
      const clientId = cleanId(url.searchParams.get('cid')) || ('anon' + (++streamSeq));
      const team = cleanId(url.searchParams.get('team'));
      const player = cleanName(url.searchParams.get('name'));
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        'Connection': 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      res.write('retry: 1500\n\n');
      const key = clientId + '#' + (++streamSeq);
      const s = { res, role, team: TEAM_IDS.has(team) ? team : '', player, clientId };
      streams.set(key, s);
      send(s, 'state', publicState());
      broadcastSoon();
      req.on('close', () => { streams.delete(key); broadcastSoon(); });
      return;
    }

    if (p === '/api/teams' && req.method === 'GET') return json(res, 200, { teams: TEAMS });
    if (p === '/api/state' && req.method === 'GET') return json(res, 200, publicState());
    if (p === '/healthz') return json(res, 200, { ok: true, uptime: process.uptime() });

    if (p === '/api/buzz' && req.method === 'POST') {
      const body = await readBody(req);
      const r = handleBuzz({
        team: cleanId(body.team),
        player: cleanName(body.name),
        round: Number(body.round),
      });
      return json(res, 200, r);
    }

    if (p.startsWith('/api/admin/') && req.method === 'POST') {
      if (!isAdmin(req, url)) return json(res, 403, { error: 'forbidden' });
      const body = await readBody(req);
      const action = p.slice('/api/admin/'.length);
      switch (action) {
        case 'check': return json(res, 200, { ok: true });
        case 'open': openButtons(); break;
        case 'lock': lockButtons(); break;
        case 'reset': resetForNext(); break;
        case 'exclude': {
          const team = cleanId(body.team);
          if (!TEAM_IDS.has(team)) return json(res, 400, { error: 'bad_team' });
          if (body.on === false) game.excluded.delete(team); else game.excluded.add(team);
          break;
        }
        case 'exclude-winner-reopen': {
          // الفريق الأسرع أخطأ: استبعاده ثم فتح الأزرار للبقية مباشرة
          if (game.buzzes[0]) game.excluded.add(game.buzzes[0].team);
          openButtons();
          break;
        }
        case 'clear-exclusions': game.excluded.clear(); break;
        case 'set-question': {
          const q = Math.max(1, Math.min(999, parseInt(body.question, 10) || 1));
          game.question = q; break;
        }
        default: return json(res, 404, { error: 'unknown_action' });
      }
      broadcast();
      return json(res, 200, { ok: true, state: publicState() });
    }

    // الملفات الثابتة
    if (req.method === 'GET') {
      const file = pages[p] || p.replace(/^\/+/, '');
      const full = path.join(PUBLIC_DIR, path.normalize(file).replace(/^(\.\.[\/\\])+/, ''));
      if (!full.startsWith(PUBLIC_DIR)) { res.writeHead(403); return res.end(); }
      fs.readFile(full, (err, buf) => {
        if (err) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('غير موجود'); }
        res.writeHead(200, {
          'Content-Type': MIME[path.extname(full)] || 'application/octet-stream',
          'Cache-Control': path.extname(full) === '.html' ? 'no-cache' : 'public, max-age=3600',
        });
        res.end(buf);
      });
      return;
    }

    res.writeHead(405); res.end();
  } catch (e) {
    json(res, 400, { error: 'bad_request' });
  }
});

server.keepAliveTimeout = 65000;
server.headersTimeout = 66000;
server.requestTimeout = 0; // لا نقطع اتصالات البث الطويلة

server.listen(PORT, () => {
  console.log('🔔 جرس آل نورة يعمل على المنفذ ' + PORT);
  console.log('   رابط المشاركين:  /');
  console.log('   رابط سارة:       /admin?key=(كلمة ADMIN_KEY)');
});

module.exports = { server, TEAMS };
