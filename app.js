"use strict";
// 問題データ（data.bin）はパスワードで暗号化してある。作り方は tools/build.py
const ITER = 1000000; // tools/build.py の ITER と同じにする
const $ = (s) => document.querySelector(s), app = $("#app");
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const store = (s) => ({ get(k, d) { try { return JSON.parse(s().getItem(k)) ?? d; } catch { return d; } }, set(k, v) { try { s().setItem(k, JSON.stringify(v)); } catch {} } });
const LS = store(() => localStorage), SS = store(() => sessionStorage);
const shuffle = (a) => { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const param = new URLSearchParams(location.search).get("mute"); // ?mute=1 で読み上げを止める（動作確認用）
if (param !== null) LS.set("skq.mute", param !== "0");
const MUTED = LS.get("skq.mute", false);

let Q = [], SOURCE = "", ASOF = "", G = null;
let hist = LS.get("skq.hist", {}); // 証券コード → [出た回数, 正解数, 最後が正解なら1]
const conf = Object.assign({ scope: "n225", industry: "", count: 10, speed: 120, mode: "choice", speak: false }, LS.get("skq.conf", {}));

// ---------- パスワード ----------
async function unlock(pw) {
  const r = await fetch("data.bin", { cache: "no-cache" });
  if (!r.ok) throw new Error("load");
  const b = new Uint8Array(await r.arrayBuffer());
  const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(pw), "PBKDF2", false, ["deriveKey"]);
  const key = await crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt: b.slice(0, 16), iterations: ITER }, base, { name: "AES-GCM", length: 256 }, false, ["decrypt"]);
  let z;
  try { z = await crypto.subtle.decrypt({ name: "AES-GCM", iv: b.slice(16, 28) }, key, b.slice(28)); } catch { throw new Error("pw"); }
  const d = JSON.parse(await new Response(new Blob([z]).stream().pipeThrough(new DecompressionStream("gzip"))).text());
  SOURCE = d.source; ASOF = `${Number(d.asof.slice(0, 4))}年${Number(d.asof.slice(4, 6))}月末時点`;
  Q = d.items.map(([code, name, text, masked, market, industry, index, yomi]) => ({ code, name, text, q: masked || text, market, industry, index, yomi }));
}
function renderGate() {
  app.innerHTML = `<form class="card gate"><h2>パスワード</h2><input type="password" inputmode="numeric" autocomplete="off" aria-label="パスワード"><p class="err" role="alert"></p><button class="big">開く</button></form>`;
  const i = $("input"), b = $("form button"), err = $(".err");
  i.focus();
  $("form").onsubmit = async (e) => {
    e.preventDefault();
    const pw = i.value.normalize("NFKC").trim();
    if (!pw) return;
    b.disabled = true; b.textContent = "開いています…"; err.textContent = "";
    try { await unlock(pw); SS.set("skq.pw", pw); renderHome(); }
    catch (x) { err.textContent = x.message === "pw" ? "パスワードが違います。" : "データを読み込めませんでした。"; b.disabled = false; b.textContent = "開く"; i.select(); }
  };
}

// ---------- トップ ----------
const inTop = (n) => (q) => !!RANK && RANK.map.get(q.code) <= n;
const SCOPES = {
  all: ["すべて", () => true],
  n225: ["日経225", (q) => q.index.includes("N")], topix: ["TOPIX", (q) => q.index.includes("T")],
  prime: ["プライム", (q) => q.market === "プライム"], standard: ["スタンダード", (q) => q.market === "スタンダード"], growth: ["グロース", (q) => q.market === "グロース"],
  tv100: ["直近1カ月の売買代金 トップ100", inTop(100)], tv200: ["直近1カ月の売買代金 トップ200", inTop(200)], tv400: ["直近1カ月の売買代金 トップ400", inTop(400)],
};
if (!SCOPES[conf.scope]) conf.scope = "n225";
const isTv = () => conf.scope.startsWith("tv");

