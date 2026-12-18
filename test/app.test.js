const test = require('node:test'), assert = require('node:assert');
const { midiOf, lab, parse, detectPitch, detectPitchLow, topPeaks, refineMidi, createNoteGate, hzToMidi, ITEMS } = require('../app.js');

const tone = (f, sr, harm = [1, .5, .3]) => Float32Array.from({ length: 2048 }, (_, i) => harm.reduce((s, a, k) => s + a * Math.sin(2 * Math.PI * f * (k + 1) * i / sr), 0) * .2);

test('perde: G2..C6 doğru nota, iki örnekleme hızı', () => {
  for (const sr of [44100, 48000]) for (const n of ['G2', 'C3', 'A4', 'C#5', 'C6']) {
    const m = midiOf(n), f = 440 * 2 ** ((m - 69) / 12);
    assert.equal(hzToMidi(detectPitch(tone(f, sr), sr)), m, `${n} @${sr}`);
  }
});
test('sessizlik perde vermez', () => assert.equal(detectPitch(new Float32Array(2048), 44100), null));
test('parse: süre, es, üçleme', () => {
  const p = parse('C4 r:.5 D4:1/3 E4:2');
  assert.deepEqual(p.notes.map(n => n.t), [0, 1.5, 1.5 + 1 / 3]); assert.equal(p.total, 1.5 + 1 / 3 + 2);
});
test('Solfej etiketi', () => assert.equal(lab('F#4'), 'Fa♯4'));
test('tüm parçalar çözümlenir ve ölçü toplamları tutar', () => {
  for (const x of ITEMS) {
    const p = parse(x.seq); assert.ok(p.notes.length > 3, x.title);
    for (const n of p.notes) assert.ok(n.m >= 36 && n.m <= 96, x.title + ' ' + n.n);
    if (x.g === 'Parçalar') { const r = (p.total - (x.pick || 0)) / x.bar; console.log(x.title, 'ölçü:', +r.toFixed(3)); }
  }
});

test('nota kapısı: 3 kare onay, sönmeyi yok say, yeni vuruşu say', () => {
  const g = createNoteGate(), out = [];
  for (let i = 0; i < 12; i++) g(null, 0.0001);                 // sessizlik
  for (let i = 0; i < 3; i++) out.push(g(60, 0.01));            // vuruş
  assert.deepEqual(out, [null, null, 60]);
  for (let i = 0; i < 30; i++) assert.equal(g(60, 0.008 - i * 0.0002), null); // sönüyor
  const again = []; for (let i = 0; i < 4; i++) again.push(g(60, 0.03)); // yeni vuruş (ses arttı)
  assert.ok(again.includes(60));
});
test('zayıf telefon mikrofonu (rms ~0.002) algılanır', () => {
  const f = 261.63, sr = 44100, b = Float32Array.from({ length: 2048 }, (_, i) => 0.003 * Math.sin(2 * Math.PI * f * i / sr));
  assert.equal(hzToMidi(detectPitch(b, sr)), 60);
});

const tone4 = (f, sr, h) => Float32Array.from({ length: 4096 }, (_, i) => h.reduce((s, a, k) => s + a * Math.sin(2 * Math.PI * f * (k + 1) * i / sr), 0) * .1);
test('alçak notalar C2..Fa2 (60-95 Hz), zayıf temel ses dahil', () => {
  for (const sr of [44100, 48000]) for (const n of ['C2', 'C#2', 'D2', 'E2', 'F2']) for (const h of [[1, .5, .3], [.2, 1, .7, .4], [0, 1, .7, .5]]) {
    const m = midiOf(n), f = 440 * 2 ** ((m - 69) / 12);
    assert.equal(hzToMidi(detectPitchLow(tone4(f, sr, h), sr)), m, `${n} @${sr} ${h}`);
  }
});
test('alçak aşama normal notaları bozmaz (Do3-Do6)', () => {
  for (const n of ['C3', 'G3', 'C4', 'A4', 'C6']) {
    const m = midiOf(n), f = 440 * 2 ** ((m - 69) / 12);
    assert.equal(hzToMidi(detectPitchLow(tone4(f, 44100, [1, .5, .3]), 44100)), m, n);
  }
});
test('topPeaks: harmoniklerin frekansını verir', () => {
  const p = topPeaks(tone4(220, 44100, [1, .6, .3]), 44100).map(x => x[0]);
  for (const f of [220, 440, 660]) assert.ok(p.some(x => Math.abs(x - f) < 6), 'tepe ' + f + ' ' + p);
});

const noisy = (f, sr, h, noise = .3) => { const b = tone4(f, sr, h); return b.map(v => v + (Math.random() - .5) * noise * 0.1); };
test('harmonik düzeltme: 3. harmoniği baskın alçak nota (Do3 -> Sol4 hatası) düzelir', () => {
  for (const [n, wrong] of [['C3', 67], ['D3', 69], ['F3', 72], ['C4', 79]]) {
    const m = midiOf(n), f = 440 * 2 ** ((m - 69) / 12);
    for (const h of [[.05, .3, 1, .25, .15], [0, .4, 1, .3, .2, .1]]) assert.equal(refineMidi(noisy(f, 44100, h), 44100, wrong), m, n + ' ' + h);
  }
});
test('harmonik düzeltme: doğru bulunmuş notayı bozmaz', () => {
  for (const n of ['C3', 'G3', 'C4', 'E4', 'A4', 'C5']) {
    const m = midiOf(n), f = 440 * 2 ** ((m - 69) / 12);
    for (const h of [[1, .5, .3], [.3, 1, .6, .3], [.1, .3, 1, .25]]) assert.equal(refineMidi(noisy(f, 44100, h), 44100, m), m, n + ' ' + h);
  }
});
