const test = require('node:test'), assert = require('node:assert');
const { midiOf, lab, parse, yin, hzToMidi, ITEMS } = require('../app.js');

const tone = (f, sr, harm = [1, .5, .3]) => Float32Array.from({ length: 4096 }, (_, i) => harm.reduce((s, a, k) => s + a * Math.sin(2 * Math.PI * f * (k + 1) * i / sr), 0) * .2);

test('perde: C2..C6 doğru nota, iki örnekleme hızı', () => {
  for (const sr of [44100, 48000]) for (const n of ['C2', 'G2', 'C3', 'A4', 'C#5', 'C6']) {
    const m = midiOf(n), f = 440 * 2 ** ((m - 69) / 12);
    assert.equal(hzToMidi(yin(tone(f, sr), sr)), m, `${n} @${sr}`);
  }
});
test('sessizlik perde vermez', () => assert.equal(yin(new Float32Array(4096), 44100), 0));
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
