"use strict";
/* 開いたままのページを、新しい版が公開されたら自動で読み込み直す（4つのクイズサイトで同じファイル）。
 * - このページが読み込んだファイル（HTML・js・css と data-extra のファイル）の中身を覚えておき、公開中の中身と比べる。版の番号を手で上げる必要はない。
 *   GitHub Pages は1つ直すと全部のファイルの ETag を変えるので、ETag が変わったファイルだけ取り直して中身で判断する。
 * - 読み込み直すのは window.canReload() が真を返す画面だけ。true：その画面に来た直後か、操作が10秒ないとき。"idle"：操作が10秒ないときだけ。 */
(() => {
  const EVERY = 3 * 60e3, CONFIRM = 20e3, QUIET = 10e3, GUARD = 5 * 60e3, KEY = "autoReloadAt";
  const me = document.currentScript, nav = performance.getEntriesByType("navigation")[0];
  const abs = (u) => new URL(u, document.baseURI).href;
  const page = location.origin + location.pathname;
  const files = new Map([[page, null]]); // URL → { tag, sum }
  for (const el of document.querySelectorAll("script[src],link[rel=stylesheet]")) { const u = el.src || el.href; if (u.startsWith(location.origin + "/")) files.set(u, null); }
  for (const u of (me.dataset.extra || "").split(" ").filter(Boolean)) files.set(abs(u), null);

  const tagOf = (r) => (r.headers.get("etag") || r.headers.get("last-modified") || "").replace(/^W\//, "");
  async function load(url, cache) {
    const r = await fetch(url, { cache });
    if (!r.ok) throw new Error(r.status);
    const h = await crypto.subtle.digest("SHA-256", await r.arrayBuffer());
    return { tag: tagOf(r), sum: [...new Uint8Array(h)].join() };
  }
  // 読み込んだときの中身。ブラウザにたまっている、このページが実際に使ったものを読む。
  // 裏で開かれたページでも読み込んだ直後に覚える（あとで読むと、その間に出た新しい版を「読み込んだもの」と取り違える）
  let base = null;
  const baseline = () => base ||= Promise.all([...files].filter(([, v]) => !v).map(async ([u]) => files.set(u, await load(u === page && nav ? nav.name.split("#")[0] : u, "force-cache")))).catch((e) => { base = null; throw e; });

  let ready = false, found = "", busy = false, last = 0, timer = null;
  async function check() {
    clearTimeout(timer); timer = null;
    if (busy || ready || document.hidden) return; // 裏にいる間は休み、戻ったときに見る
    busy = true; last = Date.now();
    let next = EVERY;
    try {
      await baseline();
      const changed = [];
      await Promise.all([...files].map(async ([u, v]) => {
        const r = await fetch(u, { method: "HEAD", cache: "no-store" });
        if (!r.ok) throw new Error(r.status);
        if (tagOf(r) === v.tag) return;
        const now = await load(u, "no-cache"); // ブラウザにたまっている分も新しくなるので、読み込み直したときに古いものを使わない
        if (now.sum === v.sum) v.tag = now.tag; else changed.push(u + now.sum);
      }));
      const sig = changed.sort().join("\n");
      if (sig && sig === found) ready = true; // 公開の途中で新旧が混ざらないよう、2回続けて同じなら確定
      else if (sig) next = CONFIRM;
      found = sig;
    } catch {} // 圏外など。次の回にまた見る
    busy = false;
    if (!ready) timer = setTimeout(check, next);
  }

  let acted = Date.now(), dirty = false, was = false;
  for (const t of ["pointerdown", "keydown", "wheel", "touchmove", "input"]) addEventListener(t, () => { acted = Date.now(); }, { capture: true, passive: true });
  addEventListener("input", (e) => { if (e.target.matches?.("textarea,input:not([type=checkbox]):not([type=radio])")) dirty = e.target; }, true);
  setInterval(() => {
    const can = window.canReload?.() || false, arrived = can === true && !was;
    was = !!can;
    if (!can || (dirty && (!dirty.isConnected || !dirty.value))) dirty = false; // 書きかけの文字があるうちは待つ
    if (!ready || !can || dirty) return;
    if (!arrived && Date.now() - acted < QUIET) return;
    try {
      if (Date.now() - Number(sessionStorage.getItem(KEY) || 0) < GUARD) return; // 読み込み直しの繰り返しを防ぐ
      sessionStorage.setItem(KEY, Date.now());
    } catch { return; }
    ready = false; location.reload();
  }, 300);
  document.addEventListener("visibilitychange", () => { if (!document.hidden && (!timer || Date.now() - last > 30e3)) check(); });
  addEventListener("load", () => { baseline().catch(() => {}); timer = setTimeout(check, 5000); });
})();
