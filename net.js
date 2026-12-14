"use strict";
/* 通信。mononoke-hyakuto の net.js が元（close と、部屋を読み込み直したときの立て直しを足した）。codename と同じ方式：直接接続（P2P）を試し、だめなら 2つの中継（PeerJS 仲介サーバー 443番 / 公開 MQTT 8084番）。
 * Net.host(code, {onReady,onData,onDrop,onError}) / Net.join(code, hello, {onData,onStatus,onLost,onFail})
 */
(() => {
  const PREFIX = "shikihoquiz-", NS = "shikihoquiz-v1/", RELAY_URL = "wss://broker.emqx.io:8084/mqtt";
  const P2P_WAIT = 5000, RELAY_WAIT = 12000, CHUNK = 4000, CID = "skq-relay"; // 仲介サーバーは1通 約17KB までなので分けて送る
  const parse = (b) => { try { return JSON.parse(b.toString()); } catch { return null; } };
  const mq = (will) => (window.mqtt ? mqtt.connect(RELAY_URL, { connectTimeout: 8000, reconnectPeriod: 3000, clean: true, will: { ...will, qos: 0, retain: false } }) : null);

  const ready = (p) => !!(p && p.open && p.socket && p.socket._socket && p.socket._socket.readyState === 1);
  function pjsSend(p, dst, obj) {
    if (!ready(p)) return false;
    const s = JSON.stringify(obj), n = Math.ceil(s.length / CHUNK) || 1, id = Math.random().toString(36).slice(2, 9);
    for (let k = 0; k < n; k++) p.socket.send({ type: "CANDIDATE", dst, payload: { type: "data", candidate: { candidate: "" }, connectionId: CID, relay: { id, k, n, d: s.slice(k * CHUNK, (k + 1) * CHUNK) } } });
    return true;
  }
  function pjsListen(p, cb) {
    const parts = new Map();
    p.socket.on("message", (m) => {
      const r = m && m.type === "CANDIDATE" && m.payload && m.payload.connectionId === CID && m.payload.relay;
      if (!r) return;
      if (p._lostMessages) p._lostMessages.delete(CID);
      let s = r.d;
      if (r.n > 1) {
        const key = m.src + "/" + r.id, a = parts.get(key) || [];
        a[r.k] = r.d; parts.set(key, a);
        if (a.filter((x) => x != null).length < r.n) return;
        parts.delete(key); s = a.join("");
      }
      const o = parse(s); if (o) cb(o, m.src);
    });
  }

  function host(code, on) {
    const T = NS + code, relays = new Map(); let isReady = false;
    const ok = () => { if (!isReady) { isReady = true; on.onReady(); } };
    // 中継から来た人は pid ごとに1つの接続として扱い、最後に声が届いた経路で返す
    const fromRelay = (m, sender) => {
      if (!m || !m.pid) return;
      const pid = String(m.pid); let c = relays.get(pid);
      if (m.type === "bye") { if (c) { relays.delete(pid); on.onDrop(c); } return; }
      if (!c) { c = { open: true }; relays.set(pid, c); }
      c.send = sender(pid);
      on.onData(c, m);
    };
    let tries = 0;
    const openPeer = () => {
      const peer = new Peer(PREFIX + code); let listening = false;
      peer.on("open", () => { ok(); if (!listening) { listening = true; pjsListen(peer, (m, src) => fromRelay(m, () => (x) => pjsSend(peer, src, x))); } });
      peer.on("connection", (c) => { c.on("data", (m) => on.onData(c, m)); c.on("close", () => on.onDrop(c)); });
      peer.on("disconnected", () => setTimeout(() => { try { peer.reconnect(); } catch {} }, 1000));
      peer.on("error", (e) => {
        // 読み込み直した直後は、前の自分の名前が仲介サーバーにまだ残っている
        if (e.type === "unavailable-id" && tries++ < 20) { peer.destroy(); setTimeout(openPeer, 3000); return; }
        on.onError(e.type, isReady);
      });
    };
    if (window.Peer) openPeer();
    const r = mq({ topic: T + "/host", payload: JSON.stringify({ type: "bye" }) });
    if (r) {
      r.on("connect", () => { r.subscribe(T + "/up"); ok(); });
      r.on("message", (_, b) => fromRelay(parse(b), (pid) => (x) => r.publish(T + "/down/" + pid, JSON.stringify(x))));
    }
  }

  function join(code, hello, on) {
    const T = NS + code, hostId = PREFIX + code, pid = hello.pid, reached = { pjs: false, mq: false };
    let via = null, send = null, got = false, peer = null, timer = null, mqc = null, closed = false;
    const viaPjs = (x) => pjsSend(peer, hostId, { ...x, pid });
    const data = (m, back) => {
      if (!m) return;
      if (m.type === "bye") { if (got && via === "relay") on.onLost(); return; }
      if (!got) { got = true; if (back) send = back; } // 中継では最初に返事が来た経路で送る
      on.onData(m);
    };
    const relay = () => {
      if (via || closed) return;
      via = "relay"; clearTimeout(timer); on.onStatus("中継サーバー経由でつないでいます…");
      if (peer) { const hi = () => { if (viaPjs(hello)) reached.pjs = true; }; if (peer.open) hi(); else peer.on("open", hi); }
      const r = mqc = mq({ topic: T + "/up", payload: JSON.stringify({ type: "bye", pid }) });
      if (r) {
        const back = (x) => { r.publish(T + "/up", JSON.stringify({ ...x, pid })); return true; };
        r.on("connect", () => { reached.mq = true; r.subscribe([T + "/down/" + pid, T + "/host"], () => back(hello)); });
        r.on("message", (_, b) => data(parse(b), back));
      }
      setTimeout(() => { if (!got && !closed) on.onFail(reached.mq || reached.pjs); }, RELAY_WAIT);
    };
    if (window.Peer) {
      peer = new Peer(); let listening = false;
      timer = setTimeout(relay, P2P_WAIT);
      peer.on("open", () => {
        if (!listening) { listening = true; pjsListen(peer, (m) => data(m, viaPjs)); }
        if (via) return;
        const c = peer.connect(hostId, { reliable: true });
        c.on("open", () => {
          if (via) return c.close();
          via = "p2p"; clearTimeout(timer);
          send = (x) => { if (!c.open) return false; c.send(x); return true; };
          c.send(hello);
        });
        c.on("data", (m) => data(m));
        c.on("close", () => { if (via === "p2p" && !closed) on.onLost(); });
      });
      peer.on("disconnected", () => setTimeout(() => { try { peer.reconnect(); } catch {} }, 1000));
      peer.on("error", (e) => { if (!via && e.type !== "peer-unavailable") relay(); });
    } else relay();
    return {
      send: (x) => !!send && send(x),
      close() { closed = true; clearTimeout(timer); try { peer && peer.destroy(); } catch {} try { mqc && mqc.end(true); } catch {} },
    };
  }
  window.Net = { host, join };
})();
