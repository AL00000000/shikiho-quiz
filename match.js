"use strict";
/* 招待URLでの対戦。部屋を作った人のブラウザ（H）が審判で、全員の画面（M）は届いた知らせのとおりに描く。
 * 部屋を作った人も1人の参加者として同じ画面を使う。正解は、発表するまで参加者へ送らない。 */
const COLLECT_MS = 300;   // 最初の押下から、ほぼ同時の押下を待つ時間。順番は各自の画面で問題文が出てからの時間で比べる
const THINK_SEC = 10, NEXT_SEC = 7, VOTE_SEC = 20, SILENT_MS = 15000;
const ANSWER_SEC = { choice: 12, input: 40, voice: 25 };
let H = null, M = null;
const myPid = SS.get("skq.pid", null) || Math.random().toString(36).slice(2, 10);
SS.set("skq.pid", myPid);
const cleanName = (s) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, 12) || "名無し";
const inviteUrl = (code) => location.origin + location.pathname + "?r=" + code;

// ==================== 部屋を作った側（審判） ====================
function createRoom(name) {
  if (!window.Peer && !window.mqtt) return alert("通信の部品を読み込めませんでした。ページを読み込み直してください。");
  LS.set("skq.name", name = cleanName(name));
  const abc = "abcdefghjkmnpqrstuvwxyz23456789";
  const code = [...crypto.getRandomValues(new Uint8Array(7))].map((b) => abc[b % abc.length]).join("");
  openRoom({ code, players: [{ pid: myPid, name, score: 0 }], codes: [], i: -1, playing: false });
}
function openRoom(r) { // r は新しい部屋か、読み込み直す前に残しておいた部屋
  const byCode = new Map(Q.map((q) => [q.code, q]));
  H = { code: r.code, conns: new Map(), seen: new Map(), players: r.players.map((p) => ({ ...p, on: p.pid === myPid })), list: r.codes.map((c) => byCode.get(c)).filter(Boolean), i: r.i,
    phase: r.playing ? "wait" : "lobby", mode: r.mode || conf.mode, speed: r.speed ?? conf.speed, ms: 0, t0: 0, out: new Set(), buzzes: [], given: [], log: r.log || [], timer: null };
  M = { host: true, code: r.code, players: [], ready: false };
  history.replaceState(null, "", "?r=" + r.code);
  enterMatch(); saveRoom(); castRoom();
  if (r.mode === "voice") loadOnyomi();
  if (r.playing) { H.i = H.log.length - 1; $("#app").innerHTML = `<p class="muted">部屋を立て直しています…</p>`; H.timer = setTimeout(hostNext, 6000); } // 参加者がつなぎ直すのを待って、その問題からやり直す
  Net.host(r.code, {
    onReady() { M.ready = true; if (H.phase === "lobby") renderLobby(); },
    onData: hostData,
    onDrop(c) { if (c._pid && H.conns.get(c._pid) === c) offline(c._pid); },
    onError(type, ready) { if (!ready) netMsg("通信の準備に失敗しました（" + type + "）。ページを読み込み直してください。"); },
  });
  setInterval(() => {
    cast({ type: "ping" });
    for (const [pid] of H.conns) if (Date.now() - H.seen.get(pid) > SILENT_MS) offline(pid);
  }, 3000);
}
const saveRoom = () => SS.set("skq.room", { code: H.code, players: H.players.map(({ pid, name, score }) => ({ pid, name, score })), codes: H.list.map((q) => q.code), i: H.i, playing: !["lobby", "end"].includes(H.phase), mode: H.mode, speed: H.speed,
  log: H.log });
const post = (c, m) => { try { c.send(m); } catch {} };
function cast(m) { for (const c of H.conns.values()) post(c, m); if (m.type !== "ping") onMsg(m); }
const sendTo = (pid, m) => (pid === myPid ? onMsg(m) : H.conns.has(pid) && post(H.conns.get(pid), m));
const hostPlayer = (pid) => H.players.find((p) => p.pid === pid);
const roomMsg = () => ({ type: "room", players: H.players.map((p) => ({ ...p })), phase: H.phase, about: aboutConf() });
const castRoom = () => cast(roomMsg());
const aboutConf = () => [...(isRank() ? [`年間騰落率ランキング（${conf.big ? "500億円以上" : "全銘柄"}・${pickYears().length}年分・各年上位${conf.top}社）`] : [SCOPES[conf.scope][0], conf.industry || "すべての業種"]), (conf.count ? Math.min(conf.count, pool().length) : pool().length) + "問", MODES[conf.mode]].join("・");