// 売買代金の順位：株ログが毎営業日に保存している上位500銘柄の一覧（15:24時点）を、最新の日から1カ月分足して作る。
// 上位500に入らなかった日は、その日の500番目の半分とみなす。ETFなど、問題にない銘柄は順位から除く
const TV_URL = "https://al00000000.github.io/kabulog/data/";
let RANK = null, rankState = "", onRank = () => {}; // rankState: "" / "loading" / "error"
async function loadRank() {
  if (RANK || rankState === "loading") return;
  rankState = "loading";
  const get = async (f, cache) => { const r = await fetch(TV_URL + f + ".json", { cache }); if (!r.ok) throw new Error(f); return r.json(); };
  try {
    const dates = (await get("index", "no-cache")).dates.slice().sort(), to = dates.at(-1), d = new Date(to + "T00:00:00Z");
    const day = d.getUTCDate(); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() - 1);
    d.setUTCDate(Math.min(day, new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate())); // 3/31 の1カ月前は 2月末
    const from = d.toISOString().slice(0, 10), use = dates.filter((x) => x > from), key = use.join() + "/" + Q.length;
    let c = LS.get("skq.rank", null);
    if (!c || c.key !== key) {
      const days = (await Promise.all(use.map((x) => get(x, "default")))).map((x) => new Map(x.stocks.map((s) => [s.code, Number(s.value.replace(/,/g, "")) || 0])));
      const sums = Q.map((q) => [q.code, days.some((m) => m.has(q.code)) ? days.reduce((t, m) => t + (m.get(q.code) ?? Math.min(...m.values()) / 2), 0) : 0]);
      c = { key, codes: sums.filter((x) => x[1]).sort((a, b) => b[1] - a[1]).slice(0, 400).map((x) => x[0]) };
      LS.set("skq.rank", c);
    }
    const md = (x) => Number(x.slice(5, 7)) + "/" + Number(x.slice(8));
    RANK = { map: new Map(c.codes.map((x, i) => [x, i + 1])), label: `${md(use[0])}〜${md(to)}の${use.length}営業日` };
    rankState = "";
  } catch { rankState = "error"; }
  onRank();
}
const pool = () => Q.filter((q) => SCOPES[conf.scope][1](q) && (!conf.industry || q.industry === conf.industry));
const opts = (list, cur) => list.map(([v, t]) => `<option value="${esc(v)}"${String(v) === String(cur) ? " selected" : ""}>${esc(t)}</option>`).join("");
const MODES = { choice: "会社名の4択", input: "会社名を入力", voice: "音声で答える" };
function settingsHTML() {
  const inds = [...new Set(Q.map((q) => q.industry).filter(Boolean))].sort((a, b) => a.localeCompare(b, "ja"));
  return `<div class="grid">
<label>範囲<select id="scope">${opts(Object.entries(SCOPES).map(([k, v]) => [k, v[0]]), conf.scope)}</select></label>
<label>業種<select id="industry">${opts([["", "すべての業種"], ...inds.map((x) => [x, x])], conf.industry)}</select></label>
<label>問題数<select id="count">${opts([[10, "10問"], [20, "20問"], [50, "50問"], [0, "範囲の全部"]], conf.count)}</select></label>
<label>答え方<select id="mode">${opts(Object.entries(MODES), conf.mode)}</select></label>
<label>文字の速さ<select id="speed">${opts([[200, "ゆっくり"], [120, "ふつう"], [70, "はやい"], [0, "最初から全文"]], conf.speed)}</select></label>
${speakHTML()}</div><p id="n" class="muted"></p>`;
}
const speakHTML = () => `<label class="check"><input type="checkbox" id="speak"${conf.speak ? " checked" : ""}>問題文を読み上げる</label>`;
const bindSpeak = () => { $("#speak").onchange = (e) => { conf.speak = e.target.checked; LS.set("skq.conf", conf); }; };
function bindSettings(onChange) {
  const upd = () => {
    const el = $("#n"); if (!el) return;
    if (isTv() && !RANK && rankState !== "error") loadRank();
    const c = pool().length;
    el.textContent = isTv() && !RANK ? (rankState === "error" ? "売買代金のデータを読み込めませんでした。範囲を選び直すと、もう一度試します。" : "売買代金のデータを読み込んでいます…")
      : `この範囲は${c.toLocaleString()}問${isTv() ? `（${RANK.label}の合計）` : ["topix", "prime", "standard", "growth"].includes(conf.scope) ? `（${ASOF}）` : ""}。まだ出ていない会社から先に出ます。`;
    onChange(c);
  };
  onRank = upd;
  for (const k of ["scope", "industry", "count", "mode", "speed"]) $("#" + k).onchange = (e) => { conf[k] = ["count", "speed"].includes(k) ? Number(e.target.value) : e.target.value; LS.set("skq.conf", conf); if (rankState === "error") rankState = ""; upd(); };
  bindSpeak(); upd();
}
function drawList() { // 今の設定で出す問題を選ぶ
  const p = shuffle(pool()).sort((a, b) => (hist[a.code]?.[0] || 0) - (hist[b.code]?.[0] || 0));
  return shuffle(conf.count ? p.slice(0, conf.count) : p);
}
function renderHome() {
  stopAll(); G = null; $("#quit").hidden = true;
  const played = Object.values(hist), seen = played.length, n = played.reduce((a, h) => a + h[0], 0), ok = played.reduce((a, h) => a + h[1], 0);
  const wrong = Q.filter((q) => hist[q.code] && !hist[q.code][2]);
  app.innerHTML = `<div class="card"><h2>特色を聞いて、会社名を答える</h2>${settingsHTML()}<button id="start" class="big">ひとりではじめる</button></div>
<div class="card"><h2>人と対戦する</h2><form id="mk"><label>あなたの名前<input type="text" id="name" maxlength="12" autocomplete="nickname" value="${esc(LS.get("skq.name", ""))}"></label>
<button class="big">部屋を作って招待する</button></form><p class="muted">招待URLを送ると、相手はパスワードなしで入れます。問題の範囲などは部屋の中でも変えられます。</p></div>
<div class="card"><div class="row"><span>出た会社 ${seen.toLocaleString()} / ${Q.length.toLocaleString()}社・正答率 ${n ? Math.round(ok / n * 100) + "%" : "－"}</span>${n ? `<button id="reset" class="sub">記録を消す</button>` : ""}</div>${wrong.length ? `<p><button id="wrong" class="sub">前回まちがえた${wrong.length}問をやり直す</button></p>` : ""}
<p class="muted">問題文はメモ「${esc(SOURCE)}」の要旨そのままです。会社名が文中に出る部分だけ「〇〇」にしてあり、答えのあとに全文が出ます。記録はひとりで遊んだ分だけ、このブラウザに残ります。</p></div>`;
  if ($("#reset")) $("#reset").onclick = () => { if (confirm("これまでの記録を消しますか？")) { hist = {}; LS.set("skq.hist", hist); renderHome(); } };
  if ($("#wrong")) $("#wrong").onclick = () => startGame(wrong);
  $("#start").onclick = () => startGame(drawList());
  $("#mk").onsubmit = (e) => { e.preventDefault(); createRoom($("#name").value); };
  bindSettings((c) => { $("#start").disabled = !c; });
}

