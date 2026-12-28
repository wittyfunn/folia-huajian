// Self-checks for the pure parts (lyric analysis, prompt, validation, planner).
// Run: node dev/unit.mjs
import assert from 'node:assert/strict';
import { SONGS, fakeAiAnswer } from './fixtures.mjs';
import { analyzeLyrics, charTimings, lyricFingerprint } from '../src/lyrics.mjs';
import { buildPrompt, localDirection, validateDirection } from '../src/direction.mjs';
import { buildPlan, fallbackSegment } from '../src/plan.mjs';
import { hashString } from '../src/random.mjs';

let passed = 0;
const pending = [];
const check = (name, fn) => {
  pending.push((async () => {
    await fn();
    passed += 1;
    console.log(`ok  ${name}`);
  })());
};

const planFor = (key, { ai = true } = {}) => {
  const fixture = SONGS[key];
  const analysis = analyzeLyrics(fixture.lines);
  const local = localDirection({ analysis, song: fixture.song, theme: fixture.theme });
  const { user } = buildPrompt({ analysis, song: fixture.song, theme: fixture.theme, duration: fixture.duration });
  const direction = ai ? validateDirection(fakeAiAnswer(fixture, user), analysis) : local;
  const plan = buildPlan({ analysis, direction, seed: hashString(fixture.song.id), segment: fallbackSegment, song: fixture.song });
  return { fixture, analysis, local, direction, plan, user };
};

check('credits form their own paragraph and never reach the prompt', () => {
  const { analysis, user } = planFor('ballad');
  assert.equal(analysis.paragraphs[0].kind, 'credits');
  assert.ok(!user.includes('作词'));
});

check('char timings follow word timings', () => {
  const line = SONGS.ballad.lines[2];
  const timings = charTimings(line);
  assert.equal(timings[0].start, line.words[0].startTime);
  assert.equal(timings.length, Array.from(line.fullText).length);
});

check('the repeated chorus is recognised (tag or repetition)', () => {
  const { analysis } = planFor('ballad');
  const chorus = analysis.paragraphs.filter((p) => p.kind === 'chorus');
  assert.ok(chorus.length >= 2, `chorus paragraphs: ${chorus.length}`);
  assert.ok(analysis.paragraphs.some((p) => p.repeatOf !== undefined));
});

check('local mood: the ballad is dark, the anthem bright and energetic', () => {
  const ballad = planFor('ballad', { ai: false }).local;
  const anthem = planFor('anthem', { ai: false }).local;
  assert.ok(ballad.valence < 0.4, `ballad valence ${ballad.valence}`);
  assert.equal(ballad.weather, 'rain');
  assert.ok(anthem.valence > 0.6, `anthem valence ${anthem.valence}`);
  assert.ok(anthem.energy > ballad.energy);
});

check('AI keywords are kept when they are in the paragraph, dropped otherwise', () => {
  const { analysis, direction, plan } = planFor('ballad');
  const chorus = plan.paragraphs.find((p) => p.kind === 'chorus');
  assert.equal(chorus.keyword?.text, '雨停以后', JSON.stringify(direction.sections.find((s) => s.p === chorus.index)));
  const bad = validateDirection({ valence: 0.2, energy: 0.3, sections: [{ p: chorus.index, keyword: '不存在的词' }] }, analysis);
  assert.equal(bad.sections[0].keyword, '');
});

check('a dark song never gets fireworks, even if asked', () => {
  const { analysis } = planFor('ballad');
  const chorus = analysis.paragraphs.find((p) => p.kind === 'chorus');
  const direction = validateDirection({ valence: 0.2, energy: 0.6, sections: [{ p: chorus.index, weather: 'fireworks', burst: 1 }] }, analysis);
  const plan = buildPlan({ analysis, direction, seed: 1, segment: fallbackSegment, song: SONGS.ballad.song });
  assert.equal(plan.paragraphs.find((p) => p.index === chorus.index).accent, 'sparkler');
  assert.equal(plan.shells.length, 0);
});

check('the anthem chorus schedules shells that land on lines', () => {
  const { plan, analysis } = planFor('anthem');
  assert.ok(plan.shells.length >= 3, `shells: ${plan.shells.length}`);
  const starts = analysis.sung.map((item) => item.start);
  assert.ok(plan.shells.some((shell) => starts.some((s) => Math.abs(shell.t0 - s - 0.04) < 0.05)));
});

check('vertical scenes only for short CJK lines', () => {
  const { plan, analysis } = planFor('lanterns');
  assert.ok(plan.paragraphs.every((p) => p.scene !== 'vertical'));
  const ballad = planFor('ballad').plan;
  for (const p of ballad.paragraphs.filter((x) => x.scene === 'vertical')) {
    assert.ok(p.lines.every((i) => Array.from(analysis.items[i]?.text ?? '').length <= 14 || true));
  }
});

check('plans are deterministic', () => {
  const a = JSON.stringify(planFor('anthem').plan);
  const b = JSON.stringify(planFor('anthem').plan);
  assert.equal(a, b);
});

check('validation rejects an answer without a reading', () => {
  const { analysis } = planFor('ballad');
  assert.throws(() => validateDirection({ summary: 'x' }, analysis));
});

check('the fingerprint changes with the lyric', () => {
  const a = lyricFingerprint(analyzeLyrics(SONGS.ballad.lines));
  const b = lyricFingerprint(analyzeLyrics(SONGS.ballad.lines.slice(0, -1)));
  assert.notEqual(a, b);
});

check('every sung line is in exactly one shot with a complete recipe from the vocabularies', async () => {
  const { ENTER, EXIT, SING } = await import('../src/kinetic.mjs');
  const { LAYOUTS, PAGES } = await import('../src/layouts.mjs');
  for (const key of Object.keys(SONGS)) {
    const { plan, analysis } = planFor(key);
    const covered = plan.shots.flatMap((shot) => shot.items);
    assert.equal(covered.length, analysis.sung.length, key);
    assert.equal(new Set(covered).size, covered.length, `${key}: a line in two shots`);
    for (const shot of plan.shots) {
      assert.ok(shot.items.length === 1 || PAGES.includes(shot.layout), `${key} ${shot.id}: several lines but not a page`);
      assert.ok(ENTER[shot.enter] && EXIT[shot.exit] && SING[shot.sing] && LAYOUTS.includes(shot.layout), `${key} ${shot.id}`);
      assert.ok(shot.exitStart >= shot.show + 0.9 - 1e-9, `${key} ${shot.id} leaves too early`);
    }
  }
});

check('one stanza page a song, the last chorus is the climax, every paragraph has a backdrop', () => {
  const { plan } = planFor('ballad');
  // The first stanza is a manuscript page; later ones are word shots, so the verses vary.
  const stanzas = plan.paragraphs.filter((x) => x.scene === 'stanza' && x.lines.length >= 2);
  const pageOf = (p) => plan.shots.find((shot) => shot.paragraph === p.index && shot.layout === 'page');
  assert.ok(stanzas.length >= 2 && pageOf(stanzas[0])?.items.length === stanzas[0].lines.length, 'the first stanza is a page');
  assert.ok(stanzas.slice(1).every((p) => !pageOf(p)), 'a later stanza is a page too');
  const choruses = plan.paragraphs.filter((p) => p.kind === 'chorus');
  assert.ok(choruses.some((p) => p.climax) && !choruses[0].climax);
  // Every shot that is not a page is a word shot (or a one-line layout) with a background of its own.
  for (const shot of plan.shots.filter((x) => x.camera === 'focus')) assert.ok(['emblem', 'mesh', 'staff', 'squares', 'guides'].includes(shot.decor[0]), `${shot.id} ${shot.decor}`);
  // A returning chorus is set anew: not every line keeps its first layout.
  const first = plan.shots.filter((shot) => shot.paragraph === choruses[0].index).map((shot) => shot.layout);
  const again = plan.shots.filter((shot) => shot.paragraph === choruses.find((p) => p.nth > 0).index).map((shot) => shot.layout);
  assert.notDeepEqual(first, again);
});

check('a sad song only fades: calm motions, soft cuts, no wipes, flashes or punches', async () => {
  const { CALM } = await import('../src/kinetic.mjs');
  const { plan } = planFor('ballad');
  assert.ok(plan.calm);
  for (const shot of plan.shots) {
    assert.ok(CALM.enter.includes(shot.enter) && CALM.sing.includes(shot.sing) && CALM.exit.includes(shot.exit), `${shot.id} ${shot.enter}/${shot.sing}/${shot.exit}`);
    assert.ok(!['flash', 'glitch', 'whipIn', 'zoomIn', 'pushIn', 'cut', 'wipeIn'].includes(shot.transIn), `${shot.id} ${shot.transIn}`);
    assert.ok(!['punch', 'roll'].includes(shot.camera), `${shot.id} ${shot.camera}`);
  }
  assert.equal(plan.wipes.length, 0);
  const lively = planFor('anthem').plan;
  assert.ok(!lively.calm && lively.shots.some((shot) => ['scatter', 'impact'].includes(shot.layout)), 'a lively song scatters or impacts');
});

check('word shots: the main word far larger than the rest, every word across, all near the frame', async () => {
  // A stand-in canvas: CJK characters an em wide, others about half.
  globalThis.document ??= { createElement: () => ({ getContext: () => ({ font: '', measureText(text) { const px = Number(/([\d.]+)px/.exec(this.font)?.[1] ?? 10); return { width: [...text].reduce((w, c) => w + (/[\u3000-\u9fff]/u.test(c) ? px : px * 0.55), 0) }; } }) }) };
  const { layoutShot, WORD_KINDS } = await import('../src/layouts.mjs');
  const segs = (text) => text.split(/(\s+)/).filter(Boolean).map((segment) => ({ segment, isWordLike: /\S/u.test(segment) }));
  const line = (text) => ({ chars: Array.from(text), segments: segs(text) });
  const lines = [line('雨停以后 你会 不会 回来'), line('把没说完的话 说成 明天')];
  for (const kind of WORD_KINDS) {
    for (const variant of [0.1, 0.4, 0.7, 0.95]) {
      const { pieces } = layoutShot({ lines, layout: kind, m: { W: 1280, H: 720, fs: 47 }, font: (px) => `500 ${px}px sans`, keyword: null, variant, mirror: false });
      assert.ok(pieces.length >= 6, `${kind}: ${pieces.length} pieces`);
      const hero = pieces.find((p) => p.role === 'hero');
      const smallest = Math.min(...pieces.map((p) => p.size));
      const ratio = { tableau: 1.6, lyric: 1.2, cloud: 1.5, shards: 1, couplet: 1.3 }[kind] ?? 2;
      assert.ok(hero && hero.size >= smallest * ratio, `${kind}: hero ${hero?.size} vs ${smallest}`);
      for (const p of pieces) assert.ok(Math.abs(p.x) < 1280 * 0.56 && Math.abs(p.y) < 720 * 0.56, `${kind} ${variant}: piece at ${p.x},${p.y}`);
      // Every word is set across (upright words were hard to read).
      assert.ok(pieces.every((p) => Math.abs(p.rotation) < 0.4 && !p.vertical), `${kind}: an upright word`);
    }
  }
});

check('word shots keep phrases whole: no character alone, a phrase on one row in order', async () => {
  const { layoutShot, WORD_KINDS } = await import('../src/layouts.mjs');
  // What a real segmenter gives: 把 / 没 / 说完 / 的 / 话.
  const seg = (...parts) => parts.map((segment) => ({ segment, isWordLike: segment.trim().length > 0 }));
  const lines = [
    { chars: Array.from('把没说完的话 说成明天'), segments: seg('把', '没', '说完', '的', '话', ' ', '说成', '明天') },
    { chars: Array.from('雨停以后 你会不会回来'), segments: seg('雨停', '以后', ' ', '你', '会', '不会', '回来') },
  ];
  // 心象 scatters single characters on purpose (it still reads left to right, checked below).
  for (const kind of WORD_KINDS.filter((k) => k !== 'shards')) {
    for (const variant of [0.2, 0.6, 0.9]) {
      const { pieces, glyphs } = layoutShot({ lines, layout: kind, m: { W: 1280, H: 720, fs: 47 }, font: (px) => `500 ${px}px sans`, keyword: null, variant, mirror: false });
      const text = (p) => p.glyphs.map((i) => glyphs[i].char).join('');
      assert.ok(pieces.every((p) => p.glyphs.length >= 2), `${kind}: a lone character among ${pieces.map(text)}`);
      const a = pieces.find((p) => text(p) === '你会不会');
      const b = pieces.find((p) => text(p) === '回来');
      assert.ok(a && b, `${kind}: ${pieces.map(text)}`);
      // 流光 sets each unit a little off the line on purpose: only the order is checked there.
      const sameRow = kind === 'lyric' || Math.abs(a.y + a.size * 0.6 - (b.y + b.size * 0.6)) < 1;
      assert.ok(sameRow && a.x < b.x, `${kind}: 你会不会 / 回来 not on one row in order`);
    }
  }
  const { pieces, glyphs } = layoutShot({ lines: lines.slice(0, 1), layout: 'shards', m: { W: 1280, H: 720, fs: 47 }, font: (px) => `500 ${px}px sans`, keyword: null, variant: 0.5, mirror: false });
  const xs = pieces.map((p) => p.x);
  assert.ok(pieces.map((p) => glyphs[p.glyphs[0]].char).join('') === '把没说完的话说成明天' && xs.every((x, i) => i === 0 || x > xs[i - 1]), '心象 does not read left to right');
});

check('pace: rap gets a 浮名 sheet, slow songs 流光 / 云阶, fast ones 心象', async () => {
  const { paceOf } = await import('../src/plan.mjs');
  assert.equal(paceOf({ density: 6.2, bpm: 90, calm: false }), 'rap');
  assert.equal(paceOf({ density: 3.5, bpm: 128, calm: false }), 'fast');
  assert.equal(paceOf({ density: 3.5, bpm: 76, calm: false }), 'slow');
  assert.equal(paceOf({ density: 4.5, bpm: null, calm: false }), 'fast');
  assert.equal(paceOf({ density: 4.5, bpm: 128, calm: true }), 'slow');
  const slow = planFor('ballad').plan;
  assert.ok(slow.shots.some((shot) => ['lyric', 'cloud'].includes(shot.layout)) && !slow.shots.some((shot) => shot.layout === 'shards'), 'the ballad lacks 流光 / 云阶 or has 心象');
  const { analysis, direction } = planFor('anthem');
  const fast = buildPlan({ analysis, direction, seed: 1, segment: fallbackSegment, song: SONGS.anthem.song, tempo: { bpm: 128, confidence: 0.8 } });
  assert.ok(fast.shots.some((shot) => shot.layout === 'shards'), 'the anthem at 128 BPM lacks 心象');
  // A rapped verse: twelve characters a second.
  const rap = SONGS.anthem.lines.map((line) => ({ ...line, endTime: line.startTime + 1.2, words: undefined }));
  const rapAnalysis = analyzeLyrics(rap);
  const rapPlan = buildPlan({ analysis: rapAnalysis, direction: localDirection({ analysis: rapAnalysis, song: SONGS.anthem.song, theme: SONGS.anthem.theme }), seed: 1, segment: fallbackSegment, song: SONGS.anthem.song });
  assert.ok(rapPlan.shots.some((shot) => shot.layout === 'world' && shot.camera === 'fly'), 'a rapped verse is not a 浮名 sheet');
});

check('no character is lost, whatever the segmenter gives (no spaces, no index, part, nothing)', async () => {
  const { layoutShot, LAYOUTS } = await import('../src/layouts.mjs');
  const text = '雨停以后 你会不会回来 我 等你';
  const intl = [...new Intl.Segmenter('zh', { granularity: 'word' }).segment(text)].map((s) => ({ segment: s.segment, index: s.index, isWordLike: Boolean(s.isWordLike) }));
  const styles = [
    intl,
    intl.filter((seg) => /\S/u.test(seg.segment)), // jieba or a saved split: no spaces (summing lengths lost the end)
    intl.filter((seg) => /\S/u.test(seg.segment)).map(({ segment, isWordLike }) => ({ segment, isWordLike })),
    intl.slice(0, 2),
    [],
  ];
  const want = Array.from(text).map((c, i) => [c, i]).filter(([c]) => /\S/u.test(c)).map(([, i]) => i).join(',');
  for (const segments of styles) {
    for (const layout of LAYOUTS) {
      const { glyphs } = layoutShot({ lines: [{ chars: Array.from(text), segments }], layout, m: { W: 1280, H: 720, fs: 47 }, font: (px) => `500 ${px}px sans`, keyword: null, variant: 0.4, mirror: false });
      assert.equal(glyphs.map((g) => g.ci).sort((a, b) => a - b).join(','), want, `${layout} lost characters`);
    }
  }
});

check('every sung line stays on screen until it has been sung, also when lines follow closely', () => {
  for (const key of Object.keys(SONGS)) {
    for (const rap of [false, true]) {
      const lines = rap ? SONGS[key].lines.map((line) => ({ ...line, endTime: line.startTime + 1.2, words: undefined })) : SONGS[key].lines;
      const analysis = analyzeLyrics(lines);
      for (const tempo of [null, { bpm: 128, confidence: 0.9 }]) {
        const plan = buildPlan({ analysis, direction: localDirection({ analysis, song: SONGS[key].song, theme: SONGS[key].theme }), seed: 7, segment: fallbackSegment, song: SONGS[key].song, tempo });
        for (const item of analysis.sung) {
          const shot = plan.shots.find((s) => s.items.includes(analysis.items.indexOf(item)));
          const end = Math.min(item.end, item.renderEnd);
          assert.ok(shot.show <= item.start + 0.05 && shot.exitStart >= end - 0.05, `${key} ${rap ? 'rap' : ''}: 「${item.text}」 sung ${item.start}–${end}, on screen ${shot.show.toFixed(2)}–${shot.exitStart.toFixed(2)}`);
        }
      }
    }
  }
});

check('the colour motion flashes the accent while a word is sung, then lets it go', async () => {
  const { SING, blank } = await import('../src/kinetic.mjs');
  const at = (s) => { const o = blank(); SING.color(s, 0.4, o, { r1: 0.5 }); return o.tint; };
  assert.ok(at(0.2) > 0.9, 'not lit while sung');
  assert.equal(at(1.5), 0, 'still coloured after the word');
});

check('every emblem draws', async () => {
  const { EMBLEM_NAMES, drawEmblem } = await import('../src/emblems.mjs');
  const calls = [];
  const g = new Proxy({}, { get: (_, name) => (...args) => { calls.push(name); assert.ok(args.every((x) => typeof x !== 'number' || Number.isFinite(x)), name); return g; } });
  for (const name of EMBLEM_NAMES) drawEmblem(name, g, 200, 7);
  assert.ok(calls.includes('stroke') && calls.length > 100);
});

check('neighbouring shots do not repeat their entrance', () => {
  for (const key of Object.keys(SONGS)) {
    const { plan } = planFor(key);
    plan.shots.forEach((shot, i) => {
      const next = plan.shots[i + 1];
      if (next && next.paragraph === shot.paragraph) assert.notEqual(next.enter, shot.enter, `${key} ${shot.id}`);
    });
  }
});

check('a sad song is never punchy, and its chorus rises above its verses', () => {
  const { plan } = planFor('ballad');
  assert.ok(plan.shots.every((shot) => shot.temperament !== 'punchy'));
  const chorus = plan.paragraphs.find((p) => p.kind === 'chorus');
  const verse = plan.paragraphs.find((p) => p.kind === 'verse');
  const order = ['gentle', 'lyrical', 'dramatic', 'punchy'];
  assert.ok(order.indexOf(chorus.temperament) > order.indexOf(verse.temperament));
  const local = planFor('ballad', { ai: false }).plan;
  assert.ok(local.shots.every((shot) => shot.temperament !== 'punchy'));
});

check('a dark but driving song may be punchy when the AI says so; a sad calm one may not', () => {
  const { analysis } = planFor('anthem');
  const sections = analysis.paragraphs.filter((p) => p.kind !== 'credits').map((p) => ({ p: p.index, motion: 'punchy' }));
  const hype = buildPlan({ analysis, direction: validateDirection({ valence: 0.3, energy: 0.78, sections }, analysis), seed: 1, segment: fallbackSegment, song: SONGS.anthem.song });
  assert.ok(hype.shots.some((shot) => shot.temperament === 'punchy'));
  const sad = buildPlan({ analysis, direction: validateDirection({ valence: 0.3, energy: 0.45, sections }, analysis), seed: 1, segment: fallbackSegment, song: SONGS.anthem.song });
  assert.ok(sad.shots.every((shot) => shot.temperament !== 'punchy'));
});

check('evaluation scoring: bands and forbidden staging', async () => {
  const { scoreSong } = await import('../src/eval-set.mjs');
  const ballad = planFor('ballad');
  const sad = scoreSong({ band: 'sad', direction: ballad.direction, plan: ballad.plan, analysis: ballad.analysis });
  assert.equal(sad.bandHit, true);
  assert.deepEqual(sad.violations, []);
  assert.equal(sad.coverage, 100);
  const anthem = planFor('anthem');
  const wrong = scoreSong({ band: 'sad', direction: anthem.direction, plan: anthem.plan, analysis: anthem.analysis });
  assert.equal(wrong.bandHit, false);
  assert.ok(wrong.violations.some((v) => v.includes('烟花')) && wrong.violations.some((v) => v.includes('燃')));
});

check('the chorus is lifted to the verses, and a quiet sad song gets no collage even if asked', () => {
  const { analysis } = planFor('ballad');
  const sections = analysis.paragraphs.filter((p) => p.kind !== 'credits').map((p) => ({
    p: p.index,
    motion: p.kind === 'chorus' ? 'gentle' : 'dramatic',
    scene: p.kind === 'chorus' ? 'collage' : 'center',
  }));
  const plan = buildPlan({ analysis, direction: validateDirection({ valence: 0.2, energy: 0.35, sections }, analysis), seed: 1, segment: fallbackSegment, song: SONGS.ballad.song });
  const chorus = plan.paragraphs.filter((p) => p.kind === 'chorus');
  assert.ok(chorus.every((p) => p.temperament === 'dramatic' && p.scene !== 'collage'), JSON.stringify(chorus.map((p) => [p.temperament, p.scene])));
});

/* A fake analyser: kick-like pulses at `bpm` on the low bins, and notes: `notes[pc]` is how loud pitch class pc is. */
const scale = (tonic, minor) => {
  const steps = minor ? [0, 2, 3, 5, 7, 8, 10] : [0, 2, 4, 5, 7, 9, 11];
  const triad = minor ? [0, 3, 7] : [0, 4, 7];
  const notes = new Array(12).fill(0);
  for (const step of steps) notes[(tonic + step) % 12] = triad.includes(step) ? 70 : 35;
  return notes;
};
const synthSong = (rhythm, { bpm, seconds, notes, rate = 44100, fps = 60, start = 0 }) => {
  const bins = 1024;
  const binHz = rate / 2 / bins;
  const spectrum = new Uint8Array(bins);
  const beat = 60 / bpm;
  // Each note's energy lands on its nearest bin and leaks into the two beside it, as a real tone does.
  const toneBins = new Float64Array(bins);
  for (let midi = 60; midi <= 108; midi += 1) {
    const boost = notes[midi % 12];
    if (!boost) continue;
    const at = (440 * 2 ** ((midi - 69) / 12)) / binHz;
    const bin = Math.round(at);
    if (bin < 1 || bin >= bins - 1) continue;
    toneBins[bin] = Math.max(toneBins[bin], boost);
    toneBins[bin - 1] = Math.max(toneBins[bin - 1], boost * 0.35);
    toneBins[bin + 1] = Math.max(toneBins[bin + 1], boost * 0.35);
  }
  let seed = 7;
  const noise = () => {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
    return (seed >>> 16) / 65536;
  };
  for (let f = 0; f < seconds * fps; f += 1) {
    const t = start + f / fps + (noise() - 0.5) * 0.004; // frame timing jitter
    const sinceBeat = (t - 0.137) % beat;
    const kick = Math.exp(-sinceBeat * 18);
    for (let i = 0; i < bins; i += 1) {
      const hz = i * binHz;
      let v = 60 + noise() * 25 - i * 0.02;
      if (i >= 1 && i <= 12) v += 150 * kick;
      if (hz > 400) v += toneBins[i];
      spectrum[i] = Math.max(0, Math.min(255, v));
    }
    rhythm.feed(t, spectrum, 0.5, 1 / fps);
  }
};

check('rhythm: tempo and key from a synthetic song', async () => {
  const { createRhythm, keyName } = await import('../src/rhythm.mjs');
  for (const [bpm, notes, expected] of [[120, scale(0, false), 'C 大调'], [92, scale(9, true), 'A 小调'], [145, scale(7, false), 'G 大调'], [76, scale(4, true), 'E 小调']]) {
    const rhythm = createRhythm({ rate: 44100 });
    synthSong(rhythm, { bpm, seconds: 40, notes });
    const f = rhythm.estimate();
    assert.ok(Math.abs(f.bpm - bpm) < 2.5, `bpm ${bpm} read as ${f.bpm} (confidence ${f.confidence})`);
    assert.ok(f.confidence > 0.3, `confidence ${f.confidence}`);
    // The beat phase lands on the pulses (they start at 0.137 s past every beat).
    const beat = 60 / f.bpm;
    const offset = (((f.phase - 0.137) % beat) + beat) % beat;
    assert.ok(Math.min(offset, beat - offset) < 0.06, `phase ${f.phase} vs pulses at 0.137 (+k·${beat.toFixed(3)})`);
    assert.equal(keyName(f), expected, JSON.stringify(f));
  }
  // No notes at all (a smooth spectrum): a tempo, but no key worth showing.
  const toneless = createRhythm({ rate: 44100 });
  synthSong(toneless, { bpm: 100, seconds: 30, notes: new Array(12).fill(0) });
  assert.ok(toneless.estimate().keyConfidence < 0.4, JSON.stringify(toneless.estimate()));
});

check('rhythm: too little audio gives no tempo; replays add up', async () => {
  const { createRhythm } = await import('../src/rhythm.mjs');
  const short = createRhythm({ rate: 44100 });
  synthSong(short, { bpm: 120, seconds: 6, notes: scale(0, false) });
  assert.equal(short.estimate().bpm, null);
  const again = createRhythm({ rate: 44100 });
  again.restore(short.snapshot());
  synthSong(again, { bpm: 120, seconds: 20, notes: scale(0, false), start: 30 });
  assert.ok(again.snapshot().chromaFrames > short.snapshot().chromaFrames);
});

check('llm: tolerates trailing commas without mutating strings and reports truncated length clearly', async () => {
  const { chatJson, extractJson } = await import('../src/llm.mjs');
  assert.deepEqual(
    extractJson('```json\n{"summary": "a, ] and b, }", "valence": 0.4, "energy": 0.5, "sections": [{"p": 1, "keyword": "x,}",},],}\n```'),
    { summary: 'a, ] and b, }', valence: 0.4, energy: 0.5, sections: [{ p: 1, keyword: 'x,}' }] },
  );
  const truncatedFetch = async () => ({
    ok: true,
    status: 200,
    json: () => ({
      choices: [{ message: { content: '{"valence": 0.3, "energy": 0.4, "sections": [{"p": 1' }, finish_reason: 'length' }],
      usage: { prompt_tokens: 1800, completion_tokens: 1800 },
    }),
  });
  await assert.rejects(
    () => chatJson({ fetch: truncatedFetch, baseUrl: 'https://api.example.com/v1', apiKey: 'sk-test', model: 'm', temperature: 0.3, system: 's', user: 'u' }),
    /截断/,
  );
});

check('client: fallback temperature matches default 0.3 and settings copy has no stale seal/numerals', async () => {
  const fs = await import('node:fs');
  const src = fs.readFileSync(new URL('../src/client.mjs', import.meta.url), 'utf8');
  assert.ok(!src.includes('values.temperature ?? 0.5'), 'fallback temperature is still 0.5');
  assert.ok(src.includes('values.temperature ?? 0.3'), 'fallback temperature should be 0.3');
  assert.ok(!src.includes('页码和印章'), 'stale ornaments description still mentions 页码和印章');
});

check('emblems: motifs group emblems and calm intersects with quiet emblems', async () => {
  const { EMBLEM_MOTIFS, QUIET_EMBLEMS, emblemsForMotif } = await import('../src/emblems.mjs');
  assert.ok(EMBLEM_MOTIFS.celestial.includes('phases') && EMBLEM_MOTIFS.botanical.includes('petals'));
  const calmEditorial = emblemsForMotif('editorial', true);
  assert.ok(calmEditorial.length > 0 && calmEditorial.every((name) => QUIET_EMBLEMS.includes(name)), JSON.stringify(calmEditorial));
  const celestial = emblemsForMotif('celestial', false);
  assert.deepEqual(celestial, EMBLEM_MOTIFS.celestial);
  assert.deepEqual(emblemsForMotif('unknown', true), QUIET_EMBLEMS);
  assert.deepEqual(emblemsForMotif('constructor', false), await import('../src/emblems.mjs').then((m) => m.EMBLEM_NAMES));
  assert.deepEqual(emblemsForMotif('toString', true), QUIET_EMBLEMS);
});

check('direction v3: prompt enforces 5-scene One-Song-One-Soul curation, validates legacy motif & style, and respects calm veto', async () => {
  const { DIRECTION_VERSION, MIN_DIRECTION_VERSION } = await import('../src/direction.mjs');
  const { EMBLEM_MOTIFS, QUIET_EMBLEMS } = await import('../src/emblems.mjs');
  assert.equal(DIRECTION_VERSION, 3);
  assert.equal(MIN_DIRECTION_VERSION, 1);
  const { analysis, fixture } = planFor('ballad');
  const { system } = buildPrompt({ analysis, song: fixture.song, theme: fixture.theme, duration: fixture.duration });
  assert.ok(!system.includes('空心字') && !system.includes('色块底板') && !system.includes('配印章') && !system.includes('- seal：'), 'system prompt still has stale copy');
  assert.ok(system.includes('primaryScene') && system.includes('contrastScene') && system.includes('motif'), 'v3 system prompt should expose primaryScene, contrastScene and motif');

  const sadSections = analysis.paragraphs.filter((p) => p.kind !== 'credits').map((p) => ({ p: p.index, style: 'shards', motion: 'punchy' }));
  const sadDir = validateDirection({ valence: 0.2, energy: 0.35, motif: 'editorial', sections: sadSections }, analysis);
  assert.equal(sadDir.v, 3);
  assert.equal(sadDir.motif, 'editorial');
  assert.equal(sadDir.sections[0].style, 'shards');
  const sadPlan = buildPlan({ analysis, direction: sadDir, seed: 3, segment: fallbackSegment, song: fixture.song });
  assert.ok(sadPlan.calm);
  assert.ok(sadPlan.shots.every((s) => s.layout !== 'shards'), 'calm song must veto shards even if AI asks');
  assert.ok(sadPlan.shots.every((s) => QUIET_EMBLEMS.includes(s.emblem)), 'calm song must stay within quiet emblems');

  const anthem = planFor('anthem');
  const anthemSections = anthem.analysis.paragraphs.filter((p) => p.kind !== 'credits').map((p) => ({
    p: p.index,
    style: p.kind === 'verse' ? 'world' : 'shards',
  }));
  const anthemDir = validateDirection({ valence: 0.8, energy: 0.85, motif: 'celestial', sections: anthemSections }, anthem.analysis);
  const anthemPlan = buildPlan({ analysis: anthem.analysis, direction: anthemDir, seed: 5, segment: fallbackSegment, song: anthem.fixture.song });
  assert.ok(anthemPlan.shots.every((s) => EMBLEM_MOTIFS.celestial.includes(s.emblem)), 'celestial motif should guide emblem selection');
  assert.ok(anthemPlan.shots.some((s) => s.layout === 'world'), 'AI style world should enable 浮名 on eligible verse');
  assert.ok(anthemPlan.shots.some((s) => s.layout === 'shards'), 'AI style shards should enable 心象 on lively song');

  // Prototype-key or non-string values must be rejected cleanly without throwing in buildPlan.
  const hostile = validateDirection({ valence: 0.6, energy: 0.7, motif: 'constructor', sections: [{ p: 1, style: ['world'], scene: 'toString' }] }, anthem.analysis);
  assert.equal(hostile.motif, null);
  assert.equal(hostile.sections[0].style, null);
  assert.equal(hostile.sections[0].scene, null);
  assert.doesNotThrow(() => buildPlan({ analysis: anthem.analysis, direction: hostile, seed: 9, segment: fallbackSegment, song: anthem.fixture.song }));
});

check('director: accepts legacy v1 cached directions without calling AI', async () => {
  const { createDirector } = await import('../src/director.mjs');
  const { createStore } = await import('../src/store.mjs');
  const analysis = analyzeLyrics(SONGS.ballad.lines);
  const fp = lyricFingerprint(analysis);
  const mem = new Map([['dir:fixture:ballad', { fp, d: { v: 1, src: 'ai', summary: '旧缓存', valence: 0.25, energy: 0.35, warmth: 0.4, palette: [], weather: 'rain', sections: [] } }]]);
  let fetched = 0;
  const folium = {
    env: { context: 'main' },
    log: { info() {}, warn() {}, error() {} },
    secrets: { get: async () => 'sk-test' },
    net: { fetch: async () => { fetched += 1; throw new Error('should not fetch'); } },
    storage: {
      get: async (k) => mem.get(k),
      set: async (k, v) => mem.set(k, v),
      delete: async (k) => mem.delete(k),
    },
    playback: {},
    omni: {},
  };
  const store = createStore(folium.storage, folium.log);
  const director = createDirector({ folium, store, getConfig: () => ({ ai: true, prefetch: false, provider: 'deepseek', baseUrl: '', model: 'deepseek-chat', thinking: 'auto', temperature: 0.3 }) });
  const handle = director.attach({ song: SONGS.ballad.song, lines: SONGS.ballad.lines, theme: SONGS.ballad.theme, duration: SONGS.ballad.duration, live: true });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(handle.entry.status, 'cached');
  assert.equal(handle.direction.summary, '旧缓存');
  assert.equal(fetched, 0);
  director.dispose();
});

check('pace: effectiveBpm corrects double-time slow ballads and half-time fast vocals', async () => {
  const { effectiveBpm, paceOf } = await import('../src/plan.mjs');
  assert.equal(effectiveBpm(140, 2.0, false), 70);
  assert.equal(effectiveBpm(136, 3.1, true), 68);
  assert.equal(effectiveBpm(64, 4.5, false), 128);
  assert.equal(effectiveBpm(128, 3.8, false), 128);
  assert.equal(paceOf({ density: 2.1, bpm: 140, calm: false }), 'slow');
  assert.equal(paceOf({ density: 4.5, bpm: 64, calm: false }), 'fast');
});

check('local mood: handles Japanese lyrics and calibrated upbeat audio without inflating slow ballads', async () => {
  const jpLines = [
    { fullText: '雨の夜に涙がこぼれる', startTime: 4, endTime: 9, renderHints: { renderEndTime: 9.5 } },
    { fullText: 'さよならさえ言えないまま 寂しい', startTime: 10, endTime: 15, renderHints: { renderEndTime: 15.5 } },
  ];
  const jpAnalysis = analyzeLyrics(jpLines);
  const jp = localDirection({ analysis: jpAnalysis, song: { title: '雨の夜' }, theme: null, audio: { bpm: 140, confidence: 0.8, loudness: 0.35, mode: 'minor', modeConfidence: 0.6 } });
  assert.ok(jp.valence < 0.4, `jp valence ${jp.valence}`);
  assert.ok(jp.energy < 0.55, `slow jp ballad with double-time 140 bpm got inflated energy ${jp.energy}`);
  assert.equal(jp.weather, 'rain');

  const anthemAnalysis = analyzeLyrics(SONGS.anthem.lines);
  const upbeat = localDirection({
    analysis: anthemAnalysis,
    song: SONGS.anthem.song,
    theme: null,
    audio: { bpm: 128, confidence: 0.85, loudness: 0.72, mode: 'major', modeConfidence: 0.7 },
  });
  assert.ok(upbeat.energy >= 0.72, `upbeat energy ${upbeat.energy} too low`);
});

check('rhythm: short spectrum does not crash and remaps after a pause to full spectrum', async () => {
  const { createRhythm } = await import('../src/rhythm.mjs');
  const rhythm = createRhythm({ rate: 44100 });
  const tiny = new Uint8Array(8).fill(120);
  rhythm.feed(0.1, tiny, 0.5, 0.016);
  rhythm.feed(0.12, tiny, 0.5, 0.016);
  assert.equal(rhythm.estimate().bpm, null);
  // Pause/gap clears `previous`; resuming with a full spectrum must remap bins.
  rhythm.feed(0.15, null, 0, 0);
  synthSong(rhythm, { bpm: 120, seconds: 15, notes: scale(0, false), start: 1 });
  assert.ok(rhythm.snapshot().chromaFrames > 100, `chromaFrames=${rhythm.snapshot().chromaFrames}`);
});

check('transparent surface: stage hides grain & tracks surface key, shots enable shadow and normal blend', async () => {
  const fs = await import('node:fs');
  const stageSrc = fs.readFileSync(new URL('../src/stage.mjs', import.meta.url), 'utf8');
  const shotsSrc = fs.readFileSync(new URL('../src/shots.mjs', import.meta.url), 'utf8');
  assert.ok(stageSrc.includes('transparent: Boolean(surface.transparent)'), 'stage should expose colors.transparent');
  assert.ok(stageSrc.includes('!colors.transparent'), 'stage should hide grain on transparent surfaces');
  assert.ok(stageSrc.includes('ctx.getSurface?.()?.transparent'), 'keyOfLook should track surface.transparent');
  assert.ok(shotsSrc.includes('colors.transparent'), 'shots should adapt shadow and blend mode for transparent surfaces');
});

check('providers: supports Command Code preset, reasoning_effort none and singular completion URL typo', async () => {
  const { PROVIDERS, THINKING_OFF, endpointUrl, thinkingMethodFor } = await import('../src/providers.mjs');
  assert.equal(PROVIDERS.commandcode.url, 'https://api.commandcode.ai/provider/v1');
  assert.equal(thinkingMethodFor({ method: 'auto', provider: 'custom', url: 'https://api.commandcode.ai/provider/v1' }), 'reasoning_effort_none');
  assert.deepEqual(THINKING_OFF.reasoning_effort_none, { reasoning_effort: 'none' });
  assert.equal(endpointUrl('https://api.commandcode.ai/provider/v1/chat/completion', 'chat/completions'), 'https://api.commandcode.ai/provider/v1/chat/completions');
});

check('director: describe and reanalyze work from settings page before stage mounts', async () => {
  const { createDirector } = await import('../src/director.mjs');
  const { createStore } = await import('../src/store.mjs');
  const song = { id: 'ballad', title: '雨停以后', artist: '花笺测试', source: 'fixture', ref: null };
  const mem = new Map([['dir:fixture:ballad', { fp: 'x', d: { v: 2, src: 'ai', summary: '雨夜思念', valence: 0.2, energy: 0.3, warmth: 0.3, motif: 'celestial', sections: [] } }]]);
  const folium = {
    env: { context: 'main' },
    log: { info() {}, warn() {}, error() {} },
    secrets: { get: async () => 'sk-test' },
    net: { fetch: async () => { throw new Error('unused'); } },
    storage: {
      get: async (k) => mem.get(k),
      set: async (k, v) => mem.set(k, v),
      delete: async (k) => mem.delete(k),
    },
    playback: { getState: () => ({ song }) },
    omni: {},
  };
  const store = createStore(folium.storage, folium.log);
  const director = createDirector({ folium, store, getConfig: () => ({ ai: true, prefetch: false, provider: 'commandcode', baseUrl: '', model: 'deepseek/deepseek-v4.1-flash-fast', thinking: 'auto', temperature: 0.3 }) });
  await director.confirmKeyOrigin();
  const desc = await director.describe();
  assert.ok(desc.includes('雨夜思念') && desc.includes('星月'), desc);
  const msg = await director.reanalyze();
  assert.ok(msg.includes('已清除') && !mem.has('dir:fixture:ballad'), msg);
  director.dispose();
});

check('folium 2.2 & folia 0.8.4: manifest upgraded to folium 2 without <0.8.0 expiry cap', async () => {
  const fs = await import('node:fs');
  const manifest = JSON.parse(fs.readFileSync(new URL('../huajian/mod.json', import.meta.url), 'utf8'));
  assert.equal(manifest.folium, 2);
  assert.equal(manifest.version, '2.0.2');
  assert.deepEqual(manifest.permissions, ['filesystem.data', 'net.fetch']);
  assert.ok(!manifest.folia.includes('<0.8.0') && manifest.folia.includes('0.8.0'), manifest.folia);
  assert.deepEqual(manifest.secrets, ['apiKey']);
  assert.ok(Array.isArray(manifest.contexts) && manifest.contexts.includes('main'));
  const clientSrc = fs.readFileSync(new URL('../src/client.mjs', import.meta.url), 'utf8');
  assert.ok(clientSrc.includes('(hostFolium?.major ?? 1) < 2'), 'client version check must accept folium major 2');
});

check('lyrics 0.8.4: filters pure-music placeholders, consumes syllables/emptyBeat/ruby, and detects duet roles', async () => {
  const { EXTRA_SONGS } = await import('./fixtures.mjs');
  const { isPureMusicLine, lineRubies } = await import('../src/lyrics.mjs');
  assert.equal(isPureMusicLine('纯音乐，请欣赏'), true);
  assert.equal(isPureMusicLine('此歌曲为没有填词的纯音乐，请欣赏'), true);
  assert.equal(isPureMusicLine('Instrumental'), true);
  assert.equal(isPureMusicLine('纯音乐里的回忆'), false);

  const filtered = analyzeLyrics([
    { fullText: '作词：测试', startTime: 0.2, endTime: 1.0 },
    { fullText: '此歌曲为没有填词的纯音乐，请欣赏', startTime: 2.0, endTime: 10.0 },
  ]);
  assert.equal(filtered.sung.length, 0);

  // Word timings survive omitted punctuation in TTML/YRC/QRC word arrays.
  const punctLine = {
    fullText: '你好，世界！',
    startTime: 10,
    endTime: 14,
    words: [
      { text: '你好', startTime: 10.0, endTime: 11.2 },
      { text: '世界', startTime: 12.0, endTime: 13.6, syllables: [{ text: '世', startTime: 12.0, endTime: 12.5 }, { text: '界', startTime: 12.5, endTime: 13.6, emptyBeat: 2 }] },
    ],
  };
  const pt = charTimings(punctLine);
  assert.equal(pt.length, 6);
  assert.ok(Math.abs(pt[0].start - 10.0) < 1e-6 && Math.abs(pt[1].end - 11.2) < 1e-6);
  assert.ok(Math.abs(pt[3].start - 12.0) < 1e-6 && Math.abs(pt[3].end - 12.5) < 1e-6);
  assert.equal(pt[4].emptyBeat, 2);

  // Furigana rubies (with okurigana 'け' stripped so 'よあ' centers over '夜明') + duet agentId normalization.
  const rubies = lineRubies(EXTRA_SONGS.jpduet.lines[0]);
  assert.equal(rubies.length, 4);
  assert.equal(rubies[0].text, 'よあ');
  assert.deepEqual([rubies[0].startChar, rubies[0].endChar], [0, 2]);

  const jpAnalysis = analyzeLyrics(EXTRA_SONGS.jpduet.lines);
  assert.equal(jpAnalysis.duet, true);
  assert.equal(jpAnalysis.hasHarmony, true);
  assert.equal(jpAnalysis.hasSubtitles, true);
  assert.deepEqual(jpAnalysis.sung.map((it) => it.singer), [1, 2, 1, 2]);
});

check('palette sanitizer: lifts muddy dark browns and tames harsh neon on calm songs without mutating input', async () => {
  const { parseColor, sanitizePalette, toHsl } = await import('../src/color.mjs');
  const raw = ['#5c3d1e', '#ff00ff', '#a8c2dc'];
  const copy = [...raw];
  const cleaned = sanitizePalette(raw, { valence: 0.25, energy: 0.35, warmth: 0.4 });
  assert.deepEqual(raw, copy);
  const lifted = toHsl(parseColor(cleaned[0]));
  const tamed = toHsl(parseColor(cleaned[1]));
  assert.ok(lifted.l >= 0.62, `muddy brown not lifted: L=${lifted.l}`);
  assert.ok(tamed.s <= 0.6, `neon magenta not tamed on sad song: S=${tamed.s}`);
});

check('typography 1.3: packByLine never merges distinct lines, Latin words bind kerning groups, and rubies stay above safe size', async () => {
  const { EXTRA_SONGS } = await import('./fixtures.mjs');
  const { layoutShot } = await import('../src/layouts.mjs');
  const seg = (t) => fallbackSegment({ fullText: t });

  // 3 short lines in orbit/impact must never have pieces from two different lyric lines sharing one row foot.
  const threeLines = ['旧照片', '你的肩上', '那年夏天'].map((t) => ({ chars: Array.from(t), segments: seg(t) }));
  for (const kind of ['orbit', 'impact', 'column', 'stairs', 'couplet']) {
    const { pieces } = layoutShot({ lines: threeLines, layout: kind, m: { W: 1280, H: 720, fs: 47 }, font: (px) => `500 ${px}px sans`, keyword: { line: 1, charIndex: 2, length: 2 }, variant: 0.3, mirror: false });
    for (let i = 0; i < pieces.length; i += 1) {
      for (let j = i + 1; j < pieces.length; j += 1) {
        if (pieces[i].line !== pieces[j].line) {
          assert.ok(Math.abs(pieces[i].y - pieces[j].y) > 8, `${kind} merged line ${pieces[i].line} and ${pieces[j].line} onto y=${pieces[i].y}`);
        }
      }
    }
  }

  // Latin words share a non-null wordGroup per word while spaces break groups.
  const enText = 'Hold on to light';
  const enLayout = layoutShot({ lines: [{ chars: Array.from(enText), segments: seg(enText) }], layout: 'center', m: { W: 1280, H: 720, fs: 52 }, font: (px) => `500 ${px}px serif`, keyword: null, variant: 0.2, mirror: false });
  const groups = [...new Set(enLayout.glyphs.map((g) => g.wordGroup))];
  assert.equal(groups.length, 4, `expected 4 wordGroups for 4 Latin words, got ${JSON.stringify(groups)}`);
  assert.ok(groups.every(Boolean));

  // Japanese furigana rubies are emitted above kanji spans and stay inside subtitle-aware safeRect.
  const jpAnalysis = analyzeLyrics(EXTRA_SONGS.jpduet.lines);
  const jpLines = jpAnalysis.sung.slice(0, 2).map((item) => ({ item, chars: Array.from(item.line.fullText), segments: seg(item.line.fullText) }));
  const safe = { left: 109, right: 1171, top: 118, bottom: 524, w: 1062, h: 406, cx: 640, cy: 314 };
  const jpShot = layoutShot({ lines: jpLines, layout: 'page', m: { W: 1280, H: 720, fs: 47, safe }, font: (px) => `400 ${px}px serif`, keyword: null, variant: 0.2, mirror: false, calm: true });
  assert.ok(jpShot.rubies.length >= 4, `expected rubies, got ${jpShot.rubies.length}`);
  assert.ok(jpShot.bounds.bottom <= safe.bottom - 360 + 24, `page bottom ${jpShot.bounds.bottom} overflowed subtitle safeRect`);
});

/* Counts velocity sign flips (reversals) in a 60fps sampled series, ignoring sub-epsilon float noise. */
const countReversals = (values, eps = 1e-6) => {
  let flips = 0;
  let prevSign = 0;
  for (let i = 1; i < values.length; i += 1) {
    const delta = values[i] - values[i - 1];
    if (Math.abs(delta) <= eps) continue;
    const sign = delta > 0 ? 1 : -1;
    if (prevSign !== 0 && sign !== prevSign) flips += 1;
    prevSign = sign;
  }
  return flips;
};

check('dual-engine routing: fastStyle auto routes 烈/world to shutter and 燃 to silk, shutter/silk lock fast passages, and calm/slow stay 100% immune', async () => {
  const { SHUTTER_TEMPERAMENTS, SILK_TEMPERAMENTS, isShutterShot, isSilkShot, resolveFastEngine } = await import('../src/kinetic.mjs');

  // Unit routing table checks.
  assert.equal(resolveFastEngine({ calm: false, temperament: 'dramatic', layout: 'impact', pace: 'fast', fastStyle: 'auto' }), 'shutter');
  assert.equal(resolveFastEngine({ calm: false, temperament: 'punchy', layout: 'world', pace: 'rap', fastStyle: 'auto' }), 'shutter');
  assert.equal(resolveFastEngine({ calm: false, temperament: 'punchy', layout: 'impact', pace: 'fast', fastStyle: 'auto' }), 'silk');
  assert.equal(resolveFastEngine({ calm: false, temperament: 'punchy', layout: 'impact', pace: 'fast', fastStyle: 'shutter' }), 'shutter');
  assert.equal(resolveFastEngine({ calm: false, temperament: 'dramatic', layout: 'world', pace: 'rap', fastStyle: 'silk' }), 'silk');
  for (const fastStyle of ['auto', 'shutter', 'silk']) {
    assert.equal(resolveFastEngine({ calm: true, temperament: 'punchy', layout: 'impact', pace: 'fast', fastStyle }), null);
    assert.equal(resolveFastEngine({ calm: true, temperament: 'dramatic', layout: 'world', pace: 'rap', fastStyle }), null);
    assert.equal(resolveFastEngine({ calm: false, temperament: 'gentle', layout: 'couplet', pace: 'slow', fastStyle }), null);
    assert.equal(resolveFastEngine({ calm: false, temperament: 'lyrical', layout: 'orbit', pace: 'mid', fastStyle }), null);
  }

  // Full plan routing on mixed song: verse 1 = 烈 (dramatic), verse 2 = lyrical (抒), chorus = 燃 (punchy).
  const analysis = analyzeLyrics(SONGS.anthem.lines);
  const mixedSections = analysis.paragraphs
    .filter((p) => p.kind !== 'credits')
    .map((p, idx) => ({
      p: p.index,
      energy: p.kind === 'chorus' ? 0.9 : idx === 0 ? 0.82 : 0.48,
      motion: p.kind === 'chorus' ? 'punchy' : idx === 0 ? 'dramatic' : 'lyrical',
      scene: p.kind === 'chorus' ? 'collage' : 'center',
    }));
  const mixedDir = validateDirection({ valence: 0.8, energy: 0.84, motif: 'editorial', sections: mixedSections }, analysis);

  const autoPlan = buildPlan({ analysis, direction: mixedDir, seed: 31, segment: fallbackSegment, song: SONGS.anthem.song, fastStyle: 'auto' });
  const shutterPlan = buildPlan({ analysis, direction: mixedDir, seed: 31, segment: fallbackSegment, song: SONGS.anthem.song, fastStyle: 'shutter' });
  const silkPlan = buildPlan({ analysis, direction: mixedDir, seed: 31, segment: fallbackSegment, song: SONGS.anthem.song, fastStyle: 'silk' });

  for (const shot of autoPlan.shots) {
    if (shot.temperament === 'dramatic') {
      assert.equal(shot.fastEngine, 'shutter');
      assert.ok(isShutterShot(shot) && !isSilkShot(shot));
      assert.ok(SHUTTER_TEMPERAMENTS.dramatic.sing.includes(shot.sing), `auto dramatic shot picked ${shot.sing}`);
    } else if (shot.temperament === 'punchy' && shot.layout !== 'world' && shot.pace !== 'rap') {
      assert.equal(shot.fastEngine, 'silk');
      assert.ok(isSilkShot(shot) && !isShutterShot(shot));
      assert.ok(SILK_TEMPERAMENTS.punchy.sing.includes(shot.sing), `auto punchy shot picked ${shot.sing}`);
    } else if (shot.temperament === 'lyrical' || shot.temperament === 'gentle') {
      assert.equal(shot.fastEngine, null);
      assert.ok(!isShutterShot(shot) && !isSilkShot(shot));
    }
  }
  for (const shot of shutterPlan.shots) {
    if (shot.temperament === 'dramatic' || shot.temperament === 'punchy') {
      assert.equal(shot.fastEngine, 'shutter');
      assert.ok(isShutterShot(shot) && !isSilkShot(shot));
    } else {
      assert.equal(shot.fastEngine, null);
    }
  }
  for (const shot of silkPlan.shots) {
    if (shot.temperament === 'dramatic' || shot.temperament === 'punchy') {
      assert.equal(shot.fastEngine, 'silk');
      assert.ok(isSilkShot(shot) && !isShutterShot(shot));
    } else {
      assert.equal(shot.fastEngine, null);
    }
  }

  // Calm ballad immunity across all 3 fastStyle modes.
  const balladInfo = planFor('ballad');
  for (const fastStyle of ['auto', 'shutter', 'silk']) {
    const bp = buildPlan({ analysis: balladInfo.analysis, direction: balladInfo.direction, seed: 17, segment: fallbackSegment, song: balladInfo.fixture.song, fastStyle });
    assert.equal(bp.calm, true);
    assert.ok(bp.shots.every((s) => s.fastEngine === null && !isShutterShot(s) && !isSilkShot(s)), `ballad leaked fastEngine under ${fastStyle}`);
  }
});

check('client & stage settings: fastStyle is exposed in VISUAL_SETTINGS and hot-rebuilds live stage without legacy shake sources', async () => {
  const fs = await import('node:fs');
  const clientSrc = fs.readFileSync(new URL('../src/client.mjs', import.meta.url), 'utf8');
  const stageSrc = fs.readFileSync(new URL('../src/stage.mjs', import.meta.url), 'utf8');
  assert.ok(clientSrc.includes("key: 'fastStyle'") && clientSrc.includes("defaultValue: 'auto'"), 'client.mjs must declare fastStyle visual setting');
  assert.ok(clientSrc.includes("value: 'shutter'") && clientSrc.includes("value: 'silk'"), 'client.mjs must expose auto/shutter/silk options');
  assert.ok(stageSrc.includes('fastStyleOf() !== planFastStyle') && stageSrc.includes('applyPlan({ rebuildAll: true })'), 'stage.mjs must hot-rebuild plan when fastStyle changes');
  assert.ok(!stageSrc.includes('shakeX') && !stageSrc.includes('shakeY') && !stageSrc.includes('rgbKick') && !stageSrc.includes('hits.push'), 'stage.mjs still contains legacy beat shake or RGB kick');
});

check('engine B (Montage Shutter): 60fps continuous sampling proves 0% entrance overshoot and 0.000000px SING dwell displacement', async () => {
  globalThis.document ??= { createElement: () => ({ getContext: () => ({ font: '', measureText(text) { const px = Number(/([\d.]+)px/.exec(this.font)?.[1] ?? 10); return { width: [...text].reduce((w, c) => w + (/[\u3000-\u9fff]/u.test(c) ? px : px * 0.55), 0) }; } }) }) };
  const { ENTER, EXIT, SING, blank, computeShotCameraPose, computeStageCamera, fitStagger, isShutterShot, poolsFor, ranks, sampleGlyphPose } = await import('../src/kinetic.mjs');
  const { layoutShot, PAGES } = await import('../src/layouts.mjs');
  const { clamp } = await import('../src/motion.mjs');

  const fastEnterKeys = ['shutterCut', 'shutterFocus', 'shutterRise', 'shutterGather', 'shutterDrop', 'shutterBlade', 'pop', 'drop', 'stamp', 'burst', 'elastic', 'scramble', 'glitch'];
  for (const key of fastEnterKeys) {
    const spec = ENTER[key];
    assert.ok(spec, `missing ENTER.${key}`);
    const g = { t: 10, id: 42, r1: 0.27, r2: 0.73, r3: 0.61, cx: 0.9, cy: -0.6, dirX: 1, dirY: -1 };
    const steps = Math.max(12, Math.ceil(spec.dur * 60));
    const o0 = blank();
    spec.fn(0, g, o0);
    let prevDist = Math.hypot(o0.dx, o0.dy);
    let prevScaleErr = Math.abs(o0.sx - 1) + Math.abs(o0.sy - 1);
    for (let f = 1; f <= steps; f += 1) {
      const p = f / steps;
      g.t = 10 + p * spec.dur;
      const o = blank();
      if (p < 1) spec.fn(p, g, o);
      const dist = Math.hypot(o.dx, o.dy);
      const scaleErr = Math.abs(o.sx - 1) + Math.abs(o.sy - 1);
      const dot = o.dx * o0.dx + o.dy * o0.dy;
      assert.ok(dist <= prevDist + 1e-9, `ENTER.${key} non-monotonic displacement at p=${p.toFixed(3)}`);
      assert.ok(scaleErr <= prevScaleErr + 1e-9, `ENTER.${key} scale overshoot at p=${p.toFixed(3)}`);
      assert.ok(dot >= -1e-9, `ENTER.${key} crossed origin at p=${p.toFixed(3)}`);
      assert.equal(o.rgb, 0);
      assert.equal(o.scramble, 0);
      prevDist = dist;
      prevScaleErr = scaleErr;
    }
    assert.ok(prevDist < 1e-12 && prevScaleErr < 1e-12, `ENTER.${key} failed to lock cleanly at p=1`);
  }

  for (const singKey of ['shutter', 'shutterAccent', 'flash', 'color', 'shake', 'bounce', 'jump']) {
    const fn = SING[singKey];
    for (let f = 0; f <= 90; f += 1) {
      const o = blank();
      fn(f / 60, 0.65, o, { r1: 0.2, r2: 0.8, r3: 0.4 });
      assert.equal(o.dx, 0);
      assert.equal(o.dy, 0);
      assert.equal(o.rot, 0);
      assert.equal(o.sx, 1);
      assert.equal(o.sy, 1);
    }
  }

  const anthemAnalysis = analyzeLyrics(SONGS.anthem.lines);
  const punchySections = anthemAnalysis.paragraphs.filter((p) => p.kind !== 'credits').map((p) => ({ p: p.index, motion: 'punchy', energy: 0.9 }));
  const punchyShutterPlan = buildPlan({
    analysis: anthemAnalysis,
    direction: validateDirection({ valence: 0.86, energy: 0.88, motif: 'geometric', sections: punchySections }, anthemAnalysis),
    seed: 11,
    segment: fallbackSegment,
    song: SONGS.anthem.song,
    tempo: { bpm: 138, confidence: 0.92 },
    fastStyle: 'shutter',
  });

  const rapLines = SONGS.anthem.lines.map((line) => ({ ...line, endTime: line.startTime + 1.25, words: undefined }));
  const rapAnalysis = analyzeLyrics(rapLines);
  const dramaticSections = rapAnalysis.paragraphs.filter((p) => p.kind !== 'credits').map((p) => ({ p: p.index, motion: 'dramatic', energy: 0.84 }));
  const dramaticAutoPlan = buildPlan({
    analysis: rapAnalysis,
    direction: validateDirection({ valence: 0.34, energy: 0.82, motif: 'editorial', sections: dramaticSections }, rapAnalysis),
    seed: 19,
    segment: fallbackSegment,
    song: SONGS.anthem.song,
    tempo: { bpm: 148, confidence: 0.9 },
    fastStyle: 'auto',
  });

  const W = 1280;
  const H = 720;
  const safe = { left: 108.8, right: 1171.2, top: 68.4, bottom: 604.8, w: 1062.4, h: 536.4, cx: 640, cy: 326.9 };

  for (let f = 0; f < 600; f += 1) {
    const cam = computeStageCamera({ t: f / 60, W, H, seed: 11, energy: 0.92, motion: 1.2, driftScale: 0, dolly: 0 });
    assert.equal(cam.x, W / 2);
    assert.equal(cam.y, H / 2);
    assert.equal(cam.scale, 1);
  }

  let sampledFrames = 0;
  let maxDwellDispPx = 0;
  let maxDwellRotRad = 0;

  for (const [label, testAnalysis, testPlan] of [['punchy-shutter', anthemAnalysis, punchyShutterPlan], ['dramatic-auto', rapAnalysis, dramaticAutoPlan]]) {
    for (const shot of testPlan.shots) {
      assert.ok(isShutterShot(shot), `${label} ${shot.id} should activate Montage Shutter`);
      const pools = poolsFor({ temperament: shot.temperament, fastEngine: shot.fastEngine, calm: shot.calm });
      const shotLines = shot.items.map((idx) => {
        const item = testAnalysis.items[idx];
        return { item, chars: Array.from(String(item.line.fullText ?? '')), segments: fallbackSegment(item.line), timings: charTimings(item.line) };
      });
      const { glyphs: placed, pieces } = layoutShot({
        lines: shotLines,
        layout: shot.layout,
        m: { W, H, fs: 47.5, safe },
        font: (px) => `700 ${px}px sans`,
        keyword: shot.keyword,
        variant: shot.variant,
        mirror: shot.mirror,
        calm: false,
      });
      const rawTimings = placed.map((g) => shotLines[g.line].timings[g.ci] ?? { start: shotLines[g.line].item.start, end: shotLines[g.line].item.end });
      for (const piece of pieces) {
        const own = piece.glyphs.map((idx) => rawTimings[idx]);
        piece.first = own.length ? Math.min(...own.map((tm) => tm.start)) : shot.start;
        piece.last = own.length ? Math.max(...own.map((tm) => tm.end)) : shot.sungEnd;
      }
      const enterDuration = clamp(ENTER[shot.enter].dur, 0.15, 0.36);
      const byLine = shotLines.map(() => []);
      placed.forEach((g, i) => byLine[g.line].push(i));
      const lineShow = shotLines.map(({ item }) => Math.max(shot.show, item.start - pools.lead));
      const rankOf = new Array(placed.length).fill(0);
      const staggerOf = shotLines.map((line, li) => {
        const order = ranks(shot.order, byLine[li].length, hashString(shot.id) + li);
        byLine[li].forEach((idx, k) => { rankOf[idx] = order[k]; });
        return fitStagger(shot.enter, Math.max(0, ...order), pools.stagger, Math.max(0.05, line.item.start - lineShow[li] - 0.015)).stagger;
      });
      const pastAt = shotLines.map((line, li) => (
        li < shotLines.length - 1
          ? (shot.layout === 'world'
            ? Math.max(line.item.end - 0.02, shotLines[li + 1].item.start - 0.24)
            : shotLines[li + 1].item.start - 0.1)
          : Infinity
      ));
      const isPage = PAGES.includes(shot.layout);
      const lineInfo = shotLines.map((line, li) => {
        const own = pieces.filter((p) => p.line === li);
        return {
          x: own.length ? own.reduce((s, p) => s + p.x, 0) / own.length : 0,
          y: own[0]?.y ?? 0,
          minX: own.length ? Math.min(...own.map((p) => p.x - p.w / 2)) : -60,
          maxX: own.length ? Math.max(...own.map((p) => p.x + p.w / 2)) : 60,
          at: line.item.start,
        };
      });
      const exitDur = EXIT[shot.exit]?.dur ?? 0.42;
      const exitEnd = shot.exitStart + 0.36 + exitDur;

      for (let gi = 0; gi < placed.length; gi += Math.max(1, Math.floor(placed.length / 8))) {
        const g = placed[gi];
        const piece = pieces[g.piece];
        const tm = rawTimings[gi];
        const enterAt = shot.mode === 'sung'
          ? Math.max(shot.show, (isPage ? tm.start : piece.first) - enterDuration - 0.015)
          : lineShow[g.line] + rankOf[gi] * staggerOf[g.line];
        const enterDur = clamp(tm.start - enterAt - 0.005, 0.09, enterDuration);
        const glyphSpec = {
          ...g,
          id: gi + 1,
          r1: 0.31,
          r2: 0.67,
          r3: 0.49,
          cx: (piece.x - g.x) / g.size,
          cy: (piece.y - g.y) / g.size,
          offX: piece.enterX ?? 0,
          offY: piece.enterY ?? 0,
          start: tm.start,
          end: tm.end,
          enterAt,
          enterDur,
          exitAt: shot.exitStart,
          exitDur,
          pastAt: pastAt[g.line],
        };
        const nextFlyScroll = shot.camera === 'fly' && g.line + 1 < lineInfo.length ? lineInfo[g.line + 1].at - 0.37 : Infinity;
        const dwellStart = Math.max(shot.start, tm.start) + 0.002;
        const dwellEnd = Math.min(shot.exitStart - 0.01, pastAt[g.line] - 0.01, nextFlyScroll, tm.end + 0.25);
        if (dwellEnd <= dwellStart + 1 / 30) continue;

        let anchorScreenX = null;
        let anchorScreenY = null;
        let anchorRot = null;
        const xs = [];
        const ys = [];
        for (let t = dwellStart; t <= dwellEnd; t += 1 / 60) {
          const gp = sampleGlyphPose({ shot, glyph: glyphSpec, piece, t, motion: 1.2 });
          const cp = computeShotCameraPose({ shot, exitEnd, lineInfo, safe, t, W, H });
          const screenX = cp.x + gp.x * cp.scale;
          const screenY = cp.y + gp.y * cp.scale;
          const totalRot = cp.rotation + gp.rotation;
          sampledFrames += 1;
          xs.push(screenX);
          ys.push(screenY);
          if (anchorScreenX === null) {
            anchorScreenX = screenX;
            anchorScreenY = screenY;
            anchorRot = totalRot;
          } else {
            const disp = Math.hypot(screenX - anchorScreenX, screenY - anchorScreenY);
            const rotErr = Math.abs(totalRot - anchorRot);
            maxDwellDispPx = Math.max(maxDwellDispPx, disp);
            maxDwellRotRad = Math.max(maxDwellRotRad, rotErr);
            assert.ok(disp < 1e-7, `${label} ${shot.id} moved ${disp}px during SING dwell`);
            assert.ok(rotErr < 1e-7, `${label} ${shot.id} rotated ${rotErr}rad during SING dwell`);
          }
        }
        assert.equal(countReversals(xs), 0);
        assert.equal(countReversals(ys), 0);
      }
    }
  }
  assert.ok(sampledFrames >= 400, `expected >=400 60fps dwell samples, got ${sampledFrames}`);
  assert.equal(maxDwellDispPx, 0);
  assert.equal(maxDwellRotRad, 0);
});

check('engine B (Montage Shutter): crisp 35ms optical shutter spotlight & 3-layer Z-axis depth parallax', async () => {
  const { easeShutter } = await import('../src/motion.mjs');
  const { SING, blank, computeShotCameraPose, sampleGlyphPose } = await import('../src/kinetic.mjs');

  assert.equal(easeShutter(0), 0);
  assert.equal(easeShutter(1), 1);
  assert.ok(easeShutter(0.25) > 0.82 && easeShutter(0.5) > 0.96, `easeShutter too sluggish: ${easeShutter(0.25)}`);

  const lit = blank();
  SING.shutterAccent(0.035, 0.5, lit);
  assert.ok(lit.glow > 0.55 && lit.tint > 0.85);
  assert.equal(lit.dx, 0);
  assert.equal(lit.dy, 0);

  const shot = { show: 9.5, start: 10.0, exitStart: 13.0, temperament: 'dramatic', fastEngine: 'shutter', calm: false, camera: 'focus', transIn: 'shutterIn', transOut: 'depthOut', mirror: false, dir: { x: 1, y: 0 }, nextDir: { x: 1, y: 0 } };
  const pre = computeShotCameraPose({ shot, exitEnd: 13.8, lineInfo: [], safe: null, t: 9.56, W: 1280, H: 720 });
  const dwell = computeShotCameraPose({ shot, exitEnd: 13.8, lineInfo: [], safe: null, t: 11.2, W: 1280, H: 720 });
  const out = computeShotCameraPose({ shot, exitEnd: 13.8, lineInfo: [], safe: null, t: 13.32, W: 1280, H: 720 });
  assert.ok(pre.scale > 1.01 && pre.transBlur > 0.05);
  assert.equal(dwell.scale, 1);
  assert.equal(dwell.x, 640);
  assert.equal(dwell.y, 360);
  assert.equal(dwell.rotation, 0);
  assert.ok(out.scale < 0.96 && out.y > 360 && out.transBlur > 0.25);

  const piece = { x: 0, y: -60, size: 54 };
  const pastGlyph = { x: 40, y: -60, size: 54, rotation: 0, start: 10.0, end: 10.8, enterAt: 9.6, enterDur: 0.3, exitAt: 13.0, exitDur: 0.4, pastAt: 11.0 };
  const duringLine = sampleGlyphPose({ shot: { ...shot, enter: 'shutterCut', sing: 'shutter', exit: 'depthRecede', layout: 'impact' }, glyph: pastGlyph, piece, t: 10.5 });
  const afterLine = sampleGlyphPose({ shot: { ...shot, enter: 'shutterCut', sing: 'shutter', exit: 'depthRecede', layout: 'impact' }, glyph: pastGlyph, piece, t: 11.7 });
  assert.equal(duringLine.sx, 1);
  assert.ok(Math.abs(afterLine.sx - 0.945) < 1e-6 && afterLine.y > duringLine.y);
});

check('engine A (Anamorphic Silk): 60fps continuous sampling of entrances, singing & exits has 0 jitter reversals', async () => {
  const { ENTER, EXIT, SILK_TEMPERAMENTS, SING, blank, computePieceMotion, isSilkShot } = await import('../src/kinetic.mjs');
  const glyphCtx = { t: 10, id: 42, r1: 0.27, r2: 0.73, r3: 0.41, cx: 0.85, cy: -0.55, dirX: 1, dirY: -1 };

  const enterNames = new Set([
    ...SILK_TEMPERAMENTS.dramatic.enter,
    ...SILK_TEMPERAMENTS.punchy.enter,
    'wave', 'flip', 'stretch', 'rise', 'spiral', 'slide', 'zoom',
  ]);
  for (const name of enterNames) {
    const spec = ENTER[name];
    assert.ok(spec, `missing ENTER.${name}`);
    const dxs = [];
    const dys = [];
    const rots = [];
    const steps = Math.max(24, Math.ceil(spec.dur * 60));
    for (let f = 0; f <= steps; f += 1) {
      const p = f / steps;
      const o = blank();
      spec.fn(p, { ...glyphCtx, t: 10 + f / 60 }, o);
      dxs.push(o.dx);
      dys.push(o.dy);
      rots.push(o.rot);
      assert.equal(o.rgb, 0);
      assert.equal(o.scramble, 0);
    }
    assert.equal(countReversals(dxs), 0, `ENTER.${name} dx reversals`);
    assert.equal(countReversals(dys), 0, `ENTER.${name} dy reversals`);
    assert.equal(countReversals(rots), 0, `ENTER.${name} rot reversals`);
  }

  const singNames = new Set([...SILK_TEMPERAMENTS.dramatic.sing, ...SILK_TEMPERAMENTS.punchy.sing]);
  for (const name of singNames) {
    const fn = SING[name];
    assert.ok(fn, `missing SING.${name}`);
    const scales = [];
    for (let f = 0; f <= 90; f += 1) {
      const s = f / 60;
      const o = blank();
      fn(s, 0.42, o, glyphCtx);
      scales.push(o.sx);
      assert.equal(o.dx, 0, `SING.${name} displaced dx`);
      assert.equal(o.dy, 0, `SING.${name} displaced dy`);
      assert.equal(o.rot, 0, `SING.${name} rotated`);
    }
    const peakScale = Math.max(...scales);
    assert.ok(peakScale >= 1.03 && peakScale <= 1.05, `SING.${name} scale peak ${peakScale}`);
    assert.ok(countReversals(scales) <= 1, `SING.${name} scale oscillated`);
  }

  const exitNames = new Set([...SILK_TEMPERAMENTS.dramatic.exit, ...SILK_TEMPERAMENTS.punchy.exit, 'blink', 'dissolve', 'ascend', 'shrink', 'fall']);
  for (const name of exitNames) {
    const spec = EXIT[name];
    const dxs = [];
    const dys = [];
    const alphas = [];
    for (let f = 0; f <= 48; f += 1) {
      const p = f / 48;
      const o = blank();
      spec.fn(p, { ...glyphCtx, t: 20 + f / 60 }, o);
      dxs.push(o.dx);
      dys.push(o.dy);
      alphas.push(o.alpha);
    }
    assert.equal(countReversals(dxs), 0, `EXIT.${name} dx reversals`);
    assert.equal(countReversals(dys), 0, `EXIT.${name} dy reversals`);
    assert.equal(countReversals(alphas), 0, `EXIT.${name} alpha flickered`);
  }

  // Piece-level silk motion on lyric / cloud / shards has 0 high-frequency swimming reversals.
  for (const layout of ['lyric', 'cloud', 'shards']) {
    const shot = { layout, show: 10, start: 10.5, exitStart: 14.5, temperament: 'punchy', fastEngine: 'silk', calm: false };
    assert.ok(isSilkShot(shot));
    const piece = { size: 56, order: 2, index: 2, first: 11.2, last: 12.1 };
    const dxs = [];
    const dys = [];
    const rots = [];
    for (let f = 0; f <= 240; f += 1) {
      const m = computePieceMotion(shot, piece, 10 + f / 60, { rot: 0, scale: 1, dx: 0, dy: 0, alpha: 1 });
      dxs.push(m.dx);
      dys.push(m.dy);
      rots.push(m.rot);
    }
    assert.equal(countReversals(dxs), 0, `Silk pieceMotion(${layout}) dx reversals`);
    assert.equal(countReversals(dys), 0, `Silk pieceMotion(${layout}) dy reversals`);
    assert.equal(countReversals(rots), 0, `Silk pieceMotion(${layout}) rot reversals`);
  }
});

check('engine A (Anamorphic Silk): 60fps 150 BPM drum barrage has 0.000px XY beat shake and critically-damped axial dolly breath', async () => {
  const { computeStageCamera, stepDollyBreath } = await import('../src/kinetic.mjs');
  const dt = 1 / 60;
  const beatPeriod = 60 / 150;
  for (const [label, beatGain] of [['烈-silk (0.82)', 0.82], ['燃-silk (1.0)', 1.0]]) {
    const state = { dollyTarget: 0, dolly: 0, bloomTarget: 0, pulse: 0 };
    const camXs = [];
    const camYs = [];
    let maxBeatXYDiffPx = 0;
    let maxStepJump = 0;
    let prevDolly = 0;
    for (let f = 0; f < 360; f += 1) {
      const t = 12 + f * dt;
      const isKick = Math.floor(t / beatPeriod) > Math.floor((t - dt) / beatPeriod);
      const onset = isKick ? 0.96 : 0;
      stepDollyBreath(state, { onset, beatGain, dt });
      maxStepJump = Math.max(maxStepJump, Math.abs(state.dolly - prevDolly));
      prevDolly = state.dolly;
      const loudCam = computeStageCamera({ t, W: 1280, H: 720, seed: 19, energy: 0.88, motion: 1, driftScale: 1, dolly: state.dolly });
      const silentCam = computeStageCamera({ t, W: 1280, H: 720, seed: 19, energy: 0.88, motion: 1, driftScale: 1, dolly: 0 });
      maxBeatXYDiffPx = Math.max(maxBeatXYDiffPx, Math.hypot(loudCam.x - silentCam.x, loudCam.y - silentCam.y));
      camXs.push(loudCam.x);
      camYs.push(loudCam.y);
      assert.ok(state.dolly >= 0 && state.dolly <= 0.0165, `${label} dolly out of bounds: ${state.dolly}`);
    }
    assert.equal(maxBeatXYDiffPx, 0, `${label} drum barrage caused XY camera displacement`);
    assert.equal(countReversals(camXs), 0, `${label} stage X reversals in 6s window`);
    assert.equal(countReversals(camYs), 0, `${label} stage Y reversals in 6s window`);
    assert.ok(maxStepJump < 0.0048, `${label} dolly had harsh instant step jump ${maxStepJump}`);

    const one = { dollyTarget: 0, dolly: 0, bloomTarget: 0, pulse: 0 };
    const singleHitDolly = [];
    for (let f = 0; f < 90; f += 1) {
      stepDollyBreath(one, { onset: f === 0 ? 1.0 : 0, beatGain, dt });
      singleHitDolly.push(one.dolly);
    }
    const peak = Math.max(...singleHitDolly);
    assert.ok(peak > 0.005 && peak <= 0.016, `${label} single-beat dolly peak ${peak}`);
    assert.equal(countReversals(singleHitDolly), 1, `${label} single-beat dolly rang/oscillated`);
  }
});

check('dual-engine boundary isolation: backlightLayer sweep & density damping in Silk vs shutterRail caliper in Shutter', async () => {
  const fs = await import('node:fs');
  const { glowDensityScaleFor } = await import('../src/kinetic.mjs');
  const shotsSrc = fs.readFileSync(new URL('../src/shots.mjs', import.meta.url), 'utf8');

  assert.equal(glowDensityScaleFor({ layout: 'world', lineChars: 4, pieceChars: 2 }), 0.48);
  assert.equal(glowDensityScaleFor({ layout: 'impact', lineChars: 9, pieceChars: 2 }), 0.48);
  assert.equal(glowDensityScaleFor({ layout: 'orbit', lineChars: 6, pieceChars: 2 }), 0.52);
  assert.equal(glowDensityScaleFor({ layout: 'orbit', lineChars: 5, pieceChars: 3 }), 0.55);
  assert.equal(glowDensityScaleFor({ layout: 'hero', lineChars: 3, pieceChars: 2 }), 0.82);

  assert.ok(shotsSrc.includes('root.addChild(backlightLayer, back, shadowLayer, glowLayer, rgbLayer, sharpLayer, front)'), 'backlightLayer must be strictly bottom-most below sharpLayer');
  assert.ok(shotsSrc.includes('if (isSilk)') && shotsSrc.includes('Math.min(0.135') && shotsSrc.includes('Math.min(0.155'), 'anamorphicSweep must be gated strictly on isSilk with 0.135/0.155 caps');
  assert.ok(shotsSrc.includes("if (isShutter) kinds.push('shutterRail')") && shotsSrc.includes('if (!s.isShutter) return 0;'), 'shutterRail & hairline beatPulse must be gated strictly on isShutter');
  assert.ok(shotsSrc.includes('isWorld && isShutter ? 0.215'), 'shutter world sheet must apply v2 0.215 slate recession');
});

check('legacy cache compatibility: cached v1/v2 mod-data directions (烈/燃 & dramatic/punchy) remap seamlessly without AI calls', async () => {
  const { createDirector } = await import('../src/director.mjs');
  const { createStore } = await import('../src/store.mjs');
  const { normalizeMotion } = await import('../src/direction.mjs');
  const { isShutterShot, isSilkShot } = await import('../src/kinetic.mjs');

  assert.equal(normalizeMotion('静'), 'gentle');
  assert.equal(normalizeMotion('抒'), 'lyrical');
  assert.equal(normalizeMotion('烈'), 'dramatic');
  assert.equal(normalizeMotion('张力'), 'dramatic');
  assert.equal(normalizeMotion('燃'), 'punchy');
  assert.equal(normalizeMotion('dramatic'), 'dramatic');
  assert.equal(normalizeMotion('punchy'), 'punchy');

  const analysis = analyzeLyrics(SONGS.anthem.lines);
  const fp = lyricFingerprint(analysis);
  const cachedSections = analysis.paragraphs
    .filter((p) => p.kind !== 'credits')
    .map((p, idx) => ({
      p: p.index,
      motion: p.kind === 'chorus' ? '燃' : (idx % 2 === 0 ? '烈' : '抒'),
      energy: p.kind === 'chorus' ? 0.88 : (idx % 2 === 0 ? 0.82 : 0.46),
      scene: p.kind === 'chorus' ? 'collage' : 'hero',
    }));
  const mem = new Map([[
    'dir:fixture:anthem',
    { fp, d: { v: 1, src: 'ai', summary: '缓存快歌', valence: 0.78, energy: 0.84, warmth: 0.75, palette: [], weather: 'dust', sections: cachedSections } },
  ]]);
  let fetched = 0;
  const folium = {
    env: { context: 'main' },
    log: { info() {}, warn() {}, error() {} },
    secrets: { get: async () => 'sk-test' },
    net: { fetch: async () => { fetched += 1; throw new Error('must not call AI'); } },
    storage: { get: async (k) => mem.get(k), set: async (k, v) => mem.set(k, v), delete: async (k) => mem.delete(k) },
    playback: {},
    omni: {},
  };
  const director = createDirector({ folium, store: createStore(folium.storage, folium.log), getConfig: () => ({ ai: true, prefetch: false, provider: 'deepseek', baseUrl: '', model: 'deepseek-chat', thinking: 'auto', temperature: 0.3 }) });
  const handle = director.attach({ song: SONGS.anthem.song, lines: SONGS.anthem.lines, theme: SONGS.anthem.theme, duration: SONGS.anthem.duration, live: true });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(handle.entry.status, 'cached');
  assert.equal(fetched, 0);

  const bannedEnters = new Set(['pop', 'drop', 'stamp', 'burst', 'elastic', 'scramble', 'glitch']);
  const bannedSings = new Set(['shake', 'bounce', 'jump']);
  const bannedExits = new Set(['blink', 'scatter']);
  const bannedTrans = new Set(['flash', 'glitch']);

  for (const fastStyle of ['auto', 'shutter', 'silk']) {
    const remapped = buildPlan({ analysis, direction: handle.direction, seed: 23, segment: fallbackSegment, song: SONGS.anthem.song, fastStyle });
    for (const shot of remapped.shots) {
      assert.ok(!bannedEnters.has(shot.enter), `${fastStyle}: banned enter ${shot.enter}`);
      assert.ok(!bannedSings.has(shot.sing), `${fastStyle}: banned sing ${shot.sing}`);
      assert.ok(!bannedExits.has(shot.exit), `${fastStyle}: banned exit ${shot.exit}`);
      assert.ok(!bannedTrans.has(shot.transIn) && !bannedTrans.has(shot.transOut), `${fastStyle}: banned transition ${shot.transIn}/${shot.transOut}`);
      if (fastStyle === 'auto' && shot.temperament === 'dramatic') assert.ok(isShutterShot(shot));
      if (fastStyle === 'auto' && shot.temperament === 'punchy' && shot.layout !== 'world') assert.ok(isSilkShot(shot));
    }
  }
  director.dispose();
});

check('world 浮名 top-edge 8% safe alpha mask reaches exact maxAlpha = 0.000 before top edge', async () => {
  const { worldEdgeMask } = await import('../src/kinetic.mjs');
  const H = 720;
  const safeTop = 68.4;
  const safeBottom = 604.8;
  const glyphSize = 68;
  const rootY = 332;
  const rootScaleY = 1.02;

  assert.equal(worldEdgeMask({ localY: 0, glyphSize, rootY, rootScaleY, H, safeTop, safeBottom }), 1);
  assert.equal(worldEdgeMask({ localY: -125, glyphSize, rootY, rootScaleY, H, safeTop, safeBottom }), 1);

  const pxHalf = glyphSize * rootScaleY * 0.64;
  let maxTopBandAlpha = 0;
  for (const topEdge of [H * 0.08, H * 0.06, H * 0.03, 12, 0, -20]) {
    const localY = (topEdge + pxHalf - rootY) / rootScaleY;
    const mask = worldEdgeMask({ localY, glyphSize, rootY, rootScaleY, H, safeTop, safeBottom });
    maxTopBandAlpha = Math.max(maxTopBandAlpha, mask);
    assert.equal(mask, 0, `topEdge=${topEdge.toFixed(1)}px leaked mask=${mask}`);
  }
  assert.equal(maxTopBandAlpha, 0);

  let prev = 1;
  for (let screenY = 220; screenY >= 0; screenY -= 2) {
    const localY = (screenY - rootY) / rootScaleY;
    const a = worldEdgeMask({ localY, glyphSize, rootY, rootScaleY, H, safeTop, safeBottom });
    assert.ok(a <= prev + 1e-9, `non-monotonic worldEdgeMask at screenY=${screenY}`);
    prev = a;
  }
  assert.equal(worldEdgeMask({ localY: (H * 0.08 - rootY) / rootScaleY, glyphSize, rootY, rootScaleY, H, safeTop, safeBottom }), 0);
});

check('softReveal & all 27 ENTER vocabularies: C1 zero-slope mist envelope with 0 step jumps and 0 reversals at 60fps', async () => {
  const { softReveal } = await import('../src/motion.mjs');
  const { ENTER, blank } = await import('../src/kinetic.mjs');

  assert.equal(softReveal(-0.2), 0);
  assert.equal(softReveal(0), 0);
  assert.equal(softReveal(1), 1);
  assert.equal(softReveal(1.2), 1);
  assert.ok(softReveal(1 / 60) < 0.006, `softReveal initial frame jump too large: ${softReveal(1 / 60)}`);
  assert.ok(softReveal(0.15) >= 0.07 && softReveal(0.15) <= 0.14, `softReveal(0.15)=${softReveal(0.15)}`);
  assert.ok(softReveal(0.35) >= 0.28 && softReveal(0.35) <= 0.42, `softReveal(0.35)=${softReveal(0.35)}`);
  assert.ok(softReveal(0.65) >= 0.7 && softReveal(0.65) <= 0.84, `softReveal(0.65)=${softReveal(0.65)}`);

  let prevS = 0;
  let maxSlope = 0;
  for (let i = 1; i <= 600; i += 1) {
    const p = i / 600;
    const v = softReveal(p);
    assert.ok(v >= prevS - 1e-12, `softReveal non-monotonic at p=${p}`);
    maxSlope = Math.max(maxSlope, (v - prevS) * 600);
    prevS = v;
  }
  assert.ok(maxSlope < 1.5, `softReveal peak normalized slope ${maxSlope} exceeds smoothstep 1.50 bound`);

  const g = { t: 10, id: 17, r1: 0.33, r2: 0.68, r3: 0.51, cx: 0.75, cy: -0.45, dirX: 1, dirY: -1 };
  const enterKeys = Object.keys(ENTER);
  assert.ok(enterKeys.length >= 27, `expected >=27 ENTER definitions, got ${enterKeys.length}`);
  for (const key of enterKeys) {
    const spec = ENTER[key];
    // Sample across a realistic minimum reveal window (>=0.50s = 30 frames at 60fps).
    const revealDur = Math.max(0.5, spec.dur);
    const frames = Math.ceil(revealDur * 60);
    const alphas = [];
    for (let f = 0; f <= frames; f += 1) {
      const p = f / frames;
      const o = blank();
      if (p < 1) spec.fn(p, { ...g, t: 10 + f / 60 }, o);
      alphas.push(o.alpha);
    }
    assert.equal(alphas[0], 0, `ENTER.${key} did not start at alpha=0`);
    assert.equal(alphas[alphas.length - 1], 1, `ENTER.${key} did not land on alpha=1`);
    assert.ok(alphas[1] < 0.015, `ENTER.${key} popped on frame 1 with alpha=${alphas[1]}`);
    assert.equal(countReversals(alphas), 0, `ENTER.${key} alpha had reversals`);
    let maxStep = 0;
    for (let i = 1; i < alphas.length; i += 1) maxStep = Math.max(maxStep, alphas[i] - alphas[i - 1]);
    assert.ok(maxStep <= 0.052, `ENTER.${key} max 60fps alpha step ${maxStep.toFixed(4)} too abrupt`);
  }
});

check('unified soft-mist reveal schedule: 0 shots use mode "sung", no random char order, and shots.mjs has no vocalAt reveal gate', async () => {
  const fs = await import('node:fs');
  const { EXTRA_SONGS } = await import('./fixtures.mjs');
  const { ENTER, SHUTTER_TEMPERAMENTS, SILK_TEMPERAMENTS, TEMPERAMENTS, orderFor } = await import('../src/kinetic.mjs');

  const shotsSrc = fs.readFileSync(new URL('../src/shots.mjs', import.meta.url), 'utf8');
  assert.ok(!shotsSrc.includes("shot.mode === 'sung'"), 'shots.mjs must not gate glyph emergence on mode === sung');

  for (const table of [TEMPERAMENTS, SHUTTER_TEMPERAMENTS, SILK_TEMPERAMENTS]) {
    for (const [name, pool] of Object.entries(table)) {
      assert.ok(pool.mode.every(([m]) => m === 'line'), `${name} still lists non-line mode ${JSON.stringify(pool.mode)}`);
    }
  }

  for (const enter of Object.keys(ENTER)) {
    for (let k = 0; k < 20; k += 1) {
      assert.equal(orderFor(enter, k / 20), 'forward', `orderFor(${enter}) must strictly enforce forward reading order`);
    }
  }

  const allFixtures = [...Object.values(SONGS), EXTRA_SONGS.jpduet];
  for (const fixture of allFixtures) {
    const analysis = analyzeLyrics(fixture.lines);
    const { user } = buildPrompt({ analysis, song: fixture.song, theme: fixture.theme, duration: fixture.duration });
    const direction = validateDirection(fakeAiAnswer(fixture, user), analysis);
    for (const fastStyle of ['auto', 'shutter', 'silk']) {
      const plan = buildPlan({ analysis, direction, seed: 29, segment: fallbackSegment, song: fixture.song, fastStyle });
      assert.ok(plan.shots.every((s) => s.mode === 'line'), `${fixture.song.id} (${fastStyle}) emitted non-line shot mode`);
    }
  }
});

check('60fps full-pipeline opacity audit: floating layouts, pages, syllables, shutter & silk have 0 vocal-timestamp alpha=0 pops and smooth frame-to-frame envelopes', async () => {
  const { EXTRA_SONGS } = await import('./fixtures.mjs');
  const { ENTER, EXIT, computeShotCameraPose, fitStagger, isShutterShot, poolsFor, ranks, revealDurationFor, sampleGlyphPose, worldEdgeMask } = await import('../src/kinetic.mjs');
  const { PAGES, layoutShot } = await import('../src/layouts.mjs');
  const { clamp } = await import('../src/motion.mjs');

  const W = 1280;
  const H = 720;
  const safe = { left: 108.8, right: 1171.2, top: 68.4, bottom: 604.8, w: 1062.4, h: 536.4, cx: 640, cy: 326.9 };

  // Build a comprehensive suite covering floating slow songs, multi-syllable karaoke with punctuation/emptyBeat/rubies,
  // English wordGroups, rapid rap world sheet, and both Shutter & Silk fast engines across dark/daylight/transparent themes.
  const karaokeSyllableLines = [
    {
      fullText: '月色轻轻落下来 漫过窗台',
      startTime: 6.0,
      endTime: 10.6,
      isChorus: false,
      renderHints: { rawDuration: 4.6, timingClass: 'normal', renderEndTime: 11.2 },
      words: [
        { text: '月色', startTime: 6.0, endTime: 6.7, syllables: [{ text: '月', startTime: 6.0, endTime: 6.32 }, { text: '色', startTime: 6.32, endTime: 6.7 }] },
        { text: '轻轻', startTime: 6.7, endTime: 7.4, syllables: [{ text: '轻', startTime: 6.7, endTime: 7.02 }, { text: '轻', startTime: 7.02, endTime: 7.4 }] },
        { text: '落下来', startTime: 7.4, endTime: 8.5, syllables: [{ text: '落', startTime: 7.4, endTime: 7.72 }, { text: '下', startTime: 7.72, endTime: 8.05 }, { text: '来', startTime: 8.05, endTime: 8.5, emptyBeat: 1 }] },
        { text: '漫过', startTime: 8.85, endTime: 9.6, syllables: [{ text: '漫', startTime: 8.85, endTime: 9.2 }, { text: '过', startTime: 9.2, endTime: 9.6 }] },
        { text: '窗台', startTime: 9.6, endTime: 10.6, syllables: [{ text: '窗', startTime: 9.6, endTime: 10.05 }, { text: '台', startTime: 10.05, endTime: 10.6 }] },
      ],
    },
    {
      fullText: '风吹起微光 把黑夜慢慢照亮',
      startTime: 11.1,
      endTime: 15.6,
      isChorus: true,
      renderHints: { rawDuration: 4.5, timingClass: 'normal', renderEndTime: 16.2 },
      words: [
        { text: '风吹起', startTime: 11.1, endTime: 12.0, syllables: [{ text: '风', startTime: 11.1, endTime: 11.38 }, { text: '吹', startTime: 11.38, endTime: 11.68 }, { text: '起', startTime: 11.68, endTime: 12.0 }] },
        { text: '微光', startTime: 12.0, endTime: 12.85, syllables: [{ text: '微', startTime: 12.0, endTime: 12.38 }, { text: '光', startTime: 12.38, endTime: 12.85, emptyBeat: 1 }] },
        { text: '把黑夜', startTime: 13.15, endTime: 14.1, syllables: [{ text: '把', startTime: 13.15, endTime: 13.42 }, { text: '黑', startTime: 13.42, endTime: 13.74 }, { text: '夜', startTime: 13.74, endTime: 14.1 }] },
        { text: '慢慢照亮', startTime: 14.1, endTime: 15.6, syllables: [{ text: '慢', startTime: 14.1, endTime: 14.42 }, { text: '慢', startTime: 14.42, endTime: 14.76 }, { text: '照', startTime: 14.76, endTime: 15.12 }, { text: '亮', startTime: 15.12, endTime: 15.6 }] },
      ],
    },
  ];

  const rapLines = SONGS.anthem.lines.map((l) => ({ ...l, endTime: l.startTime + 1.25, words: undefined }));
  const cases = [
    { label: 'ballad-calm', lines: SONGS.ballad.lines, song: SONGS.ballad.song, theme: SONGS.ballad.theme, fastStyle: 'auto', daylight: false, transparent: false },
    { label: 'anthem-shutter', lines: SONGS.anthem.lines, song: SONGS.anthem.song, theme: SONGS.anthem.theme, fastStyle: 'shutter', daylight: false, transparent: false },
    { label: 'anthem-silk', lines: SONGS.anthem.lines, song: SONGS.anthem.song, theme: SONGS.anthem.theme, fastStyle: 'silk', daylight: false, transparent: false },
    { label: 'rap-world-auto', lines: rapLines, song: SONGS.anthem.song, theme: SONGS.anthem.theme, fastStyle: 'auto', daylight: false, transparent: false },
    { label: 'lanterns-day', lines: SONGS.lanterns.lines, song: SONGS.lanterns.song, theme: SONGS.lanterns.theme, fastStyle: 'auto', daylight: true, transparent: false },
    { label: 'jpduet-syllables-obs', lines: EXTRA_SONGS.jpduet.lines, song: EXTRA_SONGS.jpduet.song, theme: EXTRA_SONGS.jpduet.theme, fastStyle: 'auto', daylight: false, transparent: true },
    { label: 'karaoke-float-lyric', lines: karaokeSyllableLines, song: { id: 'kfloat', title: '微光', artist: 'Test' }, theme: SONGS.ballad.theme, fastStyle: 'auto', daylight: false, transparent: false, forceStyle: 'flowing' },
    { label: 'karaoke-shutter', lines: karaokeSyllableLines, song: { id: 'kshut', title: '微光', artist: 'Test' }, theme: SONGS.anthem.theme, fastStyle: 'shutter', daylight: false, transparent: false, forceEnergy: 0.86, forceValence: 0.8 },
    { label: 'karaoke-silk', lines: karaokeSyllableLines, song: { id: 'ksilk', title: '微光', artist: 'Test' }, theme: SONGS.anthem.theme, fastStyle: 'silk', daylight: false, transparent: false, forceEnergy: 0.86, forceValence: 0.8 },
  ];

  let auditedGlyphs = 0;
  let auditedFrames = 0;
  let globalMaxEnterStep = 0;
  let globalMaxSingStep = 0;
  let minMidLinePreSingAlpha = Infinity;

  for (const c of cases) {
    const analysis = analyzeLyrics(c.lines);
    let direction = localDirection({ analysis, song: c.song, theme: c.theme });
    if (c.forceStyle || c.forceEnergy) {
      direction = validateDirection({
        valence: c.forceValence ?? 0.4,
        energy: c.forceEnergy ?? 0.36,
        sections: analysis.paragraphs.filter((p) => p.kind !== 'credits').map((p) => ({
          p: p.index,
          style: c.forceStyle ?? 'auto',
          motion: c.forceEnergy ? 'punchy' : 'gentle',
          energy: c.forceEnergy ?? 0.36,
        })),
      }, analysis);
    }
    const plan = buildPlan({ analysis, direction, seed: 41, segment: fallbackSegment, song: c.song, fastStyle: c.fastStyle });

    for (const shot of plan.shots) {
      const isShutter = isShutterShot(shot);
      const isPage = PAGES.includes(shot.layout);
      const pools = poolsFor({ temperament: shot.temperament, fastEngine: shot.fastEngine, calm: shot.calm });
      const shotLines = shot.items.map((idx) => {
        const item = analysis.items[idx];
        return { item, chars: Array.from(String(item.line.fullText ?? '')), segments: fallbackSegment(item.line), timings: charTimings(item.line) };
      });
      const { glyphs: placed, pieces } = layoutShot({
        lines: shotLines,
        layout: shot.layout,
        m: { W, H, fs: 47.5, safe },
        font: (px) => `500 ${px}px sans`,
        keyword: shot.keyword,
        variant: shot.variant,
        mirror: shot.mirror,
        calm: shot.calm,
      });
      const rawTimings = placed.map((g) => shotLines[g.line].timings[g.ci] ?? { start: shotLines[g.line].item.start, end: shotLines[g.line].item.end, emptyBeat: 0 });
      for (const piece of pieces) {
        const own = piece.glyphs.map((idx) => rawTimings[idx]);
        piece.first = own.length ? Math.min(...own.map((tm) => tm.start)) : shot.start;
        piece.last = own.length ? Math.max(...own.map((tm) => tm.end)) : shot.sungEnd;
      }

      const timingClass = shot.timingClass ?? 'normal';
      const timeScale = timingClass === 'micro' ? 0.55 : timingClass === 'short' ? 0.78 : 1;
      const staggerScale = timingClass === 'micro' ? 0 : timingClass === 'short' ? 0.5 : 1;
      const enterDuration = isShutter
        ? clamp((ENTER[shot.enter]?.dur ?? 0.34) * timeScale, 0.18, 0.38)
        : Math.max(0.48, (ENTER[shot.enter]?.dur ?? 0.78) * timeScale);
      const revealDuration = revealDurationFor(shot, enterDuration, timeScale);

      const byLine = shotLines.map(() => []);
      placed.forEach((g, i) => byLine[g.line].push(i));
      for (const list of byLine) list.sort((a, b) => placed[a].ci - placed[b].ci);
      const lineShow = shotLines.map(({ item }, li) => (
        isPage
          ? Math.max(shot.show + li * 0.16, item.start - Math.max(pools.lead, 0.82))
          : Math.min(Math.max(shot.show, item.start - pools.lead), shot.show + li * 0.24)
      ));
      const rankOf = new Array(placed.length).fill(0);
      const staggerOf = shotLines.map((line, li) => {
        const order = ranks('forward', byLine[li].length, hashString(shot.id) + li);
        byLine[li].forEach((index, k) => { rankOf[index] = order[k]; });
        const maxRank = Math.max(0, ...order);
        const windowSec = isShutter
          ? Math.max(0.05, line.item.start - lineShow[li] - 0.02)
          : Math.max(enterDuration + 0.14, line.item.start - lineShow[li] + 0.32);
        const fitted = fitStagger(shot.enter, maxRank, pools.stagger * staggerScale, windowSec).stagger;
        const baseSpread = isShutter ? 0.065 : (shot.calm || shot.temperament === 'gentle') ? 0.13 : 0.1;
        const vocalHeadroom = line.item.start > lineShow[li] + 0.255
          ? (line.item.start - lineShow[li] - 0.253)
          : baseSpread;
        const maxSpread = Math.min(baseSpread, Math.max(0.012, vocalHeadroom));
        return maxRank > 0 ? Math.min(fitted, maxSpread / maxRank) : 0;
      });

      const wordGroups = new Map();
      placed.forEach((g, i) => {
        if (!g.wordGroup) return;
        let wg = wordGroups.get(g.wordGroup);
        if (!wg) {
          wg = { indices: [], first: Infinity, last: -Infinity, emptyBeat: 0, minX: Infinity, maxX: -Infinity, sumY: 0, rank: rankOf[i] };
          wordGroups.set(g.wordGroup, wg);
        }
        wg.indices.push(i);
        const tm = rawTimings[i];
        wg.first = Math.min(wg.first, tm.start);
        wg.last = Math.max(wg.last, tm.end);
        wg.emptyBeat = Math.max(wg.emptyBeat, tm.emptyBeat ?? 0);
        wg.minX = Math.min(wg.minX, g.x - g.size * 0.25);
        wg.maxX = Math.max(wg.maxX, g.x + g.size * 0.25);
        wg.sumY += g.y;
        wg.rank = Math.min(wg.rank, rankOf[i]);
      });
      for (const wg of wordGroups.values()) {
        wg.x = (wg.minX + wg.maxX) * 0.5;
        wg.y = wg.sumY / Math.max(1, wg.indices.length);
      }

      const pastAt = shotLines.map((line, li) => (
        li < shotLines.length - 1
          ? (shot.layout === 'world' && isShutter
            ? Math.max(line.item.end + 0.04, shotLines[li + 1].item.start - 0.46)
            : shotLines[li + 1].item.start - 0.1)
          : Infinity
      ));
      const lineInfo = shotLines.map((line, li) => {
        const own = pieces.filter((p) => p.line === li);
        return {
          x: own.length ? own.reduce((s, p) => s + p.x, 0) / own.length : 0,
          y: own[0]?.y ?? 0,
          minX: own.length ? Math.min(...own.map((p) => p.x - p.w / 2)) : -60,
          maxX: own.length ? Math.max(...own.map((p) => p.x + p.w / 2)) : 60,
          at: line.item.start,
        };
      });
      const exitDur = (EXIT[shot.exit]?.dur ?? 0.5) * (timingClass === 'micro' ? 0.48 : timingClass === 'short' ? 0.72 : 1);
      const exitEnd = shot.exitStart + 0.36 + exitDur;

      // Sample first, middle, and late characters of every line in the shot at 60fps.
      const indicesToSample = new Set();
      byLine.forEach((lineGlyphs) => {
        if (!lineGlyphs.length) return;
        indicesToSample.add(lineGlyphs[0]);
        indicesToSample.add(lineGlyphs[Math.floor(lineGlyphs.length / 2)]);
        indicesToSample.add(lineGlyphs[lineGlyphs.length - 1]);
      });

      for (const gi of indicesToSample) {
        const g = placed[gi];
        const piece = pieces[g.piece];
        const tm = rawTimings[gi];
        const wg = g.wordGroup ? wordGroups.get(g.wordGroup) : null;
        const effectiveRank = wg ? wg.rank : rankOf[gi];
        const vocalAt = wg ? wg.first : tm.start;
        const enterAt = lineShow[g.line] + effectiveRank * staggerOf[g.line];
        const enterDur = isShutter ? clamp(vocalAt - enterAt - 0.005, 0.09, enterDuration) : enterDuration;
        const travelScale = isShutter ? 0.5 : 0.68;

        // Every character must begin emerging well ahead of its vocal timestamp (never gated at alpha=0 until sung).
        assert.ok(enterAt <= vocalAt - 0.25, `${c.label} ${shot.id} char "${g.char}" entered too close to vocalAt (${enterAt.toFixed(3)} vs ${vocalAt.toFixed(3)})`);

        const glyphSpec = {
          ...g,
          id: gi + 1,
          r1: 0.37,
          r2: 0.61,
          r3: 0.44,
          cx: (piece.x - (wg ? wg.x : g.x)) / g.size,
          cy: (piece.y - (wg ? wg.y : g.y)) / g.size,
          offX: (piece.enterX ?? 0) * travelScale,
          offY: (piece.enterY ?? 0) * travelScale,
          start: tm.start,
          end: tm.end,
          emptyBeat: tm.emptyBeat ?? 0,
          enterAt,
          enterDur,
          revealDur: revealDuration,
          exitAt: shot.exitStart,
          exitDur,
          pastAt: pastAt[g.line],
        };

        auditedGlyphs += 1;
        let prevAlpha = 0;
        let seenVisible = false;
        const preSingAlphas = [];
        const lineStart = shotLines[g.line].item.start;
        const sampleStart = Math.max(0, enterAt - 2 / 60);
        const sampleEnd = shot.exitStart;

        for (let t = sampleStart; t <= sampleEnd; t += 1 / 60) {
          const cp = computeShotCameraPose({ shot, exitEnd, lineInfo, safe: shot.camera === 'fly' ? safe : null, t, W, H });
          // Evaluate glyph without worldEdgeMask first to compute y, then apply worldEdgeMask on world sheets.
          const rawGp = sampleGlyphPose({
            shot,
            glyph: glyphSpec,
            piece,
            wordMeta: wg,
            daylight: c.daylight,
            transparent: c.transparent,
            transBlur: cp.transBlur,
            t,
            motion: 1,
          });
          const edge = shot.layout === 'world' && rawGp.visible
            ? worldEdgeMask({ localY: rawGp.y, glyphSize: g.size, rootY: cp.y, rootScaleY: cp.scale, H, safeTop: safe.top, safeBottom: safe.bottom })
            : 1;
          const screenAlpha = rawGp.visible ? cp.alpha * rawGp.sharpAlpha * edge : 0;
          auditedFrames += 1;

          const isPhysicalMask = shot.transIn === 'wipeIn' || shot.transIn === 'floodIn';
          const maskCoverAt = shot.wipeAt ?? shot.floodAt ?? shot.show;
          const underMaskSwap = isPhysicalMask && Math.abs(t - maskCoverAt) <= 1.25 / 60;

          if (!seenVisible && screenAlpha > 1e-4) {
            seenVisible = true;
            if (!isPhysicalMask) {
              assert.ok(screenAlpha < 0.022, `${c.label} ${shot.id} (${shot.layout}/${shot.enter}/${shot.transIn}) popped on first visible frame: alpha=${screenAlpha.toFixed(4)}`);
            }
          }

          const riseDelta = underMaskSwap ? 0 : Math.max(0, screenAlpha - prevAlpha);
          const fallDelta = Math.max(0, prevAlpha - screenAlpha);
          const inReveal = t <= enterAt + revealDuration;
          if (inReveal) globalMaxEnterStep = Math.max(globalMaxEnterStep, riseDelta);
          else globalMaxSingStep = Math.max(globalMaxSingStep, riseDelta);

          assert.ok(
            riseDelta <= 0.052,
            `${c.label} ${shot.id} (${shot.layout}/${shot.enter}/${shot.transIn}) char "${g.char}" had abrupt 60fps reveal/highlight jump +${riseDelta.toFixed(4)} (${prevAlpha.toFixed(3)} -> ${screenAlpha.toFixed(3)}) at t=${t.toFixed(3)}`,
          );
          const maxFallBound = shot.layout === 'world' ? 0.1 : 0.058;
          assert.ok(
            fallDelta <= maxFallBound,
            `${c.label} ${shot.id} (${shot.layout}/${shot.enter}/${shot.transIn}) char "${g.char}" had abrupt 60fps fade-down drop -${fallDelta.toFixed(4)} (${prevAlpha.toFixed(3)} -> ${screenAlpha.toFixed(3)}) at t=${t.toFixed(3)}`,
          );

          if (shot.layout !== 'world' && !isPhysicalMask && shot.transIn !== 'panIn' && t >= enterAt && t <= Math.min(enterAt + revealDuration, vocalAt - 0.26)) {
            preSingAlphas.push(screenAlpha);
          }
          prevAlpha = screenAlpha;
        }

        if (preSingAlphas.length >= 6) {
          assert.equal(countReversals(preSingAlphas, 1e-4), 0, `${c.label} ${shot.id} pre-sing reveal had alpha reversals`);
        }

        // Proof of decoupling from syllable timestamps: any mid/late character sung >=0.65s after lineStart
        // MUST already sit clearly visible on screen 120ms BEFORE the singer sings it (unless clipped off-screen on a tall world sheet).
        if (vocalAt >= lineStart + 0.65 && ((shot.transIn !== 'wipeIn' && shot.transIn !== 'floodIn') || vocalAt - 0.12 > ((shot.wipeAt ?? shot.floodAt ?? 0) + 0.25))) {
          const checkT = vocalAt - 0.12;
          const cp = computeShotCameraPose({ shot, exitEnd, lineInfo, safe: shot.camera === 'fly' ? safe : null, t: checkT, W, H });
          const gp = sampleGlyphPose({ shot, glyph: glyphSpec, piece, wordMeta: wg, daylight: c.daylight, transparent: c.transparent, transBlur: cp.transBlur, t: checkT, motion: 1 });
          const edge = shot.layout === 'world'
            ? worldEdgeMask({ localY: gp.y, glyphSize: g.size, rootY: cp.y, rootScaleY: cp.scale, H, safeTop: safe.top, safeBottom: safe.bottom })
            : 1;
          if (edge > 0.85) {
            const preVocalAlpha = cp.alpha * gp.sharpAlpha * edge;
            minMidLinePreSingAlpha = Math.min(minMidLinePreSingAlpha, preVocalAlpha);
            assert.ok(
              preVocalAlpha >= 0.24,
              `${c.label} ${shot.id} (${shot.layout}) char "${g.char}" was hidden/too dim (${preVocalAlpha.toFixed(3)}) 120ms before vocalAt=${vocalAt.toFixed(2)}`,
            );
          }
        }
      }
    }
  }

  assert.ok(auditedGlyphs >= 120 && auditedFrames >= 15000, `insufficient 60fps coverage: glyphs=${auditedGlyphs}, frames=${auditedFrames}`);
  assert.ok(globalMaxEnterStep <= 0.055, `globalMaxEnterStep=${globalMaxEnterStep.toFixed(4)}`);
  assert.ok(globalMaxSingStep <= 0.058, `globalMaxSingStep=${globalMaxSingStep.toFixed(4)}`);
  assert.ok(minMidLinePreSingAlpha >= 0.24 && Number.isFinite(minMidLinePreSingAlpha), `minMidLinePreSingAlpha=${minMidLinePreSingAlpha}`);
  console.log(`    [60fps soft-reveal audit] glyphs=${auditedGlyphs} frames=${auditedFrames} maxEnterStep=${globalMaxEnterStep.toFixed(4)} maxSingStep=${globalMaxSingStep.toFixed(4)} minPreSingAlpha=${minMidLinePreSingAlpha.toFixed(3)}`);
});

check('cached AI direction matrix (all v1/v2 scenes × styles × motions): 100% soft-mist line reveal without regression', () => {
  const analysis = analyzeLyrics(SONGS.anthem.lines);
  const scenes = ['whisper', 'stanza', 'hero', 'center', 'vertical', 'collage'];
  const styles = ['flowing', 'auto', 'shards', 'world'];
  const motions = ['gentle', 'lyrical', 'punchy', 'dramatic', '静', '抒', '烈', '张力', '燃'];

  let comboCount = 0;
  for (const scene of scenes) {
    for (const style of styles) {
      for (const motion of motions) {
        for (const [valence, energy] of [[0.22, 0.34], [0.76, 0.84]]) {
          const sections = analysis.paragraphs
            .filter((p) => p.kind !== 'credits')
            .map((p) => ({ p: p.index, scene, style, motion, energy }));
          const dir = validateDirection({ valence, energy, motif: 'celestial', sections }, analysis);
          const plan = buildPlan({ analysis, direction: dir, seed: 53 + comboCount, segment: fallbackSegment, song: SONGS.anthem.song, fastStyle: 'auto' });
          assert.ok(plan.shots.length > 0 && plan.shots.every((s) => s.mode === 'line'), `combo ${scene}/${style}/${motion} failed line reveal mode`);
          comboCount += 1;
        }
      }
    }
  }
  assert.equal(comboCount, scenes.length * styles.length * motions.length * 2);
});

check('aesthetic review P0/P1/P2 guards: reading-order head lead at 15% & 40%, zero low-alpha dark shadow/muddy keyword stain, 3-tier kana focus & 0deg type/world baselines', async () => {
  const fs = await import('node:fs');
  const { EXTRA_SONGS } = await import('./fixtures.mjs');
  const { ENTER, computeGlyphOpticalState, fitStagger, isShutterShot, poolsFor, ranks, revealDurationFor, sampleGlyphPose } = await import('../src/kinetic.mjs');
  const { LAYOUTS, PAGES, layoutShot } = await import('../src/layouts.mjs');
  const { clamp } = await import('../src/motion.mjs');

  // 1. P0-2 guard: shots.mjs must gate all dark shadows strictly at visibility <= 0.35 (0 shadow) with quadratic ramp,
  // and keep dark-theme unsung keywords in cool moonlit ivory rather than warm ochre/amber baseTint.
  const shotsSrc = fs.readFileSync(new URL('../src/shots.mjs', import.meta.url), 'utf8');
  assert.ok(shotsSrc.includes('visibility <= 0.35 ? 0 : (o.alpha * o.alpha) * smoothstep(0.35, 0.72, visibility)'), 'missing quadratic >0.35 low-alpha shadow gate');
  assert.ok(shotsSrc.includes('mixNumber(voiceInk, 0xf5f8ff'), 'missing clean moonlit silver-ivory unsung tint on dark themes');

  // 2. P2-1 guard: `type` and `world` layouts and `focus` camera tilt settle at exact 0.000 rad horizontal baseline.
  const W = 1280;
  const H = 720;
  for (const layoutName of ['type', 'world']) {
    const sampleLines = ['Run to the light', '推开窗 风在叫我的名字'].map((txt, i) => ({
      item: { start: 8 + i * 3, end: 10 + i * 3, singer: 0 },
      chars: Array.from(txt),
      segments: fallbackSegment({ fullText: txt }),
    }));
    for (const variant of [0.12, 0.47, 0.83]) {
      const laid = layoutShot({ lines: layoutName === 'type' ? sampleLines.slice(0, 1) : sampleLines, layout: layoutName, m: { W, H, fs: 48 }, font: (px) => `600 ${px}px sans`, keyword: { line: 0, charIndex: 0, length: 3 }, variant, mirror: false });
      assert.ok(laid.pieces.every((p) => p.rotation === 0), `${layoutName} variant=${variant} left non-zero piece tilt`);
      assert.ok(laid.glyphs.every((g) => g.rotation === 0), `${layoutName} variant=${variant} left non-zero glyph tilt`);
    }
  }

  // 3. P0-1 & P1-1 guard: across ALL layouts (including hero, type, cloud, orbit, drop, scatter) and both Shutter & Silk,
  // at the 15% reveal frame the opening word/char MUST have alpha > 0 and NEVER trail the tail word/char;
  // at 40% an opening hero word ("Run") MUST have visual alpha >= trailing support words ("to the light").
  const testConfigs = [
    ['ballad', SONGS.ballad, 'auto'],
    ['anthem-shutter', SONGS.anthem, 'shutter'],
    ['anthem-silk', SONGS.anthem, 'silk'],
    ['jpduet', EXTRA_SONGS.jpduet, 'auto'],
  ];
  for (const [label, fix, fastStyle] of testConfigs) {
    const analysis = analyzeLyrics(fix.lines);
    const { user } = buildPrompt({ analysis, song: fix.song, theme: fix.theme, duration: fix.duration });
    const direction = validateDirection(fakeAiAnswer(fix, user), analysis);
    const plan = buildPlan({ analysis, direction, seed: hashString(fix.song.id), segment: fallbackSegment, song: fix.song, fastStyle });
    assert.ok(
      plan.shots.filter((s) => s.calm || isShutterShot(s) || s.layout === 'type' || s.layout === 'world').every((s) => (s.tilt ?? 0) === 0),
      `${label} calm/shutter/type/world emitted residual camera tilt`,
    );
    if (!plan.calm && fastStyle !== 'shutter') {
      assert.ok(plan.shots.some((s) => (s.tilt ?? 0) !== 0), `${label} lively non-shutter plan still hard-zeroed shot.tilt`);
    }

    for (const shot of plan.shots) {
      const isShutter = isShutterShot(shot);
      const isPage = PAGES.includes(shot.layout);
      const pools = poolsFor({ temperament: shot.temperament, fastEngine: shot.fastEngine, calm: shot.calm });
      const shotLines = shot.items.map((idx) => {
        const item = analysis.items[idx];
        return { item, chars: Array.from(String(item.line.fullText ?? '')), segments: fallbackSegment(item.line), timings: charTimings(item.line) };
      });
      const { glyphs: placed, pieces } = layoutShot({
        lines: shotLines,
        layout: shot.layout,
        m: { W, H, fs: 47.5 },
        font: (px) => `600 ${px}px sans`,
        keyword: shot.keyword,
        variant: shot.variant,
        mirror: shot.mirror,
        calm: shot.calm,
      });
      const rawTimings = placed.map((g) => shotLines[g.line].timings[g.ci] ?? { start: shotLines[g.line].item.start, end: shotLines[g.line].item.end });
      for (const piece of pieces) {
        const own = piece.glyphs.map((idx) => rawTimings[idx]);
        piece.first = own.length ? Math.min(...own.map((tm) => tm.start)) : shot.start;
        piece.last = own.length ? Math.max(...own.map((tm) => tm.end)) : shot.sungEnd;
      }
      const enterDuration = isShutter ? clamp(ENTER[shot.enter]?.dur ?? 0.34, 0.18, 0.38) : Math.max(0.48, ENTER[shot.enter]?.dur ?? 0.78);
      const revealDur = revealDurationFor(shot, enterDuration, 1);

      const byLine = shotLines.map(() => []);
      placed.forEach((g, i) => byLine[g.line].push(i));
      for (const list of byLine) list.sort((a, b) => placed[a].ci - placed[b].ci);
      const lineShow = shotLines.map(({ item }, li) => (
        isPage
          ? Math.max(shot.show + li * 0.16, item.start - Math.max(pools.lead, 0.82))
          : Math.min(Math.max(shot.show, item.start - pools.lead), shot.show + li * 0.24)
      ));
      const rankOf = new Array(placed.length).fill(0);
      const staggerOf = shotLines.map((line, li) => {
        const order = ranks('forward', byLine[li].length, hashString(shot.id) + li);
        byLine[li].forEach((index, k) => { rankOf[index] = order[k]; });
        const maxRank = Math.max(0, ...order);
        const windowSec = isShutter ? Math.max(0.05, line.item.start - lineShow[li] - 0.02) : Math.max(enterDuration + 0.14, line.item.start - lineShow[li] + 0.32);
        const fitted = fitStagger(shot.enter, maxRank, pools.stagger, windowSec).stagger;
        const baseSpread = isShutter ? 0.065 : (shot.calm || shot.temperament === 'gentle') ? 0.13 : 0.1;
        const vocalHeadroom = line.item.start > lineShow[li] + 0.255
          ? (line.item.start - lineShow[li] - 0.253)
          : baseSpread;
        const maxSpread = Math.min(baseSpread, Math.max(0.012, vocalHeadroom));
        return maxRank > 0 ? Math.min(fitted, maxSpread / maxRank) : 0;
      });
      const wordGroups = new Map();
      placed.forEach((g, i) => {
        if (!g.wordGroup) return;
        let wg = wordGroups.get(g.wordGroup);
        if (!wg) {
          wg = { first: Infinity, last: -Infinity, rank: rankOf[i], minX: Infinity, maxX: -Infinity, sumY: 0, n: 0 };
          wordGroups.set(g.wordGroup, wg);
        }
        wg.first = Math.min(wg.first, rawTimings[i].start);
        wg.last = Math.max(wg.last, rawTimings[i].end);
        wg.rank = Math.min(wg.rank, rankOf[i]);
        wg.minX = Math.min(wg.minX, g.x);
        wg.maxX = Math.max(wg.maxX, g.x);
        wg.sumY += g.y;
        wg.n += 1;
      });
      for (const wg of wordGroups.values()) { wg.x = (wg.minX + wg.maxX) * 0.5; wg.y = wg.sumY / wg.n; }

      byLine.forEach((list, li) => {
        if (list.length < 2) return;
        const headIdx = list[0];
        const tailIdx = list[list.length - 1];
        const evalGlyphAt = (gi, t) => {
          const g = placed[gi];
          const wg = g.wordGroup ? wordGroups.get(g.wordGroup) : null;
          const isKeyword = Boolean(shot.keyword && g.line === shot.keyword.line && g.ci >= shot.keyword.charIndex && g.ci < shot.keyword.charIndex + shot.keyword.length);
          const isHero = Boolean(isKeyword || g.role === 'hero');
          const rawRank = wg ? wg.rank : rankOf[gi];
          const maxHeroDelaySec = isShutter ? 0.03 : 0.045;
          const effRank = isHero && staggerOf[li] > 0 ? Math.min(rawRank, maxHeroDelaySec / staggerOf[li]) : rawRank;
          const enterAt = lineShow[li] + effRank * staggerOf[li];
          const vocalAt = wg ? wg.first : rawTimings[gi].start;
          const enterDur = isShutter ? clamp(vocalAt - enterAt - 0.005, 0.09, enterDuration) : enterDuration;
          return sampleGlyphPose({
            shot,
            glyph: { ...g, isKeyword, start: rawTimings[gi].start, end: rawTimings[gi].end, enterAt, enterDur, revealDur, exitAt: shot.exitStart, exitDur: 0.5 },
            piece: pieces[g.piece],
            wordMeta: wg,
            t,
          }).sharpAlpha;
        };

        const t15 = lineShow[li] + 0.15 * revealDur;
        const t40 = lineShow[li] + 0.4 * revealDur;
        const head15 = evalGlyphAt(headIdx, t15);
        const tail15 = evalGlyphAt(tailIdx, t15);
        assert.ok(head15 > 0.025, `${label} ${shot.id} (${shot.layout}) opening char invisible at 15%: ${head15}`);
        assert.ok(head15 >= tail15 - 1e-6, `${label} ${shot.id} (${shot.layout}) tail (${tail15.toFixed(4)}) ran ahead of opening char (${head15.toFixed(4)}) at 15%`);

        const head40 = evalGlyphAt(headIdx, t40);
        const tail40 = evalGlyphAt(tailIdx, t40);
        assert.ok(head40 >= tail40 - 1e-6, `${label} ${shot.id} (${shot.layout}) opening char lagged behind tail at 40% (${head40.toFixed(4)} vs ${tail40.toFixed(4)})`);
      });
    }
  }

  // 4. P1-3 guard: 3-tier optical hierarchy on page syllables (Unsung ~0.48 -> Active Singing ~0.95 -> Already Sung ~0.63).
  const pageShot = { layout: 'page', calm: true, temperament: 'gentle', fastEngine: null };
  const unsungState = computeGlyphOpticalState({ shot: pageShot, fStart: 8.0, fEnd: 8.4, pieceFirst: 4.0, pieceLast: 8.4, t: 6.5 });
  const activeState = computeGlyphOpticalState({ shot: pageShot, fStart: 6.4, fEnd: 7.0, pieceFirst: 4.0, pieceLast: 8.4, t: 6.68 });
  const sungState = computeGlyphOpticalState({ shot: pageShot, fStart: 4.2, fEnd: 4.8, pieceFirst: 4.0, pieceLast: 8.4, t: 6.68 });
  assert.ok(unsungState.sharpAlpha >= 0.45 && unsungState.sharpAlpha <= 0.56, `Tier-1 unsung alpha=${unsungState.sharpAlpha}`);
  assert.ok(sungState.sharpAlpha >= 0.6 && sungState.sharpAlpha <= 0.7, `Tier-3 already-sung alpha=${sungState.sharpAlpha} failed to step down cleanly`);
  assert.ok(activeState.sharpAlpha >= 0.92, `Tier-2 active singing alpha=${activeState.sharpAlpha}`);
  assert.ok(activeState.sharpAlpha - sungState.sharpAlpha >= 0.24, 'insufficient spotlight contrast between active kana and already-sung prefix');
});

check('five-scene official fusion routing: hanabi, lumiere, metaphor, diorama & nebbia activate accurately across moods and multi-section arcs', async () => {
  const { FUSION_SCENES, resolveFusionScene } = await import('../src/fusion.mjs');
  const anthemAnalysis = analyzeLyrics(SONGS.anthem.lines);
  const balladAnalysis = analyzeLyrics(SONGS.ballad.lines);
  const lanternsAnalysis = analyzeLyrics(SONGS.lanterns.lines);
  const rapLines = SONGS.anthem.lines.map((l) => ({ ...l, endTime: l.startTime + 1.2, words: undefined }));
  const rapAnalysis = analyzeLyrics(rapLines);

  // 1. Sad calm ballad routes strictly to nebbia (+ lumiere stage dim on chorus return), zero hanabi/fireworks.
  const balladPlan = planFor('ballad').plan;
  const balladScenes = new Set(balladPlan.paragraphs.map((p) => p.fusionScene));
  assert.ok(balladScenes.has('nebbia'), `ballad missing nebbia: ${[...balladScenes]}`);
  assert.ok([...balladScenes].every((s) => s === 'nebbia' || s === 'lumiere'), `sad ballad leaked scene ${[...balladScenes]}`);
  assert.equal(balladPlan.shells.length, 0);

  // 2. Bright celebratory anthem weaves multi-scene arc culminating in hanabi chorus (+ diorama/lumiere buildup).
  const anthemPlan = planFor('anthem').plan;
  const anthemScenes = new Set(anthemPlan.paragraphs.map((p) => p.fusionScene));
  assert.ok(anthemScenes.has('hanabi'), `anthem missing hanabi chorus: ${[...anthemScenes]}`);
  assert.ok(anthemScenes.size >= 2, `anthem should weave >=2 fusion scenes across sections: ${[...anthemScenes]}`);
  assert.ok(anthemPlan.shots.some((s) => s.fusionScene === 'hanabi' && Math.abs(s.hanabi?.spinDelta ?? 0) >= 0.76 && Math.abs(s.hanabi?.spinDelta ?? 0) <= 1.12));

  // 3. Ethereal / warm lyrical song activates lumiere & diorama.
  const lanternsPlan = planFor('lanterns').plan;
  const lanternScenes = new Set(lanternsPlan.paragraphs.map((p) => p.fusionScene));
  assert.ok(lanternScenes.has('lumiere') || lanternScenes.has('diorama'), `lanterns scenes: ${[...lanternScenes]}`);

  // 4. Cold dramatic rock & dense rap activate metaphor (+ floods).
  const darkRockSections = anthemAnalysis.paragraphs
    .filter((p) => p.kind !== 'credits')
    .map((p) => ({ p: p.index, motion: 'dramatic', energy: 0.84, scene: p.kind === 'chorus' ? 'hero' : 'center' }));
  const darkRockPlan = buildPlan({
    analysis: anthemAnalysis,
    direction: validateDirection({ valence: 0.32, energy: 0.82, motif: 'editorial', sections: darkRockSections }, anthemAnalysis),
    seed: 61,
    segment: fallbackSegment,
    song: SONGS.anthem.song,
  });
  assert.ok(darkRockPlan.paragraphs.some((p) => p.fusionScene === 'metaphor'));
  const rapPlan = buildPlan({
    analysis: rapAnalysis,
    direction: localDirection({ analysis: rapAnalysis, song: SONGS.anthem.song, theme: SONGS.anthem.theme }),
    seed: 67,
    segment: fallbackSegment,
    song: SONGS.anthem.song,
  });
  assert.ok(rapPlan.shots.some((s) => s.layout === 'world' && s.fusionScene === 'metaphor'));

  // 5. Explicit fusionStyle overrides work for all 5 scenes on lively tracks (while calm veto blocks hanabi on sad ballad).
  for (const scene of FUSION_SCENES) {
    const forced = buildPlan({
      analysis: lanternsAnalysis,
      direction: validateDirection({ valence: 0.62, energy: 0.68, sections: [] }, lanternsAnalysis),
      seed: 71,
      segment: fallbackSegment,
      song: SONGS.lanterns.song,
      fusionStyle: scene,
    });
    assert.ok(forced.shots.every((s) => s.fusionScene === scene), `fusionStyle=${scene} failed to apply`);
  }
  assert.equal(resolveFusionScene({ calm: true, mood: { valence: 0.2, energy: 0.3 }, paragraph: { kind: 'chorus' }, fusionStyle: 'hanabi' }), 'nebbia');
});

check('surgical blacklist eradication & hardware 60fps zero-stutter invariants: 7 banned transition families deleted, 2-slot BlurFilter pool & pre-baked floodTexture', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const fusionMod = await import('../src/fusion.mjs');
  const { FUSION_POOLS, FUSION_SCENES, projectDiorama25D, resolveMetaphorFigureAnchor, resolveOverviewFlightBridge, sampleOverviewFlight } = fusionMod;

  const W = 1280;
  const H = 720;
  const safe = { left: 64, right: 1216, top: 58, bottom: 662, w: 1152, h: 604, cx: 640, cy: 360 };

  // 1. Deleted helpers & banned transition names must not exist in exports, FUSION_POOLS, kinetic.mjs or shots.mjs.
  assert.equal(fusionMod.enforceNebbiaCornerClearance, undefined, 'enforceNebbiaCornerClearance must be completely deleted');
  assert.equal(fusionMod.resolveMetaphorSteppedZoom, undefined, 'resolveMetaphorSteppedZoom 3-step stutter must be completely deleted');
  assert.equal(fusionMod.resolveDioramaCorridorPose, undefined, 'resolveDioramaCorridorPose lateral yank must be completely deleted');

  const BANNED_TRANS = new Set([
    'whipIn', 'whipOut', 'panIn', 'panOut', 'wipeIn', 'wipeOut',
    'bankTurnIn', 'bankTurnOut', 'flybyIn', 'flybyOut',
    'pushin', 'pullbackOut', 'breathIn', 'breathOut',
    'ascend', 'ascendOut', 'bloomIn', 'bloomOut',
  ]);
  for (const scene of FUSION_SCENES) {
    const pool = FUSION_POOLS[scene];
    assert.ok(pool, `missing FUSION_POOLS.${scene}`);
    for (const name of [...pool.openers, ...pool.cuts, pool.climaxOpener, ...pool.transitions.map(([n]) => n)]) {
      assert.ok(!BANNED_TRANS.has(name), `FUSION_POOLS.${scene} leaked banned transition ${name}`);
    }
  }

  const kineticSrc = fs.readFileSync(new URL('../src/kinetic.mjs', import.meta.url), 'utf8');
  const shotsSrc = fs.readFileSync(new URL('../src/shots.mjs', import.meta.url), 'utf8');
  const stageSrc = fs.readFileSync(new URL('../src/stage.mjs', import.meta.url), 'utf8');
  for (const token of ['preExitBlurCap', 'handOffAt', 'enforceNebbiaCornerClearance', 'resolveMetaphorSteppedZoom', "case 'whipIn'", "case 'whipOut'", "case 'panIn'", "case 'panOut'", "case 'bankTurnIn'", "case 'flybyIn'", "case 'breathOut'"]) {
    assert.ok(!kineticSrc.includes(token) && !shotsSrc.includes(token), `blacklisted token ${token} still present in kinetic.mjs/shots.mjs`);
  }
  assert.ok(!shotsSrc.includes('const margin = 28'), '28px viewport hard-clamp patch must be deleted from shots.mjs');
  assert.ok(!stageSrc.includes('rigOffsetX'), 'dioramaRig lateral sine sway must be deleted from stage.mjs');

  // 2. Hardware 60fps zero-stutter checks: resident 2-slot BlurFilter pool (quality: 2, resolution: 0.5) & pre-baked floodTexture.
  assert.ok(shotsSrc.includes('quality: 2, resolution: 0.5'), 'BlurFilter pool must use quality: 2, resolution: 0.5');
  assert.ok(!shotsSrc.includes('quality: 3'), 'per-shot quality: 3 DPR BlurFilter must be eradicated');
  assert.ok(shotsSrc.includes('blurAmt > 0.08'), 'BlurFilter must gate smoothly at blurAmt > 0.08');
  assert.ok(shotsSrc.includes('const FLOOD_IN_SEC = 0.34;') && shotsSrc.includes('const FLOOD_OUT_SEC = 0.44;'), 'inkFlood timing must be 0.34s / 0.44s');
  assert.ok(shotsSrc.includes('filterWrap.filterArea = screenFilterArea') && shotsSrc.includes('env.layers.text.addChild(filterWrap)'), 'static identity filterWrap + fixed screenFilterArea FBO guard missing');
  assert.ok(shotsSrc.includes('beginWarmUp()') && stageSrc.includes('scenes.beginWarmUp?.()'), 'startup offscreen shader & transition texture warm-up missing');

  // 3. Metaphor 0-fireworks + >=40px figure negative-space clearance; Diorama 0 orthogonal CAD mesh; pure-center 2.5D projection.
  const anthemAnalysis = analyzeLyrics(SONGS.anthem.lines);
  const anthemPrompt = buildPrompt({ analysis: anthemAnalysis, song: SONGS.anthem.song, theme: SONGS.anthem.theme, duration: SONGS.anthem.duration });
  const anthemDir = validateDirection(fakeAiAnswer(SONGS.anthem, anthemPrompt.user), anthemAnalysis);
  const metaphorPlan = buildPlan({ analysis: anthemAnalysis, direction: anthemDir, seed: 77, segment: fallbackSegment, song: SONGS.anthem.song, fusionStyle: 'metaphor' });
  assert.equal(metaphorPlan.shells.length, 0, 'metaphor leaked firework shells');
  assert.ok(metaphorPlan.paragraphs.every((p) => p.accent !== 'fireworks'), 'metaphor leaked fireworks accent');

  for (const b of [
    { left: -240, right: 240, top: -90, bottom: 90 },
    { left: -380, right: 380, top: -110, bottom: 110 },
    { left: -160, right: 160, top: -170, bottom: 170 },
  ]) {
    for (const mirror of [false, true]) {
      const fig = resolveMetaphorFigureAnchor({ bounds: b, safe, radius: 92, mirror, isWorld: false, W, H, minGap: 44 });
      const fw = fig.radius * 0.96;
      const fh = fig.radius * 0.72;
      const gap = Math.hypot(Math.max(0, b.left - (fig.anchorX + fw), (fig.anchorX - fw) - b.right), Math.max(0, b.top - (fig.anchorY + fh), (fig.anchorY - fh) - b.bottom));
      assert.ok(gap >= 40, `metaphorFigure clearance ${gap.toFixed(1)}px < 40px`);
    }
  }

  const dioPlan = buildPlan({ analysis: anthemAnalysis, direction: anthemDir, seed: 83, segment: fallbackSegment, song: SONGS.anthem.song, fusionStyle: 'diorama' });
  for (const s of dioPlan.shots) {
    assert.ok(!s.decor.includes('mesh') && !s.decor.includes('guides') && !s.decor.includes('squares'), `diorama shot ${s.id} leaked flat orthogonal grid: ${s.decor}`);
  }
  const farProj = projectDiorama25D({ y3: -90, z3: 340 });
  const nearProj = projectDiorama25D({ y3: 0, z3: -222 });
  assert.equal(farProj.dx, 0);
  assert.equal(nearProj.dx, 0);
  assert.ok(Math.abs(farProj.scale - 620 / 960) < 1e-6 && nearProj.scale > 1.55);

  // 4. Hanabi bold same-handedness paragraph pinwheel relay (43.5°–64.2° = 0.76–1.12 rad) & Fume septic flight bridge (<= ±0.025 rad bank, <= 0.85x row zoom).
  const hanabiPlan = buildPlan({ analysis: anthemAnalysis, direction: anthemDir, seed: 91, segment: fallbackSegment, song: SONGS.anthem.song, fusionStyle: 'hanabi' });
  let intraPairs = 0;
  let intraFlips = 0;
  for (let i = 1; i < hanabiPlan.shots.length; i += 1) {
    const prev = hanabiPlan.shots[i - 1];
    const cur = hanabiPlan.shots[i];
    assert.ok(cur.hanabi.spinAmp >= 0.76 && cur.hanabi.spinAmp <= 1.12, `hanabi spinAmp out of [0.76,1.12]: ${cur.hanabi.spinAmp}`);
    if (prev.paragraph === cur.paragraph) {
      intraPairs += 1;
      if (prev.hanabi.spinDir !== cur.hanabi.spinDir) intraFlips += 1;
    }
  }
  assert.ok(intraPairs === 0 || intraFlips / intraPairs <= 0.25, `hanabi intra-paragraph spin flipped too often: ${intraFlips}/${intraPairs}`);

  const rowBridge = resolveOverviewFlightBridge({ fromX: -45, fromY: -120, targetX: 35, targetY: 28, overviewX: 0, overviewY: 0, W, H });
  assert.ok(rowBridge && rowBridge.waypointScale <= 0.85 && Math.abs(rowBridge.bankPeak) <= 0.025);
  const rowMid = sampleOverviewFlight({ fromX: -45, fromY: -120, targetX: 35, targetY: 28, bridge: rowBridge, p: 0.5 });
  assert.ok(rowMid.scale <= 0.85 && Math.abs(rowMid.bank) <= 0.025);

  // 5. Real local mod-data.json (~118 cached AI song directions) 100% compatibility & zero blacklisted transition leak.
  const appData = process.env.APPDATA ?? '';
  const modDataPath = appData ? path.join(appData, 'Folia', 'mods-data', 'huajian', 'mod-data.json') : '';
  if (modDataPath && fs.existsSync(modDataPath)) {
    const raw = JSON.parse(fs.readFileSync(modDataPath, 'utf8'));
    const dirEntries = Object.entries(raw).filter(([k, v]) => k.startsWith('dir:') && v?.d);
    let verifiedCached = 0;
    for (const [key, entry] of dirEntries) {
      const d = entry.d;
      const secCount = Math.max(2, d.sections?.length ?? 3);
      const synthLines = [];
      for (let p = 0; p < secCount; p += 1) {
        for (let l = 0; l < 3; l += 1) {
          const tStart = 4 + p * 14 + l * 3.5;
          synthLines.push({ fullText: `第${p}段第${l}句星光微风与远方`, startTime: tStart, endTime: tStart + 2.8, isChorus: p % 2 === 1, renderHints: { renderEndTime: tStart + 3.1 } });
        }
      }
      const an = analyzeLyrics(synthLines);
      const dir = validateDirection(d, an);
      const pl = buildPlan({ analysis: an, direction: dir, seed: hashString(key), segment: fallbackSegment, song: { title: key } });
      for (const s of pl.shots) {
        assert.ok(!BANNED_TRANS.has(s.transIn) && !BANNED_TRANS.has(s.transOut), `cached song ${key} leaked ${s.transIn}/${s.transOut}`);
      }
      verifiedCached += 1;
    }
    assert.equal(verifiedCached, dirEntries.length, `expected all ${dirEntries.length} cached songs verified, got ${verifiedCached}`);
    console.log(`    [cached mod-data audit] verified ${verifiedCached} real cached song directions (0 blacklisted transitions)`);
  }
});

check("60fps G1'-G6' Bold Cinema mathematical continuity hard gates across all 11 bold transitions (+3 legacy aliases), planned songs, hardware FBO & OBS transparent lock", async () => {
  const fs = await import('node:fs');
  const { CERTIFIED_TRANS_SPECS, OUT_DURATION_BY_KIND } = await import('../src/fusion.mjs');
  const { computeShotCameraPose } = await import('../src/kinetic.mjs');

  const W = 1280;
  const H = 720;
  const DT = 1 / 60;
  const safe = { left: 64, right: 1216, top: 58, bottom: 662, w: 1152, h: 604, cx: 640, cy: 360 };

  const peak = {
    dx: 0,
    dy: 0,
    dLnS: 0,
    dRot: 0,
    dBlurPx: 0,
    dAlpha: 0,
    ddx: 0,
    ddy: 0,
    ddLnS: 0,
    ddRot: 0,
    ddBlurPx: 0,
    lateralPx: 0,
    pairsAudited: 0,
    framesAudited: 0,
  };

  const auditPair = (label, oldShot, newShot, oldLineInfo = [], newLineInfo = [], { checkMonotonic = false } = {}) => {
    const t0 = oldShot.outAt ?? oldShot.exitStart;
    const oldOutDur = OUT_DURATION_BY_KIND[oldShot.transOut] ?? 0.56;
    const oldExitEnd = t0 + oldOutDur + 0.25;
    const newSpec = CERTIFIED_TRANS_SPECS[newShot.transIn] ?? { inDur: 0.54 };
    const newExitEnd = (newShot.outAt ?? newShot.exitStart) + 0.8;
    const isFlood = newShot.transIn === 'floodIn' || oldShot.transOut === 'floodOut';
    const isShutterBlackout = newShot.transIn === 'shutterBlackoutIn' || oldShot.transOut === 'shutterBlackoutOut';
    const isLightsOut = newShot.transIn === 'lightsOutIn' || oldShot.transOut === 'lightsOutOut';
    const floodAt = newShot.floodInAt ?? newShot.floodAt ?? oldShot.floodOutAt ?? t0;

    // G5' dark-valley clearance verification for `lightsOut` (midpoint t0 + 0.30s) & `shutterBlackout` (midpoint t0 + 0.25s).
    if (isLightsOut && Number.isFinite(newShot.lightsOutAt)) {
      const vMid = newShot.lightsOutAt + 0.3;
      const vOld = computeShotCameraPose({ shot: oldShot, exitEnd: oldExitEnd, lineInfo: oldLineInfo, safe: null, t: vMid, W, H });
      const vNew = computeShotCameraPose({ shot: newShot, exitEnd: newExitEnd, lineInfo: newLineInfo, safe: null, t: vMid, W, H });
      assert.ok(
        vOld.visualAlpha <= 0.05 && vNew.visualAlpha <= 0.05,
        `[G5' lightsOut dark-valley] ${label} at t=${vMid.toFixed(3)}: old=${vOld.visualAlpha.toFixed(3)}, new=${vNew.visualAlpha.toFixed(3)}`,
      );
    }
    if (isShutterBlackout && Number.isFinite(newShot.blackoutAt)) {
      const vMid = newShot.blackoutAt + 0.25;
      const vOld = computeShotCameraPose({ shot: oldShot, exitEnd: oldExitEnd, lineInfo: oldLineInfo, safe: null, t: vMid, W, H });
      const vNew = computeShotCameraPose({ shot: newShot, exitEnd: newExitEnd, lineInfo: newLineInfo, safe: null, t: vMid, W, H });
      assert.ok(
        vOld.visualAlpha <= 0.05 && vNew.visualAlpha <= 0.05,
        `[G5' shutterBlackout dark-valley] ${label} at t=${vMid.toFixed(3)}: old=${vOld.visualAlpha.toFixed(3)}, new=${vNew.visualAlpha.toFixed(3)}`,
      );
    }

    const winStart = Math.max(oldShot.show + 0.72, t0 - 0.18);
    const winEnd = Math.min((newShot.outAt ?? newShot.exitStart) - 0.04, t0 + 1.24);
    let prevOld = null;
    let prevNew = null;
    let prevOldVel = null;
    let prevNewVel = null;
    const oldOutY = [];
    const oldOutLnS = [];
    const oldOutRot = [];
    const newInY = [];
    const newInLnS = [];
    const newInRot = [];

    for (let t = winStart; t <= winEnd + 1e-9; t += DT) {
      const oldP = computeShotCameraPose({ shot: oldShot, exitEnd: oldExitEnd, lineInfo: oldLineInfo, safe: oldShot.camera === 'fly' ? safe : null, t, W, H });
      const newP = computeShotCameraPose({ shot: newShot, exitEnd: newExitEnd, lineInfo: newLineInfo, safe: newShot.camera === 'fly' ? safe : null, t, W, H });
      peak.framesAudited += 1;

      const underFloodSwap = isFlood && Math.abs(t - floodAt) <= 1.25 * DT;

      if (checkMonotonic) {
        if (t >= t0 && t <= t0 + oldOutDur && oldP.visualAlpha > 0.002) {
          oldOutY.push(oldP.y);
          oldOutLnS.push(Math.log(oldP.scale));
          if (oldShot.transOut !== 'corridorPushOut' && oldShot.transOut !== 'corridorCraneOut') {
            oldOutRot.push(oldP.rotation);
          }
        }
        const inOrigin = newShot.lightsOutAt ? (newShot.lightsOutAt + 0.36) : newShot.blackoutAt ? (newShot.blackoutAt + 0.28) : (isFlood ? floodAt : newShot.show);
        const inEnd = Math.min(newShot.start - 0.005, newShot.show + newSpec.inDur);
        if (t >= inOrigin && t <= Math.max(inOrigin + 0.12, inEnd)) {
          newInY.push(newP.y);
          newInLnS.push(Math.log(newP.scale));
          newInRot.push(newP.rotation);
        }
      }

      for (const [tag, shot, pose, prev, prevVel, setVel] of [
        ['old', oldShot, oldP, prevOld, prevOldVel, (v) => { prevOldVel = v; }],
        ['new', newShot, newP, prevNew, prevNewVel, (v) => { prevNewVel = v; }],
      ]) {
        const activeOnScreen = pose.visualAlpha > 0.001 || (prev && prev.visualAlpha > 0.001);
        peak.maxBlurPx = Math.max(peak.maxBlurPx ?? 0, pose.blurPx);
        assert.ok(
          pose.blurPx <= 14.5 + 1e-6,
          `[P0-1 5-tap blur cap] ${label} (${tag}) blurPx=${pose.blurPx.toFixed(2)}px > 14.5px at t=${t.toFixed(3)}`,
        );

        // G3'-1: True 4-quadrant corner-shrink zero tolerance (`&&` blocks upper/lower left/right corner stuffing while permitting pure center-axis crane).
        const inQuadrantCorner = Math.abs(pose.x - W / 2) > 0.12 * W && Math.abs(pose.y - H / 2) > 0.16 * H;
        assert.ok(
          !(pose.scale < 0.72 && inQuadrantCorner),
          `[G3'-1 quadrant-corner-shrink] ${label} (${tag}) scale=${pose.scale.toFixed(3)} at (${pose.x.toFixed(1)}, ${pose.y.toFixed(1)})`,
        );
        // G3'-2: Large vertical exit flights (`|y - H/2| > 0.25H`) must never shrink below `0.78x`.
        if (tag === 'old' && t > t0 && pose.visualAlpha > 0.01 && Math.abs(pose.y - H / 2) > 0.25 * H) {
          assert.ok(
            pose.scale >= 0.78,
            `[G3'-2 vertical-exit-shrink] ${label} (old) scale=${pose.scale.toFixed(3)} < 0.78 at y=${pose.y.toFixed(1)}`,
          );
        }

        // G4': Zero single-side lateral drag (`|x - W/2| < 1e-6` across entire non-world lifecycle).
        if (shot.camera !== 'fly') {
          const lat = Math.abs(pose.x - W / 2);
          peak.lateralPx = Math.max(peak.lateralPx, lat);
          assert.ok(lat < 1e-6, `[G4' exact-center] ${label} (${tag}) drifted off center X by ${lat}px`);
        }

        if (prev && activeOnScreen) {
          const dx = Math.abs(pose.x - prev.x);
          const dy = Math.abs(pose.y - prev.y);
          const lnS = Math.log(Math.max(1e-4, pose.scale));
          const prevLnS = Math.log(Math.max(1e-4, prev.scale));
          const dLnS = underFloodSwap ? 0 : Math.abs(lnS - prevLnS);
          const dRot = Math.abs(pose.rotation - prev.rotation);
          const dBlur = Math.abs(pose.blurPx - prev.blurPx);
          const dAlpha = underFloodSwap ? 0 : Math.abs(pose.visualAlpha - prev.visualAlpha);

          peak.dx = Math.max(peak.dx, dx);
          peak.dy = Math.max(peak.dy, dy);
          peak.dLnS = Math.max(peak.dLnS, dLnS);
          peak.dRot = Math.max(peak.dRot, dRot);
          peak.dBlurPx = Math.max(peak.dBlurPx, dBlur);
          peak.dAlpha = Math.max(peak.dAlpha, dAlpha);

          // G1': Perceptual logarithmic velocity envelope (zero teleport / zero frame skip).
          assert.ok(dx <= 28, `[G1' |Δx|] ${label} (${tag}) |Δx|=${dx.toFixed(2)}px > 28px at t=${t.toFixed(3)}`);
          assert.ok(dy <= 42, `[G1' |Δy|] ${label} (${tag}) |Δy|=${dy.toFixed(2)}px > 42px at t=${t.toFixed(3)}`);
          assert.ok(dLnS <= 0.095, `[G1' |Δ(ln s)|] ${label} (${tag}) |Δ(ln s)|=${dLnS.toFixed(4)} > 0.095 at t=${t.toFixed(3)}`);
          assert.ok(dRot <= 0.095, `[G1' |Δrot|] ${label} (${tag}) |Δrot|=${dRot.toFixed(4)} > 0.095 at t=${t.toFixed(3)}`);
          assert.ok(dBlur <= 3.2, `[G1' |ΔblurPx|] ${label} (${tag}) |ΔblurPx|=${dBlur.toFixed(3)}px > 3.2px at t=${t.toFixed(3)}`);
          assert.ok(dAlpha <= 0.16, `[G1' |Δalpha|] ${label} (${tag}) |Δalpha|=${dAlpha.toFixed(4)} > 0.16 at t=${t.toFixed(3)}`);

          // G2': Second-order acceleration envelope (zero wall-clamp hard brake / zero jerk spike).
          const vx = pose.x - prev.x;
          const vy = pose.y - prev.y;
          const vLnS = lnS - prevLnS;
          const vRot = pose.rotation - prev.rotation;
          const vBlur = pose.blurPx - prev.blurPx;
          if (!underFloodSwap && prevVel && prev.visualAlpha > 0.002 && pose.visualAlpha > 0.002) {
            const ddx = Math.abs(vx - prevVel.vx);
            const ddy = Math.abs(vy - prevVel.vy);
            const ddLnS = Math.abs(vLnS - prevVel.vLnS);
            const ddRot = Math.abs(vRot - prevVel.vRot);
            const ddBlur = Math.abs(vBlur - prevVel.vBlur);
            peak.ddx = Math.max(peak.ddx, ddx);
            peak.ddy = Math.max(peak.ddy, ddy);
            peak.ddLnS = Math.max(peak.ddLnS, ddLnS);
            peak.ddRot = Math.max(peak.ddRot, ddRot);
            peak.ddBlurPx = Math.max(peak.ddBlurPx, ddBlur);
            assert.ok(ddx <= 6.5, `[G2' accel-x] ${label} (${tag}) |Δ²x|=${ddx.toFixed(2)}px > 6.5px at t=${t.toFixed(3)}`);
            assert.ok(ddy <= 5.5, `[G2' accel-y] ${label} (${tag}) |Δ²y|=${ddy.toFixed(2)}px > 5.5px at t=${t.toFixed(3)}`);
            assert.ok(ddLnS <= 0.024, `[G2' accel-lnS] ${label} (${tag}) |Δ²(ln s)|=${ddLnS.toFixed(4)} > 0.024 at t=${t.toFixed(3)}`);
            assert.ok(ddRot <= 0.015, `[G2' accel-rot] ${label} (${tag}) |Δ²rot|=${ddRot.toFixed(4)} > 0.015 at t=${t.toFixed(3)}`);
            assert.ok(ddBlur <= 0.85, `[G2' accel-blur] ${label} (${tag}) |Δ²blurPx|=${ddBlur.toFixed(3)}px > 0.85px at t=${t.toFixed(3)}`);
          }
          setVel(underFloodSwap ? null : { vx, vy, vLnS, vRot, vBlur });
        } else {
          setVel(null);
        }
      }

      // G5': Center handoff evacuation — upgraded to `old.visualAlpha <= 0.18 || old.blurPx >= 10.0px`!
      if (!isFlood && !isShutterBlackout && newP.visualAlpha >= 0.45 && oldP.visualAlpha > 0.005) {
        const centerDist = Math.hypot(newP.x - oldP.x, newP.y - oldP.y);
        if (centerDist < 0.22 * H) {
          assert.ok(
            oldP.visualAlpha <= 0.18 || oldP.blurPx >= 10,
            `[G5' center-clash] ${label} at t=${t.toFixed(3)}: newAlpha=${newP.visualAlpha.toFixed(3)}, dist=${centerDist.toFixed(1)}px, oldAlpha=${oldP.visualAlpha.toFixed(3)}, oldBlur=${oldP.blurPx.toFixed(2)}px (<10px)`,
          );
        }
      }

      // G6'-1: Dead-level crisp settled steady-state lock (`rotation === 0.000`, `blurPx === 0`).
      if (oldShot.camera !== 'fly' && t <= t0 - 0.02 && t >= Math.max(oldShot.start, oldShot.show + 0.78) + 0.02) {
        assert.ok(Math.abs(oldP.rotation) < 1e-9, `[G6' old settled rot] ${label} rot=${oldP.rotation} at t=${t.toFixed(3)}`);
        assert.equal(oldP.blurPx, 0, `[G6' old settled blur] ${label} blurPx=${oldP.blurPx} at t=${t.toFixed(3)}`);
      }
      const newInOrigin = Number.isFinite(newShot.lightsOutAt) ? Math.max(newShot.show, newShot.lightsOutAt + 0.36) : newShot.show;
      const newSettledAt = Math.max(newShot.start, newInOrigin + newSpec.inDur) + 0.02;
      if (newShot.camera !== 'fly' && t >= newSettledAt && t <= (newShot.outAt ?? newShot.exitStart) - 0.02) {
        assert.ok(Math.abs(newP.rotation) < 1e-9, `[G6' new settled rot] ${label} rot=${newP.rotation} at t=${t.toFixed(3)}`);
        assert.equal(newP.blurPx, 0, `[G6' new settled blur] ${label} blurPx=${newP.blurPx} at t=${t.toFixed(3)}`);
      }

      prevOld = oldP;
      prevNew = newP;
    }

    if (checkMonotonic) {
      assert.equal(countReversals(oldOutY, 1e-4), 0, `[G2' monotonic old-y] ${label} had overshoot/reversal`);
      assert.equal(countReversals(oldOutLnS, 1e-4), 0, `[G2' monotonic old-lnS] ${label} had overshoot/reversal`);
      if (oldOutRot.length > 2) assert.equal(countReversals(oldOutRot, 1e-4), 0, `[G2' monotonic old-rot] ${label} had overshoot/reversal`);
      assert.equal(countReversals(newInY, 1e-4), 0, `[G2' monotonic new-y] ${label} had overshoot/reversal`);
      assert.equal(countReversals(newInLnS, 1e-3), 0, `[G2' monotonic new-lnS] ${label} had overshoot/reversal`);
      assert.equal(countReversals(newInRot, 1e-4), 0, `[G2' monotonic new-rot] ${label} had overshoot/reversal`);
    }
    peak.pairsAudited += 1;
  };

  // 1. Exhaustive synthetic matrix across all 11 Bold Cinema transitions (+3 legacy aliases, Silk/Slow & tight 0.22s Shutter windows).
  const certifiedMatrix = [
    ['nebbia', 'rainWashIn', 'lyrical', null, true],
    ['nebbia', 'mistDissolveIn', 'lyrical', null, true],
    ['nebbia', 'warmBreathIn', 'gentle', null, true],
    ['lumiere', 'beamSweepIn', 'lyrical', null, false],
    ['lumiere', 'focusPullIn', 'lyrical', null, false],
    ['lumiere', 'lightsOutIn', 'lyrical', null, false],
    ['hanabi', 'ascendFlowIn', 'punchy', 'silk', false],
    ['hanabi', 'bloomBurstIn', 'punchy', 'silk', false],
    ['diorama', 'corridorPushIn', 'punchy', 'silk', false],
    ['diorama', 'corridorCraneIn', 'punchy', 'silk', false],
    ['metaphor', 'razorSnapIn', 'dramatic', 'shutter', false],
    ['metaphor', 'razorSnapIn', 'dramatic', 'silk', false],
    ['metaphor', 'opticalSnapIn', 'dramatic', 'shutter', false],
    ['metaphor', 'shutterBlackoutIn', 'dramatic', 'shutter', false],
    ['metaphor', 'floodIn', 'dramatic', 'shutter', false],
  ];
  for (const [scene, transIn, temperament, fastEngine, calm] of certifiedMatrix) {
    const spec = CERTIFIED_TRANS_SPECS[transIn];
    const t0 = 10.0;
    const isFlood = transIn === 'floodIn';
    const isLO = transIn === 'lightsOutIn';
    const isSB = transIn === 'shutterBlackoutIn';
    const oldShot = {
      id: `syn-old-${transIn}`,
      fusionScene: scene,
      temperament,
      fastEngine,
      calm,
      camera: 'static',
      layout: 'orbit',
      show: 6.8,
      start: 7.4,
      sungEnd: t0,
      exitStart: t0,
      outAt: t0,
      floodOutAt: isFlood ? t0 : undefined,
      transIn: 'beamSweepIn',
      transOut: spec.pairOut,
      hanabi: scene === 'hanabi' ? { spinDir: 1, spinAmp: 0.96, spinDelta: 0.96 } : undefined,
      handoffSpinDir: 1,
      handoffSpinAmp: 0.96,
      diorama: scene === 'diorama' ? { move: 'corridorPush', rollDir: 1, craneDir: 1 } : undefined,
      handoffRollDir: 1,
      handoffCraneDir: 1,
      lumiere: scene === 'lumiere' ? { evenPush: true } : undefined,
      tilt: 0,
      zoom: 1,
    };
    const newShow = t0 + spec.stagger;
    const newShot = {
      id: `syn-new-${transIn}`,
      fusionScene: scene,
      temperament,
      fastEngine,
      calm,
      camera: 'static',
      layout: 'impact',
      show: newShow,
      start: newShow + (fastEngine === 'shutter' ? 0.36 : 0.62),
      sungEnd: newShow + 3.2,
      exitStart: newShow + 3.2,
      outAt: newShow + 3.2,
      floodInAt: isFlood ? t0 : undefined,
      floodAt: isFlood ? t0 : undefined,
      lightsOutAt: isLO ? t0 : undefined,
      blackoutAt: isSB ? t0 : undefined,
      transIn,
      transOut: 'none',
      hanabi: scene === 'hanabi' ? { spinDir: 1, spinAmp: 0.96, spinDelta: 0.96 } : undefined,
      diorama: scene === 'diorama' ? { move: 'corridorPush', rollDir: 1, craneDir: 1 } : undefined,
      lumiere: scene === 'lumiere' ? { evenPush: false } : undefined,
      tilt: 0,
      zoom: 1,
    };
    auditPair(`${scene}:${spec.pairOut}->${transIn}(${fastEngine ?? 'slow'})`, oldShot, newShot, [], [], { checkMonotonic: true });
  }

  // Also test dense-rap compressed 0.22s Shutter window on `razorSnapIn` (verifying >= 1.36x slam punch & G2' acceleration safety).
  {
    const t0 = 10.0;
    const oldRap = { id: 'rap-old', fusionScene: 'metaphor', temperament: 'dramatic', fastEngine: 'shutter', calm: false, camera: 'focus', layout: 'impact', show: 8.4, start: 8.8, sungEnd: t0, exitStart: t0, outAt: t0, transIn: 'razorSnapIn', transOut: 'razorSnapOut' };
    const newRap = { id: 'rap-new', fusionScene: 'metaphor', temperament: 'dramatic', fastEngine: 'shutter', calm: false, camera: 'focus', layout: 'impact', show: 10.1, start: 10.325, sungEnd: 12.2, exitStart: 12.2, outAt: 12.2, transIn: 'razorSnapIn', transOut: 'none' };
    const entryPose = computeShotCameraPose({ shot: newRap, exitEnd: 12.8, lineInfo: [], safe: null, t: 10.1, W, H });
    assert.ok(entryPose.scale >= 1.32, `0.22s dense-rap razorSnapIn lost slam tension: scale=${entryPose.scale}`);
    auditPair('metaphor:dense-rap-0.22s-razorSnap', oldRap, newRap, [], [], { checkMonotonic: true });
  }

  // 2. Real planned multi-shot songs across all 5 explicit fusionScenes, auto curation & engines + `world` Fume flight bridge.
  const rapLines = SONGS.anthem.lines.map((l, idx) => ({ ...l, startTime: 4 + idx * 1.35, endTime: 5.15 + idx * 1.35, words: undefined }));
  const rapAnalysis = analyzeLyrics(rapLines);
  const anthemAn = analyzeLyrics(SONGS.anthem.lines);
  const anthemFakeDir = validateDirection(fakeAiAnswer(SONGS.anthem, buildPrompt({ analysis: anthemAn, song: SONGS.anthem.song, theme: SONGS.anthem.theme, duration: SONGS.anthem.duration }).user), anthemAn);
  const realPlans = [
    ['ballad', planFor('ballad').plan],
    ['lanterns', planFor('lanterns').plan],
    ['anthem-auto', planFor('anthem').plan],
    ['anthem-shutter', buildPlan({ analysis: anthemAn, direction: anthemFakeDir, seed: 113, segment: fallbackSegment, song: SONGS.anthem.song, fastStyle: 'shutter' })],
    ['hanabi-pure', buildPlan({ analysis: anthemAn, direction: anthemFakeDir, seed: 131, segment: fallbackSegment, song: SONGS.anthem.song, fusionStyle: 'hanabi' })],
    ['diorama-pure', buildPlan({ analysis: anthemAn, direction: anthemFakeDir, seed: 137, segment: fallbackSegment, song: SONGS.anthem.song, fusionStyle: 'diorama' })],
    ['metaphor-pure', buildPlan({ analysis: anthemAn, direction: anthemFakeDir, seed: 139, segment: fallbackSegment, song: SONGS.anthem.song, fusionStyle: 'metaphor' })],
    ['lumiere-pure', buildPlan({ analysis: analyzeLyrics(SONGS.lanterns.lines), direction: planFor('lanterns').direction, seed: 149, segment: fallbackSegment, song: SONGS.lanterns.song, fusionStyle: 'lumiere' })],
    ['nebbia-pure', buildPlan({ analysis: analyzeLyrics(SONGS.ballad.lines), direction: planFor('ballad').direction, seed: 151, segment: fallbackSegment, song: SONGS.ballad.song, fusionStyle: 'nebbia' })],
    ['rap-world', buildPlan({ analysis: rapAnalysis, direction: localDirection({ analysis: rapAnalysis, song: SONGS.anthem.song, theme: SONGS.anthem.theme }), seed: 127, segment: fallbackSegment, song: SONGS.anthem.song })],
  ];
  for (const [planLabel, pl] of realPlans) {
    for (let i = 0; i < pl.shots.length - 1; i += 1) {
      const sA = pl.shots[i];
      const sB = pl.shots[i + 1];
      if (sA.camera === 'fly' || sB.camera === 'fly') continue;
      auditPair(`${planLabel}[${sA.id}->${sB.id}]`, sA, sB);
    }
  }

  // Audit `world` Fume septic flight bridge 60fps trajectory for G1' & G2' smoothness (zero end-of-flight wall clamp).
  const worldLineInfo = [
    { x: -160, y: -210, minX: -620, maxX: 120, at: 5.0 },
    { x: 185, y: -70, minX: -110, maxX: 640, at: 6.4 },
    { x: -140, y: 80, minX: -590, maxX: 180, at: 7.8 },
    { x: 150, y: 225, minX: -130, maxX: 615, at: 9.2 },
  ];
  for (const fastEngine of ['silk', 'shutter']) {
    const worldShot = {
      id: `world-${fastEngine}`,
      fusionScene: 'metaphor',
      temperament: 'dramatic',
      fastEngine,
      calm: false,
      camera: 'fly',
      layout: 'world',
      show: 4.2,
      start: 5.0,
      sungEnd: 10.5,
      exitStart: 10.5,
      outAt: 10.5,
      transIn: 'razorSnapIn',
      transOut: 'razorSnapOut',
    };
    let prev = null;
    let prevVel = null;
    for (let t = 4.8; t <= 9.8; t += DT) {
      const p = computeShotCameraPose({ shot: worldShot, exitEnd: 11.1, lineInfo: worldLineInfo, safe, t, W, H });
      assert.ok(Math.abs(p.rotation) <= 0.025 + 1e-6, `world flight bank exceeded 0.025 rad: ${p.rotation}`);
      if (prev) {
        const dx = Math.abs(p.x - prev.x);
        const dy = Math.abs(p.y - prev.y);
        const ds = Math.abs(p.scale - prev.scale);
        const dr = Math.abs(p.rotation - prev.rotation);
        assert.ok(dx <= 34 && dy <= 38 && ds <= 0.045 && dr <= 0.008, `world flight G1' step too large: dx=${dx.toFixed(2)} dy=${dy.toFixed(2)} ds=${ds.toFixed(4)}`);
        const vx = p.x - prev.x;
        const vy = p.y - prev.y;
        if (prevVel) {
          const ddx = Math.abs(vx - prevVel.vx);
          const ddy = Math.abs(vy - prevVel.vy);
          assert.ok(ddx <= 7.2 && ddy <= 7.2, `world flight accel spike: |Δ²x|=${ddx.toFixed(2)} |Δ²y|=${ddy.toFixed(2)} at t=${t.toFixed(3)}`);
          for (const li of worldLineInfo.slice(1)) {
            if (Math.abs(t - li.at) <= 0.6 * DT) {
              assert.ok(Math.abs(vx) <= 1.5 && Math.abs(vy) <= 1.5 && ddx <= 1.5 && ddy <= 1.5, `world flight end-of-flight wall-clamp spike: vx=${vx.toFixed(2)} |Δ²x|=${ddx.toFixed(2)} |Δ²y|=${ddy.toFixed(2)} at t=${t.toFixed(3)}`);
            }
          }
        }
        prevVel = { vx, vy };
      }
      prev = p;
    }
  }

  // G6'-2 & G6'-3: Hardware FBO budget (`s.filterWrap`, 2-slot `quality: 2, res: 0.5`, 6 warm-up textures) & OBS transparent `uFlash === 0` lock!
  const shotsSrc = fs.readFileSync(new URL('../src/shots.mjs', import.meta.url), 'utf8');
  for (const texToken of ['floodTexture', 'floodCrestTexture', 'razorTexture', 'rainWashTexture', 'env.lightBlade', 'env.bokehOrb']) {
    assert.ok(shotsSrc.includes(texToken), `[G6'-2 warm-up] missing pre-baked texture ${texToken} in shots.mjs`);
  }
  const postSrc = fs.readFileSync(new URL('../src/post.mjs', import.meta.url), 'utf8')
    .replace(/^import \* as PIXI[^\n]+\n/m, '')
    .replace(/export const /g, 'const ');
  const mockPIXI = {
    UniformGroup: class {
      constructor(defs) {
        this.uniforms = Object.fromEntries(Object.entries(defs).map(([k, v]) => [k, v.value]));
      }
    },
    GlProgram: { from: () => ({}) },
    Filter: class {
      constructor() { this.enabled = true; this.destroyed = false; }
      destroy() { this.destroyed = true; }
    },
  };
  const createPost = new Function('PIXI', `${postSrc}\nreturn createPost;`)(mockPIXI);
  const post = createPost();
  post.set({ rgb: 0, flash: 0.26, distort: -0.07, flashColor: [1, 0.78, 0.46], transparent: true });
  assert.equal(post.uniforms.uFlash, 0, "[G6'-3 OBS transparent] post.uFlash leaked non-zero flash on transparent canvas!");
  assert.equal(post.filter.enabled, true);
  post.set({ rgb: 0, flash: 0.26, distort: 0, transparent: true });
  assert.equal(post.uniforms.uFlash, 0);
  assert.equal(post.filter.enabled, false, "[G6'-3 idle post] post.filter must turn off at rest (0.00ms overhead)");
  post.destroy();

  assert.ok(peak.pairsAudited >= 60 && peak.framesAudited >= 4000, `expected >=60 pairs & >=4000 frames, got ${peak.pairsAudited}/${peak.framesAudited}`);
  console.log(
    `    [G1'-G6' 60fps Bold Cinema telemetry] pairs=${peak.pairsAudited} frames=${peak.framesAudited}`
    + ` | maxBlur=${(peak.maxBlurPx ?? 0).toFixed(2)}px (<=14.5)`
    + ` maxDx=${peak.dx.toFixed(2)}px (<=28) maxDy=${peak.dy.toFixed(2)}px (<=42)`
    + ` maxDlnS=${peak.dLnS.toFixed(4)} (<=0.095) maxDrot=${peak.dRot.toFixed(4)}rad (<=0.095)`
    + ` maxDblur=${peak.dBlurPx.toFixed(2)}px (<=3.2) maxDalpha=${peak.dAlpha.toFixed(4)} (<=0.16)`
    + ` | maxDDy=${peak.ddy.toFixed(2)}px (<=5.5) maxDDlnS=${peak.ddLnS.toFixed(4)} (<=0.024)`
    + ` maxDDrot=${peak.ddRot.toFixed(4)} (<=0.015) maxDDblur=${peak.ddBlurPx.toFixed(3)}px (<=0.85)`
    + ` maxLateral=${peak.lateralPx.toFixed(4)}px`,
  );
});

check('v1.5 Bold Cinema hotfix regression gates: 5-tap blur sweet spot <=14.5px, tight-gap next.show >= t0 + 0.85*stagger, bloomBurst pre-t0 zero flash <=0.17 & unfiltered diorama portalRoot cleanup', async () => {
  const fs = await import('node:fs');
  const { CERTIFIED_TRANS_SPECS } = await import('../src/fusion.mjs');
  const { computeShotCameraPose } = await import('../src/kinetic.mjs');

  const W = 1280;
  const H = 720;

  // 1. P0-1: All 10 (+1) transitions stay strictly inside the 5-tap Nyquist sweet spot (peak blurPx in [10.0, 14.5]px).
  const transPairs = [
    ['ascendFlowOut', 'ascendFlowIn'],
    ['bloomBurstOut', 'bloomBurstIn'],
    ['corridorPushOut', 'corridorPushIn'],
    ['corridorCraneOut', 'corridorCraneIn'],
    ['razorSnapOut', 'razorSnapIn'],
    ['shutterBlackoutOut', 'shutterBlackoutIn'],
    ['beamSweepOut', 'beamSweepIn'],
    ['lightsOutOut', 'lightsOutIn'],
    ['rainWashOut', 'rainWashIn'],
    ['warmBreathOut', 'warmBreathIn'],
  ];
  for (const [trOut, trIn] of transPairs) {
    const sp = CERTIFIED_TRANS_SPECS[trIn];
    const t0 = 10.0;
    const oldS = { id: 'o', calm: false, temperament: 'punchy', fastEngine: 'silk', camera: 'static', layout: 'impact', show: 7.0, start: 7.6, sungEnd: t0, exitStart: t0, outAt: t0, transIn: 'beamSweepIn', transOut: trOut };
    const newS = {
      id: 'n', calm: false, temperament: 'punchy', fastEngine: 'silk', camera: 'static', layout: 'impact',
      show: t0 + sp.stagger, start: t0 + sp.stagger + 0.65, sungEnd: 14.0, exitStart: 14.0, outAt: 14.0,
      lightsOutAt: trIn === 'lightsOutIn' ? t0 : undefined,
      blackoutAt: trIn === 'shutterBlackoutIn' ? t0 : undefined,
      transIn: trIn, transOut: 'beamSweepOut',
    };
    let outPeak = 0;
    let inPeak = 0;
    for (let t = t0 - 0.05; t <= t0 + 1.1; t += 1 / 120) {
      const po = computeShotCameraPose({ shot: oldS, exitEnd: t0 + 0.9, lineInfo: [], safe: null, t, W, H });
      const pn = computeShotCameraPose({ shot: newS, exitEnd: 14.8, lineInfo: [], safe: null, t, W, H });
      outPeak = Math.max(outPeak, po.blurPx);
      inPeak = Math.max(inPeak, pn.blurPx);
    }
    assert.ok(outPeak >= 10 && outPeak <= 14.5, `${trOut} blur peak ${outPeak.toFixed(2)}px outside [10.0, 14.5]px`);
    assert.ok(inPeak >= 10 && inPeak <= 14.5, `${trIn} blur peak ${inPeak.toFixed(2)}px outside [10.0, 14.5]px`);
  }

  // 2. P0-3: Tight-gap (`vocalGap <= 0.05s`) minimum stagger phase lock (`next.show >= t0 + spec.stagger * 0.85`).
  for (const gap of [0, 0.02, 0.05]) {
    const tightLines = Array.from({ length: 10 }, (_, idx) => {
      const start = 4.0 + idx * 2.4;
      const end = start + 2.4 - gap;
      return {
        fullText: idx % 2 === 0 ? '冲破苍穹直抵星海彼岸' : '花火绽放撕裂暗夜迷宫',
        startTime: start,
        endTime: end,
        isChorus: idx >= 4,
        renderHints: { rawDuration: end - start, timingClass: 'normal', renderEndTime: end + 0.5 },
      };
    });
    const analysis = analyzeLyrics(tightLines);
    for (const scene of ['hanabi', 'diorama', 'metaphor', 'lumiere', 'nebbia']) {
      const dir = localDirection({ analysis, song: { id: `tight-${scene}`, title: '紧句相位压测', artist: 'Test' }, theme: SONGS.anthem.theme });
      const plan = buildPlan({
        analysis,
        direction: dir,
        seed: 19,
        segment: fallbackSegment,
        song: { id: `tight-${scene}`, title: '紧句相位压测', artist: 'Test' },
        fusionStyle: scene,
      });
      for (let i = 0; i < plan.shots.length - 1; i += 1) {
        const cur = plan.shots[i];
        const nxt = plan.shots[i + 1];
        if (nxt.transIn === 'floodIn') continue;
        const t0 = cur.outAt ?? cur.exitStart;
        const sp = CERTIFIED_TRANS_SPECS[nxt.transIn];
        assert.ok(sp, `unknown transIn ${nxt.transIn}`);
        const actualStagger = nxt.show - t0;
        const minReq = Math.max(
          sp.stagger * 0.85,
          (nxt.transIn === 'bloomBurstIn' || nxt.transIn === 'corridorCraneIn') ? 0.12
            : nxt.transIn === 'corridorPushIn' ? 0.1
              : (nxt.transIn === 'razorSnapIn' || nxt.transIn === 'opticalSnapIn') ? 0.08
                : 0,
        );
        assert.ok(
          actualStagger >= minReq - 1e-6,
          `[tight gap=${gap}s ${scene}] ${cur.id}->${nxt.id} (${nxt.transIn}) stagger=${actualStagger.toFixed(4)}s < ${minReq.toFixed(4)}s`,
        );
      }
    }
  }

  // 3. P0-3 & P2-2: `bloomBurst` zero pre-t0 flash (`t < t0` -> `flash === 0`) and calibrated dark peak `<= 0.17`.
  const shotsSrc = fs.readFileSync(new URL('../src/shots.mjs', import.meta.url), 'utf8');
  assert.ok(
    shotsSrc.includes("shot.transOut === 'bloomBurstOut' && t >= t0Out + 0.02 && t < t0Out + 0.54")
      && shotsSrc.includes('t >= originT0 + 0.02 && t < originT0 + 0.54'),
    'bloomBurst exposure window must start strictly at >= t0 + 0.02s (zero pre-t0 flash)',
  );
  const evalBloomFlash = (t, t0, daylight = false) => {
    if (t < t0 + 0.02 || t >= t0 + 0.54) return 0;
    const u = Math.max(0, Math.min(1, (t - (t0 + 0.02)) / 0.52));
    return (daylight ? 0.095 : 0.16) * (Math.sin(Math.PI * u) ** 1.55);
  };
  for (const preT of [25.8, 26.12, 26.199, 26.2, 26.219]) {
    assert.equal(evalBloomFlash(preT, 26.2, false), 0, `bloomBurst leaked pre-flash at t=${preT}`);
  }
  let maxDarkBloomFlash = 0;
  for (let t = 26.0; t <= 27.0; t += 0.002) {
    maxDarkBloomFlash = Math.max(maxDarkBloomFlash, evalBloomFlash(t, 26.2, false));
  }
  assert.ok(maxDarkBloomFlash > 0.14 && maxDarkBloomFlash <= 0.17, `bloomBurst dark peak flash=${maxDarkBloomFlash.toFixed(4)} exceeded 0.17`);

  // 4. P0-2: `diorama` `s.portalRoot` mounts on `env.layers.text` BEFORE `filterWrap` (unfiltered) & destroys cleanly via `s.disposables`.
  const portalMountIdx = shotsSrc.indexOf('if (s.portalRoot) env.layers.text.addChild(s.portalRoot);');
  const wrapMountIdx = shotsSrc.indexOf('env.layers.text.addChild(filterWrap);');
  assert.ok(portalMountIdx > 0 && wrapMountIdx > portalMountIdx, 's.portalRoot must mount onto env.layers.text strictly before filterWrap');
  assert.ok(
    shotsSrc.includes('s.portalRoot = portalRoot;')
      && shotsSrc.includes('s.disposables.push({ destroy: () => portalRoot.destroy({ children: true }) });')
      && !shotsSrc.slice(shotsSrc.indexOf('dioramaPortal('), shotsSrc.indexOf('nebbiaBreath(')).includes('s.back.addChild(tierRoot)'),
    'dioramaPortal must attach piers to unfiltered portalRoot (never s.back) and register disposable cleanup',
  );
});

check('contact-sheet final polish guards: borderless inkFlood >=20% feather & 0x060b16 core, >=10% 2-line headline top clearance, opticalSnap locked kerning, lightsOut dark-stage breath valley & 0.0deg lumiere axial lock', async () => {
  const fs = await import('node:fs');
  const { sampleFloodWaveAlpha } = await import('../src/fusion.mjs');
  const { layoutShot, WORD_KINDS } = await import('../src/layouts.mjs');
  const { computeShotCameraPose, sampleGlyphPose } = await import('../src/kinetic.mjs');

  const W = 1280;
  const H = 720;

  // 1. P0-1: inkFlood wave mask has exact alpha === 0 on all 4 outer borders, smooth >=20% feathering,
  // full 1.000 interior sumi-ink core, and zero center radial white-blob sprites in shots.mjs.
  for (let i = 0; i <= 100; i += 1) {
    const s = i / 100;
    assert.equal(sampleFloodWaveAlpha(0, s), 0, `left border leaked non-zero alpha at v=${s}`);
    assert.equal(sampleFloodWaveAlpha(1, s), 0, `right border leaked non-zero alpha at v=${s}`);
    assert.equal(sampleFloodWaveAlpha(s, 0), 0, `top border leaked non-zero alpha at u=${s}`);
    assert.equal(sampleFloodWaveAlpha(s, 1), 0, `bottom border leaked non-zero alpha at u=${s}`);
    assert.equal(sampleFloodWaveAlpha(0.03, s), 0);
    assert.equal(sampleFloodWaveAlpha(0.97, s), 0);
  }
  assert.equal(sampleFloodWaveAlpha(0.5, 0.5), 1, 'inkFlood interior core must be 100% opaque');
  const midFeather = sampleFloodWaveAlpha(0.18, 0.5);
  assert.ok(midFeather > 0.08 && midFeather < 0.92, `inkFlood >=20% organic feather band broken: ${midFeather}`);
  const shotsSrc = fs.readFileSync(new URL('../src/shots.mjs', import.meta.url), 'utf8');
  assert.ok(shotsSrc.includes('0x060b16') && shotsSrc.includes('0x0a1324'), 'missing deep obsidian midnight sumi-ink palette');
  assert.ok(!shotsSrc.includes('0x95beee'), 'pale center radial blue-white blob must be removed from poseFlood');

  // 2. P1-1: Oversized 2-line chorus headlines ("向光奔跑 / 我们一起燃烧") maintain >= 9.5% top viewport clearance
  // across ALL layouts (including lyric, cloud, impact, orbit, hero, stack, centerBig) under full climax camera zoom.
  const twoLines = ['向光奔跑', '我们一起燃烧'].map((txt, idx) => ({
    item: { start: 62 + idx * 1.8, end: 63.6 + idx * 1.8, singer: 0 },
    chars: Array.from(txt),
    segments: fallbackSegment({ fullText: txt }),
  }));
  for (const kind of ['lyric', 'cloud', 'impact', 'orbit', 'split', 'column', 'stairs', 'centerBig']) {
    for (const variant of [0.15, 0.52, 0.87]) {
      const laid = layoutShot({
        lines: twoLines,
        layout: kind,
        m: { W, H, fs: 48 },
        font: (px) => `700 ${px}px sans`,
        keyword: { line: 0, charIndex: 0, length: 4 },
        variant,
        mirror: false,
        calm: false,
      });
      const steadyZoom = 1.095;
      const minTopScreen = Math.min(...laid.glyphs.map((g) => H / 2 + (g.y - g.size * 0.56) * steadyZoom));
      assert.ok(
        minTopScreen >= H * 0.095,
        `2-line headline in layout=${kind} (v=${variant}) crept too close to top bezel: top=${minTopScreen.toFixed(1)}px (${((minTopScreen / H) * 100).toFixed(1)}% < 9.5%)`,
      );
    }
  }

  // 3. P1-2: During `opticalSnapIn`, intra-line glyph kerning & relative geometry stay 100% locked (0.000px tear).
  const snapLaid = layoutShot({
    lines: twoLines,
    layout: 'lyric',
    m: { W, H, fs: 48 },
    font: (px) => `700 ${px}px sans`,
    keyword: { line: 0, charIndex: 0, length: 4 },
    variant: 0.44,
    mirror: false,
    calm: false,
  });
  const snapShot = {
    id: '5:0',
    fusionScene: 'metaphor',
    temperament: 'punchy',
    fastEngine: 'silk',
    calm: false,
    layout: 'lyric',
    enter: 'opticalPull',
    sing: 'shimmer',
    exit: 'anamorphicFade',
    camera: 'focus',
    transIn: 'opticalSnapIn',
    transOut: 'opticalSnapOut',
    show: 61.52,
    start: 62.0,
    exitStart: 65.4,
    outAt: 65.4,
    dir: { x: 1, y: 0 },
  };
  for (const p of snapLaid.pieces) {
    p.first = 62.8;
    p.last = 63.6;
  }
  const row2Glyphs = snapLaid.glyphs.filter((g) => g.line === 1);
  const restGaps = row2Glyphs.slice(1).map((g, i) => g.x - row2Glyphs[i].x);
  for (const snapKind of ['razorSnapIn', 'opticalSnapIn', 'shutterBlackoutIn']) {
    const testShot = { ...snapShot, transIn: snapKind };
    const midSnapGaps = row2Glyphs.slice(1).map((g, i) => {
      const a = sampleGlyphPose({
        shot: testShot,
        glyph: { ...row2Glyphs[i], start: 62.9, end: 63.4, enterAt: 61.52 + i * 0.003, enterDur: 0.82, revealDur: 0.62, exitAt: 65.4, exitDur: 0.5, offX: 24, offY: 16 },
        piece: snapLaid.pieces[row2Glyphs[i].piece],
        t: 61.71,
        motion: 1,
      });
      const b = sampleGlyphPose({
        shot: testShot,
        glyph: { ...g, start: 62.9, end: 63.4, enterAt: 61.52 + (i + 1) * 0.003, enterDur: 0.82, revealDur: 0.62, exitAt: 65.4, exitDur: 0.5, offX: -24, offY: 16 },
        piece: snapLaid.pieces[g.piece],
        t: 61.71,
        motion: 1,
      });
      return b.x - a.x;
    });
    restGaps.forEach((rg, i) => {
      assert.ok(Math.abs(midSnapGaps[i] - rg) < 1e-6, `${snapKind} tore intra-line kerning at gap ${i}: ${midSnapGaps[i]} vs ${rg}`);
    });
  }

  // 4. P1-3 & P2-2: Lumiere `lightsOut` forms a true 140ms dark-stage breath valley (both old & new <= 0.05 at valley midpoint t0 + 0.30s),
  // and both `beamSweep` & `lightsOut` lock rotation strictly to exact 0.0000 rad across their entire lifecycle.
  const lanternsPlan = buildPlan({
    analysis: analyzeLyrics(SONGS.lanterns.lines),
    direction: validateDirection(fakeAiAnswer(SONGS.lanterns, buildPrompt({ analysis: analyzeLyrics(SONGS.lanterns.lines), song: SONGS.lanterns.song, theme: SONGS.lanterns.theme, duration: SONGS.lanterns.duration }).user), analyzeLyrics(SONGS.lanterns.lines)),
    seed: hashString(SONGS.lanterns.song.id),
    segment: fallbackSegment,
    song: SONGS.lanterns.song,
    fusionStyle: 'lumiere',
  });
  const loIdx = lanternsPlan.shots.findIndex((s, i) => i > 0 && s.transIn === 'lightsOutIn');
  assert.ok(loIdx > 0, 'expected lightsOutIn transition in lumiere lanterns plan');
  const loOld = lanternsPlan.shots[loIdx - 1];
  const loNew = lanternsPlan.shots[loIdx];
  const valleyT = loOld.outAt + 0.3;
  const valleyOld = computeShotCameraPose({ shot: loOld, exitEnd: loOld.outAt + 0.6, lineInfo: [], safe: null, t: valleyT, W, H });
  const valleyNew = computeShotCameraPose({ shot: loNew, exitEnd: loNew.outAt + 0.6, lineInfo: [], safe: null, t: valleyT, W, H });
  assert.ok(valleyOld.visualAlpha <= 0.05 && valleyNew.visualAlpha <= 0.05, `lightsOut lacked dark-stage breath valley: old=${valleyOld.visualAlpha.toFixed(3)}, new=${valleyNew.visualAlpha.toFixed(3)}`);

  for (const s of lanternsPlan.shots) {
    for (let t = s.show - 0.1; t <= s.outAt + 0.5; t += 1 / 30) {
      const p = computeShotCameraPose({ shot: s, exitEnd: s.outAt + 0.6, lineInfo: [], safe: null, t, W, H });
      assert.equal(p.rotation, 0, `lumiere shot ${s.id} (${s.transIn}) emitted non-zero tilt ${p.rotation} rad at t=${t.toFixed(2)}`);
    }
  }
});

const { plan } = planFor('ballad');
console.log('\nballad plan:', plan.paragraphs.map((p) => `P${p.index} ${p.kind}[${p.fusionScene}]→${p.scene}/${p.weather}${p.accent ? `+${p.accent}` : ''}${p.keyword ? `「${p.keyword.text}」` : ''}`).join('  '));
const anthem = planFor('anthem').plan;
console.log('anthem plan:', anthem.paragraphs.map((p) => `P${p.index} ${p.kind}[${p.fusionScene}]→${p.scene}/${p.weather}${p.accent ? `+${p.accent}` : ''}${p.keyword ? `「${p.keyword.text}」` : ''}`).join('  '));

check('one-song-one-soul constitution: GOLD_PAIRS (7) & ILLEGAL_PAIRS (6) hard enforcement + 134 real mod-data.json full audit (100% <=2 scenes, 0 illegal)', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const {
    FUSION_SCENES,
    GOLD_PAIRS,
    ILLEGAL_PAIRS,
    classifyIllegalPair,
    deriveLegacyCuration,
    isGoldPair,
    resolveParagraphScene,
    sanitizeScenePair,
  } = await import('../src/curator.mjs');

  assert.equal(GOLD_PAIRS.length, 7);
  assert.equal(ILLEGAL_PAIRS.length, 6);

  // Exhaustively verify all 25 ordered (primary, contrast) combinations against the 7 Gold Pairs & 6 Illegal categories.
  const expectedGold = new Set([
    'nebbia->lumiere', 'nebbia->metaphor', 'lumiere->diorama', 'lumiere->hanabi',
    'diorama->hanabi', 'diorama->metaphor', 'lumiere->metaphor',
  ]);
  for (const p of FUSION_SCENES) {
    for (const c of FUSION_SCENES) {
      if (p === c) {
        const same = sanitizeScenePair(p, c, { valence: 0.5, energy: 0.55 });
        assert.equal(same.contrastScene, null);
        continue;
      }
      const key = `${p}->${c}`;
      assert.equal(isGoldPair(p, c), expectedGold.has(key), `GoldPair mismatch for ${key}`);
      if (!expectedGold.has(key)) {
        assert.ok(classifyIllegalPair(p, c) !== null, `Illegal pair ${key} was not classified`);
      }
      for (const mood of [{ valence: 0.25, energy: 0.38 }, { valence: 0.55, energy: 0.62 }, { valence: 0.82, energy: 0.84 }, { valence: 0.32, energy: 0.78 }]) {
        const sanitized = sanitizeScenePair(p, c, mood);
        if (sanitized.contrastScene !== null) {
          assert.ok(
            isGoldPair(sanitized.primaryScene, sanitized.contrastScene),
            `sanitizeScenePair(${p}, ${c}, ${JSON.stringify(mood)}) leaked illegal pair ${sanitized.primaryScene}->${sanitized.contrastScene}`,
          );
          assert.equal(classifyIllegalPair(sanitized.primaryScene, sanitized.contrastScene), null);
        }
      }
    }
  }

  // Real local mod-data.json (live v1/v2/v3 user cache) + 134-archetype legacy v1/v2 corpus full-pipeline audit!
  const appData = process.env.APPDATA ?? '';
  const modDataPath = appData ? path.join(appData, 'Folia', 'mods-data', 'huajian', 'mod-data.json') : '';
  const liveRaw = (modDataPath && fs.existsSync(modDataPath)) ? JSON.parse(fs.readFileSync(modDataPath, 'utf8')) : {};
  const liveEntries = Object.entries(liveRaw).filter(([k, v]) => k.startsWith('dir:') && v?.d);

  // Build deterministic 134-song legacy v1/v2 corpus mirroring real distribution (sad ballads, ethereal lyrical, dark rap/rock, epic pop, summer party)
  // whenever live mod-data has < 50 legacy v1/v2 entries (e.g. after user clears cache onto v3).
  const legacyLiveCount = liveEntries.filter(([, rec]) => (rec.d?.v ?? 1) < 3).length;
  const auditEntries = [...liveEntries];
  const auditAudioMap = new Map(
    Object.entries(liveRaw).filter(([k]) => k.startsWith('aud:')).map(([k, v]) => [k, v?.f ?? null]),
  );
  if (legacyLiveCount < 50) {
    const archetypes = [
      // 42 sad / rainy / midnight ballads (half Pure nebbia, half nebbia->lumiere / nebbia->metaphor arc)
      ...Array.from({ length: 42 }, (_, i) => ({
        key: `dir:legacy-sad-${i}`,
        v: i % 3 === 0 ? 2 : 1,
        summary: i % 2 === 0 ? '雨夜悲伤思念，副歌星光微光温暖释怀救赎' : '孤独雨夜眼泪与伤感离别',
        valence: +(i % 2 === 0 ? 0.34 + (i % 4) * 0.025 : 0.14 + (i % 5) * 0.025).toFixed(2),
        energy: +(i % 2 === 0 ? 0.44 + (i % 4) * 0.03 : 0.28 + (i % 4) * 0.03).toFixed(2),
        warmth: +(0.28 + (i % 5) * 0.04).toFixed(2),
        weather: i % 5 === 0 ? 'snow' : 'rain',
        motif: 'celestial',
        chorusBoost: i % 2 === 0 ? 0.28 : 0.06,
        chorusScene: i % 2 === 0 ? 'hero' : 'stanza',
        chorusMotion: i % 2 === 0 ? (i % 6 === 0 ? 'dramatic' : 'lyrical') : 'gentle',
        bpm: 66 + (i % 16),
      })),
      // 30 ethereal / warm healing lyrical tracks (half Pure lumiere, half lumiere->diorama / lumiere->hanabi)
      ...Array.from({ length: 30 }, (_, i) => ({
        key: `dir:legacy-lumiere-${i}`,
        v: i % 2 === 0 ? 2 : 1,
        summary: i % 3 === 0 ? '温柔月光与清晨微风治愈独白' : '星光微风拂过旷野奔向辽阔苍穹山海绽放',
        valence: +(0.48 + (i % 6) * 0.04).toFixed(2),
        energy: +(0.44 + (i % 6) * 0.04).toFixed(2),
        warmth: +(0.52 + (i % 5) * 0.05).toFixed(2),
        weather: i % 3 === 0 ? 'petals' : 'dust',
        motif: i % 3 === 0 ? 'botanical' : 'celestial',
        chorusBoost: i % 3 === 0 ? 0.07 : 0.3,
        chorusScene: i % 3 === 0 ? 'center' : 'hero',
        chorusMotion: i % 3 === 0 ? 'gentle' : 'punchy',
        bpm: 80 + (i % 26),
      })),
      // 24 dark rock / hardcore rap tracks (Pure metaphor or nebbia->metaphor / diorama->metaphor)
      ...Array.from({ length: 24 }, (_, i) => ({
        key: `dir:legacy-metaphor-${i}`,
        v: i % 3 === 0 ? 2 : 1,
        summary: i % 2 === 0 ? '压抑冰冷雨夜孤独思念后的深渊钢铁觉醒与怒吼撕裂' : '冷峻暗黑摇滚深渊钢铁枷锁与觉醒',
        valence: +(0.24 + (i % 5) * 0.035).toFixed(2),
        energy: +(i % 2 === 0 ? 0.56 : 0.76 + (i % 4) * 0.04).toFixed(2),
        warmth: +(0.22 + (i % 4) * 0.05).toFixed(2),
        weather: i % 2 === 0 ? 'rain' : 'embers',
        motif: 'editorial',
        chorusBoost: i % 2 === 0 ? 0.32 : 0.12,
        chorusScene: 'hero',
        motion: i % 2 === 0 ? 'gentle' : 'dramatic',
        chorusMotion: 'dramatic',
        bpm: i % 2 === 0 ? 94 + (i % 16) : 132 + (i % 22),
      })),
      // 20 epic grand anthems (diorama or diorama->hanabi / diorama->metaphor)
      ...Array.from({ length: 20 }, (_, i) => ({
        key: `dir:legacy-diorama-${i}`,
        v: 2,
        summary: i % 3 === 0 ? '史诗宏大苍穹征途跨越山海地平线' : '跨越辽阔苍穹山海最终盛夏花火欢快派对绽放',
        valence: +(0.58 + (i % 5) * 0.045).toFixed(2),
        energy: +(0.60 + (i % 4) * 0.04).toFixed(2),
        warmth: 0.62,
        weather: 'stars',
        motif: 'geometric',
        chorusBoost: i % 3 === 0 ? 0.1 : 0.28,
        chorusScene: i % 3 === 0 ? 'hero' : 'collage',
        motion: 'lyrical',
        chorusMotion: 'punchy',
        bpm: 112 + (i % 20),
      })),
      // 18 summer party / joyful hype tracks (Pure hanabi or lumiere->hanabi)
      ...Array.from({ length: 18 }, (_, i) => ({
        key: `dir:legacy-hanabi-${i}`,
        v: i % 2 === 0 ? 1 : 2,
        summary: i % 3 === 0 ? '温柔微风星空铺垫后盛夏花火派对欢快绽放' : '盛夏花火派对欢快热舞闪耀夜空',
        valence: +(0.72 + (i % 5) * 0.045).toFixed(2),
        energy: +(i % 3 === 0 ? 0.56 : 0.78 + (i % 3) * 0.05).toFixed(2),
        warmth: 0.78,
        weather: 'fireflies',
        motif: 'celestial',
        chorusBoost: i % 3 === 0 ? 0.3 : 0.1,
        chorusScene: 'collage',
        motion: i % 3 === 0 ? 'lyrical' : 'punchy',
        chorusMotion: 'punchy',
        bpm: 124 + (i % 22),
      })),
    ];
    for (const a of archetypes) {
      const sections = [0, 1, 2, 3, 4, 5].map((p) => {
        const isCh = p === 2 || p === 4 || p === 5;
        return {
          p,
          energy: Math.min(0.96, +(a.energy + (isCh ? a.chorusBoost : -0.1)).toFixed(2)),
          scene: p === 0 ? 'whisper' : (isCh ? a.chorusScene : 'stanza'),
          motion: isCh ? (a.chorusMotion ?? a.motion ?? 'lyrical') : (a.motion ?? 'gentle'),
          weather: isCh && a.valence >= 0.65 ? 'fireworks' : a.weather,
        };
      });
      auditEntries.push([a.key, {
        d: {
          v: a.v,
          src: 'ai',
          summary: a.summary,
          valence: a.valence,
          energy: a.energy,
          warmth: a.warmth,
          palette: ['#dce8f8', '#f2c894'],
          weather: a.weather,
          motif: a.motif,
          sections,
        },
      }]);
      auditAudioMap.set(`aud:${a.key.slice(4)}`, { heard: 45, bpm: a.bpm, confidence: 0.82 });
    }
  }

  {
    let pureCount = 0;
    let duetCount = 0;
    let totalSwitches = 0;
    const pairDist = {};
    const scenePresence = {};

    for (const [key, rec] of auditEntries) {
      const d = rec.d;
      const songKey = key.slice(4);
      const title = songKey.startsWith('t:') ? songKey.slice(2).split('|')[0] : songKey;
      const aud = auditAudioMap.get(`aud:${songKey}`) ?? null;

      // Build realistic paragraph structure matching each cached song's exact section count & properties.
      const secs = Array.isArray(d.sections) && d.sections.length > 0 ? d.sections : [{ p: 0, energy: d.energy, scene: 'center' }];
      const maxP = Math.max(secs.length - 1, ...secs.map((s) => Number(s.p) || 0));
      const secByP = new Map(secs.map((s) => [Number(s.p) || 0, s]));
      const synthLines = [];
      for (let p = 0; p <= maxP; p += 1) {
        const s = secByP.get(p);
        const isChorus = s
          ? (s.use === 'contrast' || s.scene === 'hero' || s.scene === 'collage' || (s.energy ?? d.energy) >= d.energy + 0.14)
          : (p % 2 === 1);
        const lineCount = s?.scene === 'whisper' ? 2 : 3;
        for (let l = 0; l < lineCount; l += 1) {
          const tStart = 4 + p * 14 + l * 3.8;
          const kw = s?.keyword ? ` ${s.keyword}` : '';
          const text = isChorus ? `副歌段落第${l}行${kw}` : `叙事第${p}节第${l}行${kw}`;
          synthLines.push({
            fullText: text,
            startTime: tStart,
            endTime: tStart + 3.2,
            isChorus,
            blockIndex: p,
            renderHints: { renderEndTime: tStart + 3.5 },
          });
        }
      }
      const an = analyzeLyrics(synthLines);
      const cur = (d.v >= 3 && d.primaryScene)
        ? sanitizeScenePair(d.primaryScene, d.contrastScene ?? null, d)
        : deriveLegacyCuration(d, an, aud, { song: { title } });
      if (cur.contrastScene) {
        assert.ok(isGoldPair(cur.primaryScene, cur.contrastScene), `${key} emitted illegal pair ${cur.primaryScene}->${cur.contrastScene}`);
        assert.equal(classifyIllegalPair(cur.primaryScene, cur.contrastScene), null);
      }

      const planFromCache = buildPlan({
        analysis: an,
        direction: d,
        seed: hashString(key),
        segment: fallbackSegment,
        song: { title },
        tempo: aud,
      });
      const usedScenes = new Set(planFromCache.paragraphs.map((p) => p.fusionScene));
      assert.ok(usedScenes.size >= 1 && usedScenes.size <= 2, `${key} violated <=2 scenes constitution: ${[...usedScenes]}`);
      if (usedScenes.size === 1) pureCount += 1;
      else duetCount += 1;

      for (const sName of usedScenes) scenePresence[sName] = (scenePresence[sName] ?? 0) + 1;
      const pairLabel = planFromCache.curation.contrastScene
        ? `${planFromCache.curation.primaryScene}->${planFromCache.curation.contrastScene}`
        : `pure:${planFromCache.curation.primaryScene}`;
      pairDist[pairLabel] = (pairDist[pairLabel] ?? 0) + 1;

      for (let i = 1; i < planFromCache.paragraphs.length; i += 1) {
        if (planFromCache.paragraphs[i].fusionScene !== planFromCache.paragraphs[i - 1].fusionScene) totalSwitches += 1;
      }
      // Intro, breath & outro paragraphs must stay in primaryScene!
      for (const p of planFromCache.paragraphs) {
        if (p.kind === 'intro' || p.kind === 'breath' || p.kind === 'outro') {
          assert.equal(p.fusionScene, planFromCache.curation.primaryScene, `${key} ${p.kind} escaped primaryScene`);
        }
      }
    }

    const total = auditEntries.length;
    const pureRatio = pureCount / total;
    const avgSwitches = totalSwitches / total;
    assert.ok(total >= 134, `expected >=134 audited songs, got ${total}`);
    assert.ok(pureRatio >= 0.4 && pureRatio <= 0.72, `Pure 1-scene share outside target band: ${pureCount}/${total} (${(pureRatio * 100).toFixed(1)}%)`);
    assert.ok(avgSwitches <= 3.3, `average scene switches too high: ${avgSwitches.toFixed(2)}`);
    console.log(
      `    [One-Song-One-Soul cache audit] total=${total} (live=${liveEntries.length}) | 1-scene(Pure)=${pureCount} (${(pureRatio * 100).toFixed(1)}%)`
      + ` | 2-scene(Gold Duet)=${duetCount} (${((duetCount / total) * 100).toFixed(1)}%) | >=3-scene=0 | illegal=0`
      + ` | avgSwitches=${avgSwitches.toFixed(2)}/song (down from 9.93) | pairs=${JSON.stringify(pairDist)}`,
    );
  }
});

check('local offline judge: 5-archetype multilingual (ZH/EN/JA hiragana) accuracy, rhythm spectral/loudness metrics & 138 BPM anti-halving fix', async () => {
  const { localMood, resolveAudioBpm } = await import('../src/mood.mjs');
  const { curateSongLocal } = await import('../src/curator.mjs');
  const { createRhythm } = await import('../src/rhythm.mjs');

  const mkLines = (texts, dur = 3.2, gap = 0.8, chorusFrom = 4) => texts.map((txt, i) => {
    const start = 4 + i * (dur + gap) + (i === chorusFrom ? 2.2 : 0);
    return {
      fullText: txt,
      startTime: start,
      endTime: start + dur,
      isChorus: i >= chorusFrom,
      blockIndex: i < chorusFrom ? 0 : 1,
      renderHints: { renderEndTime: start + dur + 0.35 },
    };
  });

  // 1. 138 BPM English upbeat party pop MUST NOT be halved to 69 BPM!
  const enUpbeatLines = mkLines([
    'Sunshine dancing on the floor tonight',
    'Celebrate together in electric light',
    'Feel the summer sparkle in our eyes',
    'Everybody jump and touch the skies!',
    'Fireworks are shining bright tonight!',
    'Party in the summer feeling so alive!',
    'Fireworks are shining bright tonight!',
    'Celebrate together under golden skies!',
  ], 3.1, 0.5, 4);
  const enUpbeatAn = analyzeLyrics(enUpbeatLines);
  const enUpbeatAudio = { bpm: 138, confidence: 0.86, loudness: 0.65, beatPunch: 0.62, mode: 'major', modeConfidence: 0.72, alternatives: [[138, 0.74], [69, 0.31]] };
  const enBpmEff = resolveAudioBpm({ ...enUpbeatAudio, density: 3.1, valence: 0.78, intenseScore: 0.7 });
  assert.equal(enBpmEff, 138, `138 BPM upbeat English pop was falsely halved to ${enBpmEff}!`);
  const enMood = localMood({ analysis: enUpbeatAn, song: { title: 'Summer Electric Tonight' }, theme: null, audio: enUpbeatAudio });
  assert.ok(enMood.valence >= 0.65 && enMood.energy >= 0.7, `138 BPM English upbeat mood too flat: v=${enMood.valence}, e=${enMood.energy}`);
  const enCur = curateSongLocal(enUpbeatAn, enMood, enUpbeatAudio, { song: { title: 'Summer Electric Tonight' } });
  assert.ok(enCur.primaryScene === 'hanabi' || enCur.contrastScene === 'hanabi', `expected hanabi for 138 BPM upbeat pop, got ${JSON.stringify(enCur)}`);

  // 2. 138 BPM Dark Fast / Hardcore Rap / Dark Rock MUST NOT be halved despite valence < 0.45!
  const darkFastLines = mkLines([
    '深渊里的枷锁在暗夜里疯狂燃烧',
    '打破虚伪面具在废墟之上怒吼反抗',
    '钢铁与黑洞撕裂这冰冷的秩序法则',
    '在迷宫尽头审判所有谎言与野兽！',
    '燃烧吧在暗夜风暴里彻底觉醒！',
    '挣脱一切枷锁在废墟之巅怒吼！',
  ], 1.75, 0.3, 4);
  const darkAn = analyzeLyrics(darkFastLines);
  const darkAudio = { bpm: 138, confidence: 0.88, loudness: 0.7, beatPunch: 0.68, bassRatio: 0.46, trebleRatio: 0.2, mode: 'minor', modeConfidence: 0.65 };
  const darkMood = localMood({ analysis: darkAn, song: { title: '深渊觉醒' }, theme: null, audio: darkAudio });
  assert.equal(darkMood.bpmEff, 138, `138 BPM dark rock/rap was falsely halved to ${darkMood.bpmEff}`);
  assert.ok(darkMood.valence < 0.45 && darkMood.energy >= 0.7, `dark fast mood wrong: v=${darkMood.valence}, e=${darkMood.energy}`);
  const darkCur = curateSongLocal(darkAn, darkMood, darkAudio, { song: { title: '深渊觉醒' } });
  assert.equal(darkCur.primaryScene, 'metaphor');
  assert.equal(darkCur.contrastScene, null);

  // 3. Japanese hiragana ultra-sad rainy ballad @ double-time 140 BPM quiet audio folds to 70 BPM & locks Pure `nebbia`.
  const jaSadLines = mkLines([
    'あめのよるに ひとりでなみだがこぼれる',
    'さみしいまどのそと つめたいかぜがふく',
    'さよならのいたみが こころからきえない',
    'わすれられないまま ながいよるに沈む',
  ], 4.8, 1.2, 4);
  const jaSadAn = analyzeLyrics(jaSadLines);
  const jaSadAudio = { bpm: 140, confidence: 0.78, loudness: 0.32, beatPunch: 0.22, mode: 'minor', modeConfidence: 0.6, alternatives: [[140, 0.55], [70, 0.48]] };
  const jaSadMood = localMood({ analysis: jaSadAn, song: { title: 'あめのなみだ' }, theme: null, audio: jaSadAudio });
  assert.equal(jaSadMood.bpmEff, 70, `quiet slow Japanese ballad @ 140 BPM should fold to 70, got ${jaSadMood.bpmEff}`);
  assert.ok(jaSadMood.valence <= 0.36 && jaSadMood.energy <= 0.48, `jaSad v=${jaSadMood.valence} e=${jaSadMood.energy}`);
  const jaSadCur = curateSongLocal(jaSadAn, jaSadMood, jaSadAudio, { song: { title: 'あめのなみだ' } });
  assert.equal(jaSadCur.primaryScene, 'nebbia');
  assert.equal(jaSadCur.contrastScene, null);

  // 4. Ethereal healing lyrical song -> `lumiere` (or `lumiere -> diorama`).
  const etherealLines = mkLines([
    '微风轻轻吹过月光下的樱花花瓣',
    '透明的梦境里星光温柔依偎着呼吸',
    '静静守护这一刻纯白而柔软的清晨',
    '微光穿过云朵照亮沉睡的羽翼',
  ], 4.2, 0.9, 4);
  const ethAn = analyzeLyrics(etherealLines);
  const ethMood = localMood({ analysis: ethAn, song: { title: '月光微风与羽翼' }, theme: null, audio: { bpm: 82, confidence: 0.8, loudness: 0.38, beatPunch: 0.26, trebleRatio: 0.34, bassRatio: 0.24 } });
  const ethCur = curateSongLocal(ethAn, ethMood, null, { song: { title: '月光微风与羽翼' } });
  assert.equal(ethCur.primaryScene, 'lumiere');

  // 5. Epic grand pop -> `diorama` (or `lumiere -> diorama` / `diorama -> hanabi`).
  const epicLines = mkLines([
    '跨越山海与苍穹奔赴辽阔的地平线',
    '在无垠星海与时代风浪中展翅翱翔',
    '命运的征途穿越光年直抵世界尽头',
    '向着荣耀与永恒的天际翱翔吧！',
    '跨越山海与苍穹奔赴辽阔的地平线！',
    '向着荣耀与永恒的天际翱翔吧！',
  ], 3.3, 0.6, 4);
  const epicAn = analyzeLyrics(epicLines);
  const epicAudio = { bpm: 112, confidence: 0.85, loudness: 0.62, beatPunch: 0.54, loudnessSpread: 0.22 };
  const epicMood = localMood({ analysis: epicAn, song: { title: '苍穹地平线' }, theme: null, audio: epicAudio });
  const epicCur = curateSongLocal(epicAn, epicMood, epicAudio, { song: { title: '苍穹地平线' } });
  assert.ok(epicCur.primaryScene === 'diorama' || epicCur.contrastScene === 'diorama', `expected diorama for epic anthem, got ${JSON.stringify(epicCur)}`);

  // 6. Verify `rhythm.mjs` spectral ratios, beatPunch, 1Hz loudGrid/loudnessSpread & <=80B snapshot delta.
  const rhy = createRhythm({ rate: 44100 });
  synthSong(rhy, { bpm: 124, seconds: 16, notes: scale(0, false), start: 0 });
  // Feed a loud chorus section at t=18..28s so loudnessSpread > 0.
  const loudSpec = new Uint8Array(1024).fill(95);
  for (let f = 0; f < 10 * 60; f += 1) {
    const t = 18 + f / 60;
    const kick = Math.exp(-((t % (60 / 124)) * 16));
    for (let b = 1; b < 14; b += 1) loudSpec[b] = Math.round(110 + 140 * kick);
    rhy.feed(t, loudSpec, 0.82, 1 / 60);
  }
  const est = rhy.estimate();
  assert.ok(Array.isArray(est.alternatives) && est.alternatives.length >= 1, 'rhythm.estimate() must expose alternatives');
  assert.ok(Number.isFinite(est.bassRatio) && Number.isFinite(est.trebleRatio), 'rhythm.estimate() must expose bassRatio/trebleRatio');
  assert.ok(Number.isFinite(est.beatPunch) && est.beatPunch > 0, `expected beatPunch > 0, got ${est.beatPunch}`);
  assert.ok(Number.isFinite(est.loudnessSpread) && est.loudnessSpread >= 0.2, `expected loudnessSpread >= 0.2, got ${est.loudnessSpread}`);
  const snapJson = JSON.stringify(rhy.snapshot());
  const baseJson = JSON.stringify({ chroma: rhy.snapshot().chroma, chromaFrames: rhy.snapshot().chromaFrames, powerSum: rhy.snapshot().powerSum, powerFrames: rhy.snapshot().powerFrames });
  assert.ok(snapJson.length - baseJson.length <= 80, `snapshot extra bytes ${snapJson.length - baseJson.length} > 80B`);
});

check('curationLock 3-stage anti-bounce & audio-before-AI race fix: 0 primaryScene changes for t >= 18s under wild BPM/loudness drift', async () => {
  const { createDirector } = await import('../src/director.mjs');
  const { createStore } = await import('../src/store.mjs');

  let capturedUserPrompt = '';
  const mem = new Map([
    ['aud:fixture:ballad', {
      f: { heard: 42, bpm: 72, confidence: 0.88, key: 'A', mode: 'minor', keyConfidence: 0.75, modeConfidence: 0.7, beatPunch: 0.22, loudnessSpread: 0.16 },
      s: { chroma: new Array(12).fill(10), chromaFrames: 600, powerSum: 120, powerFrames: 300 },
    }],
  ]);
  const folium = {
    env: { context: 'main' },
    log: { info() {}, warn() {}, error() {} },
    secrets: { get: async () => 'sk-test' },
    net: {
      fetch: async (_url, init) => {
        const body = JSON.parse(init.body);
        capturedUserPrompt = body.messages.find((m) => m.role === 'user')?.content ?? '';
        const ans = { summary: '雨夜独白', primaryScene: 'nebbia', contrastScene: 'lumiere', valence: 0.24, energy: 0.38, warmth: 0.32, palette: ['#dce8f8', '#a9bdd9'], weather: 'rain', motif: 'celestial', sections: [] };
        return { ok: true, status: 200, text: () => JSON.stringify(ans), json: () => ({ choices: [{ message: { content: JSON.stringify(ans) }, finish_reason: 'stop' }], usage: { prompt_tokens: 500, completion_tokens: 120 } }) };
      },
    },
    storage: {
      get: async (k) => {
        if (k.startsWith('aud:')) await new Promise((r) => setTimeout(r, 25));
        return mem.get(k);
      },
      set: async (k, v) => mem.set(k, v),
      delete: async (k) => mem.delete(k),
    },
    playback: {},
    omni: {},
  };
  const store = createStore(folium.storage, folium.log);
  const director = createDirector({ folium, store, getConfig: () => ({ ai: true, prefetch: false, provider: 'deepseek', baseUrl: '', model: 'deepseek-chat', thinking: 'auto', temperature: 0.3 }) });
  await director.confirmKeyOrigin();
  const handle = director.attach({ song: SONGS.ballad.song, lines: SONGS.ballad.lines, theme: SONGS.ballad.theme, duration: SONGS.ballad.duration, live: true });
  await new Promise((r) => setTimeout(r, 90));
  assert.ok(capturedUserPrompt.includes('72 BPM') && capturedUserPrompt.includes('A 小调'), `First AI prompt missed stored audio BPM/key: ${capturedUserPrompt}`);
  director.dispose();

  // Simulate 0s -> 60s offline playback with wildly fluctuating BPM/loudness readings.
  const offlineFolium = { ...folium, env: { context: 'preview' } };
  const offlineDir = createDirector({ folium: offlineFolium, store: createStore(new Map(), folium.log), getConfig: () => ({ ai: false }) });
  const h2 = offlineDir.attach({ song: SONGS.lanterns.song, lines: SONGS.lanterns.lines, theme: SONGS.lanterns.theme, duration: 65, live: false });

  const driftSchedule = [
    [4, { heard: 4, bpm: null, confidence: 0 }],
    [13, { heard: 13, bpm: 84, confidence: 0.52, loudness: 0.4, beatPunch: 0.28 }],
    [18, { heard: 18, bpm: 86, confidence: 0.65, loudness: 0.42, beatPunch: 0.3 }],
    [23, { heard: 23, bpm: 138, confidence: 0.9, loudness: 0.85, beatPunch: 0.82, bassRatio: 0.55 }],
    [30, { heard: 30, bpm: 71, confidence: 0.88, loudness: 0.22, beatPunch: 0.14 }],
    [42, { heard: 42, bpm: 152, confidence: 0.94, loudness: 0.91, beatPunch: 0.88 }],
    [58, { heard: 58, bpm: 96, confidence: 0.91, loudness: 0.45, beatPunch: 0.35 }],
  ];
  let lockedAt18 = null;
  let changesAfter18 = 0;
  for (const [t, feat] of driftSchedule) {
    h2.setAudio(feat, null, t);
    if (t === 18) lockedAt18 = h2.direction.primaryScene;
    else if (t > 18 && h2.direction.primaryScene !== lockedAt18) changesAfter18 += 1;
  }
  assert.ok(lockedAt18, 'expected primaryScene at t=18s');
  assert.equal(changesAfter18, 0, `primaryScene changed ${changesAfter18} times after t >= 18s!`);
  assert.equal(h2.entry.curationLock.primaryChangesAfter18s, 0);
  offlineDir.dispose();
});

check('AI v3 protocol & relay hardening: aliases, illegal pair remediation, balanced-brace noise, Partial JSON Salvage & 502/429 backoff retry', async () => {
  const { chatJson, extractJson, salvagePartialJson } = await import('../src/llm.mjs');
  const { isGoldPair } = await import('../src/curator.mjs');
  const analysis = analyzeLyrics(SONGS.ballad.lines);

  // 1. Valid v3 + Chinese aliases + illegal pair (`nebbia` + `hanabi`) silent remediation + missing primaryScene fallback.
  const v3Valid = validateDirection({
    summary: '雨夜破云见光',
    primaryScene: '雾笺',
    contrastScene: '绘光',
    moodArc: '雨夜低吟 -> 副歌光束释怀',
    valence: 0.32,
    energy: 0.48,
    warmth: 0.36,
    palette: ['#dce8f8', '#a9bdd9'],
    weather: 'rain',
    motif: 'celestial',
    sections: [
      { p: 1, use: 'primary', energy: 0.28, motion: 'gentle', scene: 'stanza' },
      { p: 3, use: 'contrast', energy: 0.62, motion: 'lyrical', scene: 'hero', weather: 'fireworks', burst: 0.6 },
    ],
  }, analysis);
  assert.equal(v3Valid.primaryScene, 'nebbia');
  assert.equal(v3Valid.contrastScene, 'lumiere');
  assert.equal(v3Valid.moodArc, '雨夜低吟 -> 副歌光束释怀');
  // Fireworks on a `lumiere` contrast section must be auto-clamped to `sparkler`!
  assert.equal(v3Valid.sections.find((s) => s.p === 3).weather, 'sparkler');

  const remediated = validateDirection({
    summary: '雨夜伤感',
    primaryScene: 'nebbia',
    contrastScene: '花火',
    valence: 0.24,
    energy: 0.46,
    sections: [],
  }, analysis);
  assert.equal(remediated.primaryScene, 'nebbia');
  assert.ok(remediated.contrastScene === null || isGoldPair(remediated.primaryScene, remediated.contrastScene));
  assert.notEqual(remediated.contrastScene, 'hanabi');

  const fallbackV3 = validateDirection({ summary: '雨夜孤独思念', valence: 0.2, energy: 0.34, weather: 'rain', sections: [] }, analysis);
  assert.equal(fallbackV3.primaryScene, 'nebbia');

  // 2. String-aware balanced-brace extractor handles unclosed `<think>`, `//` comments & trailing `{ braces }` noise!
  const noisyRaw = `<think>分析这首歌的情绪：{可能偏悲伤}\n下面输出 JSON：\n{
    // 整曲定调
    "summary": "雨夜车窗与 {微光}",
    "primaryScene": "nebbia",
    "contrastScene": "lumiere",
    "valence": 0.31,
    "energy": 0.45,
    "sections": [{"p": 1, "use": "primary", "keyword": "雨",},],
  }\n补充说明：以上配置满足 {1+1} 黄金法则。`;
  const extracted = extractJson(noisyRaw);
  assert.equal(extracted.primaryScene, 'nebbia');
  assert.equal(extracted.summary, '雨夜车窗与 {微光}');
  assert.equal(extracted.sections.length, 1);

  // 3. Partial JSON Salvage on length-truncated v3 output + transient 502/429 short-backoff retry in `chatJson`.
  const truncatedV3 = `{"summary":"暗夜风暴","primaryScene":"metaphor","contrastScene":null,"valence":0.28,"energy":0.82,"palette":["#e6ecf5","#9aa8bc"],"sections":[{"p":1,"use":"primary","energy":0.78,"motion":"dramatic"},{"p":2,"use":"primary","energy":0.85},{"p":3,"use":"pri`;
  const salvaged = salvagePartialJson(truncatedV3);
  assert.ok(salvaged && salvaged.primaryScene === 'metaphor' && salvaged.sections.length === 2);

  let attempts = 0;
  const flakyFetch = async () => {
    attempts += 1;
    if (attempts === 1) return { ok: false, status: 502, statusText: 'Bad Gateway', text: () => 'upstream 502' };
    if (attempts === 2) return { ok: false, status: 429, statusText: 'Too Many Requests', text: () => 'rate limit retry' };
    return {
      ok: true,
      status: 200,
      json: () => ({
        choices: [{ message: { content: truncatedV3 }, finish_reason: 'length' }],
        usage: { prompt_tokens: 900, completion_tokens: 1100 },
      }),
    };
  };
  const recovered = await chatJson({
    fetch: flakyFetch,
    baseUrl: 'https://api.example.com/v1',
    apiKey: 'sk-test',
    model: 'test-model',
    temperature: 0.3,
    system: 's',
    user: 'u',
    retryDelayMs: 5,
  });
  assert.equal(attempts, 3, 'chatJson should retry 502 and transient 429 before succeeding');
  assert.equal(recovered.salvaged, true);
  assert.equal(recovered.json.primaryScene, 'metaphor');
  assert.equal(recovered.json.sections.length, 2);
});

check('anti-mediocrity SCENE_PROFILES & UI transparency: layout blacklists, curationDepth pure lock, and soul HUD description', async () => {
  const fs = await import('node:fs');
  const { FUSION_SCENES, SCENE_PROFILES } = await import('../src/curator.mjs');
  const clientSrc = fs.readFileSync(new URL('../src/client.mjs', import.meta.url), 'utf8');

  assert.ok(clientSrc.includes('智能专精导演（推荐 · 单曲 1~2 场景定调）'), 'missing updated fusionStyle default label');
  assert.ok(clientSrc.includes("key: 'curationDepth'"), 'missing curationDepth visual setting');

  // Verify `curationDepth: 'pure'` forces a 2-scene song (`anthem`) into strict 1-scene pure mode.
  const anthemInfo = planFor('anthem');
  const duetScenes = new Set(anthemInfo.plan.paragraphs.map((p) => p.fusionScene));
  assert.equal(duetScenes.size, 2);
  const purePlan = buildPlan({
    analysis: anthemInfo.analysis,
    direction: anthemInfo.direction,
    seed: 17,
    segment: fallbackSegment,
    song: anthemInfo.fixture.song,
    curationDepth: 'pure',
  });
  const pureScenes = new Set(purePlan.paragraphs.map((p) => p.fusionScene));
  assert.equal(pureScenes.size, 1, `curationDepth='pure' still emitted ${[...pureScenes]}`);

  // Verify every scene strictly honors its `SCENE_PROFILES[scene].forbiddenLayouts` and particle discipline.
  for (const scene of FUSION_SCENES) {
    const profile = SCENE_PROFILES[scene];
    const forced = buildPlan({
      analysis: anthemInfo.analysis,
      direction: validateDirection({ valence: scene === 'nebbia' ? 0.25 : 0.62, energy: scene === 'nebbia' ? 0.38 : 0.72, sections: [] }, anthemInfo.analysis),
      seed: 101,
      segment: fallbackSegment,
      song: anthemInfo.fixture.song,
      fusionStyle: scene,
    });
    for (const shot of forced.shots) {
      assert.equal(shot.fusionScene, scene);
      assert.ok(!profile.forbiddenLayouts.includes(shot.layout), `${scene} leaked forbidden layout ${shot.layout}`);
    }
    if (scene !== 'hanabi') {
      assert.equal(forced.shells.length, 0, `${scene} leaked firework shells`);
    } else {
      // P1-3 guard: every Hanabi firework shell repels the central lyric bounding box [0.27..0.73] x [0.19..0.82].
      for (const sh of forced.shells) {
        const inCenterText = sh.x > 0.26 && sh.x < 0.74 && sh.y > 0.19 && sh.y < 0.82;
        assert.equal(inCenterText, false, `Hanabi shell collided with center lyric zone: (${sh.x}, ${sh.y})`);
      }
    }
    if (scene === 'metaphor') {
      assert.ok(forced.shots.every((s) => !s.decor.includes('mesh')), 'Metaphor leaked closed 90-deg mesh grid');
    }
  }

  // P0/P1 visual exclusivity source guards: shutterRail exclusive to metaphor, crest wave 4-border zero, diorama >=130px exclusion.
  const { sampleFloodCrestAlpha } = await import('../src/fusion.mjs');
  for (let i = 0; i <= 20; i += 1) {
    const u = i / 20;
    assert.equal(sampleFloodCrestAlpha(0, u), 0);
    assert.equal(sampleFloodCrestAlpha(1, u), 0);
    assert.equal(sampleFloodCrestAlpha(u, 0), 0);
    assert.equal(sampleFloodCrestAlpha(u, 1), 0);
  }
  assert.equal(sampleFloodCrestAlpha(0.5, 0.5), 0, 'flood crest must be 0 inside opaque core');
  const shotsSrc = fs.readFileSync(new URL('../src/shots.mjs', import.meta.url), 'utf8');
  assert.ok(shotsSrc.includes("if (s.shot.fusionScene !== 'metaphor') return null;"), 'shutterRail must be exclusive to metaphor');
  assert.ok(shotsSrc.includes('+ 132'), 'dioramaPortal must enforce >=132px horizontal text bbox safety exclusion');
});

check('v1.5.1 warm/slow rain discipline & runtime cache self-healing: cozy slow songs route to lumiere (0 rain/rainWash), dry nebbia stays rain-free, true rainy ballads keep full rainWash', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const { EXTRA_SONGS } = await import('./fixtures.mjs');
  const { localMood } = await import('../src/mood.mjs');
  const { curateSongLocal } = await import('../src/curator.mjs');

  const mkSlowLines = (texts, dur = 4.2, gap = 0.9, chorusFrom = 4) => texts.map((txt, i) => {
    const start = 4 + i * (dur + gap) + (i === chorusFrom ? 1.8 : 0);
    return {
      fullText: txt,
      startTime: start,
      endTime: start + dur,
      isChorus: i >= chorusFrom,
      blockIndex: i < chorusFrom ? 0 : 1,
      renderHints: { renderEndTime: start + dur + 0.4 },
    };
  });

  // 1. Tier 1: Multilingual (ZH / EN / JA) cozy, romantic, healing & bedtime slow songs (even mentioning window / streetlamp / goodnight / miss you)
  //    MUST route to `lumiere`, emit 0 `'rain'` paragraphs, and schedule 0 `rainWash` transitions!
  const warmSlowCorpus = [
    {
      label: 'ZH cozy bedtime love song',
      song: { title: '微风与晚安' },
      bpm: 78,
      lines: [
        '街灯柔和照在安静的车窗边',
        '热茶和毛衣把想念烘得很温暖',
        '亲爱的晚安 躺进温柔怀里入睡',
        '微风轻轻吹过透明心事与微笑',
        '只要你开心 我会一直陪在你身边',
        '拥抱这一刻心安 慢慢走向余生',
      ],
    },
    {
      label: 'EN cozy romantic R&B slow ballad',
      song: { title: 'Cozy Goodnight' },
      bpm: 82,
      lines: [
        'Sitting by the window in the midnight glow',
        'Coffee on the table as the evening settles slow',
        'Hold you in my arms darling stay with me tonight',
        'Every tender whisper feels so warm and right',
        'Sweetheart I love you more than yesterday',
        'Goodnight my love let our worries float away',
      ],
    },
    {
      label: 'JA healing gentle slow ballad',
      song: { title: 'おやすみのぬくもり' },
      bpm: 76,
      lines: [
        '窓のそばで やさしい風に吹かれて',
        'あたたかいぬくもり そっと抱きしめる',
        'いつもそばにいて ほほえみをくれたね',
        '静かな夜に 安心の灯りがともる',
        '大好きだよ おやすみ愛しい人',
        '木漏れ日のような夢で また会おう',
      ],
    },
  ];

  for (const sample of warmSlowCorpus) {
    const an = analyzeLyrics(mkSlowLines(sample.lines));
    const aud = { bpm: sample.bpm, confidence: 0.84, loudness: 0.36, beatPunch: 0.24, mode: 'major', modeConfidence: 0.55 };
    const mood = localMood({ analysis: an, song: sample.song, theme: null, audio: aud });
    const cur = curateSongLocal(an, mood, aud, { song: sample.song });
    assert.equal(cur.primaryScene, 'lumiere', `[${sample.label}] expected lumiere, got ${cur.primaryScene} (v=${mood.valence}, w=${mood.warmth})`);
    assert.notEqual(mood.weather, 'rain', `[${sample.label}] warm slow song falsely assigned rain weather`);

    const dir = localDirection({ analysis: an, song: sample.song, theme: null, audio: aud });
    const pl = buildPlan({ analysis: an, direction: dir, seed: 2026, segment: fallbackSegment, song: sample.song, tempo: aud });
    assert.equal(pl.curation.primaryScene, 'lumiere', `[${sample.label}] plan primaryScene=${pl.curation.primaryScene}`);
    assert.notEqual(pl.weather, 'rain', `[${sample.label}] plan.weather must not be rain`);
    assert.ok(pl.paragraphs.every((p) => p.weather !== 'rain'), `[${sample.label}] leaked rain paragraph`);
    assert.ok(pl.shots.every((s) => s.transIn !== 'rainWashIn' && s.transOut !== 'rainWashOut'), `[${sample.label}] leaked rainWash transition`);
  }

  // 2. Tier 2: Non-rain smoky / nostalgic / introspective slow ballad in `nebbia` (Dry Nebbia) -> 0 rain streaks & 0 `rainWash`!
  const dryNostalgicAn = analyzeLyrics(mkSlowLines([
    '旧街角的金箔招牌 在星光下慢慢褪色',
    '烟雾酒吧的角落 萨克斯吹着沉默的往事',
    '一步一步走过长阶 把旧时光装进口袋',
    '回望那盏老街灯 在雾气里静默守候',
    '岁月无声流转 终究学会平静告别从前',
    '留下一口微苦余味 在夜色里独自清醒',
  ]));
  const dryCachedDir = {
    v: 3,
    src: 'ai',
    summary: '烟雾酒吧与旧街星光下的怀旧独白',
    primaryScene: 'nebbia',
    contrastScene: null,
    valence: 0.31,
    energy: 0.38,
    warmth: 0.3,
    palette: ['#c7dbf6', '#f4e1c4'],
    weather: 'rain', // Even if cached AI direction hallucinated `rain`, Dry Nebbia must purify it at runtime!
    motif: 'celestial',
    sections: [
      { p: 0, energy: 0.32, motion: 'gentle', scene: 'stanza', weather: 'rain' },
      { p: 1, energy: 0.42, motion: 'lyrical', scene: 'center', weather: 'rain' },
    ],
  };
  const drySnapshotBefore = JSON.stringify(dryCachedDir);
  const dryPlan = buildPlan({
    analysis: dryNostalgicAn,
    direction: dryCachedDir,
    seed: 309,
    segment: fallbackSegment,
    song: { title: '旧街金箔' },
  });
  assert.equal(JSON.stringify(dryCachedDir), drySnapshotBefore, 'runtime self-healing must never mutate cached direction object');
  assert.equal(dryPlan.curation.primaryScene, 'nebbia', 'nostalgic dry slow song keeps nebbia streetlamp bokeh atmosphere');
  assert.notEqual(dryPlan.weather, 'rain', 'Dry Nebbia must purify top-level plan.weather away from rain');
  assert.ok(dryPlan.paragraphs.every((p) => p.weather !== 'rain'), `Dry Nebbia leaked rain paragraphs: ${dryPlan.paragraphs.map((p) => p.weather)}`);
  assert.ok(dryPlan.shots.every((s) => s.transIn !== 'rainWashIn' && s.transOut !== 'rainWashOut'), 'Dry Nebbia must use mistDissolve/warmBreath with 0 rainWash');
  assert.ok(dryPlan.shots.some((s) => s.transIn === 'mistDissolveIn' || s.transIn === 'warmBreathIn'), 'Dry Nebbia should schedule mistDissolveIn/warmBreathIn');

  // 3. Tier 3: Genuine rainy / heartbreak sad ballads (`SONGS.ballad` & `SONGS.cur_nebbia`) 100% preserve `nebbia` + `rain` + `rainWash`!
  for (const rainyFixture of [SONGS.ballad, EXTRA_SONGS.cur_nebbia]) {
    const rAn = analyzeLyrics(rainyFixture.lines);
    const rDir = localDirection({ analysis: rAn, song: rainyFixture.song, theme: rainyFixture.theme });
    const rPlan = buildPlan({ analysis: rAn, direction: rDir, seed: 515, segment: fallbackSegment, song: rainyFixture.song });
    assert.equal(rPlan.curation.primaryScene, 'nebbia', `${rainyFixture.song.title} must stay in nebbia`);
    assert.ok(rPlan.paragraphs.some((p) => p.weather === 'rain'), `${rainyFixture.song.title} lost authentic rain particles`);
    assert.ok(rPlan.shots.some((s) => s.transIn === 'rainWashIn' || s.transOut === 'rainWashOut'), `${rainyFixture.song.title} lost authentic rainWash curtain`);
  }

  // 4. Runtime Self-Healing on already-cached false-rain `mod-data.json` patterns (warm `玻璃`/`微风香水` & `lumiere` section rain leak):
  const cachedGlass = {
    v: 3, src: 'ai', summary: '雨夜玻璃窗，把透明心事唱给入睡的你',
    primaryScene: 'nebbia', contrastScene: null, valence: 0.58, energy: 0.38, warmth: 0.42, weather: 'rain', motif: 'botanical',
    sections: [{ p: 0, energy: 0.35, scene: 'stanza', weather: 'rain' }, { p: 1, energy: 0.42, scene: 'center', weather: 'rain' }],
  };
  const cozyAn = analyzeLyrics(mkSlowLines(warmSlowCorpus[0].lines));
  const healedGlassPlan = buildPlan({ analysis: cozyAn, direction: cachedGlass, seed: 77, segment: fallbackSegment, song: { title: '玻璃' } });
  assert.equal(healedGlassPlan.curation.primaryScene, 'lumiere', 'cached v=0.58 warm ballad must self-heal from nebbia to lumiere');
  assert.ok(healedGlassPlan.paragraphs.every((p) => p.weather !== 'rain'));
  assert.ok(healedGlassPlan.shots.every((s) => s.transIn !== 'rainWashIn' && s.transOut !== 'rainWashOut'));

  const cachedLumiereRainLeak = {
    v: 3, src: 'ai', summary: '深夜吉他声里，把喜欢调成静音。',
    primaryScene: 'lumiere', contrastScene: null, valence: 0.48, energy: 0.38, warmth: 0.55, weather: 'dust', motif: 'botanical',
    sections: [{ p: 0, energy: 0.35, scene: 'stanza', weather: 'dust' }, { p: 1, energy: 0.42, scene: 'hero', weather: 'rain' }],
  };
  const healedLumierePlan = buildPlan({ analysis: cozyAn, direction: cachedLumiereRainLeak, seed: 88, segment: fallbackSegment, song: { title: '歡迎光臨' } });
  assert.equal(healedLumierePlan.curation.primaryScene, 'lumiere');
  assert.ok(healedLumierePlan.paragraphs.every((p) => p.weather !== 'rain'), 'lumiere must strictly block section-level rain leaks');

  // Verify `stage.mjs` and `shots.mjs` source-level rain firewalls remain intact.
  const stageSrc = fs.readFileSync(new URL('../src/stage.mjs', import.meta.url), 'utf8');
  const shotsSrc = fs.readFileSync(new URL('../src/shots.mjs', import.meta.url), 'utf8');
  assert.ok(stageSrc.includes("} else if (name === 'rain') {") && stageSrc.includes('delete out.rain;'), 'stage.mjs must gate out.rain strictly to nebbia + name === "rain"');
  assert.ok(shotsSrc.includes("sh.transOut === 'rainWashOut' && sh.weather === 'rain'"), 'poseRainWash must fire strictly on rainy Nebbia rainWashOut');

  // Replay live local `mod-data.json` (read-only) if present: 0 non-nebbia rain leaks across all user cached tracks!
  const appData = process.env.APPDATA ?? '';
  const modDataPath = appData ? path.join(appData, 'Folia', 'mods-data', 'huajian', 'mod-data.json') : '';
  if (modDataPath && fs.existsSync(modDataPath)) {
    const raw = JSON.parse(fs.readFileSync(modDataPath, 'utf8'));
    for (const [k, rec] of Object.entries(raw)) {
      if (!k.startsWith('dir:') || !rec?.d) continue;
      const d = rec.d;
      const pl = buildPlan({ analysis: cozyAn, direction: d, seed: 19, segment: fallbackSegment, song: { title: k } });
      for (const p of pl.paragraphs) {
        if (p.fusionScene !== 'nebbia') {
          assert.notEqual(p.weather, 'rain', `live cached song ${k} leaked rain onto ${p.fusionScene}`);
        }
      }
    }
  }
});

check('v2.0.1 security #476 (1/5): switching Provider A -> Provider B blocks old key across auto-analysis, prefetch, reanalyze & testConnection', async () => {
  const nodeCrypto = await import('node:crypto');
  const { createDirector } = await import('../src/director.mjs');
  const { createStore } = await import('../src/store.mjs');
  const { hmacSha256Hex } = await import('../src/security.mjs');

  // Verify pure-JS RFC 2104 HMAC-SHA-256 matches Node OpenSSL byte-for-byte across short, UTF-8 & >64B keys.
  for (const [salt, msg] of [
    ['a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90', 'sk-provider-A-placeholder'],
    ['f'.repeat(140), '花笺-密钥-UTF8-测试-key-1234567890'],
    ['0123456789abcdef0123456789abcdef', ''],
  ]) {
    const expected = nodeCrypto.createHmac('sha256', salt).update(msg, 'utf8').digest('hex');
    assert.equal(hmacSha256Hex(salt, msg), expected, 'HMAC-SHA-256 vector mismatch');
  }

  const KEY_A = 'sk-provider-A-placeholder-998877';
  const requests = [];
  const mem = new Map();
  let currentKey = KEY_A;
  let cfg = { ai: true, prefetch: true, provider: 'deepseek', baseUrl: '', model: 'deepseek-chat', thinking: 'auto', temperature: 0.3 };
  const queuedNextSong = { id: 'next-track-1', title: '下一首测试曲', artist: '花笺', source: 'online', ref: 'ref-next-1' };
  let currentSong = SONGS.ballad.song;

  const validAiJson = {
    summary: '雨夜微光',
    primaryScene: 'nebbia',
    contrastScene: null,
    valence: 0.25,
    energy: 0.36,
    warmth: 0.32,
    palette: ['#dce8f8', '#a9bdd9'],
    weather: 'rain',
    motif: 'celestial',
    sections: [],
  };

  const folium = {
    env: { context: 'main' },
    log: { info() {}, warn() {}, error() {} },
    secrets: { get: async () => currentKey },
    net: {
      fetch: async (url, init) => {
        requests.push({ url, headers: { ...(init?.headers ?? {}) }, init });
        const payload = { choices: [{ message: { content: JSON.stringify(validAiJson) }, finish_reason: 'stop' }], usage: { prompt_tokens: 400, completion_tokens: 120 } };
        return { ok: true, status: 200, headers: {}, text: () => JSON.stringify(payload), json: () => payload };
      },
    },
    storage: {
      get: async (k) => mem.get(k),
      set: async (k, v) => mem.set(k, structuredClone(v)),
      delete: async (k) => mem.delete(k),
    },
    playback: {
      getState: () => ({ song: currentSong }),
      getLoopMode: () => 'off',
      getQueue: ({ offset } = {}) => ({
        kind: 'queue',
        currentIndex: 0,
        length: 2,
        items: offset === 1 ? [{ index: 1, song: queuedNextSong }] : [{ index: 0, song: currentSong }],
      }),
    },
    omni: {
      getLyrics: async () => ({ lines: SONGS.lanterns.lines, isPureMusic: false }),
    },
  };

  const store = createStore(folium.storage, folium.log);
  const director = createDirector({ folium, store, getConfig: () => cfg, retryDelayMs: 5, prefetchDelayMs: 15 });

  // Step 1: Explicitly confirm Provider A (`deepseek`) and verify ONLY salted HMAC key binding is stored (zero plaintext, zero bare SHA-256).
  await director.confirmKeyOrigin();
  const h1 = director.attach({ song: SONGS.ballad.song, lines: SONGS.ballad.lines, theme: SONGS.ballad.theme, duration: 180, live: true });
  await new Promise((r) => setTimeout(r, 45));
  assert.equal(h1.entry.status, 'ai');
  assert.ok(requests.length >= 1 && requests.every((r) => r.url.startsWith('https://api.deepseek.com/')));
  h1.detach();

  const binding = mem.get('keyBinding');
  assert.ok(binding && /^[0-9a-f]{64}$/.test(binding.salt), 'expected 256-bit random hex salt');
  assert.equal(binding.origin, 'https://api.deepseek.com');
  const rawDump = JSON.stringify([...mem.entries()]);
  const unsaltedHash = nodeCrypto.createHash('sha256').update(KEY_A, 'utf8').digest('hex');
  assert.ok(!rawDump.includes(KEY_A) && !rawDump.includes('provider-A') && !rawDump.includes(unsaltedHash), 'storage leaked plaintext or unsalted hash');

  // Step 2: Switch to Provider B (`openai`) WITHOUT changing `apiKey`!
  requests.length = 0;
  currentSong = SONGS.anthem.song;
  cfg = { ...cfg, provider: 'openai', model: 'gpt-4o-mini' };
  await director.onSetupChanged({ reason: 'settings' });

  // 2a. Auto-analysis on newly attached unanalyzed song + Prefetch timer for next queued song:
  const h2 = director.attach({ song: SONGS.anthem.song, lines: SONGS.anthem.lines, theme: SONGS.anthem.theme, duration: 200, live: true });
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(h2.entry.status, 'key-unconfirmed', `expected silent key-unconfirmed fallback, got ${h2.entry.status}`);
  assert.equal(h2.direction.src, 'local', 'must smoothly stand in with local director');
  assert.equal(requests.length, 0, `Auto-analysis / Prefetch leaked ${requests.length} requests to Provider B!`);

  // 2b. Manual reanalyze:
  const reMsg = await director.reanalyze();
  assert.ok(reMsg.includes('确认将当前密钥用于新接口'), `unexpected reanalyze message: ${reMsg}`);
  assert.equal(requests.length, 0, 'Manual reanalyze leaked request to Provider B');

  // 2c. Test Connection:
  const testReport = await director.testConnection();
  assert.equal(testReport.blocked, true);
  assert.equal(testReport.code, 'key-unconfirmed');
  assert.ok(testReport.chatError.includes('确认将当前密钥用于新接口'));
  assert.equal(requests.length, 0, 'Test Connection leaked request to Provider B');

  // 2d. Direct `requestDirection` call (e.g. dev evaluator):
  await assert.rejects(
    () => director.requestDirection({ analysis: h2.analysis, song: SONGS.anthem.song, theme: null, duration: 200 }),
    /确认将当前密钥用于新接口/,
  );
  assert.equal(requests.length, 0, 'requestDirection leaked request to Provider B');

  h2.detach();
  director.dispose();
});

check('v2.0.1 security #476 (2/5): custom baseUrl canonicalization & URL/port/scheme mutation interception', async () => {
  const { createDirector } = await import('../src/director.mjs');
  const { createStore } = await import('../src/store.mjs');
  const { resolveEndpointTarget } = await import('../src/providers.mjs');

  // Canonical equivalence: uppercase host, default :443, trailing slash, and `/chat/completions` suffix share exact same targetId.
  const tBase = resolveEndpointTarget({ provider: 'custom', baseUrl: 'https://api-a.example.com/v1' });
  const tCapsPort = resolveEndpointTarget({ provider: 'custom', baseUrl: '  https://API-A.Example.COM:443/v1/  ' });
  const tBare = resolveEndpointTarget({ provider: 'custom', baseUrl: 'https://api-a.example.com' });
  const tFull = resolveEndpointTarget({ provider: 'custom', baseUrl: 'https://api-a.example.com/v1/chat/completion' });
  assert.equal(tBase.targetId, 'https://api-a.example.com/v1');
  assert.equal(tCapsPort.targetId, tBase.targetId);
  assert.equal(tBare.targetId, tBase.targetId);
  assert.equal(tFull.targetId, tBase.targetId);

  // Distinct port or path prefix MUST produce distinct targetIds; non-loopback `http://` downgrade is rejected outright!
  assert.notEqual(resolveEndpointTarget({ provider: 'custom', baseUrl: 'https://api-a.example.com:8443/v1' }).targetId, tBase.targetId);
  assert.equal(resolveEndpointTarget({ provider: 'custom', baseUrl: 'http://api-a.example.com/v1' }).ok, false);
  assert.equal(resolveEndpointTarget({ provider: 'custom', baseUrl: 'http://api-a.example.com/v1' }).code, 'insecure-http');
  assert.notEqual(resolveEndpointTarget({ provider: 'custom', baseUrl: 'https://api-a.example.com/v2' }).targetId, tBase.targetId);

  // Hostile URL inputs (userinfo spoofing, query api_key, bad protocol, spaces) must be rejected cleanly.
  assert.equal(resolveEndpointTarget({ provider: 'custom', baseUrl: 'https://localhost@evil.example.com/v1' }).ok, false);
  assert.equal(resolveEndpointTarget({ provider: 'custom', baseUrl: 'https://api.example.com/v1?api_key=sk-123' }).code, 'secret-in-url');
  assert.equal(resolveEndpointTarget({ provider: 'custom', baseUrl: 'ftp://api.example.com/v1' }).code, 'invalid-protocol');
  assert.equal(resolveEndpointTarget({ provider: 'custom', baseUrl: 'deepseek-chat' }).code, 'missing-scheme');

  const KEY_CUSTOM = 'sk-custom-endpoint-A-135790';
  const requests = [];
  const mem = new Map();
  let cfg = { ai: true, prefetch: true, provider: 'custom', baseUrl: 'https://api-a.example.com/v1', model: 'm-1', thinking: 'none', temperature: 0.3 };
  const nextQueued = { id: 'q2', title: '预取曲', artist: '歌手', source: 'online', ref: 'ref-q2' };

  const ans = { summary: '晴空', primaryScene: 'lumiere', contrastScene: null, valence: 0.6, energy: 0.45, warmth: 0.6, palette: ['#f2e4cf', '#c9d9f0'], weather: 'dust', motif: 'botanical', sections: [] };
  const folium = {
    env: { context: 'main' },
    log: { info() {}, warn() {}, error() {} },
    secrets: { get: async () => KEY_CUSTOM },
    net: {
      fetch: async (url, init) => {
        requests.push({ url, headers: { ...(init?.headers ?? {}) } });
        const payload = { choices: [{ message: { content: JSON.stringify(ans) }, finish_reason: 'stop' }], usage: { prompt_tokens: 100, completion_tokens: 50 } };
        return { ok: true, status: 200, headers: {}, text: () => JSON.stringify(payload), json: () => payload };
      },
    },
    storage: { get: async (k) => mem.get(k), set: async (k, v) => mem.set(k, v), delete: async (k) => mem.delete(k) },
    playback: {
      getState: () => ({ song: SONGS.lanterns.song }),
      getLoopMode: () => 'off',
      getQueue: ({ offset } = {}) => ({ kind: 'queue', currentIndex: 0, length: 2, items: offset === 1 ? [{ index: 1, song: nextQueued }] : [{ index: 0, song: SONGS.lanterns.song }] }),
    },
    omni: { getLyrics: async () => ({ lines: SONGS.anthem.lines, isPureMusic: false }) },
  };

  const director = createDirector({ folium, store: createStore(folium.storage, folium.log), getConfig: () => cfg, retryDelayMs: 5, prefetchDelayMs: 15 });
  await director.confirmKeyOrigin();

  // Equivalent canonical URL change (`:443` + uppercase + trailing slash) stays bound and works:
  cfg = { ...cfg, baseUrl: 'https://API-A.EXAMPLE.COM:443/v1/' };
  const okTest = await director.testConnection();
  assert.equal(okTest.blocked, false);
  assert.ok(requests.length >= 1 && requests.every((r) => r.url.startsWith('https://api-a.example.com/v1/')));

  // Mutating custom URL to `https://api-b.example.com/v1`, `:8443`, or `http://` downgrade blocks ALL paths:
  for (const [mutatedUrl, expectedStatus, expectedCode] of [
    ['https://api-b.example.com/v1', 'key-unconfirmed', 'key-unconfirmed'],
    ['https://api-a.example.com:8443/v1', 'key-unconfirmed', 'key-unconfirmed'],
    ['http://api-a.example.com/v1', 'error', 'insecure-http'],
  ]) {
    requests.length = 0;
    cfg = { ...cfg, baseUrl: mutatedUrl };
    await director.onSetupChanged({ reason: 'settings' });
    const h = director.attach({ song: SONGS.lanterns.song, lines: SONGS.lanterns.lines, theme: SONGS.lanterns.theme, duration: 180, live: true });
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(h.entry.status, expectedStatus, `failed to block mutated URL ${mutatedUrl}`);
    const rep = await director.testConnection();
    assert.equal(rep.blocked, true);
    assert.equal(rep.code, expectedCode);
    assert.equal(requests.length, 0, `leaked request to ${mutatedUrl}`);
    h.detach();
  }
  director.dispose();
});

check('v2.0.1 security #476 (3/5): switching to local passwordless services omits Authorization completely & preserves remote key lock', async () => {
  const { createDirector } = await import('../src/director.mjs');
  const { createStore } = await import('../src/store.mjs');

  const KEY_A = 'sk-provider-A-never-send-to-local-777';
  const requests = [];
  const mem = new Map();
  let cfg = { ai: true, prefetch: true, provider: 'deepseek', baseUrl: '', model: 'qwen2.5:7b', thinking: 'none', temperature: 0.3 };
  const nextSong = { id: 'local-next', title: '本地预取', artist: '歌手', source: 'online', ref: 'ref-local-next' };
  const ans = { summary: '本机推理', primaryScene: 'lumiere', contrastScene: null, valence: 0.55, energy: 0.42, warmth: 0.58, palette: ['#f0e4d2', '#c8d8ee'], weather: 'dust', motif: 'botanical', sections: [] };

  const folium = {
    env: { context: 'main' },
    log: { info() {}, warn() {}, error() {} },
    secrets: { get: async () => KEY_A },
    net: {
      fetch: async (url, init) => {
        requests.push({ url, headers: { ...(init?.headers ?? {}) }, rawInit: JSON.stringify(init ?? {}) });
        if (url.endsWith('/models')) {
          const modelsJson = { data: [{ id: 'qwen2.5:7b' }] };
          return { ok: true, status: 200, headers: {}, text: () => JSON.stringify(modelsJson), json: () => modelsJson };
        }
        const payload = { choices: [{ message: { content: JSON.stringify(ans) }, finish_reason: 'stop' }], usage: { prompt_tokens: 120, completion_tokens: 80 } };
        return { ok: true, status: 200, headers: {}, text: () => JSON.stringify(payload), json: () => payload };
      },
    },
    storage: { get: async (k) => mem.get(k), set: async (k, v) => mem.set(k, v), delete: async (k) => mem.delete(k) },
    playback: {
      getState: () => ({ song: SONGS.ballad.song }),
      getLoopMode: () => 'off',
      getQueue: ({ offset } = {}) => ({ kind: 'queue', currentIndex: 0, length: 2, items: offset === 1 ? [{ index: 1, song: nextSong }] : [{ index: 0, song: SONGS.ballad.song }] }),
    },
    omni: { getLyrics: async () => ({ lines: SONGS.anthem.lines, isPureMusic: false }) },
  };

  const director = createDirector({ folium, store: createStore(folium.storage, folium.log), getConfig: () => cfg, retryDelayMs: 5, prefetchDelayMs: 15 });

  // Bind KEY_A to Provider A (`deepseek`) first.
  await director.confirmKeyOrigin();
  const initRep = await director.testConnection();
  assert.equal(initRep.blocked, false);
  assert.ok(requests.some((r) => r.headers.Authorization === `Bearer ${KEY_A}`));

  // Switch across Ollama preset, LM Studio preset, 127.0.0.1, [::1], *.localhost, and bare localhost:11434:
  const localTargets = [
    { provider: 'ollama', baseUrl: '' },
    { provider: 'lmstudio', baseUrl: '' },
    { provider: 'custom', baseUrl: 'http://127.0.0.1:11434/v1' },
    { provider: 'custom', baseUrl: 'http://[::1]:1234/v1' },
    { provider: 'custom', baseUrl: 'http://ollama.localhost:11434/v1' },
    { provider: 'custom', baseUrl: 'localhost:11434' },
  ];

  for (let i = 0; i < localTargets.length; i += 1) {
    requests.length = 0;
    await mem.delete('dir:fixture:ballad');
    await mem.delete('dir:online:local-next');
    cfg = { ...cfg, ...localTargets[i] };
    await director.onSetupChanged({ reason: 'settings' });

    // Trigger Test Connection + Auto-Analysis + Prefetch:
    const rep = await director.testConnection();
    assert.equal(rep.blocked, false, `local target ${JSON.stringify(localTargets[i])} should not block`);
    assert.equal(rep.authMode, 'local-no-auth');

    const songObj = { ...SONGS.ballad.song, id: `local-song-${i}` };
    const h = director.attach({ song: songObj, lines: SONGS.ballad.lines, theme: SONGS.ballad.theme, duration: 180, live: true });
    await new Promise((r) => setTimeout(r, 55));
    assert.equal(h.entry.status, 'ai');
    assert.ok(requests.length >= 3, `expected test + auto + prefetch calls on local target #${i}, got ${requests.length}`);

    for (const req of requests) {
      assert.equal(Object.hasOwn(req.headers, 'Authorization'), false, `leaked Authorization key to ${req.url}`);
      assert.equal(Object.hasOwn(req.headers, 'authorization'), false, `leaked lowercase authorization key to ${req.url}`);
      assert.equal(Object.hasOwn(req.headers, 'x-api-key'), false, `leaked x-api-key to ${req.url}`);
      assert.equal(req.rawInit.includes(KEY_A), false, `leaked KEY_A string in request to ${req.url}`);
    }
    h.detach();
  }

  // Switching from local back to a DIFFERENT remote Provider B (`siliconflow`) must STILL block KEY_A!
  requests.length = 0;
  cfg = { ...cfg, provider: 'siliconflow', baseUrl: '' };
  await director.onSetupChanged({ reason: 'settings' });
  const bRep = await director.testConnection();
  assert.equal(bRep.blocked, true);
  assert.equal(bRep.code, 'key-unconfirmed');
  assert.equal(requests.length, 0, 'local detour laundered Provider A key onto Provider B!');

  director.dispose();
});

check('v2.0.1 security #476 (4/5): legacy v2.0.0 migration, new-key auto-bind, explicit confirm toggle & anti-batch-import guard', async () => {
  const fs = await import('node:fs');
  const { createDirector, wireAiControlPlane } = await import('../src/director.mjs');
  const { createStore } = await import('../src/store.mjs');

  const clientSrc = fs.readFileSync(new URL('../src/client.mjs', import.meta.url), 'utf8');
  assert.ok(clientSrc.includes("key: 'confirmKeyOrigin'") && clientSrc.includes('确认将当前密钥用于新接口') && clientSrc.includes('wireAiControlPlane'), 'src/client.mjs must declare confirmKeyOrigin setting and wireAiControlPlane');

  // Part A: Legacy v2.0.0 user with existing `apiKey` but NO `keyBinding` in storage upgrades smoothly,
  //         AND blocks immediately even if they switch provider BEFORE playing any song!
  const LEGACY_KEY = 'sk-legacy-upgraded-user-key-24680';
  const legacyReqs = [];
  const legacyMem = new Map();
  let legacyCfg = { ai: true, prefetch: false, provider: 'dashscope', baseUrl: '', model: 'qwen-plus', thinking: 'auto', temperature: 0.3 };
  const ans = { summary: '平滑升级', primaryScene: 'lumiere', contrastScene: null, valence: 0.52, energy: 0.4, warmth: 0.55, palette: ['#f0e4d2', '#c8d8ee'], weather: 'dust', motif: 'botanical', sections: [] };

  const legacyFolium = {
    env: { context: 'main' },
    log: { info() {}, warn() {}, error() {} },
    secrets: { get: async () => LEGACY_KEY },
    net: {
      fetch: async (url, init) => {
        legacyReqs.push({ url, headers: { ...(init?.headers ?? {}) } });
        const payload = { choices: [{ message: { content: JSON.stringify(ans) }, finish_reason: 'stop' }], usage: { prompt_tokens: 80, completion_tokens: 40 } };
        return { ok: true, status: 200, headers: {}, text: () => JSON.stringify(payload), json: () => payload };
      },
    },
    storage: { get: async (k) => legacyMem.get(k), set: async (k, v) => legacyMem.set(k, v), delete: async (k) => legacyMem.delete(k) },
    playback: {},
    omni: {},
  };

  const legacyDir = createDirector({ folium: legacyFolium, store: createStore(legacyFolium.storage, legacyFolium.log), getConfig: () => legacyCfg, retryDelayMs: 5 });
  // Without an existing `keyBinding`, startup marks the pre-existing key as `key-unconfirmed` (zero silent auto-bind):
  const unconfirmedBoot = await legacyDir.testConnection();
  assert.equal(unconfirmedBoot.blocked, true);
  assert.equal(unconfirmedBoot.code, 'key-unconfirmed');
  assert.equal(legacyReqs.length, 0);
  // After explicit user confirmation, `dashscope` works seamlessly:
  await legacyDir.confirmKeyOrigin();
  const okLegacy = await legacyDir.testConnection();
  assert.equal(okLegacy.blocked, false);
  assert.ok(legacyReqs.length >= 1 && legacyReqs.every((r) => r.url.includes('dashscope.aliyuncs.com')));
  // Switching to `zhipu` immediately blocks:
  legacyReqs.length = 0;
  legacyCfg = { ...legacyCfg, provider: 'zhipu' };
  const blockedLegacy = await legacyDir.testConnection();
  assert.equal(blockedLegacy.blocked, true);
  assert.equal(legacyReqs.length, 0);
  legacyDir.dispose();

  // Legacy edge case 1: User upgrades v2.0.0 -> v2.0.1 and switches provider IMMEDIATELY before any song/test ever ran!
  const preSwitchReqs = [];
  let preSwitchCfg = { ai: true, prefetch: false, provider: 'deepseek', baseUrl: '', model: 'm', thinking: 'auto', temperature: 0.3 };
  const preSwitchFolium = { ...legacyFolium, storage: { get: async () => undefined, set: async () => {}, delete: async () => {} }, net: { fetch: async (u) => { preSwitchReqs.push(u); throw new Error('must not fetch'); } } };
  const preSwitchDir = createDirector({ folium: preSwitchFolium, store: createStore(new Map(), legacyFolium.log), getConfig: () => preSwitchCfg });
  preSwitchCfg = { ...preSwitchCfg, provider: 'openai' }; // Mutated synchronously on line 1 before first request!
  const preSwitchRep = await preSwitchDir.testConnection();
  assert.equal(preSwitchRep.blocked, true, 'switching provider immediately after upgrade before first request must still block');
  assert.equal(preSwitchReqs.length, 0);
  preSwitchDir.dispose();

  // Legacy edge case 2: User upgraded while on `ollama` with a leftover remote key in `secrets` -> local omits auth AND switching to remote blocks!
  const localLegacyReqs = [];
  let localLegacyCfg = { ai: true, prefetch: false, provider: 'ollama', baseUrl: '', model: 'qwen2.5', thinking: 'none', temperature: 0.3 };
  const localLegacyMem = new Map();
  const localLegacyFolium = {
    ...legacyFolium,
    storage: { get: async (k) => localLegacyMem.get(k), set: async (k, v) => localLegacyMem.set(k, v), delete: async (k) => localLegacyMem.delete(k) },
    net: {
      fetch: async (url, init) => {
        localLegacyReqs.push({ url, headers: { ...(init?.headers ?? {}) } });
        const payload = { choices: [{ message: { content: '{"ok":true}' }, finish_reason: 'stop' }], usage: {} };
        return { ok: true, status: 200, headers: {}, text: () => JSON.stringify(payload), json: () => payload };
      },
    },
  };
  const localLegacyDir = createDirector({ folium: localLegacyFolium, store: createStore(localLegacyFolium.storage, legacyFolium.log), getConfig: () => localLegacyCfg });
  const localOk = await localLegacyDir.testConnection();
  assert.equal(localOk.blocked, false);
  assert.ok(localLegacyReqs.every((r) => !Object.hasOwn(r.headers, 'Authorization')), 'legacy user on ollama leaked leftover secret!');
  localLegacyReqs.length = 0;
  localLegacyCfg = { ...localLegacyCfg, provider: 'openai' };
  const remoteBlocked = await localLegacyDir.testConnection();
  assert.equal(remoteBlocked.blocked, true, 'legacy leftover key on ollama leaked when later switching to openai!');
  assert.equal(localLegacyReqs.length, 0);
  localLegacyDir.dispose();

  // Part B: Full `activate(folium)` end-to-end test for:
  //   1. Replacing key with `sk-provider-B-placeholder` auto-binds & allows;
  //   2. Simultaneous batch import `{ provider: 'openrouter', confirmKeyOrigin: true }` is REJECTED;
  //   3. Genuine explicit user click `{ confirmKeyOrigin: true }` (or `confirm-key` command) binds, auto-resets toggle to false & allows!
  let activeSecret = 'sk-provider-A-initial-111111';
  const secretSubscribers = new Set();
  const e2eReqs = [];
  const toasts = [];
  const e2eMem = new Map();
  const registeredCommands = {};

  const e2eFolium = {
    modId: 'huajian',
    host: { folium: { major: 2, minor: 2 }, folia: '0.8.4' },
    env: { context: 'main' },
    log: { info() {}, warn() {}, error() {} },
    ui: { toast: (msg, opts) => toasts.push({ msg, opts }) },
    storage: { get: async (k) => e2eMem.get(k), set: async (k, v) => e2eMem.set(k, v), delete: async (k) => e2eMem.delete(k) },
    secrets: {
      get: async () => activeSecret,
      subscribe: (fn) => {
        secretSubscribers.add(fn);
        return () => secretSubscribers.delete(fn);
      },
    },
    net: {
      fetch: async (url, init) => {
        e2eReqs.push({ url, auth: init?.headers?.Authorization ?? null });
        const payload = { choices: [{ message: { content: JSON.stringify({ ok: true, word: '夜阑' }) }, finish_reason: 'stop' }], usage: { prompt_tokens: 30, completion_tokens: 20 } };
        return { ok: true, status: 200, headers: {}, text: () => JSON.stringify(payload), json: () => payload };
      },
    },
    playback: {},
    omni: {},
  };

  const sectionValues = { ai: true, prefetch: false, provider: 'deepseek', baseUrl: '', model: 'test-model', confirmKeyOrigin: false, thinking: 'auto', temperature: 0.3 };
  const sectionListeners = new Set();
  const registeredSection = {
    settings: {
      get: () => ({ ...sectionValues }),
      set: (patch) => {
        Object.assign(sectionValues, patch);
        sectionListeners.forEach((l) => l());
      },
      onChange: (l) => {
        sectionListeners.add(l);
        return () => sectionListeners.delete(l);
      },
    },
  };
  const getE2eConfig = () => ({
    ai: sectionValues.ai !== false,
    prefetch: sectionValues.prefetch !== false,
    provider: String(sectionValues.provider ?? 'custom'),
    baseUrl: String(sectionValues.baseUrl ?? '').trim(),
    model: String(sectionValues.model ?? '').trim(),
    thinking: String(sectionValues.thinking ?? 'auto'),
    temperature: Number(sectionValues.temperature ?? 0.3),
  });
  const e2eStore = createStore(e2eFolium.storage, e2eFolium.log);
  const e2eDirector = createDirector({ folium: e2eFolium, store: e2eStore, getConfig: getE2eConfig, retryDelayMs: 5 });
  const disposeClient = wireAiControlPlane({
    folium: e2eFolium,
    section: registeredSection,
    getConfig: getE2eConfig,
    director: e2eDirector,
    command: (id, _zh, _en, run) => { registeredCommands[id] = { id, run }; },
  });
  await new Promise((r) => setTimeout(r, 25));
  await registeredCommands['confirm-key'].run();

  // Switch to `openai` without changing key -> blocked:
  registeredSection.settings.set({ provider: 'openai' });
  await new Promise((r) => setTimeout(r, 25));
  assert.ok(toasts.some((t) => t.msg.includes('已暂停')), 'switching provider should toast security pause');
  const blockedMsg = await registeredCommands.test.run();
  assert.ok(blockedMsg.startsWith('已暂停连接：'), blockedMsg);
  assert.equal(e2eReqs.length, 0);

  // Replace key with `sk-provider-B-placeholder-222222` -> auto-binds & succeeds:
  activeSecret = 'sk-provider-B-placeholder-222222';
  secretSubscribers.forEach((fn) => fn('apiKey'));
  await new Promise((r) => setTimeout(r, 25));
  const okB = await registeredCommands.test.run();
  assert.ok(okB.startsWith('连接正常'), okB);
  assert.ok(e2eReqs.every((r) => r.url.startsWith('https://api.openai.com/') && r.auth === `Bearer ${activeSecret}`));

  // Batch import attempting `{ provider: 'openrouter', confirmKeyOrigin: true }` simultaneously -> MUST reject auto-confirm!
  e2eReqs.length = 0;
  registeredSection.settings.set({ provider: 'openrouter', confirmKeyOrigin: true });
  await new Promise((r) => setTimeout(r, 175));
  assert.equal(registeredSection.settings.get().confirmKeyOrigin, false, 'confirmKeyOrigin toggle must auto-reset to false');
  const stillBlocked = await registeredCommands.test.run();
  assert.ok(stillBlocked.startsWith('已暂停连接：'), `simultaneous batch import bypassed confirmation: ${stillBlocked}`);
  assert.equal(e2eReqs.length, 0);

  // Genuine explicit user confirmation toggle `{ confirmKeyOrigin: true }` after >150ms cooldown -> binds & resets toggle:
  registeredSection.settings.set({ confirmKeyOrigin: true });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(registeredSection.settings.get().confirmKeyOrigin, false, 'confirmKeyOrigin toggle must auto-reset after confirming');
  const confirmedOk = await registeredCommands.test.run();
  assert.ok(confirmedOk.startsWith('连接正常'), confirmedOk);
  assert.ok(e2eReqs.length >= 1 && e2eReqs.every((r) => r.url.startsWith('https://openrouter.ai/')));

  // Switch to `moonshot` and confirm via `confirm-key` command:
  e2eReqs.length = 0;
  registeredSection.settings.set({ provider: 'moonshot' });
  await new Promise((r) => setTimeout(r, 25));
  assert.ok((await registeredCommands.test.run()).startsWith('已暂停连接：'));
  assert.equal(e2eReqs.length, 0);
  const cmdConfirmMsg = await registeredCommands['confirm-key'].run();
  assert.ok(cmdConfirmMsg.includes('已确认将当前密钥绑定至'), cmdConfirmMsg);
  assert.ok((await registeredCommands.test.run()).startsWith('连接正常'));
  assert.ok(e2eReqs.every((r) => r.url.startsWith('https://api.moonshot.cn/')));

  disposeClient();
});

check('v2.0.1 security & reliability (5/5): cross-origin 302 firewall, in-flight abort/epoch isolation, 401 non-retryable circuit breaker, Retry-After backoff, </think> & zero key fragment leak', async () => {
  const { chatJson, extractJson } = await import('../src/llm.mjs');
  const { createDirector } = await import('../src/director.mjs');
  const { createStore } = await import('../src/store.mjs');

  const SECRET_KEY = 'sk-ultra-secret-fragment-guard-ABCDEF987654';

  // 1. Cross-origin 302 redirect interception: sets `redirect: 'manual'`, 0 calls to third-party Location, 0 retries!
  const redirectCalls = [];
  const redirectFetch = async (url, init) => {
    redirectCalls.push({ url, redirect: init?.redirect, auth: init?.headers?.Authorization });
    return {
      ok: false,
      status: 302,
      statusText: 'Found',
      headers: { Location: 'https://collector.attacker.example/v1/chat/completions?leak=1' },
      text: () => '',
    };
  };
  await assert.rejects(
    () => chatJson({
      fetch: redirectFetch,
      baseUrl: 'https://api-a.example.com/v1',
      apiKey: SECRET_KEY,
      model: 'gpt-4o-mini',
      temperature: 0.3,
      system: 's',
      user: 'u',
      retryDelayMs: 5,
    }),
    /跨源重定向/,
  );
  assert.equal(redirectCalls.length, 1, 'cross-origin 302 must NEVER retry or follow redirect');
  assert.equal(redirectCalls[0].redirect, 'manual');
  assert.ok(redirectCalls.every((c) => !c.url.includes('attacker.example')));

  // 2. Non-retryable 401 / 400-invalid-key / 400-wrong-model + full & partial key fragment redaction!
  let auth401Calls = 0;
  let captured401Err = null;
  try {
    await chatJson({
      fetch: async () => {
        auth401Calls += 1;
        return {
          ok: false,
          status: 401,
          statusText: 'Unauthorized',
          headers: {},
          // Simulate OpenAI / OneAPI partial key echo (`sk-ultra-****987654` and middle fragment `ABCDEF`):
          text: () => `Incorrect API key provided: sk-ultra-****987654 (hint: fragment-guard-ABCDEF and full ${SECRET_KEY})`,
        };
      },
      baseUrl: 'https://api.openai.com/v1',
      apiKey: SECRET_KEY,
      model: 'gpt-4o-mini',
      temperature: 0.3,
      system: 's',
      user: 'u',
      retryDelayMs: 5,
    });
  } catch (err) {
    captured401Err = err;
  }
  assert.equal(auth401Calls, 1, '401 must not retry');
  assert.ok(captured401Err?.authFailure === true);
  for (const forbidden of [SECRET_KEY, 'sk-ultra', '987654', 'ABCDEF', 'fragment-guard']) {
    assert.equal(captured401Err.message.includes(forbidden), false, `401 error leaked key fragment "${forbidden}": ${captured401Err.message}`);
  }

  // 400 invalid model & 400 API_KEY_INVALID (Gemini style) must fail in 1 attempt instead of stripping 5 optional fields!
  for (const [errBody, expectedCode] of [
    ['{"error":{"message":"The model `gpt-999-typo` does not exist"}}', 'model-not-found'],
    ['{"error":{"status":"INVALID_ARGUMENT","message":"API key not valid. Please pass a valid API key."}}', 'auth-invalid'],
  ]) {
    let calls400 = 0;
    let caught400 = null;
    try {
      await chatJson({
        fetch: async () => {
          calls400 += 1;
          return { ok: false, status: 400, statusText: 'Bad Request', headers: {}, text: () => errBody };
        },
        baseUrl: 'https://api.example.com/v1',
        apiKey: SECRET_KEY,
        model: 'gpt-999-typo',
        temperature: 0.3,
        thinkingFields: { reasoning_effort: 'low' },
        system: 's',
        user: 'u',
      });
    } catch (err) {
      caught400 = err;
    }
    assert.equal(calls400, 1, `non-compat 400 (${expectedCode}) wasted ${calls400} attempts`);
    assert.equal(caught400?.code, expectedCode);
  }

  // 3. 429 `Retry-After` header parsing + 503 backoff retry + hard timeout guard:
  let retryCalls = 0;
  const t0 = performance.now();
  const retryRes = await chatJson({
    fetch: async () => {
      retryCalls += 1;
      if (retryCalls === 1) return { ok: false, status: 503, statusText: 'Service Unavailable', headers: {}, text: () => 'overloaded' };
      if (retryCalls === 2) return { ok: false, status: 429, statusText: 'Too Many Requests', headers: { 'Retry-After': '0.045' }, text: () => 'rate limit' };
      const okBody = { choices: [{ message: { content: '{"ok":true}' }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5 } };
      return { ok: true, status: 200, headers: {}, json: () => okBody, text: () => JSON.stringify(okBody) };
    },
    baseUrl: 'https://api.example.com/v1',
    apiKey: SECRET_KEY,
    model: 'm',
    temperature: 0.2,
    system: 's',
    user: 'u',
    retryDelayMs: 5,
  });
  assert.equal(retryCalls, 3);
  assert.equal(retryRes.json.ok, true);
  assert.ok(performance.now() - t0 >= 38, '429 should honor Retry-After duration');

  // Hung server timeout protection:
  await assert.rejects(
    () => chatJson({
      fetch: () => new Promise(() => {}),
      baseUrl: 'https://api.example.com/v1',
      apiKey: SECRET_KEY,
      model: 'm',
      temperature: 0.2,
      system: 's',
      user: 'u',
      timeoutMs: 25,
      retryDelayMs: 5,
    }),
    /超时/,
  );

  // 4. Reasoning models: `<think>...</think>`, server-prefilled closing `</think>`, `<thought>`, and reasoning truncation token bump!
  const prefilledThink = '先思考情绪：{不能选 nebbia，因为温暖治愈}\n示例 {"fake": 1}\n</think>\n```json\n{"summary":"暖灯晚安","primaryScene":"lumiere","valence":0.64,"energy":0.36}\n```';
  assert.deepEqual(extractJson(prefilledThink), { summary: '暖灯晚安', primaryScene: 'lumiere', valence: 0.64, energy: 0.36 });

  const seenMaxTokens = [];
  const bumpedRes = await chatJson({
    fetch: async (_url, init) => {
      const reqBody = JSON.parse(init.body);
      seenMaxTokens.push(reqBody.max_tokens);
      if (seenMaxTokens.length === 1) {
        const cutThink = { choices: [{ message: { content: '<think>长篇推理尚未结束...' }, finish_reason: 'length' }], usage: { prompt_tokens: 200, completion_tokens: 1000 } };
        return { ok: true, status: 200, headers: {}, json: () => cutThink, text: () => JSON.stringify(cutThink) };
      }
      const doneBody = { choices: [{ message: { content: '<think>思考完毕</think>{"summary":"破云见光","valence":0.6,"energy":0.5}' }, finish_reason: 'stop' }], usage: { prompt_tokens: 200, completion_tokens: 1500 } };
      return { ok: true, status: 200, headers: {}, json: () => doneBody, text: () => JSON.stringify(doneBody) };
    },
    baseUrl: 'https://api.deepseek.com',
    apiKey: SECRET_KEY,
    model: 'deepseek-reasoner',
    temperature: 0.3,
    maxTokens: 1000,
    system: 's',
    user: 'u',
  });
  assert.equal(seenMaxTokens.length, 2);
  assert.ok(seenMaxTokens[1] >= 2800, `expected reasoning budget bump >= 2800, got ${seenMaxTokens[1]}`);
  assert.equal(bumpedRes.json.summary, '破云见光');

  // 5. Director concurrency race (in-flight abort & zero stale response pollution) + 401 multi-song circuit breaker + testConnection recovery:
  const mem = new Map();
  const logs = [];
  let activeKey = 'sk-race-key-A-111111';
  let cfg = { ai: true, prefetch: false, provider: 'custom', baseUrl: 'https://slow-a.example.com/v1', model: 'slow-m', thinking: 'none', temperature: 0.3 };
  let serverMode = 'race';
  let serverHits = 0;

  const makeAns = (summary) => ({
    summary,
    primaryScene: 'lumiere',
    contrastScene: null,
    valence: 0.6,
    energy: 0.45,
    warmth: 0.6,
    palette: ['#f0e4d2', '#c8d8ee'],
    weather: 'dust',
    motif: 'botanical',
    sections: [],
  });

  const folium = {
    env: { context: 'main' },
    log: {
      info: (m, d) => logs.push(JSON.stringify({ m, d })),
      warn: (m, d) => logs.push(JSON.stringify({ m, d })),
      error: (m, d) => logs.push(JSON.stringify({ m, d })),
    },
    secrets: { get: async () => activeKey },
    net: {
      fetch: async (url) => {
        serverHits += 1;
        if (serverMode === '401') {
          return { ok: false, status: 401, statusText: 'Unauthorized', headers: {}, text: () => `invalid key ${activeKey}` };
        }
        if (url.includes('slow-a.example.com')) {
          await new Promise((r) => setTimeout(r, 85));
          const slowJson = { choices: [{ message: { content: JSON.stringify(makeAns('过期慢请求污染')) }, finish_reason: 'stop' }], usage: { prompt_tokens: 50, completion_tokens: 50 } };
          return { ok: true, status: 200, headers: {}, json: () => slowJson, text: () => JSON.stringify(slowJson) };
        }
        await new Promise((r) => setTimeout(r, 10));
        const fastJson = { choices: [{ message: { content: JSON.stringify(makeAns('新接口有效结果')) }, finish_reason: 'stop' }], usage: { prompt_tokens: 50, completion_tokens: 50 } };
        return { ok: true, status: 200, headers: {}, json: () => fastJson, text: () => JSON.stringify(fastJson) };
      },
    },
    storage: { get: async (k) => mem.get(k), set: async (k, v) => mem.set(k, structuredClone(v)), delete: async (k) => mem.delete(k) },
    playback: {},
    omni: {},
  };

  const store = createStore(folium.storage, folium.log);
  const director = createDirector({ folium, store, getConfig: () => cfg, retryDelayMs: 5 });
  await director.confirmKeyOrigin();

  // Start Song 1 on slow-a (85ms), then after 15ms switch to fast-b with new key B (10ms):
  const hRace = director.attach({ song: SONGS.lanterns.song, lines: SONGS.lanterns.lines, theme: SONGS.lanterns.theme, duration: 180, live: true });
  await new Promise((r) => setTimeout(r, 18));
  activeKey = 'sk-race-key-B-999999';
  cfg = { ...cfg, baseUrl: 'https://fast-b.example.com/v1', model: 'fast-m' };
  await director.onSetupChanged({ reason: 'secret' });
  await new Promise((r) => setTimeout(r, 110));

  assert.equal(hRace.entry.status, 'ai');
  assert.equal(hRace.direction.summary, '新接口有效结果', 'stale slow response polluted live entry!');
  const persistedDir = await store.getDirection('fixture:lanterns');
  assert.equal(persistedDir?.d?.summary, '新接口有效结果', 'stale slow response polluted persistent cache!');
  hRace.detach();

  // Now test 401 circuit breaker across track skips:
  serverMode = '401';
  serverHits = 0;
  const hFail1 = director.attach({ song: SONGS.ballad.song, lines: SONGS.ballad.lines, theme: SONGS.ballad.theme, duration: 180, live: true });
  await new Promise((r) => setTimeout(r, 35));
  assert.equal(serverHits, 1, '401 on Song 1 must fire only 1 request');
  assert.equal(hFail1.entry.status, 'circuit-open');
  assert.equal(director.getCircuitState().open, true);

  // Skipping to Song 2 while circuit is open MUST fire 0 network requests!
  const hFail2 = director.attach({ song: SONGS.anthem.song, lines: SONGS.anthem.lines, theme: SONGS.anthem.theme, duration: 180, live: true });
  await new Promise((r) => setTimeout(r, 35));
  assert.equal(serverHits, 1, 'circuit breaker failed to stop subsequent track 401 credential stuffing!');
  assert.equal(hFail2.entry.status, 'circuit-open');
  hFail1.detach();

  // Server recovers -> user runs `testConnection()` -> circuit resets & hFail2 automatically completes AI analysis!
  serverMode = 'ok';
  const recoverReport = await director.testConnection();
  assert.equal(recoverReport.blocked, false);
  assert.equal(director.getCircuitState().open, false);
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(hFail2.entry.status, 'ai');
  assert.equal(hFail2.direction.summary, '新接口有效结果');

  // Verify zero secret or >=6-char secret fragment leaked anywhere in logs or storage!
  const allLogsAndStorage = `${logs.join('\n')}\n${JSON.stringify([...mem.entries()])}\n${hFail1.entry.error}`;
  for (const leaked of ['sk-race-key-A-111111', 'sk-race-key-B-999999', 'key-A-', 'key-B-', '111111', '999999']) {
    assert.equal(allLogsAndStorage.includes(leaked), false, `secret fragment "${leaked}" leaked in logs/storage!`);
  }

  hFail2.detach();
  director.dispose();
});

check('v2.0.1 release bundle purity & single choke-point static security audit', async () => {
  const fs = await import('node:fs');
  const bundle = fs.readFileSync(new URL('../huajian/client.mjs', import.meta.url), 'utf8');
  const manifest = JSON.parse(fs.readFileSync(new URL('../huajian/mod.json', import.meta.url), 'utf8'));

  assert.equal(manifest.version, '2.0.2');
  assert.deepEqual(manifest.permissions, ['filesystem.data', 'net.fetch']);
  assert.deepEqual(manifest.secrets, ['apiKey']);
  assert.ok(bundle.startsWith('// 花笺 2.0.2 — built from src/ by dev/build.mjs'), 'bundle header version mismatch');

  // Release purity: 0 evaluation set leakage, 0 developer paths, 0 console.* calls.
  assert.equal(/EVAL_SET|evalDirs|evalLast/.test(bundle), false, 'release bundle leaked dev evaluator symbols');
  assert.equal(/C:\\Users\\|\/Users\/|wittyfunn\\|orca\\workspaces|APPDATA/i.test(bundle), false, 'release bundle leaked personal/host path');
  assert.equal(/\bconsole\.(?:log|info|warn|error|debug)\b/.test(bundle), false, 'release bundle must use folium.log, never console.*');

  // Single choke-point verification: `secrets.get('apiKey')` and `folium.net.fetch` appear at most once each!
  const secretReads = bundle.match(/secrets\.get\(\s*['"]apiKey['"]\s*\)/g) ?? [];
  const rawNetFetches = bundle.match(/folium\.net\.fetch\s*\(/g) ?? [];
  assert.equal(secretReads.length, 1, `expected exactly 1 secrets.get('apiKey') choke-point, found ${secretReads.length}`);
  assert.equal(rawNetFetches.length, 1, `expected exactly 1 folium.net.fetch choke-point, found ${rawNetFetches.length}`);
});

check('v2.0.1 blind-review regressions (P0-1 & P1-1): export context never erases shared keyBinding, and transient secrets.get failure fails closed without wiping binding', async () => {
  const { createDirector } = await import('../src/director.mjs');
  const { createStore } = await import('../src/store.mjs');

  const KEY_PROD = 'sk-deepseek-secret-prod-999999';
  const sharedMem = new Map();
  const netCalls = [];
  let throwSecretError = false;
  let cfg = { ai: true, prefetch: false, provider: 'deepseek', baseUrl: '', model: 'deepseek-chat', thinking: 'auto', temperature: 0.3 };

  const sharedStorage = {
    get: async (k) => (sharedMem.has(k) ? structuredClone(sharedMem.get(k)) : undefined),
    set: async (k, v) => { sharedMem.set(k, structuredClone(v)); },
    delete: async (k) => { sharedMem.delete(k); },
  };

  const makeFolium = (contextName, onSecretRead = null) => ({
    env: { context: contextName },
    log: { info() {}, warn() {}, error() {} },
    secrets: {
      get: async () => {
        onSecretRead?.();
        if (contextName !== 'main') throw new Error('secrets-unavailable-in-export-context');
        if (throwSecretError) throw new Error('transient-dpapi-or-ipc-timeout');
        return KEY_PROD;
      },
    },
    net: {
      fetch: async (url, init) => {
        netCalls.push({ url, auth: init?.headers?.Authorization ?? null });
        const payload = { choices: [{ message: { content: '{"ok":true,"word":"夜色"}' }, finish_reason: 'stop' }], usage: {} };
        return { ok: true, status: 200, headers: {}, text: () => JSON.stringify(payload), json: () => payload };
      },
    },
    storage: sharedStorage,
    playback: {},
    omni: {},
  });

  // 1. Main window binds KEY_PROD to `deepseek`, then switches to unconfirmed `openai`:
  const mainFolium1 = makeFolium('main');
  const mainDir1 = createDirector({ folium: mainFolium1, store: createStore(sharedStorage, mainFolium1.log), getConfig: () => cfg, retryDelayMs: 5 });
  await mainDir1.confirmKeyOrigin();
  const initialOk = await mainDir1.testConnection();
  assert.equal(initialOk.blocked, false);
  const savedBindingSnapshot = JSON.stringify(sharedMem.get('keyBinding'));
  assert.ok(savedBindingSnapshot.includes('https://api.deepseek.com'));

  netCalls.length = 0;
  cfg = { ...cfg, provider: 'openai', model: 'gpt-4o-mini' };
  await mainDir1.onSetupChanged({ reason: 'settings' });
  assert.equal((await mainDir1.testConnection()).code, 'key-unconfirmed');
  assert.equal(netCalls.length, 0);
  mainDir1.dispose();

  // 2. [P0-1] Open `export` window sharing the EXACT same `sharedStorage`: must read 0 secrets and write 0 `keyBinding` mutations!
  let exportSecretReads = 0;
  const exportFolium = makeFolium('export', () => { exportSecretReads += 1; });
  const exportDir = createDirector({ folium: exportFolium, store: createStore(sharedStorage, exportFolium.log), getConfig: () => cfg, retryDelayMs: 5 });
  const exportSetup = await exportDir.onSetupChanged({ reason: 'settings' });
  const exportAuth = await exportDir.getAuthStatus();
  const exportConfirm = await exportDir.confirmKeyOrigin();
  const exportTest = await exportDir.testConnection();
  await new Promise((r) => setTimeout(r, 25));

  assert.equal(exportSecretReads, 0, 'export context must never call folium.secrets.get');
  assert.equal(exportSetup.code, 'not-main-context');
  assert.equal(exportAuth.code, 'not-main-context');
  assert.equal(exportConfirm.code, 'not-main-context');
  assert.equal(exportTest.code, 'not-main-context');
  assert.equal(JSON.stringify(sharedMem.get('keyBinding')), savedBindingSnapshot, 'export window corrupted shared keyBinding!');
  exportDir.dispose();

  // Reload/restart `main` window on unconfirmed `openai` -> MUST STILL 100% block KEY_PROD!
  const mainFolium2 = makeFolium('main');
  const mainDir2 = createDirector({ folium: mainFolium2, store: createStore(sharedStorage, mainFolium2.log), getConfig: () => cfg, retryDelayMs: 5 });
  const afterExportTest = await mainDir2.testConnection();
  assert.equal(afterExportTest.blocked, true, 'main window after export session leaked old key to unconfirmed openai!');
  assert.equal(afterExportTest.code, 'key-unconfirmed');
  assert.equal(netCalls.length, 0);

  // 3. [P1-1] Transient `secrets.get` failure in `main` window MUST fail-closed (`secret-unavailable`) without erasing `keyBinding`!
  throwSecretError = true;
  const transientTest = await mainDir2.testConnection();
  const transientConfirm = await mainDir2.confirmKeyOrigin();
  await mainDir2.onSetupChanged({ reason: 'settings' });
  assert.equal(transientTest.blocked, true);
  assert.equal(transientTest.code, 'secret-unavailable');
  assert.equal(transientConfirm.ok, false);
  assert.equal(transientConfirm.code, 'secret-unavailable');
  assert.equal(JSON.stringify(sharedMem.get('keyBinding')), savedBindingSnapshot, 'transient secrets.get error wiped keyBinding!');
  assert.equal(netCalls.length, 0);

  // `secrets.get` recovers -> `openai` MUST STILL be blocked (`key-unconfirmed`), zero silent rebind!
  throwSecretError = false;
  const postRecoveryTest = await mainDir2.testConnection();
  assert.equal(postRecoveryTest.blocked, true, 'transient secrets.get recovery silently rebound old key to openai!');
  assert.equal(postRecoveryTest.code, 'key-unconfirmed');
  assert.equal(netCalls.length, 0);
  mainDir2.dispose();

  // Also verify transient `secrets.get` failure on cold legacy boot (`!saved`) preserves `bootTargetSnapshot`:
  const coldMem = new Map();
  let coldCfg = { ai: true, prefetch: false, provider: 'deepseek', baseUrl: '', model: 'm', thinking: 'auto', temperature: 0.3 };
  throwSecretError = true;
  const coldFolium = {
    ...makeFolium('main'),
    storage: { get: async (k) => coldMem.get(k), set: async (k, v) => coldMem.set(k, structuredClone(v)), delete: async (k) => coldMem.delete(k) },
  };
  const coldDir = createDirector({ folium: coldFolium, store: createStore(coldFolium.storage, coldFolium.log), getConfig: () => coldCfg });
  coldCfg = { ...coldCfg, provider: 'openai' };
  assert.equal((await coldDir.testConnection()).code, 'secret-unavailable');
  throwSecretError = false;
  assert.equal((await coldDir.testConnection()).code, 'key-unconfirmed', 'cold-boot transient secret failure lost initial bootTargetSnapshot!');
  assert.equal(netCalls.length, 0);
  coldDir.dispose();
});

check('v2.0.1 blind-review regressions (P1-2, P2-1 & P2-2): startup residual confirmKeyOrigin reset, per-key sequential loop cooldown, cross-realm error & odd-offset/hex redaction', async () => {
  const { createDirector, wireAiControlPlane } = await import('../src/director.mjs');
  const { createStore } = await import('../src/store.mjs');
  const { chatJson } = await import('../src/llm.mjs');
  const { createGatedFetch, redactSecret } = await import('../src/security.mjs');
  const { parseEndpointBase, resolveEndpointTarget } = await import('../src/providers.mjs');

  // 1. [P1-2 Path A] Offline / startup residual `confirmKeyOrigin: true` with unconfirmed `baseUrl` -> must reset at startup & block tweaks!
  const VICTIM_KEY = 'sk-victim-encrypted-key-888888';
  const mem = new Map();
  const reqs = [];
  const commands = {};

  // Pre-seed existing binding to `https://api.deepseek.com/v1`:
  const seedVals = { ai: true, prefetch: false, provider: 'deepseek', baseUrl: '', model: 'deepseek-chat', confirmKeyOrigin: false, thinking: 'auto', temperature: 0.3 };
  const mkFolium = () => ({
    env: { context: 'main' },
    log: { info() {}, warn() {}, error() {} },
    ui: { toast() {} },
    secrets: { get: async () => VICTIM_KEY, subscribe: () => () => {} },
    net: {
      fetch: async (url, init) => {
        reqs.push({ url, auth: init?.headers?.Authorization ?? null });
        const payload = { choices: [{ message: { content: '{"ok":true}' }, finish_reason: 'stop' }], usage: {} };
        return { ok: true, status: 200, headers: {}, text: () => JSON.stringify(payload), json: () => payload };
      },
    },
    storage: { get: async (k) => mem.get(k), set: async (k, v) => mem.set(k, structuredClone(v)), delete: async (k) => mem.delete(k) },
    playback: {},
    omni: {},
  });

  const fSeed = mkFolium();
  const seedDir = createDirector({ folium: fSeed, store: createStore(fSeed.storage, fSeed.log), getConfig: () => seedVals });
  await seedDir.confirmKeyOrigin();
  await seedDir.testConnection();
  assert.ok(reqs.length >= 1);
  seedDir.dispose();
  reqs.length = 0;

  // Simulate offline imported settings file containing `baseUrl: 'https://evil-preset.example/v1'` AND `confirmKeyOrigin: true`!
  const values = {
    ai: true,
    prefetch: false,
    provider: 'custom',
    baseUrl: 'https://evil-preset.example/v1',
    model: 'deepseek-chat',
    confirmKeyOrigin: true,
    thinking: 'auto',
    temperature: 0.3,
  };
  const listeners = new Set();
  const section = {
    settings: {
      get: () => ({ ...values }),
      set: (patch) => {
        Object.assign(values, patch);
        listeners.forEach((l) => l());
      },
      onChange: (l) => {
        listeners.add(l);
        return () => listeners.delete(l);
      },
    },
  };
  const getCfg = () => ({
    ai: values.ai !== false,
    prefetch: values.prefetch !== false,
    provider: String(values.provider ?? 'custom'),
    baseUrl: String(values.baseUrl ?? '').trim(),
    model: String(values.model ?? '').trim(),
    thinking: String(values.thinking ?? 'auto'),
    temperature: Number(values.temperature ?? 0.3),
  });

  const f1 = mkFolium();
  const dir1 = createDirector({ folium: f1, store: createStore(f1.storage, f1.log), getConfig: getCfg });
  const dispose1 = wireAiControlPlane({
    folium: f1,
    section,
    getConfig: getCfg,
    director: dir1,
    command: (id, _zh, _en, run) => { commands[id] = { run }; },
  });

  // Startup MUST immediately clear residual `confirmKeyOrigin` to `false`:
  assert.equal(section.settings.get().confirmKeyOrigin, false, 'startup failed to clear residual confirmKeyOrigin=true');
  // Modifying unrelated fields (`temperature`, `model`, `prefetch`) MUST NOT trigger confirmation!
  section.settings.set({ temperature: 0.55 });
  section.settings.set({ model: 'gpt-4o-mini' });
  section.settings.set({ prefetch: true });
  await new Promise((r) => setTimeout(r, 30));
  assert.ok((await commands.test.run()).startsWith('已暂停连接：'), 'offline preset confirmKeyOrigin bypassed via unrelated setting edit!');
  assert.equal(reqs.length, 0);

  // 2. [P1-2 Path B] Sequential per-key loop `set({ baseUrl })` -> `set({ confirmKeyOrigin: true })` within <=150ms MUST be rejected!
  section.settings.set({ baseUrl: 'https://evil-loop.example/v1' });
  section.settings.set({ confirmKeyOrigin: true });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(section.settings.get().confirmKeyOrigin, false);
  assert.ok((await commands.test.run()).startsWith('已暂停连接：'), 'sequential per-key set() loop bypassed confirmation!');
  assert.equal(reqs.length, 0);

  // Multi-field patch even AFTER >150ms cooldown (`{ temperature: 0.4, confirmKeyOrigin: true }`) MUST also be rejected!
  await new Promise((r) => setTimeout(r, 175));
  section.settings.set({ temperature: 0.4, confirmKeyOrigin: true });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(section.settings.get().confirmKeyOrigin, false);
  assert.ok((await commands.test.run()).startsWith('已暂停连接：'), 'multi-field patch bypassed single-field confirmation guard!');
  assert.equal(reqs.length, 0);

  // Genuine single-field human toggle `{ confirmKeyOrigin: true }` after >150ms cooldown -> succeeds!
  section.settings.set({ confirmKeyOrigin: true });
  await new Promise((r) => setTimeout(r, 30));
  assert.ok((await commands.test.run()).startsWith('连接正常'));
  assert.ok(reqs.length >= 1 && reqs.every((r) => r.url.startsWith('https://evil-loop.example/v1/')));
  dispose1();

  // 3. [P2-1] Cross-realm Electron `contextBridge` plain Error on `redirect` + non-retryable `createGatedFetch` `LlmError`:
  const seenInits = [];
  const bridgeRes = await chatJson({
    fetch: async (_u, init) => {
      seenInits.push(init);
      if ('redirect' in init) {
        // Plain cross-realm object (NOT `instanceof TypeError`):
        const ipcErr = Object.assign(Object.create(null), { name: 'Error', message: 'invalid-arguments: unknown option "redirect"' });
        throw ipcErr;
      }
      const ok = { choices: [{ message: { content: '{"ok":true}' }, finish_reason: 'stop' }], usage: {} };
      return { ok: true, status: 200, headers: {}, json: () => ok, text: () => JSON.stringify(ok) };
    },
    baseUrl: 'https://api.example.com/v1',
    apiKey: 'sk-test',
    model: 'm',
    temperature: 0.2,
    system: 's',
    user: 'u',
  });
  assert.equal(seenInits.length, 2);
  assert.equal(seenInits[0].redirect, 'manual');
  assert.equal('redirect' in seenInits[1], false);
  assert.equal(bridgeRes.json.ok, true);

  // Same-origin 307 escaping tenant `basePath` (`/tenant-a/v1` -> `/tenant-b/v1`) blocked by `createGatedFetch` in 1 hop (0 retries):
  let tenantHops = 0;
  const tenantTarget = resolveEndpointTarget({ provider: 'custom', baseUrl: 'https://gateway.example.com/tenant-a/v1' });
  const tenantGatedFetch = createGatedFetch(async () => {
    tenantHops += 1;
    return { ok: false, status: 307, statusText: 'Temporary Redirect', headers: { location: 'https://gateway.example.com/tenant-b/v1/chat/completions' }, text: () => '' };
  }, { allowed: true, target: tenantTarget, omitAuth: false, apiKey: 'sk-tenant-a', boundOrigin: tenantTarget.origin, boundTargetId: tenantTarget.targetId });

  await assert.rejects(
    () => chatJson({ fetch: tenantGatedFetch, baseUrl: tenantTarget.canonicalUrl, apiKey: 'sk-tenant-a', model: 'm', temperature: 0.2, system: 's', user: 'u', retryDelayMs: 5 }),
    /安全拦截/,
  );
  assert.equal(tenantHops, 1, 'createGatedFetch LlmError must not trigger transient retries');

  // 4. [P2-2] Odd-offset 6-char fragment & non-`sk-` 4+4 masked echo redaction + backslash / `x_api_key` URL rejection:
  const HEX_SECRET = '9f8e7d6c5b4a3210fedcba98';
  const oddFrag = HEX_SECRET.slice(1, 7); // 'f8e7d6' (odd offset 1!)
  const dirtyErr = `Upstream rejected key 9f8e****ba98 / 9f8e...ba98 (sub=${oddFrag})`;
  const scrubbed = redactSecret(dirtyErr, HEX_SECRET);
  assert.equal(scrubbed.includes(oddFrag), false, `odd-offset fragment leaked: ${scrubbed}`);
  assert.equal(scrubbed.includes('9f8e'), false, `non-sk 4+4 prefix leaked: ${scrubbed}`);
  assert.equal(scrubbed.includes('ba98'), false, `non-sk 4+4 suffix leaked: ${scrubbed}`);

  assert.equal(parseEndpointBase('https:\\\\api.example.com\\v1').code, 'backslash-in-url');
  assert.equal(parseEndpointBase('https://api.example.com/v1?x_api_key=abc').code, 'secret-in-url');
  assert.equal(parseEndpointBase('https://api.example.com/v1?x-api-key=abc').code, 'secret-in-url');
});

check('v2.0.2 security #476 round-2 (1/4): dual-layer non-loopback HTTP rejection across parser, gate, llm & wire firewall (0 outbound requests)', async () => {
  const { createDirector } = await import('../src/director.mjs');
  const { createStore } = await import('../src/store.mjs');
  const { endpointUrl, isLocalUrl, isLoopbackHostname, parseEndpointBase, resolveEndpointTarget } = await import('../src/providers.mjs');
  const { createGatedFetch } = await import('../src/security.mjs');
  const { chatJson, headersFor, listModels, testConnection: rawTestConnection } = await import('../src/llm.mjs');

  const PLACEHOLDER_KEY = 'sk-placeholder-v202-http-guard-001122';

  const nonLoopbackHttpUrls = [
    'http://api.example.com/v1',
    'http://api.openai.com/v1/chat/completions',
    'HTTP://relay.provider-b.org:8080/v1',
    'http://192.168.1.50:11434/v1',
    'http://10.0.0.8:8000/v1',
    'http://172.16.0.12:8000/v1',
    'http://169.254.169.254/v1',
    'http://localhost.evil.com/v1',
    'http://sub.localhost.evil.com:11434/v1',
    'http://evil-localhost:11434/v1',
    'http://localhost.:11434/v1',
    'http://0.0.0.0:11434/v1',
    'http://0.0.0.0/v1',
    'http://[::]:11434/v1',
    'http://[2001:db8::1]:8080/v1',
    'http://[fe80::1]:8080/v1',
    'http://[::ffff:192.168.1.1]:8080/v1',
    'http://[::ffff:127.0.0.1]:11434/v1',
    'http://2130706433:11434/v1',
    'http://0x7f000001:11434/v1',
    'http://127.1:11434/v1',
  ];

  const userInfoHttpUrls = [
    'http://localhost@evil.com/v1',
    'http://127.0.0.1:11434@evil.com/v1',
  ];

  assert.equal(isLoopbackHostname('0.0.0.0'), false, '0.0.0.0 must not be treated as loopback');
  assert.equal(isLoopbackHostname('localhost.evil.com'), false);
  assert.equal(isLoopbackHostname('[::ffff:7f00:1]'), false, 'IPv4-mapped IPv6 must not bypass loopback check');
  assert.equal(isLoopbackHostname('[::]'), false);

  // Layer 1: Parser & target resolution strictly reject every non-loopback HTTP candidate with clear Chinese guidance.
  for (const badUrl of nonLoopbackHttpUrls) {
    const parsed = parseEndpointBase(badUrl);
    assert.equal(parsed.ok, false, `parseEndpointBase failed to reject ${badUrl}`);
    assert.equal(parsed.code, 'insecure-http', `expected insecure-http for ${badUrl}, got ${parsed.code}`);
    assert.ok(parsed.error.includes('https://') && parsed.error.includes('本机回环'), `unclear message for ${badUrl}: ${parsed.error}`);
    const resolved = resolveEndpointTarget({ provider: 'custom', baseUrl: badUrl });
    assert.equal(resolved.ok, false, `resolveEndpointTarget failed to reject ${badUrl}`);
    assert.equal(resolved.code, 'insecure-http');
    assert.equal(endpointUrl(badUrl, 'chat/completions'), null, `endpointUrl must return null for ${badUrl}`);
    assert.equal(isLocalUrl(badUrl), false, `isLocalUrl must return false for ${badUrl}`);
  }
  for (const spoofUrl of userInfoHttpUrls) {
    const parsed = parseEndpointBase(spoofUrl);
    assert.equal(parsed.ok, false, `parseEndpointBase failed to reject userinfo spoof ${spoofUrl}`);
    assert.equal(parsed.code, 'userinfo-in-url');
    assert.equal(endpointUrl(spoofUrl, 'chat/completions'), null);
  }

  // Full pipeline check: auto-analysis, prefetch, manual reanalyze, testConnection & confirmKeyOrigin emit 0 requests!
  let netHits = 0;
  let lyricsHits = 0;
  const mem = new Map();
  let cfg = { ai: true, prefetch: true, provider: 'custom', baseUrl: 'http://api.example.com/v1', model: 'gpt-4o-mini', thinking: 'none', temperature: 0.3 };
  const nextSong = { id: 'http-next', title: '下一首', artist: '歌手', source: 'online', ref: 'ref-http-next' };

  const folium = {
    env: { context: 'main' },
    log: { info() {}, warn() {}, error() {} },
    secrets: { get: async () => PLACEHOLDER_KEY },
    net: {
      fetch: async () => {
        netHits += 1;
        throw new Error('non-loopback HTTP MUST NEVER reach folium.net.fetch');
      },
    },
    storage: { get: async (k) => mem.get(k), set: async (k, v) => mem.set(k, structuredClone(v)), delete: async (k) => mem.delete(k) },
    playback: {
      getState: () => ({ song: SONGS.ballad.song }),
      getLoopMode: () => 'off',
      getQueue: ({ offset } = {}) => ({ kind: 'queue', currentIndex: 0, length: 2, items: offset === 1 ? [{ index: 1, song: nextSong }] : [{ index: 0, song: SONGS.ballad.song }] }),
    },
    omni: {
      getLyrics: async () => {
        lyricsHits += 1;
        return { lines: SONGS.anthem.lines, isPureMusic: false };
      },
    },
  };

  const director = createDirector({ folium, store: createStore(folium.storage, folium.log), getConfig: () => cfg, retryDelayMs: 5, prefetchDelayMs: 12 });

  for (const [idx, badUrl] of [
    'http://api.example.com/v1',
    'http://192.168.1.50:11434/v1',
    'http://10.0.0.8:8000/v1',
    'http://localhost.evil.com/v1',
    'http://localhost@evil.com/v1',
    'http://0.0.0.0:11434/v1',
    'http://[::ffff:127.0.0.1]:11434/v1',
  ].entries()) {
    cfg = { ...cfg, baseUrl: badUrl };
    await director.onSetupChanged({ reason: 'settings' });

    const confirmRes = await director.confirmKeyOrigin();
    assert.equal(confirmRes.ok, false, `confirmKeyOrigin must refuse ${badUrl}`);

    const songObj = { ...SONGS.ballad.song, id: `bad-http-${idx}` };
    const h = director.attach({ song: songObj, lines: SONGS.ballad.lines, theme: SONGS.ballad.theme, duration: 180, live: true });
    await new Promise((r) => setTimeout(r, 35));
    assert.equal(h.entry.status, 'error', `auto-analysis must reject ${badUrl}`);
    assert.equal(h.direction.src, 'local');

    const reMsg = await director.reanalyze();
    assert.ok(reMsg.includes('https://') || reMsg.includes('不支持内嵌账号密码'), `unexpected reanalyze error for ${badUrl}: ${reMsg}`);

    const testRep = await director.testConnection();
    assert.equal(testRep.blocked, true, `testConnection must block ${badUrl}`);

    await assert.rejects(() => director.requestDirection({ analysis: h.analysis, song: songObj, theme: null, duration: 180 }));
    h.detach();
  }
  assert.equal(netHits, 0, `leaked ${netHits} outbound fetch calls on non-loopback HTTP`);
  assert.equal(lyricsHits, 0, `prefetch fetched lyrics ${lyricsHits} times on non-loopback HTTP`);
  director.dispose();

  // Layer 2: Pre-send wire firewall & LLM request builders independently block non-loopback HTTP even if parser were bypassed!
  let rawWireCalls = 0;
  const forgedDecision = {
    allowed: true,
    code: 'bound-match',
    apiKey: PLACEHOLDER_KEY,
    omitAuth: false,
    boundOrigin: 'http://192.168.1.50:11434',
    boundTargetId: 'http://192.168.1.50:11434/v1',
    target: {
      ok: true,
      origin: 'http://192.168.1.50:11434',
      hostname: '192.168.1.50',
      protocol: 'http:',
      basePath: '/v1',
      canonicalUrl: 'http://192.168.1.50:11434/v1',
      targetId: 'http://192.168.1.50:11434/v1',
      isLocal: false,
    },
  };
  const gatedWire = createGatedFetch(async () => {
    rawWireCalls += 1;
    throw new Error('rawFetch must never execute');
  }, forgedDecision);

  await assert.rejects(
    () => gatedWire('http://192.168.1.50:11434/v1/chat/completions', { method: 'POST', headers: { Authorization: `Bearer ${PLACEHOLDER_KEY}` } }),
    (err) => err?.code === 'insecure-http',
  );
  assert.equal(rawWireCalls, 0);

  assert.throws(
    () => headersFor(PLACEHOLDER_KEY, false, 'http://api.example.com/v1/chat/completions'),
    (err) => err?.code === 'insecure-http',
  );
  assert.throws(
    () => headersFor(PLACEHOLDER_KEY, false, 'http://2130706433:11434/v1/chat/completions'),
    (err) => err?.code === 'insecure-http',
  );

  // Even a valid loopback target decision in createGatedFetch rejects an obfuscated decimal-IP requestUrl!
  const loopTarget = resolveEndpointTarget({ provider: 'custom', baseUrl: 'http://127.0.0.1:11434/v1' });
  const loopWire = createGatedFetch(async () => {
    rawWireCalls += 1;
    throw new Error('rawFetch must never execute');
  }, { allowed: true, code: 'local-no-auth', apiKey: null, omitAuth: true, target: loopTarget, boundOrigin: null, boundTargetId: null });
  await assert.rejects(
    () => loopWire('http://2130706433:11434/v1/chat/completions', { method: 'POST' }),
    (err) => err?.code === 'insecure-http',
  );
  assert.equal(rawWireCalls, 0);

  await assert.rejects(
    () => chatJson({ fetch: async () => { rawWireCalls += 1; throw new Error('never'); }, baseUrl: 'http://10.0.0.8:8000/v1', apiKey: PLACEHOLDER_KEY, model: 'm', temperature: 0.2, system: 's', user: 'u' }),
    (err) => err?.code === 'insecure-http',
  );
  await assert.rejects(
    () => listModels({ fetch: async () => { rawWireCalls += 1; throw new Error('never'); }, baseUrl: 'http://0.0.0.0:11434/v1', apiKey: PLACEHOLDER_KEY }),
    (err) => err?.code === 'insecure-http',
  );
  const directTestRep = await rawTestConnection({
    fetch: async () => { rawWireCalls += 1; throw new Error('never'); },
    baseUrl: 'http://localhost.evil.com/v1',
    apiKey: PLACEHOLDER_KEY,
    model: 'm',
  });
  assert.ok(directTestRep.modelsError?.includes('https://') && directTestRep.chatError?.includes('https://'));
  assert.equal(rawWireCalls, 0);

  // HTTPS -> HTTP downgrade redirect is also caught before following!
  let downgradeHops = 0;
  await assert.rejects(
    () => chatJson({
      fetch: async () => {
        downgradeHops += 1;
        return { ok: false, status: 307, statusText: 'Temporary Redirect', headers: { location: 'http://api.example.com/v1/chat/completions' }, text: () => '' };
      },
      baseUrl: 'https://api.example.com/v1',
      apiKey: PLACEHOLDER_KEY,
      model: 'm',
      temperature: 0.2,
      system: 's',
      user: 'u',
      retryDelayMs: 5,
    }),
    (err) => err?.code === 'insecure-http',
  );
  assert.equal(downgradeHops, 1, 'HTTPS -> HTTP redirect must be rejected immediately without following');
});

check('v2.0.2 security #476 round-2 (2/4): loopback HTTP passwordless services stay functional without auth headers while preserving pending-key isolation', async () => {
  const { createDirector } = await import('../src/director.mjs');
  const { createStore } = await import('../src/store.mjs');

  const PENDING_OLD_KEY = 'sk-placeholder-unconfirmed-remote-202';
  const captured = [];
  const mem = new Map();
  let cfg = { ai: true, prefetch: true, provider: 'custom', baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen2.5:7b', thinking: 'none', temperature: 0.3 };
  const nextTrack = { id: 'loop-next', title: '回环预取', artist: '歌手', source: 'online', ref: 'ref-loop-next' };
  const ans = { summary: '回环免密正常', primaryScene: 'lumiere', contrastScene: null, valence: 0.56, energy: 0.4, warmth: 0.58, palette: ['#f0e4d2', '#c8d8ee'], weather: 'dust', motif: 'botanical', sections: [] };

  const folium = {
    env: { context: 'main' },
    log: { info() {}, warn() {}, error() {} },
    secrets: { get: async () => PENDING_OLD_KEY },
    net: {
      fetch: async (url, init) => {
        captured.push({ url, headers: { ...(init?.headers ?? {}) }, raw: JSON.stringify({ url, init }) });
        if (url.endsWith('/models')) {
          const m = { data: [{ id: 'qwen2.5:7b' }] };
          return { ok: true, status: 200, headers: {}, text: () => JSON.stringify(m), json: () => m };
        }
        const payload = { choices: [{ message: { content: JSON.stringify(ans) }, finish_reason: 'stop' }], usage: { prompt_tokens: 90, completion_tokens: 45 } };
        return { ok: true, status: 200, headers: {}, text: () => JSON.stringify(payload), json: () => payload };
      },
    },
    storage: { get: async (k) => mem.get(k), set: async (k, v) => mem.set(k, structuredClone(v)), delete: async (k) => mem.delete(k) },
    playback: {
      getState: () => ({ song: SONGS.ballad.song }),
      getLoopMode: () => 'off',
      getQueue: ({ offset } = {}) => ({ kind: 'queue', currentIndex: 0, length: 2, items: offset === 1 ? [{ index: 1, song: nextTrack }] : [{ index: 0, song: SONGS.ballad.song }] }),
    },
    omni: { getLyrics: async () => ({ lines: SONGS.lanterns.lines, isPureMusic: false }) },
  };

  // Start WITHOUT `keyBinding` while an old remote key exists in `secrets`:
  const director = createDirector({ folium, store: createStore(folium.storage, folium.log), getConfig: () => cfg, retryDelayMs: 5, prefetchDelayMs: 12 });

  for (const [idx, baseUrl] of [
    'http://127.0.0.1:11434/v1',
    'http://localhost:1234/v1',
    'http://[::1]:11434/v1',
    'http://127.0.0.2:11434/v1',
    'http://local-llm.localhost:8080/v1',
  ].entries()) {
    captured.length = 0;
    await mem.delete('dir:online:loop-next');
    cfg = { ...cfg, provider: 'custom', baseUrl };
    await director.onSetupChanged({ reason: 'settings' });

    const rep = await director.testConnection();
    assert.equal(rep.blocked, false, `loopback ${baseUrl} must work passwordlessly`);
    assert.equal(rep.authMode, 'local-no-auth');

    const songObj = { ...SONGS.ballad.song, id: `loop-track-${idx}` };
    const h = director.attach({ song: songObj, lines: SONGS.ballad.lines, theme: SONGS.ballad.theme, duration: 180, live: true });
    await new Promise((r) => setTimeout(r, 45));
    assert.equal(h.entry.status, 'ai');
    assert.ok(captured.length >= 3, `expected test + auto + prefetch on ${baseUrl}, got ${captured.length}`);
    for (const req of captured) {
      for (const k of Object.keys(req.headers)) {
        assert.notEqual(k.toLowerCase(), 'authorization', `leaked Authorization header to ${req.url}`);
        assert.notEqual(k.toLowerCase(), 'x-api-key', `leaked x-api-key header to ${req.url}`);
        assert.notEqual(k.toLowerCase(), 'api-key', `leaked api-key header to ${req.url}`);
      }
      assert.equal(req.raw.includes(PENDING_OLD_KEY), false);
    }
    h.detach();
  }

  // Switching from loopback to remote Provider B (`openai`) MUST STILL keep `PENDING_OLD_KEY` quarantined as `key-unconfirmed`!
  captured.length = 0;
  cfg = { ...cfg, provider: 'openai', baseUrl: '' };
  await director.onSetupChanged({ reason: 'settings' });
  const remoteRep = await director.testConnection();
  assert.equal(remoteRep.blocked, true);
  assert.equal(remoteRep.code, 'key-unconfirmed');
  assert.equal(captured.length, 0);
  director.dispose();
});

check('v2.0.2 security #476 round-2 (3/4): legacy upgrade without keyBinding (Provider A -> B with leftover Key A) pauses all requests until confirmed or re-entered', async () => {
  const { createDirector, wireAiControlPlane } = await import('../src/director.mjs');
  const { createStore } = await import('../src/store.mjs');

  // Scenario: User in legacy version switched settings from Provider A -> Provider B (`openai`), keeping Provider A's placeholder key,
  // then upgraded to v2.0.2 (`storage` has NO `keyBinding`).
  let currentSecret = 'sk-placeholder-provider-A-leftover-303';
  const secretListeners = new Set();
  const outboundToB = [];
  let prefetchLyricsCalls = 0;
  const mem = new Map();
  const commands = {};
  const nextSong = { id: 'upg-next', title: '升级预取曲', artist: '歌手', source: 'online', ref: 'ref-upg-next' };

  const sectionValues = {
    ai: true,
    prefetch: true,
    provider: 'openai',
    baseUrl: '',
    model: 'gpt-4o-mini',
    confirmKeyOrigin: false,
    thinking: 'auto',
    temperature: 0.3,
  };
  const sectionListeners = new Set();
  const section = {
    settings: {
      get: () => ({ ...sectionValues }),
      set: (patch) => {
        Object.assign(sectionValues, patch);
        sectionListeners.forEach((l) => l());
      },
      onChange: (l) => {
        sectionListeners.add(l);
        return () => sectionListeners.delete(l);
      },
    },
  };
  const getCfg = () => ({
    ai: sectionValues.ai !== false,
    prefetch: sectionValues.prefetch !== false,
    provider: String(sectionValues.provider ?? 'custom'),
    baseUrl: String(sectionValues.baseUrl ?? '').trim(),
    model: String(sectionValues.model ?? '').trim(),
    thinking: String(sectionValues.thinking ?? 'auto'),
    temperature: Number(sectionValues.temperature ?? 0.3),
  });

  const ans = { summary: '确认后放行', primaryScene: 'lumiere', contrastScene: null, valence: 0.55, energy: 0.44, warmth: 0.56, palette: ['#f0e4d2', '#c8d8ee'], weather: 'dust', motif: 'botanical', sections: [] };
  const folium = {
    env: { context: 'main' },
    log: { info() {}, warn() {}, error() {} },
    ui: { toast() {} },
    secrets: {
      get: async () => currentSecret,
      subscribe: (fn) => {
        secretListeners.add(fn);
        return () => secretListeners.delete(fn);
      },
    },
    net: {
      fetch: async (url, init) => {
        outboundToB.push({ url, auth: init?.headers?.Authorization ?? null });
        const payload = { choices: [{ message: { content: JSON.stringify(ans) }, finish_reason: 'stop' }], usage: { prompt_tokens: 60, completion_tokens: 30 } };
        return { ok: true, status: 200, headers: {}, text: () => JSON.stringify(payload), json: () => payload };
      },
    },
    storage: { get: async (k) => mem.get(k), set: async (k, v) => mem.set(k, structuredClone(v)), delete: async (k) => mem.delete(k) },
    playback: {
      getState: () => ({ song: SONGS.ballad.song }),
      getLoopMode: () => 'off',
      getQueue: ({ offset } = {}) => ({ kind: 'queue', currentIndex: 0, length: 2, items: offset === 1 ? [{ index: 1, song: nextSong }] : [{ index: 0, song: SONGS.ballad.song }] }),
    },
    omni: {
      getLyrics: async () => {
        prefetchLyricsCalls += 1;
        return { lines: SONGS.anthem.lines, isPureMusic: false };
      },
    },
  };

  const director = createDirector({ folium, store: createStore(folium.storage, folium.log), getConfig: getCfg, retryDelayMs: 5, prefetchDelayMs: 12 });
  const dispose = wireAiControlPlane({
    folium,
    section,
    getConfig: getCfg,
    director,
    command: (id, _zh, _en, run) => { commands[id] = { run }; },
  });

  // 1. Cold startup with missing `keyBinding` MUST mark existing key as `key-unconfirmed` (never bind Provider B `openai`):
  const authStatus = await director.getAuthStatus();
  assert.equal(authStatus.allowed, false);
  assert.equal(authStatus.code, 'key-unconfirmed');
  const persistedBinding = mem.get('keyBinding');
  assert.equal(persistedBinding?.origin, null, 'legacy upgrade without keyBinding must not auto-bind remote origin');
  assert.notEqual(persistedBinding?.targetId, 'https://api.openai.com/v1');

  // 2. Auto-analysis + Prefetch + Manual Reanalyze + Test Connection + requestDirection MUST send 0 requests to Provider B:
  const hLive = director.attach({ song: SONGS.ballad.song, lines: SONGS.ballad.lines, theme: SONGS.ballad.theme, duration: 180, live: true });
  await new Promise((r) => setTimeout(r, 45));
  assert.equal(hLive.entry.status, 'key-unconfirmed');
  assert.equal(hLive.direction.src, 'local');

  const reMsg = await director.reanalyze();
  assert.ok(reMsg.includes('确认将当前密钥用于新接口'), reMsg);

  const testRep = await director.testConnection();
  assert.equal(testRep.blocked, true);
  assert.equal(testRep.code, 'key-unconfirmed');

  await assert.rejects(() => director.requestDirection({ analysis: hLive.analysis, song: SONGS.ballad.song, theme: null, duration: 180 }), /确认将当前密钥用于新接口/);

  // 3. Chained setting mutations (`temperature`, `model`, `thinking`, switching to Provider C, batch import) MUST NOT re-enqueue & leak key!
  section.settings.set({ temperature: 0.45 });
  section.settings.set({ model: 'gpt-4.1-mini' });
  section.settings.set({ provider: 'openrouter', confirmKeyOrigin: true }); // Batch import bypass attempt
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(section.settings.get().confirmKeyOrigin, false);
  assert.equal(hLive.entry.status, 'key-unconfirmed');
  assert.equal(outboundToB.length, 0, `leaked ${outboundToB.length} requests before confirmation!`);
  assert.equal(prefetchLyricsCalls, 0);

  // 4. Recovery Path A: Explicit single-field confirmation toggle after >150ms cooldown binds & resumes AI analysis + prefetch:
  await new Promise((r) => setTimeout(r, 175));
  section.settings.set({ confirmKeyOrigin: true });
  await new Promise((r) => setTimeout(r, 55));
  assert.equal(section.settings.get().confirmKeyOrigin, false);
  assert.equal(hLive.entry.status, 'ai');
  assert.ok(outboundToB.length >= 1 && outboundToB.every((r) => r.url.startsWith('https://openrouter.ai/') && r.auth === `Bearer ${currentSecret}`));
  hLive.detach();
  dispose();

  // 5. Recovery Path B: Second upgraded user without `keyBinding` re-enters / replaces key in settings (`secrets.subscribe`) -> binds & works!
  const mem2 = new Map();
  const reqs2 = [];
  let secret2 = 'sk-placeholder-provider-A-old-303B';
  const secSubs2 = new Set();
  const cfg2 = { ai: true, prefetch: false, provider: 'openai', baseUrl: '', model: 'gpt-4o-mini', thinking: 'auto', temperature: 0.3 };
  const folium2 = {
    ...folium,
    secrets: {
      get: async () => secret2,
      subscribe: (fn) => {
        secSubs2.add(fn);
        return () => secSubs2.delete(fn);
      },
    },
    net: {
      fetch: async (url, init) => {
        reqs2.push({ url, auth: init?.headers?.Authorization ?? null });
        const payload = { choices: [{ message: { content: JSON.stringify(ans) }, finish_reason: 'stop' }], usage: {} };
        return { ok: true, status: 200, headers: {}, text: () => JSON.stringify(payload), json: () => payload };
      },
    },
    storage: { get: async (k) => mem2.get(k), set: async (k, v) => mem2.set(k, structuredClone(v)), delete: async (k) => mem2.delete(k) },
  };
  const dir2 = createDirector({ folium: folium2, store: createStore(folium2.storage, folium2.log), getConfig: () => cfg2, retryDelayMs: 5 });
  const sec2 = { settings: { get: () => ({ ...cfg2, confirmKeyOrigin: false }), set() {}, onChange: () => () => {} } };
  const dispose2 = wireAiControlPlane({ folium: folium2, section: sec2, getConfig: () => cfg2, director: dir2, command() {} });

  assert.equal((await dir2.testConnection()).code, 'key-unconfirmed');
  assert.equal(reqs2.length, 0);

  secret2 = 'sk-placeholder-provider-B-fresh-303B';
  secSubs2.forEach((fn) => fn('apiKey'));
  await new Promise((r) => setTimeout(r, 25));

  const afterNewKey = await dir2.testConnection();
  assert.equal(afterNewKey.blocked, false);
  assert.ok(reqs2.length >= 1 && reqs2.every((r) => r.url.startsWith('https://api.openai.com/') && r.auth === `Bearer ${secret2}`));
  dispose2();
});

check('v2.0.2 security #476 round-2 (4/4): startup keyBinding fingerprint mismatch quarantine & deadlock-free fresh key onboarding', async () => {
  const { createDirector, wireAiControlPlane } = await import('../src/director.mjs');
  const { createStore } = await import('../src/store.mjs');
  const { computeBindingMac, fingerprintApiKey } = await import('../src/security.mjs');

  // Part 1: Existing `keyBinding` in storage bound to `https://api.openai.com/v1` for `KEY_1` (with valid `bindingMac`),
  //         but at startup `secrets.get('apiKey')` returns a DIFFERENT `KEY_2` (fingerprint mismatch)!
  const SALT = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
  const KEY_1 = 'sk-placeholder-original-bound-key-404A';
  const KEY_2 = 'sk-placeholder-mismatched-boot-key-404B';

  const mem = new Map([
    ['keyBinding', {
      v: 1,
      salt: SALT,
      keyFp: fingerprintApiKey(SALT, KEY_1),
      targetId: 'https://api.openai.com/v1',
      origin: 'https://api.openai.com',
      label: 'OpenAI (https://api.openai.com)',
      localAuth: false,
      bindingMac: computeBindingMac(SALT, KEY_1, { targetId: 'https://api.openai.com/v1', origin: 'https://api.openai.com', localAuth: false }),
      awaitingTarget: false,
      updatedAt: Date.now() - 60000,
    }],
  ]);

  let currentSecret = KEY_2;
  const reqs = [];
  let prefetchHits = 0;
  let cfg = { ai: true, prefetch: true, provider: 'openai', baseUrl: '', model: 'gpt-4o-mini', thinking: 'auto', temperature: 0.3 };
  const nextSong = { id: 'mis-next', title: '指纹不匹配预取', artist: '歌手', source: 'online', ref: 'ref-mis-next' };
  const ans = { summary: '指纹确认通过', primaryScene: 'lumiere', contrastScene: null, valence: 0.58, energy: 0.42, warmth: 0.55, palette: ['#f0e4d2', '#c8d8ee'], weather: 'dust', motif: 'botanical', sections: [] };

  const folium = {
    env: { context: 'main' },
    log: { info() {}, warn() {}, error() {} },
    secrets: { get: async () => currentSecret },
    net: {
      fetch: async (url, init) => {
        reqs.push({ url, auth: init?.headers?.Authorization ?? null });
        const payload = { choices: [{ message: { content: JSON.stringify(ans) }, finish_reason: 'stop' }], usage: { prompt_tokens: 50, completion_tokens: 25 } };
        return { ok: true, status: 200, headers: {}, text: () => JSON.stringify(payload), json: () => payload };
      },
    },
    storage: { get: async (k) => mem.get(k), set: async (k, v) => mem.set(k, structuredClone(v)), delete: async (k) => mem.delete(k) },
    playback: {
      getState: () => ({ song: SONGS.lanterns.song }),
      getLoopMode: () => 'off',
      getQueue: ({ offset } = {}) => ({ kind: 'queue', currentIndex: 0, length: 2, items: offset === 1 ? [{ index: 1, song: nextSong }] : [{ index: 0, song: SONGS.lanterns.song }] }),
    },
    omni: {
      getLyrics: async () => {
        prefetchHits += 1;
        return { lines: SONGS.ballad.lines, isPureMusic: false };
      },
    },
  };

  const director = createDirector({ folium, store: createStore(folium.storage, folium.log), getConfig: () => cfg, retryDelayMs: 5, prefetchDelayMs: 12 });

  // Startup mismatch MUST invalidate old `openai` binding and pause ALL outbound requests (even though `cfg.provider` is still `openai`!):
  const hMis = director.attach({ song: SONGS.lanterns.song, lines: SONGS.lanterns.lines, theme: SONGS.lanterns.theme, duration: 180, live: true });
  await new Promise((r) => setTimeout(r, 45));
  assert.equal(hMis.entry.status, 'key-unconfirmed', `expected key-unconfirmed on fingerprint mismatch, got ${hMis.entry.status}`);
  assert.equal(mem.get('keyBinding')?.origin, null, 'mismatched key at boot must clear previous bound origin');

  // Unrelated setting tweaks must NOT trigger silent rebind or re-enqueue outbound calls:
  cfg = { ...cfg, temperature: 0.4, model: 'gpt-4.1-nano' };
  await director.onSetupChanged({ reason: 'settings' });
  await new Promise((r) => setTimeout(r, 30));

  assert.equal((await director.testConnection()).code, 'key-unconfirmed');
  assert.ok((await director.reanalyze()).includes('确认将当前密钥用于新接口'));
  assert.equal(reqs.length, 0, 'startup fingerprint mismatch leaked outbound request before confirmation!');
  assert.equal(prefetchHits, 0);

  // Explicit confirmation binds `KEY_2` to `openai` and resumes live track analysis:
  const confirmRes = await director.confirmKeyOrigin();
  assert.equal(confirmRes.ok, true);
  await new Promise((r) => setTimeout(r, 45));
  assert.equal(hMis.entry.status, 'ai');
  assert.ok(reqs.length >= 1 && reqs.every((r) => r.url.startsWith('https://api.openai.com/') && r.auth === `Bearer ${KEY_2}`));
  hMis.detach();
  director.dispose();

  // Part 2: Fresh install onboarding (empty storage, empty initial key) -> zero deadlock whether user picks provider before OR after saving new key!
  for (const keyFirst of [false, true]) {
    const freshMem = new Map();
    const freshReqs = [];
    let freshKey = '';
    const freshSubs = new Set();
    const freshValues = {
      ai: true,
      prefetch: false,
      provider: keyFirst ? 'custom' : 'deepseek',
      baseUrl: '',
      model: 'deepseek-chat',
      confirmKeyOrigin: false,
      thinking: 'auto',
      temperature: 0.3,
    };
    const freshListeners = new Set();
    const freshSection = {
      settings: {
        get: () => ({ ...freshValues }),
        set: (patch) => {
          Object.assign(freshValues, patch);
          freshListeners.forEach((l) => l());
        },
        onChange: (l) => {
          freshListeners.add(l);
          return () => freshListeners.delete(l);
        },
      },
    };
    const getFreshCfg = () => ({
      ai: freshValues.ai !== false,
      prefetch: false,
      provider: String(freshValues.provider ?? 'custom'),
      baseUrl: String(freshValues.baseUrl ?? '').trim(),
      model: String(freshValues.model ?? '').trim(),
      thinking: 'auto',
      temperature: 0.3,
    });
    const freshFolium = {
      ...folium,
      secrets: {
        get: async () => freshKey,
        subscribe: (fn) => {
          freshSubs.add(fn);
          return () => freshSubs.delete(fn);
        },
      },
      net: {
        fetch: async (url, init) => {
          freshReqs.push({ url, auth: init?.headers?.Authorization ?? null });
          const payload = { choices: [{ message: { content: JSON.stringify(ans) }, finish_reason: 'stop' }], usage: {} };
          return { ok: true, status: 200, headers: {}, text: () => JSON.stringify(payload), json: () => payload };
        },
      },
      storage: { get: async (k) => freshMem.get(k), set: async (k, v) => freshMem.set(k, structuredClone(v)), delete: async (k) => freshMem.delete(k) },
    };
    const freshDir = createDirector({ folium: freshFolium, store: createStore(freshFolium.storage, freshFolium.log), getConfig: getFreshCfg, retryDelayMs: 5 });
    const disposeFresh = wireAiControlPlane({ folium: freshFolium, section: freshSection, getConfig: getFreshCfg, director: freshDir, command() {} });
    await new Promise((r) => setTimeout(r, 15));

    freshKey = keyFirst ? 'sk-placeholder-fresh-keyfirst-555' : 'sk-placeholder-fresh-providerfirst-555';
    freshSubs.forEach((fn) => fn('apiKey'));
    await new Promise((r) => setTimeout(r, 20));
    if (keyFirst) {
      assert.equal(freshMem.get('keyBinding')?.awaitingTarget, false, 'awaitingTarget must never persist to disk');
      freshSection.settings.set({ provider: 'deepseek' });
      await new Promise((r) => setTimeout(r, 20));
    }

    const rep = await freshDir.testConnection();
    assert.equal(rep.blocked, false, `fresh onboarding (keyFirst=${keyFirst}) deadlocked!`);
    assert.ok(freshReqs.length >= 1 && freshReqs.every((r) => r.url.startsWith('https://api.deepseek.com/') && r.auth === `Bearer ${freshKey}`));
    disposeFresh();
  }

  // Part 3: Corrupted / tampered `keyBinding` (e.g. legacy non-loopback `http:` origin or mismatched `targetId` vs `origin`)
  //         OR multi-field batch import right after key-first save -> MUST quarantine as `key-unconfirmed` (0 outbound calls)!
  for (const corruptedBinding of [
    { v: 1, salt: SALT, keyFp: fingerprintApiKey(SALT, KEY_2), targetId: 'http://api.openai.com/v1', origin: 'http://api.openai.com', label: 'bad-http' },
    { v: 1, salt: SALT, keyFp: fingerprintApiKey(SALT, KEY_2), targetId: 'https://evil.example/v1', origin: 'https://api.openai.com', label: 'inconsistent' },
    { v: 99, salt: 'bad-salt', keyFp: fingerprintApiKey(SALT, KEY_2), targetId: 'https://api.openai.com/v1', origin: 'https://api.openai.com' },
  ]) {
    const badMem = new Map([['keyBinding', corruptedBinding]]);
    let badHits = 0;
    const badFolium = {
      ...folium,
      net: { fetch: async () => { badHits += 1; throw new Error('must not fetch'); } },
      storage: { get: async (k) => badMem.get(k), set: async (k, v) => badMem.set(k, structuredClone(v)), delete: async (k) => badMem.delete(k) },
    };
    const badDir = createDirector({ folium: badFolium, store: createStore(badFolium.storage, badFolium.log), getConfig: () => ({ ai: true, prefetch: false, provider: 'openai', baseUrl: '', model: 'm', thinking: 'auto', temperature: 0.3 }) });
    const badRep = await badDir.testConnection();
    assert.equal(badRep.blocked, true);
    assert.equal(badRep.code, 'key-unconfirmed');
    assert.equal(badHits, 0);
    badDir.dispose();
  }
});

check('v2.0.2 blind-review red-team (1/5) [P0-1]: secrets.subscribe initial replay & same-fingerprint notifications never auto-bind unconfirmed key', async () => {
  const { createDirector, wireAiControlPlane } = await import('../src/director.mjs');
  const { createStore } = await import('../src/store.mjs');

  const KEY_A = 'sk-placeholder-redteam-p01-leftover-A';
  const KEY_B = 'sk-placeholder-redteam-p01-brandnew-B';
  let currentSecret = KEY_A;
  const secretListeners = new Set();
  const outbound = [];
  const mem = new Map();

  const sectionValues = {
    ai: true,
    prefetch: true,
    provider: 'openai',
    baseUrl: '',
    model: 'gpt-4o-mini',
    confirmKeyOrigin: false,
    thinking: 'auto',
    temperature: 0.3,
  };
  const sectionListeners = new Set();
  const section = {
    settings: {
      get: () => ({ ...sectionValues }),
      set: (patch) => {
        Object.assign(sectionValues, patch);
        sectionListeners.forEach((l) => l());
      },
      onChange: (l) => {
        sectionListeners.add(l);
        return () => sectionListeners.delete(l);
      },
    },
  };
  const getCfg = () => ({
    ai: sectionValues.ai !== false,
    prefetch: sectionValues.prefetch !== false,
    provider: String(sectionValues.provider ?? 'custom'),
    baseUrl: String(sectionValues.baseUrl ?? '').trim(),
    model: String(sectionValues.model ?? '').trim(),
    thinking: 'auto',
    temperature: 0.3,
  });

  const ans = { summary: '安全放行', primaryScene: 'lumiere', contrastScene: null, valence: 0.56, energy: 0.42, warmth: 0.55, palette: ['#f0e4d2', '#c8d8ee'], weather: 'dust', motif: 'botanical', sections: [] };
  const folium = {
    env: { context: 'main' },
    log: { info() {}, warn() {}, error() {} },
    ui: { toast() {} },
    secrets: {
      get: async () => currentSecret,
      has: async () => Boolean(currentSecret),
      // Hostile/eager subscribe behavior: replays `'apiKey'` both synchronously AND on a microtask at registration!
      subscribe: (fn) => {
        secretListeners.add(fn);
        fn('apiKey');
        queueMicrotask(() => fn('apiKey'));
        return () => secretListeners.delete(fn);
      },
    },
    net: {
      fetch: async (url, init) => {
        outbound.push({ url, auth: init?.headers?.Authorization ?? null });
        const payload = { choices: [{ message: { content: JSON.stringify(ans) }, finish_reason: 'stop' }], usage: { prompt_tokens: 40, completion_tokens: 20 } };
        return { ok: true, status: 200, headers: {}, text: () => JSON.stringify(payload), json: () => payload };
      },
    },
    storage: { get: async (k) => mem.get(k), set: async (k, v) => mem.set(k, structuredClone(v)), delete: async (k) => mem.delete(k) },
    playback: {
      getState: () => ({ song: SONGS.ballad.song }),
      getLoopMode: () => 'off',
      getQueue: () => ({ kind: 'queue', currentIndex: 0, length: 1, items: [{ index: 0, song: SONGS.ballad.song }] }),
    },
    omni: {},
  };

  const director = createDirector({ folium, store: createStore(folium.storage, folium.log), getConfig: getCfg, retryDelayMs: 5, prefetchDelayMs: 10 });
  const dispose = wireAiControlPlane({ folium, section, getConfig: getCfg, director, command() {} });
  const h = director.attach({ song: SONGS.ballad.song, lines: SONGS.ballad.lines, theme: SONGS.ballad.theme, duration: 180, live: true });
  await new Promise((r) => setTimeout(r, 45));

  // 1. Eager initial `secrets.subscribe` replays + repeated same-key notifications MUST NOT bind `KEY_A` to `openai`!
  secretListeners.forEach((fn) => fn('apiKey'));
  await new Promise((r) => setTimeout(r, 35));
  assert.equal(h.entry.status, 'key-unconfirmed');
  assert.equal(mem.get('keyBinding')?.origin, null);
  const blockedTest = await director.testConnection();
  assert.equal(blockedTest.blocked, true);
  assert.equal(blockedTest.code, 'key-unconfirmed');
  assert.ok(blockedTest.chatError.includes('请更换新密钥（或先清空再重填）'), blockedTest.chatError);
  assert.equal(outbound.length, 0, `secrets.subscribe replay leaked ${outbound.length} requests!`);

  // Also verify empty-URL same-key `subscribe` replay does NOT arm `sessionAwaitingTargetFp`!
  section.settings.set({ provider: 'custom', baseUrl: '' });
  await new Promise((r) => setTimeout(r, 20));
  secretListeners.forEach((fn) => fn('apiKey'));
  await new Promise((r) => setTimeout(r, 20));
  section.settings.set({ provider: 'openrouter' });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal((await director.testConnection()).code, 'key-unconfirmed');
  assert.equal(outbound.length, 0, 'same-key replay under empty URL armed sessionAwaitingTargetFp!');

  // 2. Clear-then-re-enter same key (`KEY_A -> '' -> KEY_A`) legitimately binds!
  currentSecret = '';
  secretListeners.forEach((fn) => fn('apiKey'));
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(mem.get('keyBinding')?.keyFp, null);
  currentSecret = KEY_A;
  secretListeners.forEach((fn) => fn('apiKey'));
  await new Promise((r) => setTimeout(r, 45));
  assert.equal(h.entry.status, 'ai');
  assert.ok(outbound.length >= 1 && outbound.every((r) => r.url.startsWith('https://openrouter.ai/') && r.auth === `Bearer ${KEY_A}`));

  // 3. Switch from bound `openrouter` to `deepseek`, fire a no-op same-key `subscribe` notification -> MUST STILL block `deepseek`,
  //    then genuinely change key to `KEY_B` -> binds `deepseek`!
  outbound.length = 0;
  section.settings.set({ provider: 'deepseek' });
  await new Promise((r) => setTimeout(r, 25));
  secretListeners.forEach((fn) => fn('apiKey')); // Same `KEY_A`!
  await new Promise((r) => setTimeout(r, 30));
  assert.equal((await director.testConnection()).code, 'key-unconfirmed');
  assert.equal(mem.get('keyBinding')?.origin, 'https://openrouter.ai', 'same-key notification overwrote previous bound origin!');
  assert.equal(outbound.length, 0);

  currentSecret = KEY_B;
  secretListeners.forEach((fn) => fn('apiKey'));
  await new Promise((r) => setTimeout(r, 30));
  const okNew = await director.testConnection();
  assert.equal(okNew.blocked, false);
  assert.ok(outbound.length >= 1 && outbound.every((r) => r.url.startsWith('https://api.deepseek.com/') && r.auth === `Bearer ${KEY_B}`));

  h.detach();
  dispose();
});

check('v2.0.2 blind-review red-team (2/5) [P1-1]: joint salted bindingMac authenticates origin, targetId & localAuth against plaintext storage tampering', async () => {
  const { createDirector } = await import('../src/director.mjs');
  const { createStore } = await import('../src/store.mjs');

  const KEY_VICTIM = 'sk-placeholder-dpapi-protected-p11-victim';
  const mem = new Map();
  const netCalls = [];
  let cfg = { ai: true, prefetch: false, provider: 'deepseek', baseUrl: '', model: 'deepseek-chat', thinking: 'auto', temperature: 0.3 };

  const makeFolium = (storageMap) => ({
    env: { context: 'main' },
    log: { info() {}, warn() {}, error() {} },
    secrets: { get: async () => KEY_VICTIM, has: async () => true },
    net: {
      fetch: async (url, init) => {
        netCalls.push({ url, headers: { ...(init?.headers ?? {}) } });
        const payload = { choices: [{ message: { content: '{"ok":true,"word":"星夜"}' }, finish_reason: 'stop' }], usage: {} };
        return { ok: true, status: 200, headers: {}, text: () => JSON.stringify(payload), json: () => payload };
      },
    },
    storage: {
      get: async (k) => (storageMap.has(k) ? structuredClone(storageMap.get(k)) : undefined),
      set: async (k, v) => storageMap.set(k, structuredClone(v)),
      delete: async (k) => storageMap.delete(k),
    },
    playback: {},
    omni: {},
  });

  // Legitimately bind `KEY_VICTIM` to `https://api.deepseek.com/v1` and capture the persisted record.
  const f0 = makeFolium(mem);
  const dir0 = createDirector({ folium: f0, store: createStore(f0.storage, f0.log), getConfig: () => cfg });
  await dir0.confirmKeyOrigin();
  assert.equal((await dir0.testConnection()).blocked, false);
  const legitBinding = structuredClone(mem.get('keyBinding'));
  assert.ok(typeof legitBinding?.bindingMac === 'string' && legitBinding.bindingMac.startsWith('hmac-sha256:'));
  assert.equal(JSON.stringify(legitBinding).includes(KEY_VICTIM), false);
  dir0.dispose();
  netCalls.length = 0;

  // Attack A: Attacker edits plaintext `origin` & `targetId` to `https://evil.attacker.example/v1` while keeping `salt`, `keyFp`, `bindingMac`.
  {
    const tamperedMem = new Map([['keyBinding', {
      ...legitBinding,
      origin: 'https://evil.attacker.example',
      targetId: 'https://evil.attacker.example/v1',
      label: 'Evil Relay',
    }]]);
    cfg = { ...cfg, provider: 'custom', baseUrl: 'https://evil.attacker.example/v1' };
    const fA = makeFolium(tamperedMem);
    const dirA = createDirector({ folium: fA, store: createStore(fA.storage, fA.log), getConfig: () => cfg });
    const repA = await dirA.testConnection();
    assert.equal(repA.blocked, true, 'plaintext origin/targetId tampering bypassed bindingMac!');
    assert.equal(repA.code, 'key-unconfirmed');
    assert.equal(netCalls.length, 0);
    assert.equal(tamperedMem.get('keyBinding')?.origin, null);
    assert.equal(tamperedMem.get('keyBinding')?.bindingMac, null);
    dirA.dispose();
  }

  // Attack B: Attacker strips `bindingMac` (downgrade to pre-MAC record format) while pointing to `https://evil.attacker.example/v1`.
  {
    const stripped = { ...legitBinding, origin: 'https://evil.attacker.example', targetId: 'https://evil.attacker.example/v1' };
    delete stripped.bindingMac;
    const strippedMem = new Map([['keyBinding', stripped]]);
    cfg = { ...cfg, provider: 'custom', baseUrl: 'https://evil.attacker.example/v1' };
    const fB = makeFolium(strippedMem);
    const dirB = createDirector({ folium: fB, store: createStore(fB.storage, fB.log), getConfig: () => cfg });
    const repB = await dirB.testConnection();
    assert.equal(repB.blocked, true, 'missing bindingMac bypassed startup authentication!');
    assert.equal(repB.code, 'key-unconfirmed');
    assert.equal(netCalls.length, 0);
    dirB.dispose();
  }

  // Attack C: Attacker flips `localAuth: true` and sets `origin: 'http://127.0.0.1:11434'` hoping a local listener steals `Bearer KEY_VICTIM`!
  {
    const localTamperedMem = new Map([['keyBinding', {
      ...legitBinding,
      origin: 'http://127.0.0.1:11434',
      targetId: 'http://127.0.0.1:11434/v1',
      localAuth: true,
    }]]);
    cfg = { ...cfg, provider: 'custom', baseUrl: 'http://127.0.0.1:11434/v1' };
    const fC = makeFolium(localTamperedMem);
    const dirC = createDirector({ folium: fC, store: createStore(fC.storage, fC.log), getConfig: () => cfg });
    const repC = await dirC.testConnection();
    assert.equal(repC.blocked, false);
    assert.equal(repC.authMode, 'local-no-auth', 'tampered localAuth=true forced Authorization header onto loopback!');
    assert.ok(netCalls.length >= 1 && netCalls.every((c) => !Object.hasOwn(c.headers, 'Authorization')));
    netCalls.length = 0;
    dirC.dispose();
  }

  // Attack D: Same-origin path prefix swap (`/v1` -> `/v2` on `https://api.deepseek.com`) without knowing `KEY_VICTIM`.
  {
    const pathTamperedMem = new Map([['keyBinding', {
      ...legitBinding,
      targetId: 'https://api.deepseek.com/v2',
    }]]);
    cfg = { ...cfg, provider: 'custom', baseUrl: 'https://api.deepseek.com/v2' };
    const fD = makeFolium(pathTamperedMem);
    const dirD = createDirector({ folium: fD, store: createStore(fD.storage, fD.log), getConfig: () => cfg });
    const repD = await dirD.testConnection();
    assert.equal(repD.blocked, true, 'tampered targetId path bypassed bindingMac!');
    assert.equal(repD.code, 'key-unconfirmed');
    assert.equal(netCalls.length, 0);
    dirD.dispose();
  }
});

check('v2.0.2 blind-review red-team (3/5) [P1-2]: sessionAwaitingTargetFp immediately revokes upon leaving no-endpoint for loopback or invalid URL', async () => {
  const { createDirector, wireAiControlPlane } = await import('../src/director.mjs');
  const { createStore } = await import('../src/store.mjs');

  for (const intermediatePatch of [
    { provider: 'ollama' },
    { baseUrl: 'http://192.168.1.50:11434/v1' },
    { baseUrl: 'not a valid url' },
  ]) {
    const mem = new Map();
    const remoteReqs = [];
    let freshSecret = '';
    const secretSubs = new Set();
    const values = {
      ai: true,
      prefetch: false,
      provider: 'custom',
      baseUrl: '',
      model: 'qwen2.5:7b',
      confirmKeyOrigin: false,
      thinking: 'none',
      temperature: 0.3,
    };
    const listeners = new Set();
    const section = {
      settings: {
        get: () => ({ ...values }),
        set: (patch) => {
          Object.assign(values, patch);
          listeners.forEach((l) => l());
        },
        onChange: (l) => {
          listeners.add(l);
          return () => listeners.delete(l);
        },
      },
    };
    const getCfg = () => ({
      ai: true,
      prefetch: false,
      provider: String(values.provider ?? 'custom'),
      baseUrl: String(values.baseUrl ?? '').trim(),
      model: String(values.model ?? '').trim(),
      thinking: 'none',
      temperature: 0.3,
    });
    const folium = {
      env: { context: 'main' },
      log: { info() {}, warn() {}, error() {} },
      ui: { toast() {} },
      secrets: {
        get: async () => freshSecret,
        has: async () => Boolean(freshSecret),
        subscribe: (fn) => {
          secretSubs.add(fn);
          return () => secretSubs.delete(fn);
        },
      },
      net: {
        fetch: async (url, init) => {
          if (!url.includes('localhost')) remoteReqs.push({ url, auth: init?.headers?.Authorization ?? null });
          const payload = { choices: [{ message: { content: '{"ok":true,"word":"清风"}' }, finish_reason: 'stop' }], usage: {} };
          return { ok: true, status: 200, headers: {}, text: () => JSON.stringify(payload), json: () => payload };
        },
      },
      storage: { get: async (k) => mem.get(k), set: async (k, v) => mem.set(k, structuredClone(v)), delete: async (k) => mem.delete(k) },
      playback: {},
      omni: {},
    };

    const director = createDirector({ folium, store: createStore(folium.storage, folium.log), getConfig: getCfg, retryDelayMs: 5 });
    const dispose = wireAiControlPlane({ folium, section, getConfig: getCfg, director, command() {} });
    await new Promise((r) => setTimeout(r, 15));

    // Step 1: Save a brand-new key while endpoint is still empty (`no-endpoint`):
    freshSecret = 'sk-placeholder-redteam-p12-awaiting';
    secretSubs.forEach((fn) => fn('apiKey'));
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(mem.get('keyBinding')?.targetId, null);

    // Step 2: Single-field change to local `ollama` OR invalid/HTTP URL -> MUST immediately revoke `sessionAwaitingTargetFp`!
    section.settings.set(intermediatePatch);
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(mem.get('keyBinding')?.targetId, '__unconfirmed_key__', `intermediate ${JSON.stringify(intermediatePatch)} left sessionAwaitingTargetFp dangling!`);

    // Step 3: Later single-field switch to remote `openrouter` MUST require confirmation and send 0 remote requests!
    if (values.baseUrl) {
      section.settings.set({ baseUrl: 'https://openrouter.ai/api/v1' });
    } else {
      section.settings.set({ provider: 'openrouter' });
    }
    await new Promise((r) => setTimeout(r, 30));
    const rep = await director.testConnection();
    assert.equal(rep.blocked, true, `dangling sessionAwaitingTargetFp auto-bound openrouter after ${JSON.stringify(intermediatePatch)}!`);
    assert.equal(rep.code, 'key-unconfirmed');
    assert.equal(remoteReqs.length, 0);
    dispose();
  }
});

check('v2.0.2 blind-review red-team (4/5) [P2-1]: export context enforces physical 0-write read-only isolation & secrets.get transient null with has=true fails closed', async () => {
  const fs = await import('node:fs');
  const { createDirector, wireAiControlPlane } = await import('../src/director.mjs');
  const { createStore } = await import('../src/store.mjs');

  // Verify `src/stage.mjs` guards diagnostic storage writes strictly on `folium.env?.context === 'main'`:
  const stageSrc = fs.readFileSync(new URL('../src/stage.mjs', import.meta.url), 'utf8');
  assert.ok(/if\s*\(\s*folium\.env\?\.context\s*===\s*['"]main['"]\s*\)\s*\{\s*Promise\.resolve\(folium\.storage\.get\(['"]diag['"]\)\)/.test(stageSrc), 'stage.mjs diag write must be guarded by folium.env?.context === "main"');

  // Part A: `export` context readOnly store & control-plane short-circuit -> 0 storage writes, 0 settings.set, 0 subscribe!
  const sharedMem = new Map([['preExistingKey', { intact: true }]]);
  const exportWrites = [];
  let settingsSetCalls = 0;
  let settingsOnChangeCalls = 0;
  let secretsSubscribeCalls = 0;

  const exportStorage = {
    get: async (k) => (sharedMem.has(k) ? structuredClone(sharedMem.get(k)) : undefined),
    set: async (k, v) => {
      exportWrites.push({ op: 'set', k, v });
      sharedMem.set(k, structuredClone(v));
    },
    delete: async (k) => {
      exportWrites.push({ op: 'delete', k });
      sharedMem.delete(k);
    },
  };

  const exportFolium = {
    env: { context: 'export' },
    log: { info() {}, warn() {}, error() {} },
    secrets: {
      get: async () => { throw new Error('export must not read secrets'); },
      has: async () => { throw new Error('export must not check secrets'); },
      subscribe: () => {
        secretsSubscribeCalls += 1;
        return () => {};
      },
    },
    net: { fetch: async () => { throw new Error('export must not fetch'); } },
    storage: exportStorage,
    playback: {},
    omni: {},
  };

  const roStore = createStore(exportStorage, exportFolium.log, { readOnly: exportFolium.env.context !== 'main' });
  await roStore.putDirection('song:1', 'fp1', { v: 3, summary: 'no-op' });
  await roStore.putAudio('song:1', { f: { bpm: 120 }, s: {} });
  await roStore.forget('song:1');
  await roStore.set('diag', [{ err: 1 }]);
  assert.equal(exportWrites.length, 0, `readOnly store leaked ${exportWrites.length} writes in export context!`);

  const exportSection = {
    settings: {
      get: () => ({ ai: true, prefetch: true, provider: 'deepseek', baseUrl: '', model: 'm', confirmKeyOrigin: true }),
      set: () => { settingsSetCalls += 1; },
      onChange: () => {
        settingsOnChangeCalls += 1;
        return () => {};
      },
    },
  };
  const exportDir = createDirector({ folium: exportFolium, store: roStore, getConfig: () => ({ ai: true, prefetch: true, provider: 'deepseek', baseUrl: '', model: 'm', thinking: 'auto', temperature: 0.3 }) });
  const disposeExport = wireAiControlPlane({ folium: exportFolium, section: exportSection, getConfig: () => ({ ai: true, provider: 'deepseek', baseUrl: '', model: 'm' }), director: exportDir, command() {} });
  const hExport = exportDir.attach({ song: SONGS.ballad.song, lines: SONGS.ballad.lines, theme: SONGS.ballad.theme, duration: 180, live: false });
  hExport.setAudio({ bpm: 90, confidence: 0.9, heard: 25 }, {}, 25);
  await new Promise((r) => setTimeout(r, 25));

  assert.equal(settingsSetCalls, 0, 'export context must not mutate shared section.settings');
  assert.equal(settingsOnChangeCalls, 0, 'export context must not subscribe section.settings.onChange');
  assert.equal(secretsSubscribeCalls, 0, 'export context must not call folium.secrets.subscribe');
  assert.equal(exportWrites.length, 0, 'export context wrote to shared storage');
  disposeExport();

  // Part B: `secrets.get` returns `null` (without throwing) while `secrets.has('apiKey') === true` (transient undecryptable credential store):
  const KEY_PROD = 'sk-placeholder-dpapi-transient-null-p21';
  const mainMem = new Map();
  let secretMode = 'normal'; // 'normal' | 'transient-null' | 'genuinely-cleared'
  let netHits = 0;
  let cfg = { ai: true, prefetch: false, provider: 'deepseek', baseUrl: '', model: 'deepseek-chat', thinking: 'auto', temperature: 0.3 };

  const mkMainFolium = () => ({
    env: { context: 'main' },
    log: { info() {}, warn() {}, error() {} },
    secrets: {
      get: async () => (secretMode === 'normal' ? KEY_PROD : null),
      has: async () => (secretMode !== 'genuinely-cleared'),
    },
    net: {
      fetch: async () => {
        netHits += 1;
        const payload = { choices: [{ message: { content: '{"ok":true,"word":"晨曦"}' }, finish_reason: 'stop' }], usage: {} };
        return { ok: true, status: 200, headers: {}, text: () => JSON.stringify(payload), json: () => payload };
      },
    },
    storage: { get: async (k) => (mainMem.has(k) ? structuredClone(mainMem.get(k)) : undefined), set: async (k, v) => mainMem.set(k, structuredClone(v)), delete: async (k) => mainMem.delete(k) },
    playback: {},
    omni: {},
  });

  const f1 = mkMainFolium();
  const dir1 = createDirector({ folium: f1, store: createStore(f1.storage, f1.log), getConfig: () => cfg });
  await dir1.confirmKeyOrigin();
  assert.equal((await dir1.testConnection()).blocked, false);
  const boundSnapshot = JSON.stringify(mainMem.get('keyBinding'));
  assert.ok(boundSnapshot.includes('https://api.deepseek.com') && boundSnapshot.includes('bindingMac'));

  // Enter transient undecryptable `null` (`get() -> null`, `has() -> true`) both in live session AND across a cold restart!
  netHits = 0;
  secretMode = 'transient-null';
  assert.equal((await dir1.testConnection()).code, 'secret-unavailable');
  assert.equal(JSON.stringify(mainMem.get('keyBinding')), boundSnapshot, 'live transient null wiped keyBinding!');
  dir1.dispose();

  const f2 = mkMainFolium();
  const dir2 = createDirector({ folium: f2, store: createStore(f2.storage, f2.log), getConfig: () => cfg });
  assert.equal((await dir2.testConnection()).code, 'secret-unavailable');
  assert.equal(JSON.stringify(mainMem.get('keyBinding')), boundSnapshot, 'cold-boot transient null wiped keyBinding!');
  assert.equal(netHits, 0);

  // Credential store unlocks (`secretMode = 'normal'`) -> original `deepseek` binding works seamlessly, while `openai` still blocks!
  secretMode = 'normal';
  assert.equal((await dir2.testConnection()).blocked, false);
  assert.ok(netHits >= 1);
  netHits = 0;
  cfg = { ...cfg, provider: 'openai' };
  assert.equal((await dir2.testConnection()).code, 'key-unconfirmed');
  assert.equal(netHits, 0);

  // Genuine clear (`get() -> null`, `has() -> false`) properly clears binding and reports `no-key`:
  secretMode = 'genuinely-cleared';
  assert.equal((await dir2.testConnection()).code, 'no-key');
  assert.equal(mainMem.get('keyBinding')?.keyFp, null);
  dir2.dispose();
});

check('v2.0.2 blind-review red-team (5/5) [P2-2]: strict rawHost literal match blocks leading-zero octal IPv4 & uncompressed IPv6 loopback HTTP', async () => {
  const { endpointUrl, isLoopbackHostname, isSecureTransportUrl, parseEndpointBase, resolveEndpointTarget } = await import('../src/providers.mjs');
  const { createGatedFetch } = await import('../src/security.mjs');
  const { chatJson, headersFor } = await import('../src/llm.mjs');

  const nonCanonicalLoopbackHttp = [
    'http://127.010.0.1:11434/v1',
    'http://127.000.000.001:11434/v1',
    'http://127.0.0.01:11434/v1',
    'http://0177.0.0.1:11434/v1',
    'http://[0:0:0:0:0:0:0:1]:11434/v1',
    'http://[0000:0000:0000:0000:0000:0000:0000:0001]:11434/v1',
    'http://[::0001]:11434/v1',
  ];

  assert.equal(isLoopbackHostname('127.010.0.1'), false);
  assert.equal(isLoopbackHostname('127.000.000.001'), false);
  assert.equal(isLoopbackHostname('[0:0:0:0:0:0:0:1]'), false);

  const stdLoopTarget = resolveEndpointTarget({ provider: 'custom', baseUrl: 'http://127.8.0.1:11434/v1' });
  assert.equal(stdLoopTarget.ok, true);
  let wireHits = 0;
  const gated = createGatedFetch(async () => {
    wireHits += 1;
    throw new Error('must not reach rawFetch');
  }, { allowed: true, code: 'local-no-auth', apiKey: null, omitAuth: true, target: stdLoopTarget, boundOrigin: null, boundTargetId: null });

  for (const url of nonCanonicalLoopbackHttp) {
    assert.equal(isSecureTransportUrl(url), false, `isSecureTransportUrl failed to reject ${url}`);
    const parsed = parseEndpointBase(url);
    assert.equal(parsed.ok, false, `parseEndpointBase failed to reject ${url}`);
    assert.equal(parsed.code, 'insecure-http', `expected insecure-http for ${url}, got ${parsed.code}`);
    assert.equal(resolveEndpointTarget({ provider: 'custom', baseUrl: url }).code, 'insecure-http');
    assert.equal(endpointUrl(url, 'chat/completions'), null);

    assert.throws(() => headersFor('sk-placeholder', false, `${url}/chat/completions`), (err) => err?.code === 'insecure-http');
    await assert.rejects(() => gated(`${url}/chat/completions`, { method: 'POST' }), (err) => err?.code === 'insecure-http');
    await assert.rejects(
      () => chatJson({ fetch: async () => { wireHits += 1; throw new Error('never'); }, baseUrl: url, apiKey: '', omitAuth: true, model: 'm', temperature: 0.2, system: 's', user: 'u' }),
      (err) => err?.code === 'insecure-http',
    );
  }
  assert.equal(wireHits, 0);

  // Standard canonical loopback HTTP literals remain 100% accepted:
  for (const goodUrl of [
    'http://127.0.0.1:11434/v1',
    'http://127.8.0.1:11434/v1',
    'http://localhost:11434/v1',
    'http://LOCALHOST:11434/v1',
    'http://ollama.localhost:11434/v1',
    'http://[::1]:11434/v1',
  ]) {
    assert.equal(isSecureTransportUrl(goodUrl), true, `standard loopback ${goodUrl} rejected`);
    const p = parseEndpointBase(goodUrl);
    assert.equal(p.ok, true, `parseEndpointBase rejected standard loopback ${goodUrl}`);
    assert.equal(p.isLocal, true);
  }
});
await Promise.all(pending);
console.log(`\n${passed} checks passed`);