function hostData(c, m) {
  if (!m || typeof m !== "object") return;
  if (m.type === "hello" && m.pid) {
    const pid = String(m.pid).slice(0, 20);
    if (pid === myPid) return;
    c._pid = pid;
    const p = hostPlayer(pid);
    if (p) p.name = cleanName(m.name); else H.players.push({ pid, name: cleanName(m.name), score: 0, on: true });
    return online(c);
  }
  if (!c._pid) return post(c, { type: "who" }); // 部屋を立て直したあとなど、名乗っていない相手
  if (!H.conns.has(c._pid) && hostPlayer(c._pid)) online(c);
  H.seen.set(c._pid, Date.now());
  act(c._pid, m);
}
function online(c) {
  const pid = c._pid, p = hostPlayer(pid);
  H.conns.set(pid, c); H.seen.set(pid, Date.now()); p.on = true;
  castRoom(); saveRoom();
  // 途中から入った人・つなぎ直した人に、今の場面を送る
  if (["read", "collect", "answer", "reveal"].includes(H.phase)) post(c, { ...questionMsg(), ms: hostMs(), out: [...H.out] });
  if (H.phase === "answer") post(c, { type: "lock", pid: H.who, ms: H.ms });
  if (["reveal", "end"].includes(H.phase)) post(c, H.last);
  if (H.vote) post(c, voteMsg());
}
function offline(pid) {
  H.conns.delete(pid);
  const p = hostPlayer(pid);
  if (!p) return;
  p.on = false;
  if (H.phase === "lobby") H.players = H.players.filter((x) => x !== p);
  castRoom();
  if (H.phase === "answer" && H.who === pid) answered(false, "");
  else if (H.phase === "read" && allOut()) reveal(null);
  else if (H.vote) countVotes();
}
const allOut = () => H.players.filter((p) => p.on).every((p) => H.out.has(p.pid));
const hostMs = () => (H.phase === "read" || H.phase === "collect" ? H.ms + performance.now() - H.t0 : H.ms);
const questionMsg = () => ({ type: "q", i: H.i, total: H.list.length, text: H.list[H.i].q, head: H.list[H.i].rk?.head || "", speed: H.speed, mode: H.mode, ms: 0, out: [] });

