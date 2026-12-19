/* Bangla + English Voice Agent demo (vanilla JS, no build step).
 * STT: Web Speech API (bn-BD / en-US), TTS: speechSynthesis (+ optional server fallback voice).
 * Brain: n8n workflow + free LLM, returns {reply, lang, intent, slots, action}.
 * Everything the visitor says stays in this browser (localStorage) except the text sent to the brain.
 */
(() => {
  'use strict';

  // ------------------------------------------------------------------ config
  const ON_SITE = /(^|\.)saizul\.com$/.test(location.hostname);
  const API = ON_SITE ? '/voice-demo/api' : 'https://n8n.saizul.com/webhook/voice-agent-bn';
  const TTS_FALLBACK = ON_SITE ? '/voice-demo/tts' : 'https://saizul.com/voice-demo/tts';
  const LS = { log: 'va.log', book: 'va.bookings', dnc: 'va.dnc', theme: 'va.theme', lang: 'va.lang' };
  const isTouch = matchMedia('(pointer:coarse)').matches;
  const getSR = () => window.SpeechRecognition || window.webkitSpeechRecognition;
  const hasTTS = 'speechSynthesis' in window;

  // ------------------------------------------------------------------ dom
  const $ = s => document.querySelector(s);
  const el = {
    callBtn: $('#callBtn'), interrupt: $('#interruptBtn'), mute: $('#muteBtn'), pill: $('#statePill'),
    orb: $('#orbWrap'), wave: $('#wave'), timer: $('#timer'), tr: $('#transcript'), empty: $('#emptyTr'),
    form: $('#textForm'), input: $('#textInput'), notice: $('#notice'), langChip: $('#langChip'),
    intentChip: $('#intentChip'), latChip: $('#latChip'), book: $('#bookForm'), bookCard: document.querySelector('.book'),
    bookState: $('#bookState'), sum: $('#summaryCard'), sumBody: $('#sumBody'), sumMeta: $('#sumMeta'),
    outBox: $('#outboundBox'), candSel: $('#candSel'), candInfo: $('#candInfo'), outLang: $('#outLang'),
    callSub: $('#callSub'), toast: $('#toast'), hist: $('#historyDlg'), histList: $('#histList'),
    bookList: $('#bookList'), dncList: $('#dncList'), theme: $('#themeBtn'), suggest: $('#suggest')
  };

  // ------------------------------------------------------------------ state
  const st = {
    dir: 'inbound', inCall: false, phase: 'idle', langPref: 'auto', curLang: 'bn',
    history: [], slots: { name: '', phone: '', ref: '', callback_time: '', topic: '' },
    intents: [], start: 0, timerId: 0, muted: false, booked: false, optOut: false,
    rec: null, recOn: false, recWanted: false, pending: '', pendingTimer: 0, interimEl: null,
    speaking: false, speakText: '', utterQueue: [], endAfterSpeak: false, busy: false, reqId: 0,
    stream: null, analyser: null, audioCtx: null, candidate: null, lastSummary: null, audioEl: null
  };
  let DATA = null;

  const now = () => Date.now();
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const isBn = s => /[\u0980-\u09FF]/.test(s || '');
  const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch (e) { return d; } };
  const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} };

  function toast(msg, ms = 2600) {
    el.toast.textContent = msg; el.toast.classList.add('show');
    clearTimeout(toast.t); toast.t = setTimeout(() => el.toast.classList.remove('show'), ms);
  }
  function notice(html) { if (!html) { el.notice.hidden = true; return; } el.notice.innerHTML = html; el.notice.hidden = false; }

  // ------------------------------------------------------------------ phase / UI state
  const PHASE_TEXT = { idle: 'Ready', ringing: 'Calling…', listening: 'Listening', thinking: 'Thinking', speaking: 'Speaking', ended: 'Call ended', paused: 'Mic muted' };
  function setPhase(p) {
    st.phase = p;
    el.pill.dataset.state = p; el.pill.textContent = PHASE_TEXT[p] || p;
    el.orb.dataset.state = p;
    el.interrupt.disabled = !(st.inCall && p === 'speaking');
  }
  function setCallUI(on) {
    el.callBtn.textContent = on ? 'End call' : (st.dir === 'outbound' ? 'Call candidate' : 'Start call');
    el.callBtn.classList.toggle('danger', on); el.callBtn.classList.toggle('primary', !on);
    document.body.classList.toggle('incall', on);
    if (on && innerWidth < 980) setTimeout(() => el.callBtn.closest('.card').scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
    el.mute.disabled = !on || !getSR(); el.candSel.disabled = on; el.outLang.disabled = on;
    document.querySelectorAll('.tabs button').forEach(b => b.disabled = on);
  }
  function tick() {
    const s = Math.floor((now() - st.start) / 1000);
    el.timer.textContent = String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
  }
  function setLangChip(l) { el.langChip.textContent = 'Language: ' + (l === 'bn' ? 'বাংলা' : 'English'); }

  // ------------------------------------------------------------------ transcript
  function clearEmpty() { if (el.empty) { el.empty.remove(); el.empty = null; } }
  function addMsg(role, text, meta) {
    clearEmpty();
    const d = document.createElement('div');
    d.className = 'msg ' + role;
    d.lang = isBn(text) ? 'bn' : 'en';
    const who = role === 'agent' ? 'Mira' : role === 'user' ? 'You' : '';
    d.innerHTML = (who ? '<span class="who">' + who + '</span>' : '') + '<span class="tx"></span>' + (meta ? '<span class="meta">' + esc(meta) + '</span>' : '');
    d.querySelector('.tx').textContent = text;
    el.tr.appendChild(d); el.tr.scrollTop = el.tr.scrollHeight;
    return d;
  }
  function interimBubble(text) {
    if (!st.interimEl) { st.interimEl = addMsg('user', ''); st.interimEl.classList.add('interim'); }
    st.interimEl.querySelector('.tx').textContent = text;
    el.tr.scrollTop = el.tr.scrollHeight;
  }
  function dropInterim() { if (st.interimEl) { st.interimEl.remove(); st.interimEl = null; } }
  function thinkingBubble() {
    clearEmpty();
    const d = document.createElement('div'); d.className = 'msg agent thinking';
    d.innerHTML = '<span class="who">Mira</span><span class="typing" aria-label="Mira is thinking"><i></i><i></i><i></i></span>';
    el.tr.appendChild(d); el.tr.scrollTop = el.tr.scrollHeight; return d;
  }

  // ------------------------------------------------------------------ booking form
  function fillSlots(s, flash = true) {
    if (!s) return;
    for (const k of Object.keys(st.slots)) {
      const v = (s[k] || '').trim();
      if (v && v !== st.slots[k]) {
        st.slots[k] = v;
        const inp = el.book.elements[k];
        if (inp) { inp.value = v; if (flash) { inp.classList.remove('flash'); void inp.offsetWidth; inp.classList.add('flash'); } }
      }
    }
  }
  el.book.addEventListener('input', e => { if (e.target.name) st.slots[e.target.name] = e.target.value.trim(); });
  el.book.addEventListener('submit', e => {
    e.preventDefault();
    const s = st.slots;
    if (!s.name || !/\d{6,}/.test((s.phone || '').replace(/\D/g, '')) || !s.callback_time) {
      toast('Name, phone and preferred time are needed to book.'); return;
    }
    bookCallback('form');
  });
  function bookCallback(source) {
    if (st.booked) return;
    st.booked = true;
    const list = load(LS.book, []);
    list.unshift({ ts: now(), ...st.slots, source, dir: st.dir });
    save(LS.book, list.slice(0, 50));
    el.bookCard.classList.add('booked'); el.bookState.textContent = 'Booked'; $('#bookBtn').textContent = 'Callback booked'; $('#bookBtn').disabled = true;
    addMsg('sys', 'Callback booked: ' + [st.slots.name, st.slots.phone, st.slots.callback_time, st.slots.topic].filter(Boolean).join(' · '));
    toast('Callback booked (saved in this browser)');
  }
  function resetBooking() {
    st.booked = false; st.slots = { name: '', phone: '', ref: '', callback_time: '', topic: '' };
    el.book.reset(); el.bookCard.classList.remove('booked'); $('#bookBtn').textContent = 'Confirm callback'; $('#bookBtn').disabled = false; el.bookState.textContent = 'Filled by voice';
  }

  // ------------------------------------------------------------------ waveform
  const ctx2d = el.wave.getContext('2d');
  let level = 0, t0 = performance.now();
  function resizeCanvas() {
    const r = el.wave.getBoundingClientRect(), dpr = Math.min(2, window.devicePixelRatio || 1);
    el.wave.width = Math.max(10, r.width * dpr); el.wave.height = Math.max(10, r.height * dpr);
  }
  addEventListener('resize', resizeCanvas); resizeCanvas();
  const buf = new Uint8Array(256);
  function draw(ts) {
    const W = el.wave.width, H = el.wave.height, mid = H / 2, t = (ts - t0) / 1000;
    ctx2d.clearRect(0, 0, W, H);
    let target = 0.04;
    if (st.phase === 'listening') {
      if (st.analyser) {
        st.analyser.getByteTimeDomainData(buf);
        let sum = 0; for (let i = 0; i < buf.length; i++) { const v = (buf[i] - 128) / 128; sum += v * v; }
        target = Math.min(1, Math.sqrt(sum / buf.length) * 5 + 0.06);
      } else target = st.voiceActive ? 0.55 + 0.3 * Math.sin(t * 9) : 0.12;
    } else if (st.phase === 'speaking') target = 0.45 + 0.35 * Math.abs(Math.sin(t * 6.3)) * (0.6 + 0.4 * Math.sin(t * 2.1));
    else if (st.phase === 'thinking') target = 0.18;
    else if (st.phase === 'ringing') target = 0.3 * (Math.sin(t * 12) > 0 ? 1 : 0.2);
    level += (target - level) * 0.18;
    const dark = document.documentElement.dataset.theme === 'dark';
    const colors = { listening: ['#30d158', '#0a84ff'], speaking: ['#0a84ff', '#bf5af2'], thinking: ['#ff9f0a', '#ff375f'], ringing: ['#bf5af2', '#5e5ce6'] }[st.phase] || ['#8a97aa', '#b7c1d1'];
    const g = ctx2d.createLinearGradient(0, 0, W, 0); g.addColorStop(0, colors[0]); g.addColorStop(1, colors[1]);
    const bars = Math.floor(W / (10 * (window.devicePixelRatio || 1))), bw = W / bars;
    ctx2d.fillStyle = g; ctx2d.globalAlpha = dark ? 0.9 : 0.75;
    for (let i = 0; i < bars; i++) {
      const x = i * bw, c = Math.abs(i - bars / 2) / (bars / 2);
      const env = Math.pow(1 - c, 1.4);
      const n = 0.55 + 0.45 * Math.sin(i * 0.9 + t * 7) * Math.sin(i * 0.37 - t * 3.1);
      const h = Math.max(3, env * n * level * H * 0.9);
      const rx = Math.min(bw * 0.32, 4);
      ctx2d.beginPath(); ctx2d.roundRect ? ctx2d.roundRect(x + bw * 0.25, mid - h / 2, bw * 0.5, h, rx) : ctx2d.rect(x + bw * 0.25, mid - h / 2, bw * 0.5, h); ctx2d.fill();
    }
    ctx2d.globalAlpha = 1;
    requestAnimationFrame(draw);
  }
  requestAnimationFrame(draw);

  async function startMeter() {
    if (isTouch || !navigator.mediaDevices?.getUserMedia) return true; // phones: Speech API owns the mic
    try {
      st.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      st.audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      const src = st.audioCtx.createMediaStreamSource(st.stream);
      st.analyser = st.audioCtx.createAnalyser(); st.analyser.fftSize = 512; src.connect(st.analyser);
      return true;
    } catch (e) { return e && (e.name === 'NotAllowedError' || e.name === 'SecurityError') ? false : true; }
  }
  function stopMeter() {
    try { st.stream && st.stream.getTracks().forEach(t => t.stop()); } catch (e) {}
    try { st.audioCtx && st.audioCtx.close(); } catch (e) {}
    st.stream = st.analyser = st.audioCtx = null;
  }
  function ringTone(ms) {
    try {
      const ac = new (window.AudioContext || window.webkitAudioContext)();
      const t = ac.currentTime;
      for (let k = 0; k < Math.ceil(ms / 1500); k++) {
        for (const f of [440, 480]) {
          const o = ac.createOscillator(), g = ac.createGain();
          o.frequency.value = f; g.gain.setValueAtTime(0, t + k * 1.5);
          g.gain.linearRampToValueAtTime(0.05, t + k * 1.5 + 0.03); g.gain.setValueAtTime(0.05, t + k * 1.5 + 0.8);
          g.gain.linearRampToValueAtTime(0, t + k * 1.5 + 0.85);
          o.connect(g).connect(ac.destination); o.start(t + k * 1.5); o.stop(t + k * 1.5 + 0.9);
        }
      }
      setTimeout(() => ac.close(), ms + 500);
    } catch (e) {}
  }

  // ------------------------------------------------------------------ speech recognition
  function recLang() {
    const l = st.langPref === 'auto' ? st.curLang : st.langPref;
    return l === 'en' ? 'en-US' : 'bn-BD';
  }
  function makeRec() {
    const R = getSR(); const r = new R();
    r.lang = recLang(); r.continuous = !isTouch; r.interimResults = true; r.maxAlternatives = 1;
    r.onstart = () => { st.recOn = true; };
    r.onspeechstart = () => { st.voiceActive = true; };
    r.onspeechend = () => { st.voiceActive = false; };
    r.onresult = onResult;
    r.onerror = e => {
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') { st.recWanted = false; micBlocked(); }
      else if (e.error === 'audio-capture') { st.recWanted = false; micBlocked('No microphone found.'); }
      else if (e.error === 'network') { notice('Speech recognition needs an internet connection (Chrome sends audio to its speech service). You can type instead.'); }
      else if (e.error === 'language-not-supported') { notice('This browser cannot recognise ' + r.lang + '. Switch the language or type instead.'); }
    };
    r.onend = () => {
      st.recOn = false; st.voiceActive = false;
      if (st.rec !== r) return;
      // phones end after each phrase: flush what we have
      if (isTouch && st.pending && !st.speaking) flushTurn();
      if (st.inCall && st.recWanted && !st.muted) setTimeout(() => { if (st.rec === r && !st.recOn && st.recWanted && st.inCall) safeStart(r); }, isTouch ? 250 : 120);
    };
    return r;
  }
  function safeStart(r) { try { r.start(); } catch (e) {} }
  function listen() {
    if (!getSR() || !st.inCall || st.muted) { if (st.inCall && !st.busy) setPhase(st.muted ? 'paused' : 'listening'); return; }
    st.recWanted = true;
    const want = recLang();
    if (st.rec && st.rec.lang !== want) { const old = st.rec; st.rec = null; try { old.abort(); } catch (e) {} }
    if (!st.rec) st.rec = makeRec();
    if (!st.recOn) safeStart(st.rec);
    if (!st.speaking && !st.busy) setPhase('listening');
  }
  function stopListening(abort = true) {
    st.recWanted = false;
    const r = st.rec; st.rec = null;
    if (r) { try { abort ? r.abort() : r.stop(); } catch (e) {} }
    st.recOn = false;
  }

  // echo guard: recognised text that is mostly words Mira is saying right now
  function looksLikeEcho(text) {
    if (!st.speaking || !st.speakText) return false;
    const norm = s => s.toLowerCase().replace(/[^\p{L}\p{M}\p{N}\s]/gu, ' ').split(/\s+/).filter(Boolean);
    const said = new Set(norm(st.speakText)), heard = norm(text);
    if (!heard.length) return true;
    const hit = heard.filter(w => said.has(w)).length;
    return hit / heard.length >= 0.5;
  }

  function onResult(e) {
    if (!st.inCall) return;
    let interim = '', fin = '', conf = 1;
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const res = e.results[i];
      if (res.isFinal) { fin += res[0].transcript; conf = Math.min(conf, res[0].confidence || 1); }
      else interim += res[0].transcript;
    }
    const heard = (fin || interim).trim();
    if (!heard) return;
    // barge-in: caller talks over Mira
    if (st.speaking) {
      const words = heard.split(/\s+/).length;
      if (words < 2 || looksLikeEcho(heard)) return;
      bargeIn();
    }
    if (st.busy) return; // ignore talk while waiting for the brain
    if (interim) interimBubble((st.pending + ' ' + interim).trim());
    if (fin) {
      // auto language: English mic heard something it barely understood -> probably Bangla
      if (st.langPref === 'auto' && recLang() === 'en-US' && conf > 0 && conf < 0.35 && !isBn(fin)) {
        dropInterim(); st.pending = ''; st.curLang = 'bn'; listen();
        toast('Switched the mic to বাংলা. Please say that again.'); return;
      }
      st.pending = (st.pending + ' ' + fin.trim()).trim();
      interimBubble(st.pending);
    }
    clearTimeout(st.pendingTimer);
    if (st.pending) st.pendingTimer = setTimeout(flushTurn, isTouch ? 400 : (interim ? 1500 : 850));
  }
  function flushTurn() {
    clearTimeout(st.pendingTimer);
    const text = st.pending.trim(); st.pending = '';
    if (!text) return;
    if (st.interimEl) { st.interimEl.classList.remove('interim'); st.interimEl = null; }
    else addMsg('user', text);
    userTurn(text, true);
  }

  function micBlocked(extra) {
    notice('<b>Microphone is blocked or not available.</b> ' + (extra ? esc(extra) + ' ' : '') +
      'Allow the mic in the address bar (lock icon, then Microphone, then Allow) and press Start call again, or simply type your message below. Mira will still answer aloud.' +
      '<br><span class="bn">মাইক বন্ধ আছে। ব্রাউজারে মাইক্রোফোন Allow করুন, অথবা নিচে লিখে পাঠান।</span>');
    el.input.focus();
    if (st.inCall && !st.speaking && !st.busy) setPhase('paused');
    el.pill.textContent = 'Text mode';
  }

  // ------------------------------------------------------------------ speech synthesis
  let voices = [];
  function loadVoices() { voices = hasTTS ? speechSynthesis.getVoices() : []; }
  if (hasTTS) { loadVoices(); speechSynthesis.onvoiceschanged = loadVoices; }
  function pickVoice(lang) {
    if (!voices.length) loadVoices();
    const pref = lang === 'bn' ? [/^bn[-_]BD/i, /^bn/i] : [/^en[-_]US/i, /^en[-_]GB/i, /^en/i];
    const score = v => (/google|natural|neural|online|enhanced|premium/i.test(v.name) ? 2 : 0) + (/female|samantha|zira|aria|jenny|piya|tanishaa|nabanita/i.test(v.name) ? 1 : 0)
      - (/bad news|bahh|bells|boing|bubbles|cellos|wobble|whisper|zarvox|trinoids|organ|jester|superstar|albert|fred|junior|ralph|kathy|grandma|grandpa|rocko|shelley|flo|eddy|reed|sandy/i.test(v.name) ? 5 : 0);
    for (const re of pref) {
      const list = voices.filter(v => re.test(v.lang)).sort((a, b) => score(b) - score(a));
      if (list.length) return list[0];
    }
    return null;
  }
  function splitSentences(text, max = 160) {
    const parts = text.match(/[^।.!?\n]+[।.!?]*\s*/g) || [text];
    const pieces = [];
    for (const p of parts) {
      if (p.length <= max) { pieces.push(p); continue; }
      // long sentence: break at commas so the first audio starts sooner
      const sub = p.match(/[^,،;]+[,،;]?\s*/g) || [p]; let c = '';
      for (const x of sub) { if ((c + x).length > max && c) { pieces.push(c); c = x; } else c += x; }
      if (c) pieces.push(c);
    }
    const out = []; let cur = '';
    for (const p of pieces) { if ((cur + p).length > max && cur) { out.push(cur.trim()); cur = p; } else cur += p; }
    if (cur.trim()) out.push(cur.trim());
    return out;
  }
  window.__vaSplit = splitSentences;

  // reveal words of the agent bubble while speaking ("streaming" feel)
  function revealer(bubble, text) {
    const tx = bubble.querySelector('.tx');
    const words = text.split(/(\s+)/);
    tx.innerHTML = words.map(w => /\s+/.test(w) ? w : '<span class="w-dim">' + esc(w) + '</span>').join('');
    const spans = [...tx.querySelectorAll('span')];
    let shown = 0;
    return {
      upto(ch) { let acc = 0, k = 0; for (const w of words) { if (!/\s+/.test(w)) { if (acc <= ch) { k++; } } acc += w.length; } this.show(k); },
      show(k) { for (; shown < Math.min(k, spans.length); shown++) spans[shown].classList.remove('w-dim'); },
      all() { this.show(spans.length); }
    };
  }

  function speak(text, lang, bubble) {
    return new Promise(resolve => {
      const rv = bubble ? revealer(bubble, text) : null;
      st.speaking = true; st.speakText = text; setPhase('speaking');
      if (isTouch && getSR()) stopListening(); else listen(); // desktop keeps listening for barge-in
      const done = () => {
        if (!st.speaking) return resolve();
        st.speaking = false; st.speakText = ''; rv && rv.all(); resolve();
      };
      st.stopSpeak = () => {
        try { hasTTS && speechSynthesis.cancel(); } catch (e) {}
        if (st.audioEl) { try { st.audioEl.pause(); } catch (e) {} st.audioEl = null; }
        clearInterval(st.revealTimer); st.speaking = false; st.speakText = ''; rv && rv.all(); resolve();
      };
      const voice = hasTTS && !(lang === 'bn' && $('#bnVoice').value === 'server' && !fallbackVoice.off) ? pickVoice(lang) : null;
      if (voice) {
        try { speechSynthesis.cancel(); } catch (e) {}
        const chunks = splitSentences(text); let offset = 0, idx = 0;
        const next = () => {
          if (!st.speaking) return;
          if (idx >= chunks.length) return done();
          const c = chunks[idx++], base = offset; offset += c.length + 1;
          const u = new SpeechSynthesisUtterance(c);
          u.voice = voice; u.lang = voice.lang; u.rate = lang === 'bn' ? 0.98 : 1.03; u.pitch = 1;
          let gotBoundary = false;
          u.onboundary = ev => { gotBoundary = true; rv && rv.upto(base + (ev.charIndex || 0)); };
          u.onstart = () => {
            // engines without boundary events: reveal by time
            const words = c.split(/\s+/).length, per = (lang === 'bn' ? 430 : 330);
            let k = 0; clearInterval(st.revealTimer);
            st.revealTimer = setInterval(() => { if (gotBoundary) return clearInterval(st.revealTimer); k++; rv && rv.upto(base + Math.round(c.length * Math.min(1, k / words))); if (k >= words) clearInterval(st.revealTimer); }, per);
          };
          u.onend = () => { clearInterval(st.revealTimer); rv && rv.upto(base + c.length); next(); };
          u.onerror = ev => { clearInterval(st.revealTimer); if (ev.error === 'interrupted' || ev.error === 'canceled') return; next(); };
          speechSynthesis.speak(u);
          // Chrome sometimes stalls the queue: nudge it
          setTimeout(() => { if (st.speaking && speechSynthesis.paused) speechSynthesis.resume(); }, 300);
        };
        next();
        return;
      }
      // no local voice for this language: try the free server voice, else show text only
      fallbackVoice(text, lang, rv).then(ok => {
        if (ok) return done();
        if (lang === 'bn' && !speak.warned) {
          speak.warned = true;
          notice('This browser has no Bangla voice, so Mira\'s Bangla replies are shown as text. Chrome on Android and Safari/Chrome on Mac and iPhone include a Bangla voice. <span class="bn">এই ব্রাউজারে বাংলা ভয়েস নেই, তাই উত্তর লেখায় দেখানো হচ্ছে।</span>');
        }
        const ms = Math.min(9000, 600 + text.length * 55); let k = 0; const words = text.split(/\s+/).length;
        clearInterval(st.revealTimer);
        st.revealTimer = setInterval(() => { k++; rv && rv.show(k); if (k >= words) clearInterval(st.revealTimer); }, ms / words);
        setTimeout(done, ms);
      });
    });
  }
  // free server voice (open-source VITS Bangla model) for browsers without a Bangla voice.
  // Sentences are fetched ahead so the next one is ready while the current one plays.
  async function fallbackVoice(text, lang, rv) {
    if (fallbackVoice.off || lang !== 'bn') return false;
    const parts = splitSentences(text, 70);
    const get = t => {
      const ctl = new AbortController(); const tm = setTimeout(() => ctl.abort(), 15000);
      return fetch(TTS_FALLBACK + '?lang=bn&text=' + encodeURIComponent(t.slice(0, 400)), { signal: ctl.signal })
        .then(r => (r.ok && /audio/.test(r.headers.get('content-type') || '')) ? r.blob() : null)
        .catch(() => null).finally(() => clearTimeout(tm));
    };
    let next = get(parts[0]), offset = 0;
    for (let i = 0; i < parts.length; i++) {
      const blob = await next;
      if (!blob) { if (i === 0) fallbackVoice.off = true; return i > 0; }
      if (!st.speaking) return true;
      next = i + 1 < parts.length ? get(parts[i + 1]) : null;
      const url = URL.createObjectURL(blob), base = offset, len = parts[i].length; offset += len + 1;
      const ok = await new Promise(res => {
        const a = new Audio(url); st.audioEl = a;
        a.ontimeupdate = () => { if (a.duration && rv) rv.upto(base + Math.round(len * a.currentTime / a.duration)); };
        a.onended = () => res(true); a.onerror = () => res(false);
        a.play().catch(() => res(false));
      });
      URL.revokeObjectURL(url); st.audioEl = null;
      if (!ok || !st.speaking) return true;
    }
    return true;
  }
  function bargeIn() {
    if (!st.speaking) return;
    st.stopSpeak && st.stopSpeak();
    st.endAfterSpeak = false;
    addMsg('sys', 'You interrupted Mira');
    setPhase('listening'); listen();
  }

  // ------------------------------------------------------------------ brain
  async function callBrain(body, timeoutMs = 25000) {
    const ctl = new AbortController(); const tm = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const r = await fetch(API, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: ctl.signal });
      const j = await r.json().catch(() => ({ ok: false, code: 'HTTP_' + r.status }));
      return j;
    } catch (e) { return { ok: false, code: e.name === 'AbortError' ? 'TIMEOUT' : 'NETWORK' }; }
    finally { clearTimeout(tm); }
  }
  const ERR = {
    RATE_HOUR: ['This public demo reached its hourly free-AI limit. Please try again later.', 'ডেমোর ঘণ্টাভিত্তিক সীমা শেষ, একটু পরে চেষ্টা করুন।'],
    RATE_DAY: ['This public demo reached its daily free-AI limit. Please try again tomorrow.', 'আজকের সীমা শেষ, আগামীকাল চেষ্টা করুন।'],
    TIMEOUT: ['The free AI model is slow right now. Please say that again.', 'ফ্রি AI মডেল এখন ধীর। আবার বলুন, প্লিজ।'],
    NETWORK: ['I could not reach the server. Check your connection and try again.', 'সার্ভারে পৌঁছানো যাচ্ছে না। ইন্টারনেট দেখে আবার চেষ্টা করুন।'],
    DEFAULT: ['Sorry, the free AI model is busy. Please say that again.', 'দুঃখিত, ফ্রি AI মডেল এখন ব্যস্ত। আবার বলুন, প্লিজ।']
  };

  async function userTurn(text, spoken) {
    if (!text) return;
    if (!st.inCall) await startCall({ silent: true });
    if (st.busy) return;
    const lang = st.langPref === 'auto' ? (isBn(text) ? 'bn' : 'en') : st.langPref;
    if (st.langPref === 'auto') st.curLang = lang;
    setLangChip(lang);
    st.history.push({ role: 'user', text, lang, ts: now() });
    st.busy = true; setPhase('thinking');
    const think = thinkingBubble();
    const myId = ++st.reqId, t = now();
    const res = await callBrain({ mode: 'chat', direction: st.dir, history: st.history.map(m => ({ role: m.role, text: m.text })),
      slots: st.slots, lang, lang_lock: st.langPref === 'auto' ? '' : st.langPref, candidate_ref: st.candidate ? st.candidate.ref : '' });
    if (myId !== st.reqId || !st.inCall) { think.remove(); st.busy = false; return; }
    think.remove(); st.busy = false;
    const ms = now() - t;
    let reply, rlang, action = 'none';
    if (res && res.ok && res.reply) {
      reply = res.reply; rlang = res.lang || (isBn(reply) ? 'bn' : 'en'); action = res.action || 'none';
      el.intentChip.textContent = 'Intent: ' + (res.intent || 'other').replace(/_/g, ' ');
      st.intents.push(res.intent || 'other');
      fillSlots(res.slots);
    } else {
      const m = ERR[res && res.code] || ERR.DEFAULT; rlang = lang; reply = lang === 'bn' ? m[1] : m[0];
    }
    el.latChip.textContent = 'AI: ' + (ms / 1000).toFixed(1) + 's';
    st.history.push({ role: 'agent', text: reply, lang: rlang, ts: now() });
    if (st.langPref === 'auto') st.curLang = rlang;
    setLangChip(rlang);
    const bubble = addMsg('agent', '', (ms / 1000).toFixed(1) + 's');
    if (action === 'callback_booked') bookCallback('voice');
    if (action === 'opt_out') optOut();
    st.endAfterSpeak = action === 'opt_out' || action === 'end_call';
    await speak(reply, rlang, bubble);
    if (!st.inCall) return;
    if (st.endAfterSpeak) { st.endAfterSpeak = false; await sleep(300); return endCall(); }
    listen();
  }

  function optOut() {
    st.optOut = true;
    const list = load(LS.dnc, []);
    const key = (st.candidate && st.candidate.ref) || st.slots.ref || st.slots.phone || 'this browser';
    if (!list.find(x => x.key === key)) list.unshift({ key, name: (st.candidate && st.candidate.name) || st.slots.name || '', ts: now() });
    save(LS.dnc, list.slice(0, 50));
    addMsg('sys', 'Opt-out recorded: ' + key + ' will not be called again.');
  }

  // ------------------------------------------------------------------ call lifecycle
  function greeting() {
    const A = DATA ? DATA.agency : { name_bn: 'স্যাম্পল ওভারসিজ ক্যারিয়ার্স', name_en: 'Sample Overseas Careers' };
    if (st.dir === 'outbound') {
      const c = st.candidate; const bn = el.outLang.value === 'bn';
      return bn
        ? { lang: 'bn', text: `আসসালামু আলাইকুম, আমি স্যাম্পল ওভারসিজ ক্যারিয়ার্স থেকে এআই সহকারী মীরা বলছি। এই কলটি এআই-চালিত এবং মান উন্নয়নের জন্য লগ হতে পারে, কল বন্ধ করতে চাইলে "বন্ধ করুন" বলুন। আমি কি ${c.name_bn}-এর সাথে কথা বলছি? একটি জরুরি রিমাইন্ডার: ${c.reminder_bn} কোনো প্রশ্ন আছে?` }
        : { lang: 'en', text: `Hello, this is Mira, the AI assistant from Sample Overseas Careers. This call is AI-assisted and may be logged for quality. Say stop any time to opt out. Am I speaking with ${c.name}? A quick reminder: ${c.reminder} Do you have any questions?` };
    }
    const l = st.langPref === 'en' ? 'en' : 'bn';
    return l === 'bn'
      ? { lang: 'bn', text: 'আসসালামু আলাইকুম! স্যাম্পল ওভারসিজ ক্যারিয়ার্সে আপনাকে স্বাগতম, আমি এআই সহকারী মীরা। এই কলটি এআই-চালিত এবং মান উন্নয়নের জন্য লগ হতে পারে। কাজের অবস্থা, কাগজপত্র, ভিসা বা কলব্যাক, কী জানতে চান? ইংলিশেও বলতে পারেন।' }
      : { lang: 'en', text: 'Hello, and welcome to Sample Overseas Careers. I am Mira, the AI assistant. This call is AI-assisted and may be logged for quality, and you can say stop at any time. How can I help: job status, documents, visa steps or a callback?' };
  }

  async function startCall(opts = {}) {
    if (st.inCall) return;
    if (st.dir === 'outbound') {
      st.candidate = DATA && DATA.candidates.find(c => c.ref === el.candSel.value);
      if (!st.candidate) { toast('Choose a candidate first.'); return; }
      const dnc = load(LS.dnc, []);
      if (dnc.find(x => x.key === st.candidate.ref)) {
        notice('<b>Blocked:</b> ' + esc(st.candidate.name) + ' opted out earlier, so the agent will not call this number. (Clear it in Call log.)');
        return;
      }
    } else st.candidate = null;
    notice('');
    if (hasTTS) { try { speechSynthesis.cancel(); speechSynthesis.speak(new SpeechSynthesisUtterance('')); } catch (e) {} } // unlock audio on iOS
    el.sum.hidden = true;
    el.tr.querySelectorAll('.msg').forEach(m => m.remove());
    resetBooking();
    Object.assign(st, { inCall: true, history: [], intents: [], start: now(), muted: false, optOut: false, endAfterSpeak: false, busy: false, pending: '' });
    st.curLang = st.dir === 'outbound' ? el.outLang.value : (st.langPref === 'en' ? 'en' : 'bn');
    el.intentChip.textContent = 'Intent: —'; el.latChip.textContent = 'AI: —'; setLangChip(st.curLang);
    el.mute.textContent = 'Mute mic'; el.mute.setAttribute('aria-pressed', 'false');
    setCallUI(true);
    clearInterval(st.timerId); st.timerId = setInterval(tick, 500); tick();
    if (st.dir === 'outbound') {
      fillSlots({ name: st.candidate.name, phone: st.candidate.phone, ref: st.candidate.ref }, false);
      addMsg('sys', 'Calling ' + st.candidate.name + ' (' + st.candidate.phone + ')…');
      setPhase('ringing'); ringTone(3000); await sleep(3200);
      if (!st.inCall) return;
      addMsg('sys', 'Candidate answered. You are now the candidate.');
    }
    let micOk = true;
    if (!getSR()) {
      micOk = false;
      notice('Voice input needs Chrome or Edge (desktop) or Chrome on Android. This browser can still play Mira\'s voice: type your messages below.<br><span class="bn">ভয়েস ইনপুটের জন্য Chrome বা Edge ব্যবহার করুন, অথবা নিচে লিখে পাঠান।</span>');
    } else if (!(await startMeter())) { micOk = false; micBlocked(); }
    if (!st.inCall) return;
    if (opts.silent) { if (micOk) listen(); else setPhase('paused'); return; }
    const g = greeting();
    st.history.push({ role: 'agent', text: g.text, lang: g.lang, ts: now() });
    const b = addMsg('agent', '');
    await speak(g.text, g.lang, b);
    if (!st.inCall) return;
    if (micOk) listen(); else setPhase('paused');
  }

  async function endCall() {
    if (!st.inCall) return;
    st.inCall = false; st.reqId++;
    clearTimeout(st.pendingTimer);
    if (st.pending) { addMsg('user', st.pending); st.history.push({ role: 'user', text: st.pending, ts: now() }); st.pending = ''; }
    dropInterim();
    st.stopSpeak && st.speaking && st.stopSpeak();
    stopListening(); stopMeter();
    clearInterval(st.timerId);
    setPhase('ended'); setCallUI(false);
    el.thinking = null; el.tr.querySelectorAll('.thinking').forEach(n => n.remove());
    const durMs = now() - st.start;
    addMsg('sys', 'Call ended · ' + el.timer.textContent);
    const userTurns = st.history.filter(m => m.role === 'user').length;
    const rec = { id: 'c' + now(), ts: st.start, dir: st.dir, dur: Math.round(durMs / 1000), turns: st.history.length,
      lang: st.curLang, slots: { ...st.slots }, booked: st.booked, optOut: st.optOut, history: st.history.slice(-30), summary: null,
      candidate: st.candidate ? st.candidate.ref : '' };
    if (!userTurns) { saveLog(rec); setTimeout(() => setPhase('idle'), 1500); return; }
    showSummaryLoading();
    const res = await callBrain({ mode: 'summary', direction: st.dir, history: st.history.map(m => ({ role: m.role, text: m.text })), slots: st.slots }, 30000);
    const sum = res && res.ok && res.summary ? res.summary : localSummary();
    rec.summary = sum; saveLog(rec); renderSummary(sum, rec);
    setTimeout(() => { if (!st.inCall) setPhase('idle'); }, 1500);
  }

  function localSummary() {
    const s = st.slots, last = st.intents[st.intents.length - 1] || 'other';
    return { intent: last.replace(/_/g, ' '), language: st.history.some(m => isBn(m.text)) ? (st.history.some(m => m.role === 'user' && !isBn(m.text)) ? 'Mixed' : 'Bangla') : 'English',
      candidate: { name: s.name, ref: s.ref, phone: s.phone }, details: st.history.filter(m => m.role === 'user').slice(-4).map(m => m.text.slice(0, 120)),
      callback: { booked: st.booked, time: s.callback_time, topic: s.topic }, opt_out: st.optOut,
      next_step: st.booked ? 'Counsellor calls back at the booked time.' : 'No action needed.', sentiment: 'neutral',
      summary_en: 'Summary generated locally (the AI summary service was busy).', summary_bn: '' };
  }
  function showSummaryLoading() {
    el.sum.hidden = false; el.sumMeta.textContent = 'Writing summary…';
    el.sumBody.innerHTML = '<div class="skeleton" style="width:70%"></div><div class="skeleton"></div><div class="skeleton" style="width:55%"></div>';
    el.sum.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }
  function renderSummary(s, rec) {
    st.lastSummary = { s, rec };
    el.sum.hidden = false;
    el.sumMeta.textContent = (rec.dir === 'outbound' ? 'Outbound' : 'Inbound') + ' · ' + fmtDur(rec.dur) + ' · ' + new Date(rec.ts).toLocaleString();
    const c = s.candidate || {}, cb = s.callback || {};
    const kv = (k, v) => '<div class="kv"><b>' + esc(k) + '</b><span>' + (v || '—') + '</span></div>';
    el.sumBody.innerHTML =
      '<div class="sum-grid">' +
      kv('Intent', esc(s.intent)) + kv('Language', esc(s.language)) +
      kv('Caller', esc([c.name, c.ref, c.phone].filter(Boolean).join(' · '))) +
      kv('Callback', cb.booked ? 'Booked · ' + esc([cb.time, cb.topic].filter(Boolean).join(' · ')) : 'Not booked') +
      kv('Sentiment', '<span class="badge ' + esc(s.sentiment) + '">' + esc(s.sentiment || 'neutral') + '</span>') +
      kv('Opt-out', s.opt_out ? 'Yes, do not call' : 'No') +
      '</div>' +
      (s.details && s.details.length ? '<ul>' + s.details.map(d => '<li>' + esc(d) + '</li>').join('') + '</ul>' : '') +
      '<p><b>Next step:</b> ' + esc(s.next_step || '—') + '</p>' +
      '<p>' + esc(s.summary_en || '') + '</p>' + (s.summary_bn ? '<p class="bn" lang="bn">' + esc(s.summary_bn) + '</p>' : '');
    el.sum.focus({ preventScroll: true });
    el.sum.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }
  const fmtDur = s => Math.floor(s / 60) + 'm ' + (s % 60) + 's';
  function saveLog(rec) { const l = load(LS.log, []); l.unshift(rec); save(LS.log, l.slice(0, 30)); }

  // ------------------------------------------------------------------ history dialog
  function renderHistory() {
    const log = load(LS.log, []), books = load(LS.book, []), dnc = load(LS.dnc, []);
    el.histList.innerHTML = log.length ? log.map(r => {
      const s = r.summary;
      return '<div class="log-item"><b>' + (r.dir === 'outbound' ? 'Outbound' : 'Inbound') + '</b> · ' + esc(new Date(r.ts).toLocaleString()) + ' · ' + fmtDur(r.dur) + ' · ' + r.turns + ' turns' +
        (s ? '<br>' + esc(s.intent || '') + (s.summary_en ? ': ' + esc(s.summary_en) : '') : '<br><span class="muted">No conversation</span>') +
        (r.booked ? '<br><span class="muted">Callback booked</span>' : '') + '</div>';
    }).join('') : '<p class="muted small">No calls yet.</p>';
    el.bookList.innerHTML = books.length ? books.map(b => '<div class="log-item"><b>' + esc(b.name) + '</b> · ' + esc(b.phone) + ' · ' + esc(b.callback_time) + (b.topic ? ' · ' + esc(b.topic) : '') + '</div>').join('') : '<p class="muted small">No bookings yet.</p>';
    el.dncList.innerHTML = dnc.length ? dnc.map(d => '<div class="log-item"><b>' + esc(d.key) + '</b> ' + esc(d.name) + ' · ' + esc(new Date(d.ts).toLocaleDateString()) + '</div>').join('') : '<p class="muted small">Nobody opted out.</p>';
  }
  $('#historyBtn').addEventListener('click', () => { renderHistory(); el.hist.showModal ? el.hist.showModal() : el.hist.setAttribute('open', ''); });
  $('#closeHist').addEventListener('click', () => el.hist.close());
  $('#clearHist').addEventListener('click', () => { [LS.log, LS.book, LS.dnc].forEach(k => localStorage.removeItem(k)); renderHistory(); toast('Local call data cleared'); });

  // ------------------------------------------------------------------ controls
  el.callBtn.addEventListener('click', () => st.inCall ? endCall() : startCall());
  el.interrupt.addEventListener('click', () => { if (st.speaking) { bargeIn(); } });
  el.mute.addEventListener('click', () => {
    st.muted = !st.muted;
    el.mute.textContent = st.muted ? 'Unmute mic' : 'Mute mic'; el.mute.setAttribute('aria-pressed', String(st.muted));
    if (st.muted) { stopListening(); if (!st.speaking && !st.busy) setPhase('paused'); } else listen();
  });
  addEventListener('keydown', e => {
    if (e.code === 'Space' && st.speaking && !/input|select|textarea|button/i.test(document.activeElement.tagName)) { e.preventDefault(); bargeIn(); }
  });
  el.form.addEventListener('submit', e => {
    e.preventDefault();
    const t = el.input.value.trim(); if (!t) return;
    if (st.busy) { toast('Mira is still thinking…'); return; }
    el.input.value = '';
    if (st.speaking) st.stopSpeak && st.stopSpeak();
    st.pending = ''; dropInterim();
    addMsg('user', t); userTurn(t, false);
  });
  el.suggest.addEventListener('click', e => {
    const b = e.target.closest('.sugg'); if (!b) return;
    if (st.busy) { toast('Mira is still thinking…'); return; }
    if (st.speaking) st.stopSpeak && st.stopSpeak();
    const t = b.dataset.say; addMsg('user', t); userTurn(t, false);
  });
  document.querySelectorAll('#langSeg button').forEach(b => b.addEventListener('click', ev => {
    st.langPref = b.dataset.lang; save(LS.lang, st.langPref);
    document.querySelectorAll('#langSeg button').forEach(x => x.setAttribute('aria-checked', String(x === b)));
    if (st.langPref !== 'auto') st.curLang = st.langPref;
    if (st.inCall && !st.speaking && !st.busy) listen();
    if (ev.isTrusted) toast(st.langPref === 'auto' ? 'Auto: Mira follows the language of your last sentence' : 'Microphone language: ' + (st.langPref === 'bn' ? 'বাংলা' : 'English'));
  }));
  document.querySelectorAll('.tabs button').forEach(b => b.addEventListener('click', () => {
    if (st.inCall) return;
    st.dir = b.dataset.dir;
    document.querySelectorAll('.tabs button').forEach(x => x.setAttribute('aria-selected', String(x === b)));
    el.outBox.hidden = st.dir !== 'outbound';
    el.suggest.hidden = st.dir === 'outbound';
    el.callSub.textContent = st.dir === 'outbound' ? 'Outbound reminder call (simulated, no real phone call)' : 'Sample Overseas Careers (demo agency)';
    setCallUI(false);
  }));
  $('#newCall').addEventListener('click', () => { el.sum.hidden = true; startCall(); });
  $('#copySum').addEventListener('click', async () => {
    if (!st.lastSummary) return;
    const { s, rec } = st.lastSummary, c = s.candidate || {}, cb = s.callback || {};
    const txt = ['Call summary (' + rec.dir + ', ' + fmtDur(rec.dur) + ')', 'Intent: ' + s.intent, 'Language: ' + s.language,
      'Caller: ' + [c.name, c.ref, c.phone].filter(Boolean).join(', '), 'Callback: ' + (cb.booked ? cb.time + ' ' + cb.topic : 'not booked'),
      ...(s.details || []).map(d => '- ' + d), 'Next step: ' + s.next_step, s.summary_en, s.summary_bn].filter(Boolean).join('\n');
    try { await navigator.clipboard.writeText(txt); toast('Summary copied'); } catch (e) { toast('Copy failed'); }
  });
  el.theme.addEventListener('click', () => {
    const dark = document.documentElement.dataset.theme !== 'dark';
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    el.theme.textContent = dark ? 'Light' : 'Dark'; el.theme.setAttribute('aria-pressed', String(dark));
    localStorage.setItem(LS.theme, dark ? 'dark' : 'light');
    document.querySelector('meta[name=theme-color]').content = dark ? '#0a0f1a' : '#f3f6fb';
  });
  if (document.documentElement.dataset.theme === 'dark') { el.theme.textContent = 'Light'; el.theme.setAttribute('aria-pressed', 'true'); }
  addEventListener('pagehide', () => { try { hasTTS && speechSynthesis.cancel(); } catch (e) {} });

  // ------------------------------------------------------------------ boot
  const bnSel = $('#bnVoice'); bnSel.value = load('va.bnvoice', 'auto') === 'server' ? 'server' : 'auto';
  bnSel.addEventListener('change', () => { save('va.bnvoice', bnSel.value); fallbackVoice.off = false; });
  const savedLang = load(LS.lang, 'auto');
  if (['auto', 'bn', 'en'].includes(savedLang) && savedLang !== 'auto') document.querySelector('#langSeg button[data-lang=' + savedLang + ']').click();
  fetch('assets/sample-data.json').then(r => r.json()).then(d => {
    DATA = d;
    el.candSel.innerHTML = d.candidates.map(c => '<option value="' + esc(c.ref) + '">' + esc(c.name + ' · ' + c.ref + ' · ' + c.country) + '</option>').join('');
    const info = () => { const c = d.candidates.find(x => x.ref === el.candSel.value); el.candInfo.textContent = c ? c.job + ', ' + c.country + '. Reminder: ' + c.reminder : ''; };
    el.candSel.addEventListener('change', info); info();
  }).catch(() => {});
  if (!getSR()) notice('Voice input works in Chrome or Edge (desktop) and Chrome on Android. In this browser you can type and still hear Mira.<br><span class="bn">ভয়েস ইনপুটের জন্য Chrome বা Edge ব্যবহার করুন, অথবা লিখে পাঠান।</span>');
  window.__va = st; // for debugging in the console
})();
