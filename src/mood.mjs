// The local reading of a song, used until (or instead of) the AI director: how
// dark or bright, how still or intense, how cold or warm, and which imagery
// the words keep returning to. Inputs are the lyric, the title and Folia's own
// AI theme (its name and description, e.g. “雨夜思念”), which is free to read.

import { clamp } from './motion.mjs';

const SAD = ['泪', '哭', '痛', '伤', '孤单', '孤独', '寂寞', '离开', '分手', '再见', '告别', '遗憾', '回忆', '想念', '思念', '错过', '失去',
  '后悔', '心碎', '难过', '悲', '等待', '放手', '不再', '曾经', '叹', '苦', '碎', '散', '忘', '梦醒', '一个人', '空', '冷', '黑夜', '凋',
  '涙', '泣', '寂し', 'さよなら', '別れ', '悲し', '痛み', '切な', '消え',
  'lonely', 'cry', 'tears', 'goodbye', 'miss', 'alone', 'broken', 'sorry', 'lost', 'pain', 'hurt', 'gone', 'cold', 'regret', 'fade', 'empty', 'sad', 'heartbreak', 'shadow', 'sorrow', 'ache'];
const BRIGHT = ['笑', '快乐', '开心', '阳光', '自由', '飞', '跳', '奔跑', '梦想', '青春', '燃', '嗨', '耶', '幸福', '甜', '希望', '未来', '一起',
  '派对', '舞', '庆祝', '笑顔', '輝く', '走る', '夢', '明日',
  'happy', 'smile', 'sunshine', 'dance', 'party', 'free', 'fly', 'shine', 'yeah', 'fun', 'alive', 'tonight', 'together', 'jump', 'rise', 'higher', 'electric', 'victory', 'celebrate'];
const CALM = ['轻', '慢', '静', '温柔', '晚风', '安静', '呼吸', '睡', '摇篮', '静か', '優し', 'そっと', 'soft', 'slow', 'quiet', 'gentle', 'breeze', 'calm', 'sleep'];
const INTENSE = ['燃', '冲', '炸', '狂', '吼', '战', '叫ぶ', '燃え', 'burn', 'loud', 'wild', 'shout', 'fight', 'rock', 'rhythm'];
const WARM = ['阳光', '火', '夏', '暖', '金', '黄昏', '夕阳', '灯', '太陽', '夏', '温も', 'sun', 'summer', 'warm', 'gold', 'fire', 'glow'];
const COLD = ['冷', '雪', '冬', '蓝', '雨', '夜', '冰', '霜', '海', '冷た', '夜空', 'cold', 'snow', 'winter', 'blue', 'rain', 'ice', 'night'];

/** Imagery → the ambient element that draws it. */
const IMAGERY = {
  rain: ['雨', 'rain'],
  snow: ['雪', 'snow', '冬天', 'winter', '冬'],
  petals: ['花', '樱', '桜', 'flower', 'bloom', 'petal', 'blossom', '春天', '春'],
  stars: ['星', '银河', '宇宙', '月', '夜空', 'star', 'galaxy', 'moon', 'universe'],
  fireflies: ['萤', '蛍', '夏夜', 'firefly', 'fireflies', '灯火'],
  embers: ['火', '烟', '灰烬', '余烬', '落叶', '秋', '炎', 'fire', 'ember', 'ash', 'autumn'],
};