function startMatch() {
  const list = drawList();
  if (!list.length) return;
  H.players = H.players.filter((p) => p.on); H.players.forEach((p) => { p.score = 0; });
  if (conf.mode === "voice") loadOnyomi();
  Object.assign(H, { list, i: -1, log: [], mode: conf.mode, speed: conf.speed });
  hostNext();
}
function hostNext() {
  clearTimeout(H.timer); H.vote = null;
  if (++H.i >= H.list.length) {
    H.phase = "end"; castRoom();
    H.last = { type: "end", log: H.log }; cast(H.last); saveRoom();
    return;
  }
  Object.assign(H, { phase: "read", ms: 0, out: new Set(), buzzes: [], given: [], misses: [], who: null });
  castRoom(); cast(questionMsg());
  readOn(); saveRoom();
}
function readOn() {
  H.phase = "read"; H.t0 = performance.now();
  const limit = [...H.list[H.i].q].length * H.speed + THINK_SEC * 1000;
  clearTimeout(H.timer); H.timer = setTimeout(() => reveal(null), Math.max(0, limit - H.ms) + 700);
}
function act(pid, m) {
  const reading = H.phase === "read" || H.phase === "collect";
  if (m.i !== H.i) return;
  if (H.phase === "reveal") return m.type === "claim" ? claim(pid) : m.type === "vote" && vote(pid, m.yes === true);
  if (m.type === "buzz" && reading && !H.out.has(pid) && !H.buzzes.some((b) => b.pid === pid)) {
    H.buzzes.push({ pid, ms: Math.max(H.ms, Number(m.ms) || 0) });
    if (H.phase === "read") { H.phase = "collect"; clearTimeout(H.timer); H.timer = setTimeout(decide, COLLECT_MS); }
  } else if (m.type === "pass" && reading) {
    H.out.add(pid); cast({ type: "pass", pid });
    if (H.phase === "read" && allOut()) reveal(null);
  } else if (m.type === "ans" && H.phase === "answer" && pid === H.who) {
    const q = H.list[H.i];
    if (H.mode === "choice") { const x = H.choices[m.v]; if (x) answered(x.code === q.code, x.name); }
    else {
      const t = String(m.v ?? "").slice(0, 60), alts = Array.isArray(m.alts) ? m.alts.slice(0, 5).map((x) => String(x).slice(0, 60)) : [];
      answered(H.mode === "voice" ? judgeVoice(q, [t, ...alts]) : judge(q, t), t);
    }
  }
}
function decide() {
  const b = H.buzzes.filter((x) => hostPlayer(x.pid)?.on && !H.out.has(x.pid)).sort((x, y) => x.ms - y.ms)[0];
  H.buzzes = [];
  if (!b) { H.ms = hostMs(); return allOut() ? reveal(null) : readOn(); }
  H.ms = b.ms; H.phase = "answer"; H.who = b.pid;
  cast({ type: "lock", pid: b.pid, ms: b.ms });
  H.choices = H.mode === "choice" ? makeChoices(H.list[H.i], H.given) : null;
  sendTo(b.pid, { type: "ask", choices: H.choices && H.choices.map((c) => c.name) });
  H.timer = setTimeout(() => answered(false, ""), ANSWER_SEC[H.mode] * 1000 + 1200);
}
function answered(ok, given) {
  clearTimeout(H.timer);
  const pid = H.who;
  if (ok) { hostPlayer(pid).score++; return reveal(pid); }
  H.out.add(pid); H.given.push(given);
  if (given) H.misses.push({ pid, given });
  if (allOut()) return reveal(null);
  cast({ type: "wrong", pid, given, ms: H.ms });
  readOn();
}
function reveal(win) {
  clearTimeout(H.timer);
  H.phase = "reveal";
  const { name, code, market, industry, text, q, rk } = H.list[H.i];
  H.log.push({ name: (rk ? `${rk.y}年 ${rk.rank}位 ${pct(rk.ret)}　` : "") + name, code, text, win: win && hostPlayer(win).name });
  castRoom();
  H.last = { type: "reveal", win, misses: H.misses, claims: H.mode === "choice" ? [] : H.misses.map((x) => x.pid), item: { name, code, market, industry, text, q, rank: rk ? rk.head + "・" + rk.note : "", why: rk && conf.why ? rk.why : "" }, last: H.i + 1 >= H.list.length };
  cast(H.last); saveRoom();
  H.timer = setTimeout(hostNext, NEXT_SEC * 1000);
}
// 「合っていたので正解にする」：不正解になった人が聞き、ほかの参加者全員が認めたら正解にする。1問1点なので、あとから正解した人の点は移る
const voteMsg = () => ({ type: "vote", pid: H.vote.pid, given: H.vote.given, voters: H.vote.voters, yes: [...H.vote.yes], from: H.last.win });
function claim(pid) {
  if (H.vote || !H.last.claims.includes(pid)) return;
  const voters = H.players.filter((p) => p.on && p.pid !== pid).map((p) => p.pid);
  if (!voters.length) return;
  clearTimeout(H.timer);
  H.vote = { pid, given: H.misses.find((x) => x.pid === pid).given, voters, yes: new Set() };
  cast(voteMsg());
  H.timer = setTimeout(() => endVote(false, "時間内に全員の返事がそろわなかった"), VOTE_SEC * 1000 + 700);
}
function vote(pid, yes) {
  if (!H.vote || !H.vote.voters.includes(pid)) return;
  if (!yes) return endVote(false, "認めない人がいた");
  H.vote.yes.add(pid); countVotes();
}
function countVotes() { // 途中で切断した人は数えない。聞いた本人や、返事をする人がいなくなったら取りやめ
  const v = H.vote, on = v.voters.filter((p) => hostPlayer(p)?.on);
  if (!hostPlayer(v.pid)?.on || !on.length) return endVote(false, "切断したため取りやめ");
  if (on.every((p) => v.yes.has(p))) return endVote(true);
  cast(voteMsg());
}
function endVote(ok, why) {
  clearTimeout(H.timer);
  const pid = H.vote.pid, name = hostPlayer(pid)?.name || "？", L = H.last; H.vote = null;
  if (ok) {
    if (L.win) hostPlayer(L.win).score--;
    hostPlayer(pid).score++; H.log[H.log.length - 1].win = name;
    L.claims = L.claims.slice(0, L.claims.indexOf(pid)); L.win = pid; // このあと聞けるのは、もっと先に答えていた人だけ
  } else L.claims = L.claims.filter((p) => p !== pid);
  L.note = ok ? `全員一致で、${name}さんの「${H.misses.find((x) => x.pid === pid).given}」を正解にしました` : `${name}さんの答えは不正解のままです（${why}）`;
  castRoom(); cast(L); saveRoom();
  H.timer = setTimeout(hostNext, NEXT_SEC * 1000);
}

