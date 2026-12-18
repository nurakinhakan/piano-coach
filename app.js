'use strict';
// ---------- saf mantık (testli) ----------
const SOL = ['Do', 'Do♯', 'Re', 'Re♯', 'Mi', 'Fa', 'Fa♯', 'Sol', 'Sol♯', 'La', 'La♯', 'Si'];
const SOLL = { C: 'Do', D: 'Re', E: 'Mi', F: 'Fa', G: 'Sol', A: 'La', B: 'Si' };
const LET = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const STEP = { C: 0, D: 1, E: 2, F: 3, G: 4, A: 5, B: 6 };
const NOTE_RE = /^([A-G])([#b]?)(\d)$/;

function midiOf(n) { const x = NOTE_RE.exec(n); return 12 * (+x[3] + 1) + LET[x[1]] + (x[2] === '#' ? 1 : x[2] === 'b' ? -1 : 0); }
function lab(n) { const x = NOTE_RE.exec(n); return SOLL[x[1]] + (x[2] === '#' ? '♯' : x[2] === 'b' ? '♭' : '') + x[3]; }
function labM(m) { return SOL[m % 12] + (Math.floor(m / 12) - 1); }
function num(s) { if (s === undefined) return 1; const p = s.split('/'); return p[1] ? p[0] / p[1] : +s; }
// "C4 E4:2 r:.5" -> notalar (r = es). b: vuruş, t: başlangıç vuruşu
function parse(seq) {
  let t = 0; const notes = [];
  for (const tok of seq.trim().split(/\s+/)) {
    const [n, b] = tok.split(':'); const d = num(b);
    if (n !== 'r') notes.push({ n, m: midiOf(n), b: d, t });
    t += d;
  }
  return { notes, total: t };
}

// YIN perde bulucu. Varsayılan 90-1100 Hz (Fa♯2-Do6), buf: son 2048 örnek. Hz ya da null.
function detectPitch(buf, sampleRate, minHz = 90, maxHz = 1100) { return yinCore(buf, sampleRate, minHz, maxHz).hz; }
function yinCore(buf, sampleRate, minHz, maxHz) {
  let energy = 0;
  for (const v of buf) energy += v * v;
  if (Math.sqrt(energy / buf.length) < 0.0007) return { hz: null, d: 1 };
  const min = Math.floor(sampleRate / maxHz), max = Math.ceil(sampleRate / minHz), size = buf.length - max - 1;
  const d = [1];
  for (let tau = 1, sum = 0; tau <= max + 1; tau++) {
    let diff = 0;
    for (let i = 0; i < size; i++) diff += (buf[i] - buf[i + tau]) ** 2;
    sum += diff;
    d[tau] = sum ? diff * tau / sum : 1;
  }
  for (let t = min; t <= max; t++) {
    if (d[t] >= 0.15) continue;
    while (t < max && d[t + 1] < d[t]) t++;
    const a = d[t - 1], b = d[t], c = d[t + 1], curve = a - 2 * b + c;
    return { hz: sampleRate / (t + (curve ? (a - c) / (2 * curve) : 0)), d: b };
  }
  return { hz: null, d: 1 };
}
// Bir vuruş = bir nota. Aynı nota ancak gerçek sessizlik ya da yeni ses artışından sonra tekrar sayılır.
// shortcut: sabit ses/kare eşikleri; gerçek klavyede nota ikilenir ya da kaçarsa ayarla.
function createNoteGate() {
  let candidate = null, count = 0, last = null, age = 0, low = 0, struck = 0, quiet = 0;
  return (midi, rms) => {
    quiet = rms < 0.0004 ? quiet + 1 : 0;
    if (quiet >= 10) last = null;
    if (last !== null) {
      if (++age <= 4) low = rms;
      else if (struck) { if (--struck === 0) low = rms; }
      else if (rms >= low * 1.4 && rms >= 0.001) { struck = 8; count = 0; }
      else low = Math.min(low, rms);
    }
    if (midi !== candidate) { candidate = midi; count = 0; }
    if (midi === null || ++count < 3) return null;
    // yeni vuruş yoksa aynı nota ya da oktavı, eski sesin sönmesidir
    if (last !== null && !struck && (midi === last || (Math.abs(midi - last) === 12 && age > 10))) return null;
    last = midi; age = 0; low = rms; struck = 0;
    return midi;
  };
}
// Alçak notalar (60-95 Hz) 4096 örneklik pencere ister. Normal aşama bunların harmoniğini görürse alçak sonuç kazanır.
function detectPitchLow(buf4096, sampleRate) {
  const H = yinCore(buf4096.subarray(buf4096.length - 2048), sampleRate, 90, 1100), L = yinCore(buf4096, sampleRate, 60, 95);
  if (!L.hz) return H.hz;
  if (!H.hz) return L.hz;
  const r = H.hz / L.hz, n = Math.round(r);
  // shortcut: eşik (0.08) sentetik sesle; gerçek klavye kaydıyla ayarla
  return H.d > 0.08 && n >= 2 && n <= 5 && Math.abs(r - n) < 0.04 * n ? L.hz : H.hz;
}
// Hann pencereli, 16384'e sıfırla doldurulmuş FFT genlikleri.
function spectrum(buf) {
  const N = 16384, re = new Float64Array(N), im = new Float64Array(N), n = Math.min(buf.length, 4096), off = buf.length - n;
  for (let i = 0; i < n; i++) re[i] = buf[off + i] * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / (n - 1)));
  for (let i = 1, j = 0; i < N; i++) { let b = N >> 1; for (; j & b; b >>= 1) j ^= b; j ^= b; if (i < j) { [re[i], re[j]] = [re[j], re[i]]; } }
  for (let len = 2; len <= N; len <<= 1) {
    const a = -2 * Math.PI / len, wr = Math.cos(a), wi = Math.sin(a);
    for (let i = 0; i < N; i += len) for (let k = 0, cr = 1, ci = 0; k < len / 2; k++) {
      const u = i + k, v = u + len / 2, tr = re[v] * cr - im[v] * ci, ti = re[v] * ci + im[v] * cr;
      re[v] = re[u] - tr; im[v] = im[u] - ti; re[u] += tr; im[u] += ti;
      const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t;
    }
  }
  const mag = new Float64Array(N / 2); for (let k = 1; k < N / 2; k++) mag[k] = Math.hypot(re[k], im[k]);
  return mag;
}
// En güçlü n tepe: [[Hz, göreli seviye]]. Yalnız kayıt için.
function topPeaks(buf, sr, count = 5) {
  const mag = spectrum(buf), N = 2 * mag.length; let mx = 0;
  for (let k = 1; k < mag.length && k * sr / N < 3000; k++) if (mag[k] > mx) mx = mag[k];
  const peaks = [];
  for (let k = 2; k < mag.length - 1 && k * sr / N < 3000; k++) if (mag[k] > mag[k - 1] && mag[k] >= mag[k + 1] && mag[k] > 0.05 * mx) peaks.push([k * sr / N, mag[k] / mx]);
  return peaks.sort((a, b) => b[1] - a[1]).slice(0, count).sort((a, b) => a[0] - b[0]);
}
// Küçük klavye hoparlörü alçak notada ana sesi vermez; YIN 2. ya da 3. harmoniği seçebilir (Do3 -> Sol4).
// Bulunan nota m0'ın bir/oktav/oniki+yedi/iki oktav altı, harmonik toplamıyla daha iyi açıklanıyorsa onu seç.
// shortcut: 1.25 eşiği sentetik sesle; gerçek klavye kaydıyla ayarla.
function refineMidi(buf, sr, m0) {
  const mag = spectrum(buf), N = 2 * mag.length;
  const E = f => { const lo = Math.max(1, Math.floor(f * 0.97 * N / sr)), hi = Math.min(mag.length - 1, Math.ceil(f * 1.03 * N / sr)); let m = 0; for (let k = lo; k <= hi; k++) if (mag[k] > m) m = mag[k]; return m; };
  let ref = 0; for (let k = 1; k < mag.length && k * sr / N < 3000; k++) if (mag[k] > ref) ref = mag[k];
  if (!ref) return m0;
  const score = m => { const f = 440 * Math.pow(2, (m - 69) / 12); let s = 0; for (let k = 1; k <= 6 && f * k < 3000; k++) s += Math.sqrt(E(f * k) / ref); return s; };
  let best = m0, bs = score(m0);
  for (const d of [12, 19, 24]) { const c = m0 - d; if (c < 36) continue; const sc = score(c); if (sc > bs * 1.25) { best = c; bs = sc; } }
  return best;
}
const hzToMidi = f => Math.round(69 + 12 * Math.log2(f / 440));