const LATIN = /^[a-z' ]+$/;
const patternCache = new Map();
const patternOf = (word) => {
  if (!patternCache.has(word)) {
    // Latin words match at a word start, so "sad" counts "sadness" and "cry" counts "crying".
    patternCache.set(word, LATIN.test(word) ? new RegExp(`\\b${word}`, 'g') : new RegExp(word, 'g'));
  }
  return patternCache.get(word);
};
const count = (text, words) => words.reduce((sum, word) => sum + (text.match(patternOf(word))?.length ?? 0), 0);

/**
 * `{ valence, energy, warmth, weather, imagery }`, each 0..1 but weather (an
 * ambient element name). `theme` is the Folia theme (may be null).
 */
export const localMood = ({ analysis, song, theme, audio = null }) => {
  const lyric = analysis.sung.map((item) => item.text).join('\n').toLowerCase();
  const themeText = `${theme?.name ?? ''} ${theme?.description ?? ''}`.toLowerCase();
  const title = String(song?.title ?? '').toLowerCase();
  // The title and the theme description say more per word than any one line: counted three times.
  const text = `${lyric}\n${themeText}\n${themeText}\n${themeText}\n${title}\n${title}\n${title}`;

  const sad = count(text, SAD);
  const bright = count(text, BRIGHT);
  // Shrunk toward neutral when the words say little: one sad word must not make a love song tragic.
  const valence = clamp(0.5 + 0.5 * ((bright - sad) / (bright + sad + 3)), 0.05, 0.95);

  // Energy from how densely the words are sung, exclamations and word choice.
  const singing = analysis.sung.reduce((sum, item) => sum + Math.max(0.2, item.end - item.start), 0);
  // Sung syllables, not characters: a CJK character is one, a Latin word about 1.3 (counting letters
  // made every English song read as energetic).
  const chars = analysis.sung.reduce((sum, item) => {
    const latinWords = item.text.match(/[A-Za-zÀ-ɏ']+/g)?.length ?? 0;
    const others = Array.from(item.text.replace(/[A-Za-zÀ-ɏ'\s]+/g, '')).length;
    return sum + others + latinWords * 1.3;
  }, 0);
  const density = singing > 0 ? chars / singing : 3;
  const exclaim = (lyric.match(/[!！]/g)?.length ?? 0) / Math.max(1, analysis.sung.length);
  let energy = 0.18 + clamp((density - 2) / 5) * 0.5 + clamp(exclaim) * 0.15;
  energy += 0.08 * Math.tanh((count(text, INTENSE) - count(text, CALM)) / 3);
  energy += (valence - 0.5) * 0.25;
  const intensity = theme?.animationIntensity;
  if (intensity === 'chaotic') energy += 0.1;
  if (intensity === 'calm') energy -= 0.1;
  // Calibrated on the M1 evaluation: lyrics alone read ~0.3 lower than the AI (which also knows
  // the songs) across all 28 songs, and quiet songs bottomed out at 0.05. A plain affine lift.
  energy = clamp(0.3 + 0.75 * clamp(energy, 0.05, 0.95), 0.05, 0.95);

  // What the song sounded like, when it has been heard: cross-check BPM against vocal density
  // to avoid double-time ballads reading as high-energy, then blend calibrated tempo & loudness.
  if (audio?.bpm && audio.confidence >= 0.4) {
    let bpm = audio.bpm;
    if ((valence < 0.45 && bpm >= 120) || (bpm >= 132 && density < 2.6)) bpm /= 2;
    else if (valence >= 0.45 && bpm <= 68 && density >= 4.2) bpm *= 2;
    const tempo = clamp((bpm - 65) / 90);
    const loud = audio.loudness === null || audio.loudness === undefined ? 0.5 : clamp((audio.loudness - 0.25) / 0.5);
    const audioEnergy = clamp(0.15 + 0.48 * tempo + 0.42 * loud);
    energy = clamp(0.42 * energy + 0.58 * audioEnergy, 0.05, 0.95);
    if (valence >= 0.5 && tempo >= 0.6 && loud >= 0.6) energy = Math.max(energy, 0.72);
    if (valence < 0.4 && density < 2.6 && tempo < 0.3) energy = Math.min(energy, 0.48);
  }
  let shade = 0;
  if (audio?.mode && audio.modeConfidence >= 0.3) shade = (audio.mode === 'major' ? 0.06 : -0.06) * audio.modeConfidence;

  const warmth = clamp(0.5 + 0.3 * Math.tanh((count(text, WARM) - count(text, COLD)) / 3) + (valence - 0.5) * 0.35, 0.05, 0.95);

  const imagery = Object.entries(IMAGERY)
    .map(([weather, words]) => [weather, count(text, words)])
    .sort((a, b) => b[1] - a[1]);
  const [topWeather, topCount] = imagery[0];
  let weather;
  if (topCount >= 2) weather = topWeather;
  else if (valence < 0.42) weather = 'dust';
  else if (valence > 0.62 && energy > 0.55) weather = 'dust';
  else weather = warmth > 0.55 ? 'fireflies' : 'dust';

  const motif = weather === 'stars' || weather === 'rain' || weather === 'snow'
    ? 'celestial'
    : weather === 'petals' || weather === 'fireflies'
      ? 'botanical'
      : weather === 'embers' || energy >= 0.65
        ? 'geometric'
        : null;

  return { valence: clamp(valence + shade, 0.05, 0.95), energy, warmth, weather, motif, imagery: imagery.filter(([, n]) => n > 0).map(([name]) => name) };
};
