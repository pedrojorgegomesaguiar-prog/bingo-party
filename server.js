/**
 * BINGO PARTY - servidor autoritativo.
 * Tudo que importa (sorteio, cartelas, marcações, vitória) é decidido AQUI.
 * O navegador só envia intenções ("marcar 12", "BINGO!") e o servidor valida.
 */
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const PORT = process.env.PORT || 3000;
// Variáveis só usadas nos testes automatizados (valores padrão = jogo real)
const MIN_INTERVAL = +process.env.MIN_INTERVAL || 2;
const START_DELAY = +process.env.START_DELAY || 3000;
const BETWEEN_DELAY = +process.env.BETWEEN_DELAY || 9000;
const CLAIM_GAP = process.env.CLAIM_GAP !== undefined ? +process.env.CLAIM_GAP : 1500;

const app = express();
const server = http.createServer(app);
const io = new Server(server);
app.use(express.static(path.join(__dirname, 'public')));
app.get('/health', (_q, r) => r.send('ok'));

/* ---------- Persistência simples em arquivo JSON (estatísticas) ---------- */
const DATA_FILE = process.env.DATA_FILE || path.join(__dirname, 'data', 'stats.json');
let stats = {};
try { stats = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')); } catch { /* primeiro uso */ }
let saveTimer;
function saveStats() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
    fs.writeFile(DATA_FILE, JSON.stringify(stats), () => {});
  }, 400);
}
const statsOf = (token) => stats[token] || (stats[token] = { games: 0, matchWins: 0, bingos: 0, history: [] });

/* ---------- Utilidades ---------- */
const rnd = (n) => crypto.randomInt(n); // aleatoriedade criptográfica
const clamp = (v, a, b, d) => { v = parseFloat(v); return isNaN(v) ? d : Math.min(b, Math.max(a, v)); };
function shuffle(a) { for (let i = a.length - 1; i > 0; i--) { const j = rnd(i + 1); [a[i], a[j]] = [a[j], a[i]]; } return a; }
function newCode() {
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; let c;
  do { c = Array.from({ length: 5 }, () => A[rnd(A.length)]).join(''); } while (rooms.has(c));
  return c;
}

/* ---------- Regras do bingo ---------- */
// Cartela[linha][coluna]; coluna c usa números de c*15+1 a c*15+15; centro = 0 (LIVRE)
function makeCard() {
  const cols = [0, 1, 2, 3, 4].map((c) => shuffle(Array.from({ length: 15 }, (_, i) => c * 15 + i + 1)).slice(0, 5));
  return [0, 1, 2, 3, 4].map((r) => [0, 1, 2, 3, 4].map((c) => (r === 2 && c === 2 ? 0 : cols[c][r])));
}
const onCard = (card, n) => card.some((row) => row.includes(n));
const MODES = { tradicional: ['line', 'col', 'diag'], cheia: ['full'], rapido: ['line', 'col', 'diag', 'corners'] };
const ALL_PATS = ['line', 'col', 'diag', 'corners', 'full'];
// Retorna o nome do padrão completado (ou null). Só considera números realmente marcados no servidor.
function checkWin(card, marks, pats) {
  const R = [0, 1, 2, 3, 4];
  const m = (r, c) => card[r][c] === 0 || marks.has(card[r][c]);
  if (pats.includes('line') && R.some((r) => R.every((c) => m(r, c)))) return 'uma linha';
  if (pats.includes('col') && R.some((c) => R.every((r) => m(r, c)))) return 'uma coluna';
  if (pats.includes('diag') && (R.every((i) => m(i, i)) || R.every((i) => m(i, 4 - i)))) return 'uma diagonal';
  if (pats.includes('corners') && m(0, 0) && m(0, 4) && m(4, 0) && m(4, 4)) return 'os quatro cantos';
  if (pats.includes('full') && R.every((r) => R.every((c) => m(r, c)))) return 'a cartela cheia';
  return null;
}