// ---------- içerik ----------
// g: grup, bar: ölçü vuruşu, pick: kaçırılan ilk vuruş, bpm: dörtlük/dk
const L = (g, title, sub, seq, o = {}) => ({ g, title, sub, seq, bpm: 60, bar: 4, ...o });
const ITEMS = [
  L('Başlangıç', 'Orta Do', 'Sağ elin başparmağı Orta Do\'da (C4).', 'C4:2 D4:2 E4:2 D4:2 C4:4'),
  L('Başlangıç', 'Beş parmak', 'Parmaklar 1-2-3-4-5 ile Do–Sol.', 'C4 D4 E4 F4 G4 F4 E4 D4 C4:4'),
  L('Başlangıç', 'Atlamalı beş parmak', 'Komşu olmayan tuşlara bak, parmağı önceden hazırla.', 'C4 E4 D4 F4 E4 G4 F4 E4 D4:2 C4:2'),
  L('Başlangıç', 'Sol el: Do–Sol', 'Bas anahtarı: sol elin 5. parmağı Do3\'te.', 'C3 D3 E3 F3 G3 F3 E3 D3 C3:4', { clef: 'b' }),
  L('Başlangıç', 'Sol el karışık', 'Sol elde atlama; bas anahtarında okumayı alıştır.', 'G3 F3 E3 D3 C3 E3 G3:2 C3:4', { clef: 'b' }),
  L('Başlangıç', 'Ritim: tek nota', 'Aynı tuşa vur; uzun notayı içinden say. Tempo modunu dene.', 'C4 C4 C4:2 C4 C4 C4:2 C4:.5 C4:.5 C4:.5 C4:.5 C4:2 C4:4'),
  L('Başlangıç', 'Mary\'nin Kuzusu', 'İlk parçan. Sadece Mi-Re-Do-Sol.', 'E4 D4 C4 D4 E4 E4 E4:2 D4 D4 D4:2 E4 G4 G4:2 E4 D4 C4 D4 E4 E4 E4 E4 D4 D4 E4 D4 C4:4', { g: 'Parçalar' }),
  L('Başlangıç', 'Küçük Yıldız', 'Do ile Sol arası atlama, sonra La.', 'C4 C4 G4 G4 A4 A4 G4:2 F4 F4 E4 E4 D4 D4 C4:2 G4 G4 F4 F4 E4 E4 D4:2 G4 G4 F4 F4 E4 E4 D4:2 C4 C4 G4 G4 A4 A4 G4:2 F4 F4 E4 E4 D4 D4 C4:2', { g: 'Parçalar' }),
  L('Orta', 'Tam oktav', 'Başparmağı altından geçir: 1-2-3, 1-2-3-4-5.', 'C4 D4 E4 F4 G4 A4 B4 C5:2 B4 A4 G4 F4 E4 D4 C4:2'),
  L('Orta', 'Nota okuma: arpej', 'Dizek üstünde yukarı-aşağı sıçra.', 'C4 G4 E4 C5 G4 E4 C4:2 D4 A4 F4 D5 A4 F4 D4:2'),
  L('Orta', 'Sol el: alçak oktav', 'Alçak notalar; sol el kolunu rahat bırak.', 'C3 G3 C4 G3 E3 C3 G2 C3:2', { clef: 'b' }),
  L('Orta', 'Sekizlik notalar', 'Notalar iki kat hızlı; tek tek, eşit vur.', 'C4:.5 D4:.5 E4:.5 F4:.5 G4:.5 F4:.5 E4:.5 D4:.5 C4:2', { bpm: 70 }),
  L('Orta', 'Sevinç Marşı (Beethoven)', 'Beethoven, 9. Senfoni.', 'E4 E4 F4 G4 G4 F4 E4 D4 C4 C4 D4 E4 E4:1.5 D4:.5 D4:2 E4 E4 F4 G4 G4 F4 E4 D4 C4 C4 D4 E4 D4:1.5 C4:.5 C4:2', { g: 'Parçalar' }),
  L('Orta', 'İyi ki doğdun', 'Üçlük ölçü: ilk iki nota ölçüden önce gelir (pick-up).', 'G4:.5 G4:.5 A4 G4 C5 B4:2 G4:.5 G4:.5 A4 G4 D5 C5:2 G4:.5 G4:.5 G5 E5 C5 B4 A4 F5:.5 F5:.5 E5 C5 D5 C5:3', { g: 'Parçalar', bar: 3, pick: 1 }),
  L('Orta', 'Amazing Grace', 'Üçlük ölçü, eski ilahi.', 'G4 C5:2 E5:.5 C5:.5 E5:2 D5 C5:2 A4 G4:2 G4 C5:2 E5:.5 C5:.5 E5:2 D5 G5:3', { g: 'Parçalar', bar: 3, pick: 1 }),
  L('İleri', 'Sol majör (diyez)', 'Fa♯ var: Fa yerine bir yarım ses yukarıdaki siyah tuş.', 'G4 A4 B4 C5 D5 E5 F#5 G5:2 F#5 E5 D5 C5 B4 A4 G4:2'),
  L('İleri', 'Fa majör (bemol)', 'Si♭ var: Si yerine bir yarım ses aşağıdaki siyah tuş.', 'F4 G4 A4 Bb4 C5 D5 E5 F5:2 E5 D5 C5 Bb4 A4 G4 F4:2'),
  L('İleri', 'Re majör', 'İki diyez: Fa♯ ve Do♯.', 'D4 E4 F#4 G4 A4 B4 C#5 D5:2 C#5 B4 A4 G4 F#4 E4 D4:2'),
  L('İleri', 'La minör (armonik)', 'Sol♯ minör rengi verir.', 'A4 B4 C5 D5 E5 F5 G#5 A5:2 G#5 F5 E5 D5 C5 B4 A4:2'),
  L('İleri', 'İki oktav Do gamı', 'Sekizliklerle hızlı gam; el pozisyonu değişir.', 'C4:.5 D4:.5 E4:.5 F4:.5 G4:.5 A4:.5 B4:.5 C5:.5 D5:.5 E5:.5 F5:.5 G5:.5 A5:.5 B5:.5 C6:2', { bpm: 80 }),
  L('İleri', 'Arpej: Do-Fa-Sol', 'Akor sesleri sırayla (kırık akor). Mikrofon tek ses duyar; akor değil arpej çalarsın.', 'C4 E4 G4 C5:2 F4 A4 C5 F5:2 G4 B4 D5 G5:2 C4 E4 G4 C5:4'),
  L('İleri', 'Sol el Alberti bası', 'Klasik eşlik kalıbı: alt-üst-orta-üst.', 'C3 G3 E3 G3 C3 G3 E3 G3 F3 C4 A3 C4 F3 C4 A3 C4 G3 D4 B3 D4 G3 D4 B3 D4 C3:4', { clef: 'b', bpm: 70 }),
  L('İleri', 'Menuet in G (Petzold)', 'Barok dans; iki sesli yazılmış, burada sağ el melodisi.', 'D5 G4:.5 A4:.5 B4:.5 C5:.5 D5 G4 G4 E5 C5:.5 D5:.5 E5:.5 F#5:.5 G5 G4 G4 C5 D5:.5 C5:.5 B4:.5 A4:.5 B4 C5:.5 B4:.5 A4:.5 G4:.5 F#4 G4:.5 A4:.5 B4:.5 G4:.5 A4:3', { g: 'Parçalar', bar: 3, bpm: 70 }),
  L('İleri', 'Ay Işığı arpej kalıbı (Beethoven)', 'Sonat açılışındaki üçlemeli arpej kalıbı; sakin, düzgün, eşit.', ('G#3:1/3 C#4:1/3 E4:1/3 ').repeat(8).trim(), { g: 'Parçalar', bpm: 54 }),
  L('İleri', 'Für Elise (Beethoven)', 'On altılıklar; ilk iki nota ölçüden önce. Önce yavaş Bekle modunda.', 'E5:.25 D#5:.25 E5:.25 D#5:.25 E5:.25 B4:.25 D5:.25 C5:.25 A4:.5 r:.25 C4:.25 E4:.25 A4:.25 B4:.5 r:.25 E4:.25 G#4:.25 B4:.25 C5:.5 r:.25 E4:.25 E5:.25 D#5:.25 E5:.25 D#5:.25 E5:.25 B4:.25 D5:.25 C5:.25 A4:.5 r:.25 C4:.25 E4:.25 A4:.25 B4:.5 r:.25 E4:.25 C5:.25 B4:.25 A4:1.5', { g: 'Parçalar', bar: 1.5, pick: .5, bpm: 60 }),
  L('İleri', 'Alla Turca (Mozart)', 'Çok hızlı onaltılıklar. Önce yavaş, sonra tempoyu artır.', 'B4:.25 A4:.25 G#4:.25 A4:.25 C5 D5:.25 C5:.25 B4:.25 C5:.25 E5 F5:.25 E5:.25 D#5:.25 E5:.25 B5:.25 A5:.25 G#5:.25 A5:.25 B5:.25 A5:.25 G#5:.25 A5:.25 C6 A5:.5 C6:.5', { g: 'Parçalar', bar: 2, bpm: 60 }),
].map((x, i) => ({ id: 'd' + (i + 1), clef: 't', ...x }));

