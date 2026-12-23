// The local reading of a song, used until (or instead of) the AI director:
// multi-lingual 5-scene archetype lexicons (ZH / EN / JA kanji + hiragana),
// structural prosody & cadence extraction, and harmonic-disambiguated audio
// tempo/loudness fusion (zero false double-time halving on upbeat or dark fast songs).

import { clamp } from './motion.mjs';
import { WIDE } from './lyrics.mjs';

export const SCENE_LEXICONS = {
  nebbia: [
    // 中文：雨夜、泪别、湿冷私密、失眠遗憾（剔除高歧义单字误伤）
    '雨夜', '下雨', '淋雨', '细雨', '雨停', '雨声', '窗外的雨', '眼泪', '泪水', '流泪', '落泪', '哭泣',
    '孤单', '孤独', '寂寞', '分手', '告别', '再见', '遗憾', '思念', '想念', '心碎', '心痛', '错过',
    '失去', '后悔', '难过', '悲伤', '冷风', '寒冬', '大雪', '飘雪', '雪夜', '车窗', '路灯', '街灯',
    '雾气', '打伞', '旧照', '失眠', '晚安', '回不去', '一个人', '空荡', '冷清', '凋零', '沉默', '叹息',
    '黑夜', '梦醒', '放手', '不再', '离别', '背影', '凄凉', '苦涩', '哽咽', '泪流',
    // 英文
    'rain', 'rainy', 'tears', 'cry', 'crying', 'lonely', 'alone', 'goodbye', 'heartbreak', 'broken',
    'miss you', 'missing', 'cold', 'winter', 'snow', 'window', 'midnight', 'sorrow', 'regret', 'fade',
    'empty', 'ache', 'pain', 'sigh', 'sadness', 'grief', 'farewell', 'memories', 'hurt',
    // 日文（汉字 + 平假名）
    '涙', 'なみだ', '泣い', '泣く', '雨の', '雨に', 'あめ', '雪', 'ゆき', '寂し', 'さみしい', 'さびしい',
    'さよなら', '別れ', 'わかれ', '切な', 'せつない', '悲し', 'かなしい', '孤独', '失っ', '戻れな',
    '寒い', 'さむい', '傘', '窓', '一人', 'ひとり', '痛み', 'いたい', 'つらい', '消え', '忘れられ',
  ],
  hanabi: [
    // 中文：烟花、盛夏、派对欢欣、奔跑闪耀
    '烟花', '花火', '烟火', '盛夏', '夏日', '夏天', '阳光', '开心', '快乐', '微笑', '笑颜', '笑声',
    '欢呼', '派对', '狂欢', '起舞', '跳舞', '奔跑', '自由', '青春', '甜蜜', '幸福', '闪耀', '灿烂',
    '发光', '心跳', '一起', '汽水', '海边', '沙滩', '庆祝', '干杯', '夏日祭', '耀眼', '雀跃', '告白',
    '气球', '恋爱', '嫁给', '晴朗', '热恋',
    // 英文
    'firework', 'summer', 'sunshine', 'happy', 'smile', 'party', 'dance', 'dancing', 'celebrate',
    'tonight', 'shine', 'shining', 'bright', 'sparkle', 'festival', 'sweet', 'jump', 'alive', 'young',
    'fun', 'joy', 'yeah', 'groove', 'electric', 'together', 'holiday', 'kiss', 'laugh', 'disco',
    // 日文（汉字 + 平假名/片假名）
    '花火', 'はなび', '夏', 'なつ', '笑顔', 'えがお', '太陽', 'たいよう', '輝い', '輝く', '踊ろ',
    '走ろ', '青春', 'ハッピー', '祭り', 'まつり', 'キラ', '最高', 'ドキドキ', '楽しい', 'たのしい', '弾け',
  ],
  lumiere: [
    // 中文：空灵、光束、梦境、温柔治愈、诗意花月
    '光芒', '微光', '星光', '月光', '月色', '银河', '梦境', '做梦', '温柔', '轻声', '晚风', '微风',
    '萤火', '花瓣', '樱花', '花开', '呼吸', '静静', '云端', '云朵', '纯白', '透明', '羽翼', '翅膀',
    '治愈', '守护', '依偎', '清晨', '黎明', '极光', '星空', '潮汐', '时光', '慢一点', '柔软', '湖畔',
    '红豆', '遇见', '月亮', '晴天', '摇篮', '纸灯',
    // 英文
    'light', 'glow', 'beam', 'dream', 'gentle', 'soft', 'whisper', 'breeze', 'moonlight', 'starlight',
    'angel', 'wings', 'float', 'bloom', 'petal', 'ethereal', 'halo', 'grace', 'warmth', 'lullaby',
    'dawn', 'peace', 'lantern', 'promise', 'river', 'tender', 'serene',
    // 日文（汉字 + 平假名）
    '光', 'ひかり', '月明かり', '星屑', 'ほし', '夢', 'ゆめ', '優し', 'やさしい', 'そっと', '風', 'かぜ',
    '桜', 'さくら', '花びら', '祈り', 'いのり', '静か', 'しずか', '透明', '羽', '雲', '朝焼け', '夜明け',
    '寄り添', '蛍', 'こころ', 'あい', 'すき',
  ],
  metaphor: [
    // 中文：冷峻反抗、暗夜燃烧、哲学秩序、都市异化、硬核说唱
    '燃烧', '毁灭', '反抗', '枷锁', '挣脱', '面具', '荒原', '深渊', '迷宫', '秩序', '法则', '真理',
    '虚无', '黑洞', '引力', '废墟', '钢铁', '子弹', '战火', '怒吼', '嘶吼', '谎言', '审判', '野兽',
    '棋局', '规则', '游戏', '王座', '冷血', '地下', '押韵', '破碎', '疯狂', '觉醒', '风暴', '撕裂',
    '暗夜', '霓虹', '陷阱', '欲望', '猎物',
    // 英文
    'burn', 'fire', 'rebel', 'chains', 'darkness', 'abyss', 'chaos', 'truth', 'system', 'machine',
    'steel', 'monster', 'fight', 'scream', 'rage', 'venom', 'blade', 'crown', 'empire', 'cipher',
    'hustle', 'underground', 'glitch', 'void', 'revolt', 'stack', 'savage', 'blood', 'shadow', 'trap',
    // 日文（汉字 + 平假名）
    '燃やせ', '壊せ', '鎖', '闇', 'やみ', '真実', '叫べ', 'さけべ', '戦い', 'たたかい', '嘘', 'うそ',
    '絶望', 'ぜつぼう', '革命', '支配', '刃', '衝動', '矛盾', '迷宮', '灰', '炎', '覚醒', '反逆', '夜に駆ける',
  ],
  diorama: [
    // 中文：宏大山海、史诗苍穹、远行命运、时代地平线
    '山海', '星海', '苍穹', '天际', '地平线', '飞翔', '翱翔', '远方', '征途', '史诗', '命运', '时代',
    '跨越', '奔赴', '风浪', '大海', '辽阔', '无垠', '城市', '穿越', '光年', '永恒', '英雄', '荣耀',
    '归途', '万丈', '辽远', '奇迹', '世界尽头', '长夜尽头', '启程', '星辰', '海阔天空', '倔强', '逆风',
    // 英文
    'epic', 'destiny', 'forever', 'fly high', 'soar', 'horizon', 'ocean', 'mountain', 'skyline',
    'universe', 'galaxy', 'eternal', 'journey', 'kingdom', 'glory', 'rise up', 'unstoppable', 'beyond',
    'legend', 'anthem', 'boundless', 'wake me up', 'higher', 'victory', 'world',
    // 日文（汉字 + 平假名）
    '空へ', 'そら', '彼方', 'かなた', '運命', 'うんめい', '永遠', 'えいえん', '旅立ち', '海原',
    '翼を広げ', '時代', '奇跡', 'きせき', '銀河', '未来へ', '越えて', '壮大', '地平線',
  ],
};