// ==================== 招待された側の接続 ====================
let link = null;
function guestStart(code) {
  M = { host: false, code, players: [], joined: false };
  const go = (name) => { LS.set("skq.name", M.name = cleanName(name)); enterMatch(); app.innerHTML = `<p class="muted">部屋につないでいます…</p>`; connect(); setInterval(watch, 3000); };
  const saved = LS.get("skq.name", "");
  if (saved) return go(saved);
  app.innerHTML = `<form class="card gate"><h2>早押しクイズに招待されています</h2><label>あなたの名前<input type="text" maxlength="12" autocomplete="nickname"></label><button class="big">部屋に入る</button></form>`;
  $("input").focus();
  $("form").onsubmit = (e) => { e.preventDefault(); go($("input").value); };
}
const hello = () => ({ type: "hello", pid: myPid, name: M.name });
function connect() {
  if (link) link.close();
  M.last = Date.now(); M.retry = null;
  const me = {}; M.gen = me;
  const live = (f) => (...a) => { if (M && M.gen === me) f(...a); };
  link = Net.join(M.code, hello(), {
    onData: live((m) => { M.last = Date.now(); M.joined = true; netMsg(""); if (m.type === "who") link.send(hello()); else if (m.type === "closed") closedByHost(); else onMsg(m); }),
    onStatus: live((s) => { if (!M.joined) netMsg(s); }),
    onLost: live(retry),
    onFail: live((reached) => {
      if (M.joined) return retry();
      M.gen = null; link.close(); link = null;
      app.innerHTML = `<div class="card gate"><h2>部屋に入れませんでした</h2><p>${reached ? "部屋が見つかりません。部屋を作った人がページを開いているか確かめてください。" : "通信サーバーにつながりません。別の回線（Wi-Fi・モバイル通信）で試してください。"}</p><button class="big">もう一度つなぐ</button></div>`;
      netMsg(""); app.querySelector("button").onclick = () => { app.innerHTML = `<p class="muted">部屋につないでいます…</p>`; connect(); };
    }),
  });
}
function retry() { if (M.retry) return; stopAll(); netMsg("接続が切れました。つなぎ直しています…"); M.retry = setTimeout(connect, 1500); }
function watch() {
  if (!M || !link || !M.joined) return;
  link.send({ type: "ping" });
  if (Date.now() - M.last > SILENT_MS && !M.retry) retry();
}
function closedByHost() { M.gen = null; link.close(); link = null; stopAll(); netMsg(""); $("#quit").hidden = true; app.innerHTML = `<div class="card gate"><h2>部屋が閉じられました</h2><p>遊ぶには、新しい招待URLを送ってもらってください。</p></div>`; }

