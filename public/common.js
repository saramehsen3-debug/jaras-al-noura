// أدوات مشتركة: الاتصال اللحظي مع إعادة الاتصال التلقائي
'use strict';

window.Live = function Live(opts) {
  // opts: { url: () => string, onState(st), onStatus(connected:boolean) }
  let es = null;
  let lastMsg = 0;
  let connected = false;
  let backoff = 1000;
  let retryTimer = null;

  function setConnected(v) {
    if (v !== connected) { connected = v; opts.onStatus && opts.onStatus(v); }
  }

  function connect() {
    clearTimeout(retryTimer);
    if (es) { try { es.close(); } catch (_) {} }
    es = new EventSource(opts.url());
    es.addEventListener('state', (e) => {
      lastMsg = Date.now(); backoff = 1000; setConnected(true);
      try { opts.onState(JSON.parse(e.data)); } catch (_) {}
    });
    es.addEventListener('ping', () => { lastMsg = Date.now(); setConnected(true); });
    es.onopen = () => { lastMsg = Date.now(); };
    es.onerror = () => {
      setConnected(false);
      // المتصفح يعيد المحاولة تلقائياً؛ وإذا أغلق الاتصال نهائياً نعيد فتحه بأنفسنا
      if (es.readyState === 2) scheduleRetry();
    };
  }

  function scheduleRetry() {
    clearTimeout(retryTimer);
    retryTimer = setTimeout(connect, backoff);
    backoff = Math.min(backoff * 1.6, 8000);
  }

  // مراقب: إذا لم يصل شيء خلال 35 ثانية (النبضة كل 15) نعتبر الاتصال ميتاً
  setInterval(() => {
    if (Date.now() - lastMsg > 35000) { setConnected(false); connect(); }
  }, 5000);

  // عند العودة للتطبيق (خصوصاً آيفون يوقف الاتصال في الخلفية) أو عودة الإنترنت
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && (Date.now() - lastMsg > 4000 || !connected)) connect();
  });
  window.addEventListener('online', connect);
  window.addEventListener('pageshow', (e) => { if (e.persisted) connect(); });

  connect();
  return { reconnect: connect, isConnected: () => connected };
};

window.uid = function uid() {
  let id = null;
  try { id = localStorage.getItem('jaras_cid'); } catch (_) {}
  if (!id) {
    id = (crypto.randomUUID ? crypto.randomUUID() : (Date.now().toString(36) + Math.random().toString(36).slice(2))).replace(/[^a-zA-Z0-9_-]/g, '');
    try { localStorage.setItem('jaras_cid', id); } catch (_) {}
  }
  return id;
};

window.TEAMS = [
  { id: 'sally',    name: 'سالي',      color: '#E53935', ink: '#ffffff' },
  { id: 'nawal',    name: 'نوال',      color: '#F57C00', ink: '#ffffff' },
  { id: 'jawaher',  name: 'جواهر',     color: '#FBC02D', ink: '#2b1d00' },
  { id: 'salwa',    name: 'سلوى',      color: '#2E9E4F', ink: '#ffffff' },
  { id: 'mona',     name: 'منى',       color: '#00A3B4', ink: '#ffffff' },
  { id: 'albandari',name: 'البندري',   color: '#1E63D6', ink: '#ffffff' },
  { id: 'mama',     name: 'ماما نوره', color: '#8E2DB0', ink: '#ffffff' },
];
window.teamById = (id) => window.TEAMS.find(t => t.id === id);

// صوت قصير بدون ملفات
window.Beep = (function () {
  let ctx = null;
  function ensure() {
    if (!ctx) { try { ctx = new (window.AudioContext || window.webkitAudioContext)(); } catch (_) {} }
    if (ctx && ctx.state === 'suspended') ctx.resume();
    return ctx;
  }
  function tone(freq, dur, when, type, vol) {
    const c = ensure(); if (!c) return;
    const o = c.createOscillator(); const g = c.createGain();
    o.type = type || 'sine'; o.frequency.value = freq;
    const t0 = c.currentTime + (when || 0);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(vol || 0.3, t0 + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    o.connect(g).connect(c.destination); o.start(t0); o.stop(t0 + dur + 0.02);
  }
  return {
    unlock: ensure,
    buzz() { tone(880, 0.18, 0, 'square', 0.25); tone(1320, 0.3, 0.12, 'square', 0.25); },
    win() { [784, 988, 1175, 1568].forEach((f, i) => tone(f, 0.22, i * 0.09, 'triangle', 0.3)); },
    open() { tone(660, 0.12, 0, 'sine', 0.25); tone(990, 0.16, 0.1, 'sine', 0.25); },
  };
})();