const EXTRA_SAD = [
  '泪', '哭', '伤心', '悲凉', '哀伤', '委屈', '无助', '荒凉', '凄美', '诀别', '挽留', '叹气',
  '忘不掉', '爱而不得', '泪目', 'sad', 'lost', 'gone', 'sorry', 'tragic', 'melancholy', 'blue',
  '泣', '哀し', 'わすれ',
];
const EXTRA_BRIGHT = [
  '笑脸', '喜悦', '欢快', '明朗', '晴空', '美好', '浪漫', '心动', '飞扬', '狂喜', '畅快',
  'free', 'fly', 'love story', 'wonderful', 'magic', 'golden', 'cheer', '明日', 'あした',
];
const CALM_WORDS = [
  '轻声', '慢慢', '安静', '静静', '温柔', '晚风', '微风', '呼吸', '入睡', '摇篮', '低语', '柔和',
  '静か', 'しずか', '優し', 'やさしい', 'そっと', 'soft', 'slow', 'quiet', 'gentle', 'breeze', 'calm', 'sleep', 'hush',
];
const INTENSE_WORDS = [
  '燃烧', '冲破', '炸裂', '狂飙', '怒吼', '嘶吼', '战斗', '沸腾', '引爆', '咆哮', '狂欢', '奔跑',
  '叫ぶ', '燃え', 'burn', 'loud', 'wild', 'shout', 'fight', 'rock', 'rhythm', 'boom', 'fire', 'explod', 'unstoppable',
];
const WARM_WORDS = [
  '阳光', '夏夜', '盛夏', '温暖', '暖阳', '金色', '黄昏', '夕阳', '灯火', '街灯', '晚霞', '篝火',
  '太陽', 'たいよう', '夏', '温も', 'ぬくもり', '朝焼け', 'sun', 'summer', 'warm', 'gold', 'glow', 'amber', 'lantern',
];
const COLD_WORDS = [
  '冰冷', '寒冷', '冷风', '冷清', '飘雪', '大雪', '寒冬', '冬天', '深蓝', '雨夜', '下雨', '黑夜', '冰霜',
  '冷た', '寒い', '夜空', '雪', '冬', 'cold', 'snow', 'winter', 'rain', 'ice', 'frost', 'midnight', 'abyss',
];