// ==================== 全員の画面 ====================
function netMsg(s) { $("#net").textContent = s; $("#net").hidden = !s; }
const up = (m) => (M.host ? act(myPid, m) : link && link.send(m));
async function keepAwake() { try { if (M && document.visibilityState === "visible") await navigator.wakeLock.request("screen"); } catch {} }
document.addEventListener("visibilitychange", keepAwake);
function enterMatch() { stopAll(); G = null; $("#quit").hidden = false; keepAwake(); }
function leaveRoom() {
  if (!confirm(M.host ? "部屋を閉じますか？ほかの人も終わりになります。" : "部屋から抜けますか？")) return;
  if (M.host) { cast({ type: "closed" }); SS.set("skq.room", null); } else if (link) { link.send({ type: "bye" }); link.close(); }
  setTimeout(() => { location.href = location.pathname; }, 300);
}
const nameOf = (pid) => (pid === myPid ? "あなた" : M.players.find((p) => p.pid === pid)?.name || "？");
function drawPlayers() {
  const el = $(".players"); if (!el) return;
  const top = Math.max(1, ...M.players.map((p) => p.score));
  el.innerHTML = M.players.map((p) => `<li class="${p.score >= top ? "top" : ""} ${M.who === p.pid ? "now" : ""} ${p.on ? "" : "off"}">${esc(p.name)}${p.pid === myPid ? "（あなた）" : ""}${M.phase === "lobby" ? "" : `<b>${p.score}</b>`}${p.on ? "" : "切断中"}</li>`).join("");
}
function onMsg(m) {
  if (!M) return;
  if (m.type === "room") {
    const changed = M.phase !== m.phase;
    M.players = m.players; M.phase = m.phase; M.about = m.about;
    if (m.phase === "lobby" && (changed || !M.host || !$("#go"))) return renderLobby();
    if (m.phase === "lobby") updLobby();
    if (m.phase === "wait" && !M.host) app.innerHTML = `<p class="muted">部屋を立て直しています…</p>`;
    return drawPlayers();
  }
  if (m.type === "end") return renderMatchEnd(m);
  if (m.type === "q") return renderMatchQ(m);
  if (!M.q) return;
  if (m.type === "lock") {
    stopAll(); Sound.buzz(); M.who = m.pid; M.step = "lock"; M.ms = m.ms; showTo(m.ms); drawPlayers();
    $("#act").innerHTML = m.pid === myPid ? "" : `<p class="status"><b>${esc(nameOf(m.pid))}</b>さんが解答中…</p>`;
    countdown(ANSWER_SEC[M.q.mode], () => {});
  } else if (m.type === "ask") askMe(m);
  else if (m.type === "wrong") {
    M.who = null; M.out.add(m.pid); drawPlayers(); Sound.wrong();
    M.note = `${m.pid === myPid ? "あなた" : nameOf(m.pid) + "さん"}は不正解${m.given ? "（" + m.given + "）" : "（時間切れ）"}`;
    run(m.ms);
  } else if (m.type === "pass") { M.out.add(m.pid); if (m.pid === myPid && M.step === "read") drawBuzz(); }
  else if (m.type === "reveal") showReveal(m);
  else if (m.type === "vote") showVote(m);
}

function renderLobby() {
  stopAll(); M.q = null; M.who = null;
  app.innerHTML = `${M.host ? `<div class="card"><h2>招待URL</h2>${M.ready ? `<p class="url">${esc(inviteUrl(M.code))}</p><div class="row"><button id="copy">URLをコピー</button>${navigator.share ? `<button id="share" class="sub">送る</button>` : ""}</div><p class="muted">このURLを開いた人は、パスワードなしでこの部屋に入ります。遊び終わるまで、このページを開いたままにしてください。</p>` : `<p>部屋を準備しています…</p>`}</div>` : ""}
<div class="card"><h2>参加している人</h2><ul class="players"></ul>${M.host ? "" : `<p id="about" class="muted"></p><p>部屋を作った人が始めるのを待っています。</p>${speakHTML()}`}</div>
${M.host ? `<div class="card"><h2>問題の設定</h2>${settingsHTML()}<button id="go" class="big"></button></div>` : ""}
<p class="muted">先に押した人が答えます。間違えた人はその問題では休みになり、残りの人で続きを聞きます。正解で1点です。</p>`;
  drawPlayers();
  if (!M.host) { bindSpeak(); $("#about").textContent = M.about; return; }
  if (M.ready) {
    $("#copy").onclick = async () => { try { await navigator.clipboard.writeText(inviteUrl(M.code)); $("#copy").textContent = "コピーしました"; } catch { $("#copy").textContent = "コピーできませんでした。上のURLを選んでください"; } };
    if ($("#share")) $("#share").onclick = () => navigator.share({ title: document.title, url: inviteUrl(M.code) }).catch(() => {});
  }
  let first = true;
  bindSettings(() => { updLobby(); if (!first) castRoom(); first = false; });
  $("#go").onclick = startMatch;
}
function updLobby() { const b = $("#go"); if (!b) return; const n = M.players.filter((p) => p.on).length; b.disabled = n < 2 || !pool().length; b.textContent = n < 2 ? "相手が入るのを待っています" : `${n}人ではじめる`; }