// ---------- 出題 ----------
let stream = null, timer = null;
function stopAll() { stopRec(); clearInterval(stream); clearInterval(timer); if ("speechSynthesis" in window) speechSynthesis.cancel(); }
function speak(text) {
  if (MUTED || !conf.speak || !("speechSynthesis" in window)) return;
  for (const part of text.replace(/〇〇/g, "まるまる").match(/[^。、]+[。、]?/g) || []) { const u = new SpeechSynthesisUtterance(part); u.lang = "ja-JP"; u.rate = 1.15; speechSynthesis.speak(u); }
}
function makeChoices(q, not = []) { // 同じ業種から3社を混ぜる。not は先に間違えた人が選んだ社名
  const others = shuffle(Q.filter((x) => x !== q && x.industry === q.industry && !not.includes(x.name)));
  const rest = others.length < 3 ? shuffle(Q.filter((x) => x !== q && x.industry !== q.industry && !not.includes(x.name))) : [];
  return shuffle([q, ...[...others, ...rest].slice(0, 3)]);
}
function startGame(list) { G = { list: shuffle(list), i: -1, log: [] }; $("#quit").hidden = false; nextQuestion(); }
function nextQuestion() {
  stopAll();
  if (++G.i >= G.list.length) return renderEnd();
  const q = G.q = G.list[G.i], chars = [...q.q];
  G.phase = "read"; G.shown = conf.speed ? 0 : chars.length; G.len = chars.length;
  app.innerHTML = `<div class="card"><div class="row muted"><span>${G.i + 1} / ${G.list.length}問</span><span>正解 ${G.log.filter((x) => x.ok).length}</span></div>
<p id="qtext"></p><div class="timer"><div style="width:100%"></div></div><div id="act"><button id="buzz">押す<small>スペースキー</small></button><button id="pass" class="sub">わからない</button></div></div>`;
  G.draw = (all) => { $("#qtext").innerHTML = esc(chars.slice(0, G.shown).join("")) + (all ? `<span class="rest">${esc(chars.slice(G.shown).join(""))}</span>` : ""); };
  G.draw(); speak(q.q);
  $("#buzz").onclick = buzz; $("#pass").onclick = () => finish(false, "");
  const readDone = () => countdown(10, () => finish(false, "", true));
  if (!conf.speed) return readDone();
  const t0 = performance.now();
  stream = setInterval(() => {
    const n = Math.min(chars.length, Math.floor((performance.now() - t0) / conf.speed));
    if (n !== G.shown) { G.shown = n; G.draw(); }
    if (n >= chars.length) { clearInterval(stream); readDone(); }
  }, 30);
}
function countdown(sec, onEnd) {
  clearInterval(timer);
  const end = performance.now() + sec * 1000;
  timer = setInterval(() => {
    const left = Math.max(0, end - performance.now()), bar = $(".timer div");
    if (bar) bar.style.width = left / sec / 10 + "%";
    if (!left) { clearInterval(timer); onEnd(); }
  }, 50);
}
function buzz() {
  if (!G || G.phase !== "read") return;
  stopAll(); G.phase = "answer";
  const q = G.q, act = $("#act");
  if (conf.mode === "choice") {
    G.choices = makeChoices(q);
    act.innerHTML = `<div class="choices">${G.choices.map((c, i) => `<button data-i="${i}"><b>${i + 1}</b>${esc(c.name)}</button>`).join("")}</div>`;
    act.querySelectorAll("button").forEach((b) => b.onclick = () => choose(Number(b.dataset.i)));
    countdown(12, () => finish(false, "", true));
  } else {
    const voice = conf.mode === "voice"; let late = false;
    if (voice) loadOnyomi();
    const go = answerBox(act, voice, (v, alts) => finish(voice ? judgeVoice(q, [v, ...alts]) : judge(q, v), v, late));
    countdown(voice ? 25 : 40, () => { late = true; go(); });
  }
}
const choose = (i) => { if (G?.phase === "answer" && G.choices?.[i]) finish(G.choices[i] === G.q, G.choices[i].name); };