/** Imagery → the ambient element that draws it. */
const IMAGERY = {
  rain: ['下雨', '雨夜', '雨停', '细雨', '淋雨', '雨声', '雨滴', '雨', 'あめ', 'rain', 'rainy'],
  snow: ['飘雪', '大雪', '雪花', '雪夜', '寒冬', '冬天', '雪', 'ゆき', '冬', 'snow', 'winter', 'frost'],
  petals: ['樱花', '花瓣', '落花', '花开', '春天', '桜', 'さくら', '花びら', 'flower', 'bloom', 'petal', 'blossom'],
  stars: ['星光', '星空', '星辰', '银河', '宇宙', '月光', '月色', '夜空', '星屑', 'ほし', '月明かり', 'star', 'galaxy', 'moon', 'universe'],
  fireflies: ['萤火', '夏夜', '灯火', '纸灯', '蛍', 'firefly', 'fireflies', 'lantern'],
  embers: ['火焰', '燃烧', '灰烬', '余烬', '落叶', '晚秋', '炎', '灰', 'ember', 'ash', 'autumn', 'flame'],
};

const LATIN = /^[a-z' ]+$/;
const patternCache = new Map();
const patternOf = (word) => {
  if (!patternCache.has(word)) {
    const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    patternCache.set(word, LATIN.test(word) ? new RegExp(`\\b${escaped}`, 'g') : new RegExp(escaped, 'g'));
  }
  return patternCache.get(word);
};
const count = (text, words) => (text ? words.reduce((sum, word) => sum + (text.match(patternOf(word))?.length ?? 0), 0) : 0);

const countLatinWordSyllables = (word) => {
  const clean = word.toLowerCase().replace(/[^a-z]/g, '');
  if (!clean) return 0;
  if (clean.length <= 3) return 1;
  const trimmed = clean.replace(/(?:[^laeiouy]es|ed|[^laeiouy]e)$/, '').replace(/^y/, '');
  const groups = trimmed.match(/[aeiouy]{1,2}/g)?.length ?? 1;
  return clamp(groups, 1, 6);
};

/**
 * Estimates sung syllables in a lyric line: CJK ideographs/kana count 1.0 each;
 * Latin words use syllable-aware counting (~1.55 average, multi-syllable words 2–4)
 * so English upbeat pop ("celebrate together electric") is never misread as sparse ballad text.
 */
export const countSungSyllables = (text) => {
  const str = String(text ?? '');
  const latinWords = str.match(/[A-Za-zÀ-ɏ']+/g) ?? [];
  let latinUnits = 0;
  if (latinWords.length > 0) {
    let rawSyl = 0;
    for (const w of latinWords) rawSyl += countLatinWordSyllables(w);
    latinUnits = Math.max(latinWords.length * 1.55, rawSyl * 1.06);
  }
  const rest = str.replace(/[A-Za-zÀ-ɏ'\s\p{P}\p{S}]+/gu, '');
  let cjkUnits = 0;
  for (const ch of rest) {
    cjkUnits += /[\u3040-\u30ff]/u.test(ch) ? 0.66 : 1;
  }
  return cjkUnits + latinUnits;
};

/**
 * Zero-latency prosodic & structural cadence extraction from `analyzeLyrics` output.
 */
export const analyzeLyricCadence = (analysis) => {
  const sung = analysis?.sung ?? [];
  const paragraphs = (analysis?.paragraphs ?? []).filter((p) => p.kind !== 'credits');
  if (!sung.length) {
    return {
      avgDensity: 0,
      medianDensity: 0,
      peakParaDensity: 0,
      paraDensities: {},
      rapParaShare: 0,
      hasRapBurst: false,
      lineLenMean: 0,
      lineLenCV: 0,
      exclaimRate: 0,
      lingerRate: 0,
      punctTension: 0,
      verseChorusLyricDelta: 0,
      cjkPureShort: false,
      sungParaCount: 0,
      hasChorus: false,
      hasVerse: false,
    };
  }

  let totalSyllables = 0;
  let totalSec = 0;
  let exclaims = 0;
  let lingers = 0;
  let wideSum = 0;
  const lineLens = [];

  for (const item of sung) {
    const dur = Math.max(0.25, (item.end > item.start + 0.25 ? item.end : item.renderEnd) - item.start);
    const syl = countSungSyllables(item.text);
    totalSyllables += syl;
    totalSec += dur;
    exclaims += item.text.match(/[!！]/g)?.length ?? 0;
    lingers += (item.text.match(/[?？…]/g)?.length ?? 0) + (item.text.match(/\.{3,}/g)?.length ?? 0);
    wideSum += item.wide ?? 0;
    const visLen = Array.from(item.text.replace(/[\s\p{P}\p{S}]+/gu, '')).length;
    if (visLen > 0) lineLens.push(visLen);
  }

  const avgDensity = totalSec > 0 ? totalSyllables / totalSec : 3;
  const paraDensities = {};
  const densityList = [];
  const verseScores = [];
  const chorusScores = [];

  for (const p of paragraphs) {
    let pSyl = 0;
    let pSec = 0;
    let pExclaim = 0;
    const pTextParts = [];
    for (const idx of p.lines) {
      const it = analysis.items[idx];
      if (!it) continue;
      const dur = Math.max(0.45, (it.end > it.start + 0.25 ? it.end : it.renderEnd) - it.start);
      pSyl += countSungSyllables(it.text);
      pSec += dur;
      pExclaim += it.text.match(/[!！]/g)?.length ?? 0;
      pTextParts.push(it.text.toLowerCase());
    }
    const d = pSyl / Math.max(0.5, pSec);
    paraDensities[p.index] = d;
    densityList.push(d);

    const joined = pTextParts.join(' ');
    const highHits = count(joined, INTENSE_WORDS) + 0.6 * count(joined, SCENE_LEXICONS.hanabi) + 0.6 * count(joined, SCENE_LEXICONS.metaphor);
    const pIntensity = clamp((d - 1.8) / 4.8) * 0.52 + clamp(pExclaim / Math.max(1, p.lines.length)) * 0.24 + Math.tanh(highHits / 2.5) * 0.24;
    if (p.kind === 'chorus' || p.kind === 'lift') chorusScores.push(pIntensity);
    else if (p.kind === 'verse' || p.kind === 'intro') verseScores.push(pIntensity);
  }

  const sortedD = [...densityList].sort((a, b) => a - b);
  const medianDensity = sortedD.length ? sortedD[Math.floor(sortedD.length / 2)] : avgDensity;
  const peakParaDensity = sortedD.length ? sortedD[sortedD.length - 1] : avgDensity;
  const rapCount = densityList.filter((d) => d >= 5.2).length;
  const rapParaShare = paragraphs.length ? rapCount / paragraphs.length : 0;
  const hasRapBurst = peakParaDensity >= 5.2 && peakParaDensity - medianDensity >= 1.6;

  const lineLenMean = lineLens.length ? lineLens.reduce((a, b) => a + b, 0) / lineLens.length : 0;
  const lineLenVar = lineLens.length
    ? lineLens.reduce((s, v) => s + (v - lineLenMean) ** 2, 0) / lineLens.length
    : 0;
  const lineLenCV = lineLenMean > 0 ? Math.sqrt(lineLenVar) / lineLenMean : 0;

  const exclaimRate = exclaims / Math.max(1, sung.length);
  const lingerRate = lingers / Math.max(1, sung.length);
  const punctTension = clamp(exclaimRate * 0.85 - lingerRate * 0.35, -0.5, 1);

  const avgVerseScore = verseScores.length ? verseScores.reduce((a, b) => a + b, 0) / verseScores.length : 0.25;
  const maxChorusScore = chorusScores.length ? Math.max(...chorusScores) : avgVerseScore;
  const verseChorusLyricDelta = clamp(maxChorusScore - avgVerseScore, 0, 1);

  const avgWide = wideSum / Math.max(1, sung.length);
  const cjkPureShort = avgWide >= 0.85 && lineLenMean > 0 && lineLenMean <= 11;

  return {
    avgDensity,
    medianDensity,
    peakParaDensity,
    paraDensities,
    rapParaShare,
    hasRapBurst,
    lineLenMean,
    lineLenCV,
    exclaimRate,
    lingerRate,
    punctTension,
    verseChorusLyricDelta,
    cjkPureShort,
    sungParaCount: paragraphs.length,
    hasChorus: chorusScores.length > 0,
    hasVerse: verseScores.length > 0,
  };
};

/**
 * Computes weighted 5-scene lexicon hits & smooth `tanh(hits / 3.5)` saturation scores.
 * Weights: Title ×3.0, Folia Theme ×2.5, Extra summary ×2.5, Chorus/Lift ×1.6, Verse ×1.0.
 */
export const scoreSceneLexicons = ({ analysis = null, song = null, theme = null, extraText = '' } = {}) => {
  const titleText = String(song?.title ?? '').toLowerCase();
  const themeText = `${theme?.name ?? ''} ${theme?.description ?? ''}`.toLowerCase().trim();
  const summaryText = String(extraText ?? '').toLowerCase().trim();

  const chorusLines = [];
  const verseLines = [];
  if (analysis?.paragraphs?.length) {
    for (const p of analysis.paragraphs) {
      if (p.kind === 'credits') continue;
      const block = p.lines.map((idx) => analysis.items[idx]?.text ?? '').join('\n').toLowerCase();
      if (p.kind === 'chorus' || p.kind === 'lift') chorusLines.push(block);
      else verseLines.push(block);
    }
  } else if (analysis?.sung?.length) {
    verseLines.push(analysis.sung.map((it) => it.text).join('\n').toLowerCase());
  }
  const chorusText = chorusLines.join('\n');
  const verseText = verseLines.join('\n');

  const hits = {};
  const scores = {};
  let topScene = 'lumiere';
  let topVal = -1;
  let totalHits = 0;

  for (const [scene, words] of Object.entries(SCENE_LEXICONS)) {
    const h = 3.0 * count(titleText, words)
      + 2.5 * count(themeText, words)
      + 2.5 * count(summaryText, words)
      + 1.6 * count(chorusText, words)
      + 1.0 * count(verseText, words);
    hits[scene] = h;
    scores[scene] = Math.tanh(h / 3.5);
    totalHits += h;
    if (h > topVal) {
      topVal = h;
      topScene = scene;
    }
  }
  return { hits, scores, topScene: topVal > 0 ? topScene : null, totalHits };
};

/**
 * Harmonic-aware BPM disambiguation: uses `rhythm.mjs` `alternatives`, vocal syllable density,
 * loudness and `beatPunch` so true 125–155 BPM upbeat pop & dark rock/rap are NEVER blindly halved,
 * while genuine quiet slow ballads locked at double-time (~136–148 BPM) still fold cleanly to half.
 */
export const resolveAudioBpm = ({
  bpm,
  confidence = 0,
  alternatives = [],
  loudness = null,
  beatPunch = 0,
  density = 3,
  valence = 0.5,
  intenseScore = 0,
} = {}) => {
  if (!Number.isFinite(bpm) || bpm <= 0 || confidence < 0.4) return null;
  const alts = Array.isArray(alternatives) ? alternatives : [];
  const topStrength = alts[0]?.[1] ?? confidence;
  const hasHalfPeak = alts.some(([altBpm, str]) => Math.abs(altBpm - bpm * 0.5) / (bpm * 0.5) < 0.06 && str >= topStrength * 0.58);
  const hasDoublePeak = alts.some(([altBpm, str]) => Math.abs(altBpm - bpm * 2) / (bpm * 2) < 0.06 && str >= topStrength * 0.52);

  if (bpm >= 126) {
    const quietAudio = (loudness === null || loudness === undefined || loudness < 0.52) && (beatPunch ?? 0) < 0.5;
    const veryQuietAudio = loudness !== null && loudness !== undefined && loudness < 0.42 && (beatPunch ?? 0) < 0.35;
    const sparseVocal = density < 2.55
      || (density < 2.85 && hasHalfPeak)
      || (density < 2.75 && valence < 0.42 && intenseScore < 0.35)
      || (veryQuietAudio && hasHalfPeak && density < 3.25 && valence < 0.42 && intenseScore < 0.35);
    if (quietAudio && sparseVocal) return bpm / 2;
  } else if (bpm <= 68) {
    if (density >= 4.0 || (density >= 3.3 && hasDoublePeak) || ((beatPunch ?? 0) >= 0.52 && density >= 3.4)) {
      return bpm * 2;
    }
  }
  return bpm;
};

/**
 * `{ valence, energy, warmth, weather, motif, imagery, cadence, lexicons, bpmEff }`
 */
export const localMood = ({ analysis, song, theme, audio = null }) => {
  const cadence = analyzeLyricCadence(analysis);
  const lexicons = scoreSceneLexicons({ analysis, song, theme });

  const lyric = analysis.sung.map((item) => item.text).join('\n').toLowerCase();
  const themeText = `${theme?.name ?? ''} ${theme?.description ?? ''}`.toLowerCase();
  const title = String(song?.title ?? '').toLowerCase();
  const weightedCount = (words) => 3.0 * count(title, words) + 2.5 * count(themeText, words) + count(lyric, words);

  const sadSignal = lexicons.hits.nebbia * 1.05 + lexicons.hits.metaphor * 0.52 + weightedCount(EXTRA_SAD) + cadence.lingerRate * 1.8;
  const brightSignal = lexicons.hits.hanabi * 1.15 + lexicons.hits.lumiere * 0.42 + lexicons.hits.diorama * 0.45 + weightedCount(EXTRA_BRIGHT) + cadence.exclaimRate * 1.4;
  // Reduced prior denominator (+1.65 vs old +3.0) avoids squashing expressive lyrics into 0.50 mediocrity.
  let valence = clamp(0.5 + 0.48 * ((brightSignal - sadSignal) / (brightSignal + sadSignal + 1.65)), 0.05, 0.95);

  const calmHits = weightedCount(CALM_WORDS) + lexicons.hits.nebbia * 0.35 + lexicons.hits.lumiere * 0.3;
  const intenseHits = weightedCount(INTENSE_WORDS) + lexicons.hits.metaphor * 0.72 + lexicons.hits.hanabi * 0.58 + lexicons.hits.diorama * 0.42;
  const intenseScore = Math.tanh(intenseHits / 3.2);

  const density = cadence.avgDensity || 3;
  let energy = 0.2 + clamp((density - 1.75) / 4.6) * 0.5 + clamp(cadence.exclaimRate) * 0.14;
  if (cadence.rapParaShare >= 0.35 || cadence.hasRapBurst) energy += 0.14;
  energy += 0.14 * Math.tanh((intenseHits - calmHits) / 2.8);
  energy += Math.max(-0.08, (valence - 0.5) * 0.2);
  energy += cadence.verseChorusLyricDelta * 0.08;

  const intensity = theme?.animationIntensity;
  if (intensity === 'chaotic') energy += 0.1;
  if (intensity === 'calm') energy -= 0.09;
  // Wider dynamic range ([0.16..0.95]) instead of lifting all quiet ballads to >= 0.38.
  energy = clamp(0.16 + 0.86 * clamp(energy, 0.02, 0.96), 0.08, 0.95);

  const bpmEff = resolveAudioBpm({
    bpm: audio?.bpm,
    confidence: audio?.confidence ?? 0,
    alternatives: audio?.alternatives,
    loudness: audio?.loudness,
    beatPunch: audio?.beatPunch ?? 0,
    density,
    valence,
    intenseScore,
  });

  if (bpmEff) {
    const tempo = clamp((bpmEff - 64) / 86);
    const loud = audio.loudness === null || audio.loudness === undefined ? 0.5 : clamp((audio.loudness - 0.22) / 0.5);
    const punch = clamp(audio?.beatPunch ?? 0.35);
    const spreadBoost = clamp((audio?.loudnessSpread ?? 0) * 0.35, 0, 0.1);
    const audioEnergy = clamp(0.12 + 0.46 * tempo + 0.34 * loud + 0.12 * punch + spreadBoost);
    energy = clamp(0.42 * energy + 0.58 * audioEnergy, 0.08, 0.95);
    if (tempo >= 0.56 && (loud >= 0.54 || punch >= 0.5)) energy = Math.max(energy, valence >= 0.5 ? 0.72 : 0.68);
    if (valence < 0.4 && density < 2.65 && tempo < 0.28 && loud < 0.45) energy = Math.min(energy, 0.46);
  }

  let shade = 0;
  if (audio?.mode && audio.modeConfidence >= 0.3) shade = (audio.mode === 'major' ? 0.08 : -0.08) * audio.modeConfidence;
  if (Number.isFinite(audio?.trebleRatio) && Number.isFinite(audio?.bassRatio)) {
    shade += clamp((audio.trebleRatio - audio.bassRatio * 0.75) * 0.08, -0.04, 0.04);
  }
  valence = clamp(valence + shade, 0.05, 0.95);

  const warmHits = weightedCount(WARM_WORDS) + lexicons.hits.hanabi * 0.45 + lexicons.hits.lumiere * 0.25;
  const coldHits = weightedCount(COLD_WORDS) + lexicons.hits.nebbia * 0.45 + lexicons.hits.metaphor * 0.35;
  const warmth = clamp(0.5 + 0.32 * Math.tanh((warmHits - coldHits) / 2.8) + (valence - 0.5) * 0.34, 0.05, 0.95);

  const imagery = Object.entries(IMAGERY)
    .map(([w, words]) => [w, weightedCount(words)])
    .sort((a, b) => b[1] - a[1]);
  const [topWeather, topCount] = imagery[0];
  let weather;
  if (topCount >= 1.8) weather = topWeather;
  else if (valence < 0.38 && coldHits > warmHits + 1) weather = 'rain';
  else if (valence < 0.42) weather = 'dust';
  else if (valence > 0.62 && energy > 0.58) weather = 'dust';
  else weather = warmth > 0.55 ? 'fireflies' : 'dust';

  const motif = lexicons.hits.metaphor >= 2.2 && (energy >= 0.6 || cadence.rapParaShare >= 0.3)
    ? 'editorial'
    : weather === 'stars' || weather === 'rain' || weather === 'snow'
      ? 'celestial'
      : weather === 'petals' || weather === 'fireflies'
        ? 'botanical'
        : weather === 'embers' || energy >= 0.62
          ? 'geometric'
          : null;

  return {
    valence,
    energy,
    warmth,
    weather,
    motif,
    imagery: imagery.filter(([, n]) => n > 0).map(([name]) => name),
    cadence,
    lexicons,
    bpmEff,
  };
};