function showTo(ms) { const q = M.q; q.shown = q.speed ? Math.min(q.chars.length, Math.floor(ms / q.speed)) : q.chars.length; $("#qtext").textContent = q.chars.slice(0, q.shown).join(""); }
function renderMatchQ(m) {
  stopAll();
  M.q = { i: m.i, mode: m.mode, speed: m.speed, chars: [...m.text], shown: 0, head: m.head }; M.who = null; M.out = new Set(m.out); M.note = "";
  app.innerHTML = `<div class="card"><ul class="players"></ul><div class="muted">${m.i + 1} / ${m.total}問</div>${m.head ? `<p class="head">${esc(m.head)}</p>` : ""}<p id="qtext"></p><div class="timer"><div style="width:100%"></div></div><div id="act"></div></div>`;
  drawPlayers(); Sound.start(); run(m.ms || 0);
}
function run(from) { // 問題文を from ミリ秒の位置から流す
  stopAll(); M.step = "read"; M.t0 = performance.now() - from;
  const q = M.q, len = q.chars.length * q.speed; showTo(from); drawBuzz();
  speak(q.chars.slice(q.speed ? q.shown : 0).join(""));
  const think = () => countdown(Math.max(.1, THINK_SEC - Math.max(0, performance.now() - M.t0 - len) / 1000), () => {});
  if (from >= len) return think();
  stream = setInterval(() => { const ms = performance.now() - M.t0; showTo(ms); if (ms >= len) { clearInterval(stream); think(); } }, 30);
}
function drawBuzz() {
  const out = M.out.has(myPid);
  $("#act").innerHTML = `<p class="status" role="status">${esc(M.note)}</p>` + (out ? `<p class="muted">この問題はもう答えられません。ほかの人を待っています。</p>` : `<button id="buzz">押す<small>スペースキー</small></button><button id="pass" class="sub">わからない</button>`);
  if (out) return;
  $("#buzz").onclick = matchBuzz;
  $("#pass").onclick = () => up({ type: "pass", i: M.q.i });
}
function matchBuzz() {
  if (!M?.q || M.step !== "read" || M.out.has(myPid)) return;
  const ms = performance.now() - M.t0;
  M.step = "sent"; if ($("#buzz")) { $("#buzz").disabled = true; $("#buzz").textContent = "押した"; }
  up({ type: "buzz", i: M.q.i, ms });
}
function askMe(m) {
  M.step = "ask"; M.choices = m.choices;
  const act = $("#act"), send = (v, alts) => { if (M.step !== "ask") return; M.step = "sent"; stopAll(); act.querySelectorAll("button,input").forEach((b) => { b.disabled = true; }); up({ type: "ans", i: M.q.i, v, alts }); };
  M.send = send;
  if (m.choices) {
    act.innerHTML = `<div class="choices">${m.choices.map((c, i) => `<button data-i="${i}"><b>${i + 1}</b>${esc(c)}</button>`).join("")}</div>`;
    act.querySelectorAll("button").forEach((b) => { b.onclick = () => send(Number(b.dataset.i)); });
    countdown(ANSWER_SEC.choice, () => {});
  } else {
    const go = answerBox(act, M.q.mode === "voice", send);
    countdown(ANSWER_SEC[M.q.mode], go);
  }
}
function showReveal(m) {
  stopAll(); M.step = "reveal"; M.who = m.win; drawPlayers();
  if (m.note) { if (m.note.startsWith("全員一致")) Sound.correct(); } else if (m.win) Sound.correct(); else if (m.misses.length) Sound.wrong(); // 最後の人が間違えて終わったとき
  const q = M.q, x = m.item;
  $("#qtext").innerHTML = esc(q.chars.slice(0, q.shown).join("")) + `<span class="rest">${esc(q.chars.slice(q.shown).join(""))}</span>`;
  $("#act").innerHTML = `<p class="result ${m.win === myPid ? "ok" : "ng"}" role="status">${m.win ? (m.win === myPid ? "あなたの正解" : esc(nameOf(m.win)) + "さんの正解") : "正解者なし"}</p>${m.note ? `<p class="status">${esc(m.note)}</p>` : ""}${m.misses.map((x) => `<p class="muted">${esc(nameOf(x.pid))}の答え：${esc(x.given)}</p>`).join("")}
<p class="answer">${esc(x.name)}</p><p class="muted">${esc([x.code, x.market, x.industry].filter(Boolean).join("・"))}</p>${x.rank ? `<p class="muted">${esc(x.rank)}</p>` : ""}${x.why ? `<p class="why">上がった背景：${esc(x.why)}</p>` : ""}${x.q !== x.text ? `<p class="full">${esc(x.text)}</p>` : ""}<div id="vote">${m.claims.includes(myPid) ? `<p><button id="fix" class="sub">合っていたので正解にしていいか、みんなに聞く</button></p>` : ""}</div>${M.host ? `<button id="next" class="big">${m.last ? "結果を見る" : "次の問題"}</button>` : ""}`;
  if (M.host) $("#next").onclick = () => { if (H.phase === "reveal" && !H.vote) hostNext(); };
  if ($("#fix")) $("#fix").onclick = () => { $("#fix").disabled = true; up({ type: "claim", i: q.i }); };
  countdown(NEXT_SEC, () => {});
}
function showVote(m) {
  const el = $("#vote"); if (!el) return;
  const i = M.q.i, mine = m.voters.includes(myPid) && !m.yes.includes(myPid), rest = m.voters.filter((p) => !m.yes.includes(p)).map((p) => nameOf(p) + (p === myPid ? "" : "さん"));
  if ($("#next")) $("#next").hidden = true;
  if (!m.yes.length) countdown(VOTE_SEC, () => {});
  el.innerHTML = `<p class="status" role="status">${m.pid === myPid ? "あなた" : esc(nameOf(m.pid)) + "さん"}の答え「<b>${esc(m.given)}</b>」を正解にしていい？${m.from ? `<br><span class="muted">認めると、1点は${esc(nameOf(m.from))}${m.from === myPid ? "" : "さん"}から移ります。</span>` : ""}</p>`
    + (mine ? `<div class="row"><button id="yes">いいよ</button><button id="no" class="sub">だめ</button></div>` : `<p class="muted">返事待ち：${esc(rest.join("、"))}</p>`);
  if (mine) for (const b of ["yes", "no"]) $("#" + b).onclick = () => { el.querySelectorAll("button").forEach((x) => { x.disabled = true; }); up({ type: "vote", i, yes: b === "yes" }); };
}
function renderMatchEnd(m) {
  stopAll(); M.q = null; M.who = null;
  const ps = [...M.players].sort((a, b) => b.score - a.score), best = ps[0]?.score, win = ps.filter((p) => p.score === best);
  app.innerHTML = `<div class="card"><h2>${win.length > 1 ? "引き分け" : `${esc(nameOf(win[0].pid))}${win[0].pid === myPid ? "" : "さん"}の勝ち`}</h2><ul class="players"></ul>${M.host ? `<button id="back" class="big">部屋に戻ってもう一度</button>` : `<p class="muted">部屋を作った人が次を始めるのを待っています。</p>`}</div>
<div class="card"><ul class="list">${m.log.map((x) => `<li><b>${esc(x.name)}</b>（${esc(x.code)}）${x.win ? "○ " + esc(x.win) : "正解者なし"}<br>${esc(x.text)}</li>`).join("")}</ul></div>`;
  drawPlayers(); scrollTo(0, 0);
  if (M.host) $("#back").onclick = () => { H.phase = "lobby"; H.players = H.players.filter((p) => p.on); castRoom(); saveRoom(); };
}
addEventListener("keydown", (e) => {
  if (!M?.q || e.repeat || e.isComposing || /^(INPUT|SELECT)$/.test(e.target.tagName)) return;
  if (e.code === "Space" && M.step !== "reveal") { e.preventDefault(); matchBuzz(); }
  else if (M.step === "ask" && M.choices && /^[1-4]$/.test(e.key)) M.send(Number(e.key) - 1);
});

// 新しい版が出たとき、自動で読み込み直してよい画面か（update.js）。トップ・パスワード・待合室だけ。待合室は読み込み直しても同じ部屋に戻れる
window.canReload = () => (M ? M.phase === "lobby" && (M.host ? M.ready : !!link && M.joined && !M.retry) && "idle" : !G && !!$("#mk, .gate button:not(:disabled)"));

// ==================== 起動 ====================
(async () => {
  const code = (new URLSearchParams(location.search).get("r") || "").toLowerCase().replace(/[^a-z0-9]/g, ""), room = SS.get("skq.room", null), mine = room && room.code === code;
  if (code && !mine) return guestStart(code);
  const pw = SS.get("skq.pw", null);
  if (pw) { app.innerHTML = `<p class="muted">開いています…</p>`; try { await unlock(pw); return mine ? openRoom(room) : renderHome(); } catch {} }
  renderGate();
})();