function cleanCfg(c) {
  const mode = ['tradicional', 'cheia', 'rapido', 'custom'].includes(c.mode) ? c.mode : 'tradicional';
  let pats = mode === 'custom' ? (Array.isArray(c.pats) ? c.pats : []).filter((p) => ALL_PATS.includes(p)) : MODES[mode];
  if (!pats.length) pats = ['line'];
  return {
    name: String(c.name || '').trim().slice(0, 24) || 'Sala do Bingo',
    max: Math.round(clamp(c.max, 2, 30, 8)),
    isPublic: !!c.isPublic,
    mode, pats,
    interval: mode === 'rapido' ? Math.max(MIN_INTERVAL, 2) : clamp(c.interval, MIN_INTERVAL, 20, 6),
    rounds: Math.round(clamp(c.rounds, 1, 10, 1)),
    auto: !!c.auto,
  };
}
const cleanName = (n) => String(n || '').replace(/[<>]/g, '').trim().slice(0, 14) || 'Jogador';
const cleanColor = (c) => (/^#[0-9a-f]{6}$/i.test(c) ? c : '#7c5cff');
const cleanAvatar = (a) => String(a || '🐱').slice(0, 8);

/* ---------- Salas ---------- */
const rooms = new Map();

function view(room, p) {
  return {
    code: room.code, cfg: room.cfg, state: room.state, round: room.round,
    drawn: room.drawn, last: room.drawn[room.drawn.length - 1] || null,
    nextIn: Math.max(0, room.nextAt - Date.now()),
    result: room.result, host: room.players.get(room.host)?.id,
    players: [...room.players.values()].map((q) => ({
      id: q.id, name: q.name, avatar: q.avatar, color: q.color, connected: q.connected, wins: q.wins,
      marked: q.card ? q.marks.size : 0,
    })),
    you: { id: p.id, card: p.card, marks: [...p.marks] }, // cada um só recebe a SUA cartela
  };
}
function push(room) {
  for (const p of room.players.values()) if (p.connected) io.to(p.sid).emit('state', view(room, p));
}
const say = (room, msg) => io.to(room.code).emit('toast', msg);

function startRound(room) {
  room.round++; room.state = 'playing'; room.result = null; room.drawn = [];
  room.pool = shuffle(Array.from({ length: 75 }, (_, i) => i + 1));
  for (const p of room.players.values()) { p.card = makeCard(); p.marks = new Set(); }
  room.nextAt = Date.now() + START_DELAY;
  room.timer = setTimeout(() => draw(room), START_DELAY);
  push(room);
}
function draw(room) {
  if (room.state !== 'playing') return;
  if (!room.pool.length) return endRound(room, null);
  const n = room.pool.pop(); // nunca repete: sai de um baralho embaralhado
  room.drawn.push(n);
  if (room.cfg.auto) for (const p of room.players.values()) if (onCard(p.card, n)) p.marks.add(n);
  room.nextAt = Date.now() + room.cfg.interval * 1000;
  room.timer = setTimeout(() => draw(room), room.cfg.interval * 1000);
  push(room);
}
function endRound(room, winner, kind) {
  clearTimeout(room.timer);
  if (winner) { winner.wins++; statsOf(winner.token).bingos++; saveStats(); }
  room.result = { round: room.round, kind: kind || null, winner: winner ? { id: winner.id, name: winner.name, avatar: winner.avatar, color: winner.color } : null };
  if (room.round >= room.cfg.rounds) {
    room.state = 'ended';
    const list = [...room.players.values()], top = Math.max(0, ...list.map((p) => p.wins));
    for (const p of list) {
      const s = statsOf(p.token), won = top > 0 && p.wins === top;
      s.games++; if (won) s.matchWins++;
      s.history.unshift({ t: Date.now(), room: room.cfg.name, mode: room.cfg.mode, won, wins: p.wins });
      s.history = s.history.slice(0, 20);
    }
    saveStats(); room.nextAt = 0;
  } else {
    room.state = 'between'; room.nextAt = Date.now() + BETWEEN_DELAY;
    room.timer = setTimeout(() => startRound(room), BETWEEN_DELAY);
  }
  push(room);
}

function addPlayer(room, token, prof, socket) {
  const p = { token, id: crypto.randomBytes(4).toString('hex'), name: cleanName(prof?.name), avatar: cleanAvatar(prof?.avatar),
    color: cleanColor(prof?.color), sid: socket.id, connected: true, card: null, marks: new Set(), wins: 0 };
  room.players.set(token, p); socket.join(room.code); socket.data.code = room.code;
  say(room, `${p.avatar} ${p.name} entrou na sala`); push(room);
  return p;
}
function pickHost(room) {
  const cur = room.players.get(room.host);
  if (cur && cur.connected) return;
  const next = [...room.players.values()].find((p) => p.connected);
  if (next) { room.host = next.token; say(room, `${next.name} agora é o anfitrião`); }
}
function removePlayer(room, p, announce = true) {
  room.players.delete(p.token);
  const sock = io.sockets.sockets.get(p.sid);
  if (sock) { sock.leave(room.code); sock.data.code = null; }
  if (!room.players.size) { clearTimeout(room.timer); rooms.delete(room.code); return; }
  if (room.host === p.token) { room.host = [...room.players.values()][0].token; pickHost(room); }
  if (announce) say(room, `${p.name} saiu da sala`);
  push(room);
}

/* ---------- Conexões ---------- */
io.use((socket, next) => {
  const t = socket.handshake.auth?.token;
  if (typeof t !== 'string' || t.length < 16 || t.length > 64) return next(new Error('token inválido'));
  socket.data.token = t; next();
});

io.on('connection', (socket) => {
  const token = socket.data.token;
  const me = () => { const room = rooms.get(socket.data.code); const p = room?.players.get(token); return p ? { room, p } : {}; };
  const leaveCurrent = () => { const { room, p } = me(); if (room) removePlayer(room, p); };

  // Reconexão: o jogador volta com o mesmo token e reassume o lugar (cartela e marcações intactas)
  const rebind = (room, p) => {
    p.sid = socket.id; p.connected = true; clearTimeout(p.gone);
    socket.join(room.code); socket.data.code = room.code;
    say(room, `${p.name} reconectou`); push(room);
  };
  socket.on('resume', (code, cb) => {
    const room = rooms.get(String(code || '').toUpperCase()), p = room?.players.get(token);
    if (!p) return cb?.({ ok: false });
    rebind(room, p); cb?.({ ok: true });
  });

  socket.on('room:create', (d, cb) => {
    d = d || {}; leaveCurrent();
    const room = { code: newCode(), cfg: cleanCfg(d.cfg || {}), state: 'lobby', host: token, players: new Map(), round: 0, drawn: [], pool: [], result: null, nextAt: 0 };
    rooms.set(room.code, room); addPlayer(room, token, d.profile, socket);
    cb?.({ ok: true, code: room.code });
  });

  socket.on('room:join', (d, cb) => {
    d = d || {}; const room = rooms.get(String(d.code || '').trim().toUpperCase());
    if (!room) return cb?.({ error: 'Sala não encontrada. Confira o código.' });
    if (room.players.has(token)) return rebind(room, room.players.get(token)), cb?.({ ok: true, code: room.code });
    if (room.state !== 'lobby') return cb?.({ error: 'A partida já começou. Aguarde a próxima.' });
    if (room.players.size >= room.cfg.max) return cb?.({ error: 'Sala cheia.' });
    leaveCurrent(); addPlayer(room, token, d.profile, socket); cb?.({ ok: true, code: room.code });
  });

  socket.on('room:list', (cb) => cb?.([...rooms.values()].filter((r) => r.cfg.isPublic && r.state === 'lobby' && r.players.size < r.cfg.max)
    .map((r) => ({ code: r.code, name: r.cfg.name, mode: r.cfg.mode, players: r.players.size, max: r.cfg.max, host: r.players.get(r.host)?.name }))));

  socket.on('game:start', () => {
    const { room } = me(); if (!room || room.host !== token || room.state !== 'lobby') return; // só o anfitrião
    room.round = 0; for (const p of room.players.values()) p.wins = 0;
    startRound(room);
  });
  socket.on('game:again', () => {
    const { room } = me(); if (!room || room.host !== token || room.state !== 'ended') return;
    room.state = 'lobby'; room.round = 0; room.drawn = []; room.result = null;
    for (const p of room.players.values()) { p.wins = 0; p.card = null; p.marks = new Set(); }
    push(room);
  });
  socket.on('kick', (id) => {
    const { room } = me(); if (!room || room.host !== token || room.state !== 'lobby') return;
    const t = [...room.players.values()].find((p) => p.id === id && p.token !== token); if (!t) return;
    io.to(t.sid).emit('kicked'); removePlayer(room, t);
  });

  // Marcação manual: o servidor só aceita números que estão na cartela E já foram sorteados
  socket.on('mark', (n) => {
    const { room, p } = me(); n = parseInt(n);
    if (!room || room.state !== 'playing' || !room.drawn.includes(n) || !onCard(p.card, n)) return socket.emit('toast', 'Esse número ainda não foi sorteado!');
    p.marks.add(n); push(room);
  });
  socket.on('bingo', () => {
    const { room, p } = me(); if (!room || room.state !== 'playing') return;
    if (Date.now() - (p.lastClaim || 0) < CLAIM_GAP) return; p.lastClaim = Date.now(); // anti-spam
    const kind = checkWin(p.card, p.marks, room.cfg.pats);
    if (kind) endRound(room, p, kind); else socket.emit('toast', '🙈 Ainda não é BINGO! Confira sua cartela.');
  });

  socket.on('profile:update', (prof) => {
    const { room, p } = me(); if (!p) return;
    p.name = cleanName(prof?.name); p.avatar = cleanAvatar(prof?.avatar); p.color = cleanColor(prof?.color); push(room);
  });
  socket.on('stats:get', (cb) => cb?.(statsOf(token)));
  socket.on('leave', () => leaveCurrent());

  socket.on('disconnect', () => {
    const { room, p } = me(); if (!p || p.sid !== socket.id) return;
    p.connected = false; pickHost(room);
    if (room.state === 'lobby') { // no lobby, dá 20s para voltar antes de remover
      p.gone = setTimeout(() => { if (!p.connected && room.players.get(token) === p) removePlayer(room, p); }, 20000);
    } else say(room, `${p.name} desconectou`);
    push(room);
  });
});

// Limpa salas abandonadas (ninguém conectado há mais de 5 minutos)
setInterval(() => {
  for (const r of rooms.values()) {
    const online = [...r.players.values()].some((p) => p.connected);
    if (online) r.empty = 0; else if ((r.empty = (r.empty || 0) + 1) >= 5) { clearTimeout(r.timer); rooms.delete(r.code); }
  }
}, 60000).unref();

server.listen(PORT, () => console.log(`Bingo Party rodando em http://localhost:${PORT}`));