const GROUPS = ['Başlangıç', 'Orta', 'İleri', 'Parçalar'];

if (typeof module !== 'undefined') module.exports = { midiOf, lab, labM, parse, detectPitch, detectPitchLow, topPeaks, refineMidi, createNoteGate, hzToMidi, ITEMS };

// ---------- arayüz ----------
if (typeof document !== 'undefined') (function () {
  const $ = s => document.querySelector(s);
  const store = {
    get() { try { return JSON.parse(localStorage.pc || '{}'); } catch (e) { return {}; } },
    set(id, s) { try { const d = this.get(); d[id] = Math.max(d[id] || 0, s); localStorage.pc = JSON.stringify(d); } catch (e) { /* özel mod */ } }
  };
  const S = { oct: false, mode: 'wait', mic: false, testing: false, mute: false };
  let ctx, an, buf, R = null, cur = null, P = null, X = [], spb = 1000, bpm = 60, timers = [], tick = null;

  function toast(msg) { const t = $('#toast'); t.textContent = msg; t.hidden = !msg; if (msg) setTimeout(() => { t.hidden = true; }, 5000); }

  // --- mikrofon ---
  async function ensureMic() {
    if (S.mic) return true;
    try {
      ctx = ctx || new (window.AudioContext || window.webkitAudioContext)(); await ctx.resume();
      const st = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
      an = ctx.createAnalyser(); an.fftSize = 4096; buf = new Float32Array(4096);
      ctx.createMediaStreamSource(st).connect(an);
      navigator.wakeLock?.request('screen').catch(() => {});
      S.mic = true; loop(); return true;
    } catch (e) { toast('Mikrofon açılamadı. Tarayıcı ayarlarından izin ver (sayfa https ile açılmalı).'); return false; }
  }
  const LOG = []; let lastR = 0, lastHz = 0, lastPeaks = '', rawLabel = '';
  const logLine = t => { LOG.push((performance.now() / 1000).toFixed(2) + ' ' + t + ' hz=' + Math.round(lastHz) + ' seviye=' + (lastR * 1000).toFixed(1) + ' pik=' + lastPeaks); if (LOG.length > 120) LOG.shift(); const p = $('#log'); if (p) p.textContent = LOG.slice(-25).join('\n'); };
  const gate = createNoteGate();
  let slow = 0, onsetT = 0;
  function loop() {
    an.getFloatTimeDomainData(buf);
    const recent = buf.subarray(buf.length - 2048);
    let e = 0; for (const v of recent) e += v * v;
    const r = Math.sqrt(e / recent.length), now = performance.now();
    if (r > 0.001 && r > slow * 1.8 + 0.002 && now - onsetT > 150) onsetT = now; // vuruş anı: enerji artışı
    slow = slow * 0.92 + r * 0.08;
    const hz = r < 0.0007 ? null : detectPitchLow(buf, ctx.sampleRate);
    const m0 = hz === null ? null : hzToMidi(hz), mr = m0 === null ? null : refineMidi(buf, ctx.sampleRate, m0);
    rawLabel = m0 === null ? '' : (mr !== m0 ? 'yin=' + labM(m0) + '→' : 'yin ');
    lastR = r; const midi = gate(mr, r);
    if (S.mute) { /* Dinle sırasında kendi sesimizi duymayalım */ } else if (midi !== null && midi >= 36 && midi <= 96) {
      if (S.testing) { const l = $('#live'); if (l) l.textContent = labM(midi); }
      lastHz = hz; lastPeaks = topPeaks(buf, ctx.sampleRate).map(p => Math.round(p[0]) + ':' + p[1].toFixed(2)).join(' ');
      if (S.testing) logLine(rawLabel + 'duyulan=' + labM(midi));
      handle(midi, now - onsetT < 400 ? onsetT : now - 80);
    }
    if (S.testing) { const m = $('#lv'); if (m) m.style.width = Math.min(100, Math.sqrt(r) * 300) + '%'; }
    requestAnimationFrame(loop);
  }

  // --- ses çalma (Dinle) ---
  function playNotes(onStep, done) {
    ctx = ctx || new (window.AudioContext || window.webkitAudioContext)(); ctx.resume();
    stopAll(); S.mute = true; const t0 = ctx.currentTime + 0.1, sp = 60 / bpm;
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 3500; lp.connect(ctx.destination);
    P.notes.forEach((n, i) => {
      const a = t0 + n.t * sp, end = a + Math.max(0.2, n.b * sp * 0.95), f0 = 440 * Math.pow(2, (n.m - 69) / 12);
      // shortcut: sentez; gerçek piyano örnekleri daha iyi olur, sonra
      [[1, 0.5], [2, 0.28], [3, 0.14], [4, 0.07], [5, 0.04]].forEach(([k, amp], j) => {
        const o = ctx.createOscillator(), g = ctx.createGain(), dec = end + 0.25 - j * 0.04;
        o.type = 'sine'; o.frequency.value = f0 * k * (1 + (j ? 0.0004 * j : 0)); // hafif gerginlik: tel gibi
        g.gain.setValueAtTime(0.0001, a); g.gain.exponentialRampToValueAtTime(amp * 0.5, a + 0.006);
        g.gain.exponentialRampToValueAtTime(amp * 0.12, a + 0.25 + 0.3 / k); g.gain.exponentialRampToValueAtTime(0.0001, dec);
        o.connect(g).connect(lp); o.start(a); o.stop(dec + 0.05);
      });
      timers.push(setTimeout(() => onStep(i), 100 + n.t * sp * 1000));
    });
    timers.push(setTimeout(() => { S.mute = false; done(); }, 100 + P.total * sp * 1000 + 400));
  }
  function stopAll() { timers.forEach(clearTimeout); timers = []; if (tick) { clearInterval(tick); tick = null; } S.mute = false; }

  // --- ekranlar ---
  function home() {
    stopAll(); R = null; S.testing = false;
    const st = store.get(), next = ITEMS.find(x => !st[x.id]);
    $('#app').innerHTML = `<h1>Piyano Koçu</h1>
    <div class="card"><b>Mikrofon</b>
      <div class="row"><button id="mt">Mikrofonu test et</button><span id="live" class="live">–</span></div>
      <div class="meter"><i id="lv"></i></div>
      <label><input id="oct" type="checkbox" ${S.oct ? 'checked' : ''}> Oktav fark etmesin (yalnız nota adı)</label>
      <pre id="log" class="log"></pre><button id="cp">Kaydı kopyala</button>
      <small>Klavyeyi telefona yakın tut, sessiz bir ortamda çal. Tek tek notalar duyulur; aynı anda basılan akorlar algılanmaz.</small></div>` +
      GROUPS.map(g => `<h2>${g}</h2>` + ITEMS.filter(x => x.g === g).map(x =>
        `<button class="item${x === next ? ' next' : ''}" data-id="${x.id}"><span>${x.title}<small>${x.sub}</small></span><em>${'★'.repeat(st[x.id] || 0)}${'☆'.repeat(3 - (st[x.id] || 0))}</em></button>`).join('')).join('');
    $('#mt').onclick = async () => { if (await ensureMic()) { S.testing = true; $('#live').textContent = '…çal'; } };
    $('#cp').onclick = () => navigator.clipboard?.writeText(LOG.join('\n')).then(() => toast('Kopyalandı'), () => toast('Kopyalanamadı'));
    $('#oct').onchange = e => { S.oct = e.target.checked; };
    document.querySelectorAll('.item').forEach(b => { b.onclick = () => open(b.dataset.id); });
  }

  function staffSVG() {
    const bass = cur.clef === 'b', base = bass ? 18 : 30, yb = 150, H = 215, Y = o => yb - o * 6;
    const stepOf = n => { const x = NOTE_RE.exec(n); return STEP[x[1]] + 7 * x[3]; };
    X = P.notes.map((_, i) => 70 + i * 46); const W = X[X.length - 1] + 60;
    let s = `<svg width="${W}" height="${H}" font-family="sans-serif">`;
    for (let k = 0; k < 5; k++) s += `<line x1="0" x2="${W}" y1="${Y(2 * k)}" y2="${Y(2 * k)}" stroke="#888"/>`;
    s += `<text x="8" y="${Y(4) + 5}" font-size="15" fill="#888">${bass ? 'FA' : 'SOL'}</text>`;
    P.notes.forEach((n, i) => {
      const o = stepOf(n.n) - base, x = X[i], y = Y(o), pb = cur.pick || 0;
      if (i > 0 && n.t > pb) { const r = (n.t - pb) / cur.bar; if (Math.abs(r - Math.round(r)) < 1e-6) s += `<line x1="${x - 23}" x2="${x - 23}" y1="${Y(0)}" y2="${Y(8)}" stroke="#888"/>`; }
      s += `<g class="nt${i === 0 ? ' cur' : ''}" id="n${i}">`;
      for (let k = -2; k >= o; k -= 2) s += `<line x1="${x - 11}" x2="${x + 11}" y1="${Y(k)}" y2="${Y(k)}" stroke="#888"/>`;
      for (let k = 10; k <= o; k += 2) s += `<line x1="${x - 11}" x2="${x + 11}" y1="${Y(k)}" y2="${Y(k)}" stroke="#888"/>`;
      if (n.n[1] === '#' || n.n[1] === 'b') s += `<text x="${x - 20}" y="${y + 6}" font-size="17" fill="currentColor">${n.n[1] === '#' ? '♯' : '♭'}</text>`;
      s += `<ellipse cx="${x}" cy="${y}" rx="6.5" ry="4.6" transform="rotate(-20 ${x} ${y})" fill="${n.b >= 2 ? 'none' : 'currentColor'}" stroke="currentColor" stroke-width="1.7"/>`;
      if (n.b < 4) {
        const up = o < 4, sx = up ? x + 6 : x - 6, ey = up ? y - 32 : y + 32, dir = up ? 1 : -1;
        s += `<line x1="${sx}" x2="${sx}" y1="${y}" y2="${ey}" stroke="currentColor" stroke-width="1.5"/>`;
        const fl = n.b < 1 ? (n.b <= 0.25 ? 2 : 1) : 0;
        for (let f = 0; f < fl; f++) { const d = up ? f * 7 : -f * 7, e = up ? 10 : -10; s += `<line x1="${sx}" y1="${ey + d}" x2="${sx + 8}" y2="${ey + e + d}" stroke="currentColor" stroke-width="1.7"/>`; }
      }
      if ([0.75, 1.5, 3].includes(n.b)) s += `<circle cx="${x + 12}" cy="${y - (o % 2 === 0 ? 3 : 0)}" r="1.8" fill="currentColor"/>`;
      s += `<text x="${x}" y="${H - 6}" font-size="10" text-anchor="middle" fill="#888">${lab(n.n)}</text></g>`;
    });
    return s + `<line id="ph" x1="0" x2="0" y1="${Y(12)}" y2="${Y(-4)}" stroke="#2563eb" stroke-width="2" opacity="0"/></svg>`;
  }

  function open(id) {
    stopAll(); cur = ITEMS.find(x => x.id === id); P = parse(cur.seq); bpm = cur.bpm; R = null;
    $('#app').innerHTML = `<div class="bar"><button id="bk">‹ Geri</button><b>${cur.title}</b></div>
      <p class="sub">${cur.sub}</p>
      <div id="sc" class="sc">${staffSVG()}</div>
      <div id="cnt" class="cnt">&nbsp;</div><div id="heard" class="heard">&nbsp;</div>
      <div class="row"><button id="ls">▶ Dinle</button><button id="go" class="pri">Başla</button></div>
      <div class="row"><button class="chip" data-m="wait">Bekle</button><button class="chip" data-m="tempo">Tempo</button>
        <button id="bm">−</button><span id="bv"></span><button id="bp">+</button></div>
      <small id="mh"></small>`;
    const sync = () => {
      document.querySelectorAll('.chip').forEach(c => c.classList.toggle('on', c.dataset.m === S.mode));
      $('#bv').textContent = bpm + ' bpm'; $('#bm').hidden = $('#bp').hidden = $('#bv').hidden = false;
      $('#mh').textContent = S.mode === 'wait' ? 'Bekle: doğru notayı çalana kadar bekler. Önce bununla öğren.' : 'Tempo: 4 vuruş sayımdan sonra mavi çizgiyle birlikte çal. Erken/geç ölçülür.';
    };
    sync();
    $('#bk').onclick = home;
    document.querySelectorAll('.chip').forEach(c => { c.onclick = () => { if (!R) { S.mode = c.dataset.m; sync(); } }; });
    $('#bm').onclick = () => { if (!R) { bpm = Math.max(30, bpm - 5); sync(); } };
    $('#bp').onclick = () => { if (!R) { bpm = Math.min(160, bpm + 5); sync(); } };
    $('#ls').onclick = () => { if (R) return; resetMarks(); playNotes(i => { mark(i, 'cur'); scrollTo(i); }, () => resetMarks()); };
    $('#go').onclick = () => (R ? abort() : start());
  }

  const mark = (i, c) => { const e = $('#n' + i); if (e) e.setAttribute('class', 'nt ' + c); };
  function resetMarks() { P.notes.forEach((_, i) => mark(i, i === 0 ? 'cur' : '')); $('#sc').scrollLeft = 0; }
  function scrollTo(i) { const b = $('#sc'); b.scrollTo({ left: X[i] - b.clientWidth * 0.35, behavior: 'smooth' }); }
  function abort() { stopAll(); R = null; $('#go').textContent = 'Başla'; $('#cnt').innerHTML = '&nbsp;'; $('#ph').setAttribute('opacity', 0); }

  async function start() {
    if (!(await ensureMic())) return;
    stopAll(); resetMarks(); $('#heard').innerHTML = '&nbsp;'; spb = 60000 / bpm;
    R = { i: 0, hits: [], wrong: [], miss: [], clean: false, done: false, t0: performance.now() + 4 * spb };
    $('#go').textContent = 'Durdur';
    if (S.mode === 'tempo') {
      $('#ph').setAttribute('opacity', 1);
      tick = setInterval(() => {
        if (!R || R.done) return; const now = performance.now(), b = (now - R.t0) / spb;
        $('#cnt').textContent = b < 0 ? String(Math.ceil(-b)) : (Math.floor(b) % 4 + 1) + ' ●';
        let x; if (b <= 0) x = X[0] + b * 40; else { const k = P.notes.findIndex((n, i) => i + 1 >= P.notes.length || P.notes[i + 1].t > b); x = k + 1 >= P.notes.length ? X[k] + (b - P.notes[k].t) * 40 : X[k] + (X[k + 1] - X[k]) * (b - P.notes[k].t) / (P.notes[k + 1].t - P.notes[k].t); }
        $('#ph').setAttribute('x1', x); $('#ph').setAttribute('x2', x);
        while (R && !R.done && R.i < P.notes.length) {
          const n = P.notes[R.i], w = n.b >= 1 ? 0.5 * spb : 0.6 * n.b * spb + 100;
          if (now <= R.t0 + n.t * spb + w) break;
          logLine('KAÇTI beklenen=' + lab(n.n)); R.miss.push(R.i); R.clean = false; mark(R.i, 'miss'); next();
        }
      }, 40);
    } else $('#cnt').textContent = 'Çal!';
  }
  function next() { R.i++; if (R.i >= P.notes.length) finish(); else { mark(R.i, 'cur'); scrollTo(R.i); } }

  function handle(m, t) {
    if (!R || R.done) return;
    logLine('duyulan=' + labM(m) + ' beklenen=' + lab(P.notes[R.i].n));
    if (S.mode === 'tempo' && t < R.t0 - spb * 0.6) return; // sayım sırasında
    const n = P.notes[R.i], i = R.i, ok = S.oct ? m % 12 === n.m % 12 : m === n.m;
    if (ok) {
      R.hits.push({ i, off: S.mode === 'tempo' ? t - (R.t0 + n.t * spb) : 0, t, clean: R.clean });
      mark(i, 'ok'); R.clean = true; next();
    } else {
      R.wrong.push({ i, m }); R.clean = false; mark(i, 'bad');
      $('#heard').textContent = `Duyulan: ${labM(m)} · beklenen: ${lab(n.n)}`;
      setTimeout(() => { if (R && !R.done && R.i === i) mark(i, 'cur'); }, 400);
    }
  }

  function finish() {
    R.done = true; if (tick) { clearInterval(tick); tick = null; }
    const N = P.notes.length, h = R.hits, w = R.wrong.length, ms = R.miss.length;
    const acc = Math.round(100 * h.length / (h.length + w + ms));
    const rs = [];
    for (let k = 1; k < h.length; k++) { const a = h[k - 1], b = h[k]; if (b.clean && b.i === a.i + 1) { const db = P.notes[b.i].t - P.notes[a.i].t; if (db > 0) rs.push((b.t - a.t) / db); } }
    let cv = null, bias = null, spread = null;
    if (rs.length >= 4) { const mu = rs.reduce((a, b) => a + b) / rs.length; cv = Math.sqrt(rs.reduce((a, b) => a + (b - mu) ** 2, 0) / rs.length) / mu; }
    if (S.mode === 'tempo' && h.length) { bias = Math.round(h.reduce((a, x) => a + x.off, 0) / h.length); spread = Math.round(Math.sqrt(h.reduce((a, x) => a + (x.off - bias) ** 2, 0) / h.length)); }
    const bad = {}; R.wrong.forEach(x => { bad[x.i] = (bad[x.i] || 0) + 1; }); R.miss.forEach(i => { bad[i] = (bad[i] || 0) + 1; });
    const worst = Object.entries(bad).sort((a, b) => b[1] - a[1]).slice(0, 3).filter(e => e[1] >= 2 || N < 20).map(e => lab(P.notes[e[0]].n));
    const stars = acc >= 90 && (cv === null || cv < 0.3) ? 3 : acc >= 75 ? 2 : acc >= 50 ? 1 : 0;
    store.set(cur.id, stars);
    const tips = [];
    if (acc < 60) tips.push('Çok hata var: tempoyu düşür, önce "Dinle"yi dinle, sonra Bekle modunda çal.');
    if (worst.length) tips.push(`En çok zorlandığın notalar: ${[...new Set(worst)].join(', ')}. Bu yerleri tek başına tekrar et.`);
    if (bias !== null && Math.abs(bias) > 60) tips.push(bias > 0 ? `Ortalama ${bias} ms geç çalıyorsun. Sayımın bir tık önüne geç, notayı vuruştan önce hazırla.` : `Ortalama ${-bias} ms erken çalıyorsun. Çizgiyi bekle, acele etme.`);
    if (spread !== null && spread > 120) tips.push(`Zamanlaman dalgalı (±${spread} ms). Her vuruşu içinden say, uzun notalarda say ve bekle.`);
    if (cv !== null && cv > 0.35) tips.push('Notalar arası süreler eşit değil. Zor yerde duruyorsan o ölçüyü yavaş tekrar et, akışı bozma.');
    if (!tips.length) tips.push(stars === 3 ? 'Temiz ve eşit çaldın. Tempoyu 5-10 bpm artır ya da sıradakine geç.' : 'İyi gidiyorsun. Bir tur daha, bu sefer hiç durmadan.');
    const nx = ITEMS[ITEMS.indexOf(cur) + 1];
    $('#app').innerHTML = `<div class="bar"><button id="bk">‹ Liste</button><b>${cur.title}</b></div>
      <div class="res"><div class="big">${'★'.repeat(stars)}${'☆'.repeat(3 - stars)}</div>
      <div class="pct">%${acc}</div><p>${h.length}/${N} nota doğru · ${w} yanlış basış · ${ms} kaçan</p>
      ${bias !== null ? `<p>Zamanlama: ortalama ${bias > 0 ? '+' : ''}${bias} ms (${bias > 0 ? 'geç' : 'erken'}), dalgalanma ±${spread} ms</p>` : ''}
      ${cv !== null ? `<p>Akıcılık: ${cv < 0.2 ? 'çok eşit' : cv < 0.35 ? 'iyi' : 'dalgalı'}</p>` : ''}
      <ul>${tips.map(x => `<li>${x}</li>`).join('')}</ul></div>
      <div class="row"><button id="again" class="pri">Tekrar</button>${nx ? '<button id="nx">Sıradaki ›</button>' : ''}</div>`;
    $('#bk').onclick = home; $('#again').onclick = () => open(cur.id); if (nx) $('#nx').onclick = () => open(nx.id);
  }

  home();
})();