// 全角半角・大文字小文字・ひらがなカタカナ・記号と、「ホールディングス」などの有無は区別しない
const flat = (s) => s.normalize("NFKC").toLowerCase().replace(/[ぁ-ゖ]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0x60)).replace(/株式会社|\(株\)/g, "").replace(/[\s・.,、。&'’\-()ー]/g, "");
const bare = (s) => { let a = flat(s), p; do { p = a; a = a.replace(/(ホルディングス|ホルディング|グルプ本社|グルプ|hd|holdings|カンパニ|コポレション)$/, "") || a; } while (a !== p); return a; };
function judge(q, text) {
  const a = flat(text);
  if (!a) return false;
  const yomi = flat(q.yomi);
  if (a === flat(q.name) || a === q.code.toLowerCase() || a === yomi) return true;
  // 略した形がほかの会社の正式名と同じなら、その会社を答えたとみなす
  return [bare(q.name), bare(q.yomi)].includes(bare(text)) && !isOther(q, a);
}
const isOther = (q, a) => Q.some((x) => x !== q && flat(x.name) === a);

// ---------- 音声入力 ----------
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
// 音声の判定：聞き取りの候補のどれかが正解か、音が同じなら正解（「曲用」「局要」→ 極洋）
const judgeVoice = (q, texts) => texts.some((t) => judge(q, t)) || texts.some((t) => soundsLike(q, t));
let ON = null; // 漢字 → 音読み（カタカナ）。onyomi.js は早押しクイズ本体と同じファイル（Unicode Unihan から作った表）
function loadOnyomi() {
  if (ON || document.querySelector("script[src^=onyomi]")) return;
  const sc = document.createElement("script"); sc.src = "onyomi.js";
  sc.onload = () => { ON = new Map(window.ONYOMI.split("|").map((e) => { const [k, v] = e.split(":"); return [k, v.split(",").map(romaKana)]; })); };
  document.head.append(sc);
}
const ROMA = (() => {
  const m = { SHI: "シ", CHI: "チ", TSU: "ツ", FU: "フ", JI: "ジ", N: "ン" };
  const rows = { "": "アイウエオ", K: "カキクケコ", S: "サシスセソ", T: "タチツテト", N: "ナニヌネノ", H: "ハヒフヘホ", M: "マミムメモ", R: "ラリルレロ", G: "ガギグゲゴ", Z: "ザジズゼゾ", D: "ダヂヅデド", B: "バビブベボ", P: "パピプペポ" };
  for (const [c, r] of Object.entries(rows)) [...r].forEach((k, i) => { m[c + "AIUEO"[i]] = k; });
  Object.assign(m, { YA: "ヤ", YU: "ユ", YO: "ヨ", WA: "ワ", WO: "ヲ" });
  for (const [c, k] of Object.entries({ K: "キ", N: "ニ", H: "ヒ", M: "ミ", R: "リ", G: "ギ", B: "ビ", P: "ピ" })) ["ャ", "ュ", "ョ"].forEach((y, i) => { m[c + "Y" + "AUO"[i]] = k + y; });
  for (const [c, k] of Object.entries({ SH: "シ", CH: "チ", J: "ジ" })) ["ャ", "ュ", "ョ"].forEach((y, i) => { m[c + "AUO"[i]] = k + y; });
  return m;
})();
function romaKana(r) { let o = "", i = 0; while (i < r.length) { const n = [3, 2, 1].find((k) => ROMA[r.slice(i, i + k)]); if (!n) return ""; o += ROMA[r.slice(i, i + n)]; i += n; } return o; }
// 濁点・小さい字の違いは無視して比べる
const fold = (s) => s.normalize("NFD").replace(/[゙゚]/g, "").replace(/[ァィゥェォッャュョヮ]/g, (c) => ({ "ァ": "ア", "ィ": "イ", "ゥ": "ウ", "ェ": "エ", "ォ": "オ", "ッ": "ツ", "ャ": "ヤ", "ュ": "ユ", "ョ": "ヨ", "ヮ": "ワ" }[c]));
const isKata = (s) => /^[ァ-ヶ]+$/.test(s), isKanji = (c) => /\p{Script=Han}/u.test(c);
function readsAs(text, target) { // 漢字を音読みのどれかで読んで、全体が target になるか
  let at = new Set([0]);
  for (const c of text) {
    const rs = isKata(c) ? [fold(c)] : (ON?.get(c) || []).filter(Boolean).map(fold).flatMap((r) => (/[クキチツ]$/.test(r) ? [r, r.slice(0, -1) + "ツ"] : [r])); // 学校＝ガク→ガッ
    const next = new Set();
    for (const p of at) for (const r of rs) if (target.startsWith(r, p)) next.add(p + r.length);
    if (!next.size) return false;
    at = next;
  }
  return at.has(target.length);
}
function distance(a, b) {
  let d = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) { const n = [i]; for (let j = 1; j <= b.length; j++) n[j] = Math.min(d[j] + 1, n[j - 1] + 1, d[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); d = n; }
  return d[b.length];
}
function soundsLike(q, text) {
  const a = flat(text);
  if (a.length < 2 || isOther(q, a)) return false; // ほかの会社の名前そのものなら、その会社を答えたとみなす
  for (const h of new Set([a, bare(text)])) {
    for (const n of new Set([flat(q.name), bare(q.name)])) { // 村田制作所 → 村田製作所：違うのが同じ音読みの漢字2文字まで
      if (h.length !== n.length || h.length < 3) continue;
      const diff = [...h].map((c, i) => [c, n[i]]).filter(([x, y]) => x !== y);
      if (diff.length <= 2 && diff.length < h.length && diff.every(([x, y]) => isKanji(x) && isKanji(y) && (ON?.get(x) || []).some((r) => r && ON.get(y)?.includes(r)))) return true;
    }
    for (const y of new Set([flat(q.yomi), bare(q.yomi)].map(fold))) {
      if (y.length < 3) continue;
      if (readsAs(h, y)) return true;
      if (isKata(h)) { const k = fold(h), lim = y.length >= 9 ? 2 : y.length >= 5 ? 1 : 0; if (lim && distance(k, y) <= lim) return true; }
    }
  }
  return false;
}
let rec = null;
function stopRec() { const r = rec; rec = null; if (r) try { r.abort(); } catch {} }
// 文字・音声の解答欄。send(文字, 聞き取りの候補) を1回だけ呼ぶ。戻り値は「今の内容で送る」関数（時間切れ用）
function answerBox(act, voice, send) {
  act.innerHTML = `<form>${voice ? `<p id="mic" class="status" role="status"></p>` : ""}<label>${voice ? "聞き取った会社名（直せます）" : "会社名か証券コード"}<input type="text" autocomplete="off" enterkeyhint="done"></label><button class="big">答える</button>${voice && SR ? `<p><button type="button" id="again" class="sub">言い直す</button></p>` : ""}</form>`;
  const i = act.querySelector("input"), mic = $("#mic");
  let alts = [], heard = "", sent = false;
  const go = () => { if (sent) return; sent = true; stopRec(); const v = i.value.trim(); send(v, v && v === heard ? alts : []); }; // 手で直したら、直した文字だけで判定する
  act.querySelector("form").onsubmit = (e) => { e.preventDefault(); if (i.value.trim()) go(); };
  const listen = () => {
    stopRec(); alts = []; heard = i.value = ""; mic.textContent = "会社名を話してください…";
    const r = rec = new SR(); let dead = false;
    r.lang = "ja-JP"; r.interimResults = true; r.maxAlternatives = 5;
    r.onresult = (e) => {
      if (rec !== r) return;
      const res = e.results[e.results.length - 1], clean = (x) => x.transcript.replace(/[。、]/g, "").trim();
      i.value = clean(res[0]);
      if (res.isFinal) { alts = [...res].map(clean); heard = i.value; mic.textContent = "よければ「答える」を押してください。"; act.querySelector(".big").focus({ preventScroll: true }); }
    };
    r.onerror = (e) => {
      if (rec !== r || ["no-speech", "aborted"].includes(e.error)) return;
      dead = true; mic.textContent = /not-allowed/.test(e.error) ? "マイクが許可されていません。文字で入力してください。" : "聞き取れませんでした（" + e.error + "）。言い直すか、文字で入力してください。";
    };
    r.onend = () => { if (rec === r && !dead && !heard && !i.value) setTimeout(() => { if (rec === r) listen(); }, 150); }; // 黙って考えている間に打ち切られたら聞き直す
    try { r.start(); } catch { mic.textContent = "「言い直す」を押すと聞き取りを始めます。"; }
  };
  if (voice && SR) { i.oninput = stopRec; $("#again").onclick = listen; listen(); }
  else { if (voice) mic.textContent = "このブラウザは音声入力に対応していません。文字で入力してください。"; i.focus(); }
  return go;
}

function finish(ok, given, timeout) {
  if (!G || G.phase === "done") return;
  stopAll(); const pressed = G.phase === "answer"; G.phase = "done"; G.choices = null;
  const q = G.q, h = hist[q.code] || [0, 0, 0], entry = { q, ok, given };
  hist[q.code] = [h[0] + 1, h[1] + (ok ? 1 : 0), ok ? 1 : 0]; LS.set("skq.hist", hist); G.log.push(entry);
  G.draw(true); $(".timer").hidden = true;
  const why = ok ? "正解" : timeout ? "時間切れ" : pressed ? "不正解" : "わからない";
  $("#act").innerHTML = `<p class="result ${ok ? "ok" : "ng"}" role="status">${why}${pressed ? `<span class="muted">（${Math.round(G.shown / G.len * 100)}%まで聞いて押した）</span>` : ""}</p>
${given && (!ok || (conf.mode === "voice" && flat(given) !== flat(q.name))) ? `<p>${ok ? "聞き取り" : "あなたの答え"}：${esc(given)}</p>` : ""}<p class="answer">${esc(q.name)}</p>
<p class="muted">${esc([q.code, q.market, q.industry].filter(Boolean).join("・"))}</p>${q.q !== q.text ? `<p class="full">${esc(q.text)}</p>` : ""}
${!ok && given && conf.mode !== "choice" ? `<p><button id="fix" class="sub">合っていたので正解にする</button></p>` : ""}<button id="next" class="big">${G.i + 1 < G.list.length ? "次の問題" : "結果を見る"}</button>`;
  const shownAt = performance.now();
  $("#next").onclick = () => { if (performance.now() - shownAt > 400) nextQuestion(); }; // 時間切れと同時に押したキーで次へ飛ばさない
  if ($("#fix")) $("#fix").onclick = () => { entry.ok = true; const x = hist[q.code]; x[1]++; x[2] = 1; LS.set("skq.hist", hist); $(".result").className = "result ok"; $(".result").textContent = "正解"; $("#fix").remove(); $("#next").focus(); };
  $("#next").focus({ preventScroll: true });
}
function renderEnd() {
  stopAll(); $("#quit").hidden = true;
  const log = G.log, ok = log.filter((x) => x.ok).length, miss = log.filter((x) => !x.ok).map((x) => x.q);
  G = null;
  app.innerHTML = `<div class="card"><h2>${log.length}問中 ${ok}問正解</h2><div class="row"><button id="home">トップへ</button>${miss.length ? `<button id="again" class="sub">まちがえた${miss.length}問をもう一度</button>` : ""}</div></div>
<div class="card"><ul class="list">${log.map((x) => `<li><b class="${x.ok ? "ok" : "ng"}">${x.ok ? "○" : "×"} ${esc(x.q.name)}</b>（${esc(x.q.code)}）<br>${esc(x.q.text)}</li>`).join("")}</ul></div>`;
  $("#home").onclick = renderHome;
  if (miss.length) $("#again").onclick = () => startGame(miss);
  scrollTo(0, 0);
}
$("#quit").onclick = () => (M ? leaveRoom() : G && G.log.length ? renderEnd() : renderHome());
addEventListener("keydown", (e) => {
  if (!G || e.repeat || e.isComposing || /^(INPUT|SELECT)$/.test(e.target.tagName)) return;
  if (e.code === "Space" && G.phase === "read") { e.preventDefault(); buzz(); }
  else if (G.phase === "answer" && /^[1-4]$/.test(e.key)) choose(Number(e.key) - 1);
});
// 起動は match.js の最後（招待URLで開いたときはパスワードを聞かずに部屋へ入る）
