// A song's "direction" (Protocol v3 — One-Song-One-Soul 1~2 Scene Auteur Edition):
// The AI director curates 1 primaryScene (+ at most 1 legal Gold Pair contrastScene)
// and per-paragraph staging once per song (cached; v1/v2 caches remain 100% compatible).
// Without AI or while waiting, the upgraded local mood + curator stands in immediately.

import { clamp } from './motion.mjs';
import { analyzeLyricCadence, analyzeRainAndComfort, localMood, resolveAudioBpm } from './mood.mjs';
import { normalizeText } from './lyrics.mjs';
import { curateSongLocal, deriveLegacyCuration, normalizeSceneAlias, sanitizeScenePair } from './curator.mjs';

export const DIRECTION_VERSION = 3;
export const MIN_DIRECTION_VERSION = 1;

export const SCENES = {
  center: '整组排字（均衡错落）：按句读排成一组，主词放大，克制、通用',
  stanza: '诗稿整页：全段沿页边线或交替留白排版，适合叙事、回忆、伤感主歌',
  vertical: '竖排整页：中文古风竖排从右往左、配稿纸竖格，适合安静伤感或中国风（只适合中文短句）',
  hero: '强对比冲击：主词放大到 3~5 倍作为视觉中心，适合副歌和情绪最满的地方',
  collage: '动感节奏编排：散布、大小交替、心象等高能量排法，只适合欢快有力的段落',
  whisper: '留白小诗：轻巧克制、大量留白，适合前奏、间奏、尾声、气口',
};
export const MOTIFS = {
  celestial: '星月宇宙：月相环、星座连线、行星环、珠串轨道，适合夜晚、思念、宇宙、遥远',
  botanical: '花草自然：花瓣曼陀罗、生命之花、柔和圆环，适合温柔、青春、季节、雨雪花木',
  geometric: '几何结构：刻度圆、套叠菱形、六边形、原子轨道，适合热血、都市、力量、节奏感强',
  editorial: '取景精密：取景框、雷达刻度、标尺几何，适合说唱、现代感、都市叙事、酷炫节拍',
};
export const STYLES = {
  auto: '自动：按歌曲速度和情绪自动混合整组排字',
  flowing: '流光 / 云阶：舒缓漂浮或阶梯错落，适合抒情、慢歌、留白感强的段落',
  shards: '心象碎片：逐字沿路径散开漂动，只适合快节奏、动感有力的段落',
  world: '浮名长卷：整段铺在大画布上镜头逐句飞跃，适合语速密集的说唱或快节奏主歌',
};
export const WEATHERS = {
  none: '无',
  dust: '浮尘：缓慢漂浮的光点，最百搭',
  rain: '雨丝：斜落的细雨，伤感、思念',
  snow: '飘雪：慢慢飘落，冷、安静、怀念',
  petals: '落花：飘落的花瓣，温柔、青春、告别',
  fireflies: '萤火：忽明忽暗的光点，夏夜、温柔、童年',
  embers: '余烬：向上飘升的火星，怀旧、燃尽、不舍',
  stars: '星空：闪烁的星和偶尔的流星，夜晚、遥远、孤独',
};
export const MOTIONS = {
  gentle: '静：字如墨晕开、柔焦渐清或轻漂浮现，演唱时仅微光呼吸，溶解与慢推转场，最适合伤感与静谧段落',
  lyrical: '抒：字轻盈升起、柔焦聚拢或平稳滑入，演唱时温润舒展，推拉与柔和转场，适合抒情与叙事',
  dramatic: '张力：快门切入锁死、景深扣焦与高锐度聚光切词，靠字号对比与 Z 轴景深视差制造悲壮、硬核说唱或蓄势高潮（零抖动不乱跳）',
  punchy: '燃：流光宽银幕滑移、琥珀追光扫掠与纵深微推镜，丝滑传递澎湃旋律节拍能量（零抖动不乱蹦），只适合真正欢快、热烈、高能副歌或爆发段',
};
export const MOTION_ALIASES = {
  gentle: 'gentle',
  lyrical: 'lyrical',
  dramatic: 'dramatic',
  punchy: 'punchy',
  静: 'gentle',
  抒: 'lyrical',
  烈: 'dramatic',
  张力: 'dramatic',
  燃: 'punchy',
};
export const normalizeMotion = (value) => {
  if (typeof value !== 'string') return null;
  const key = value.trim();
  return Object.hasOwn(MOTION_ALIASES, key) ? MOTION_ALIASES[key] : null;
};
export const ACCENTS = {
  sparkler: '线香花火：一点小小的火花噼啪作响，伤感歌的高潮和回忆最合适',
  fireworks: '烟花：在夜空绽放，只用于真正热烈欢快的段落',
};

const USE_ALIASES = {
  primary: 'primary',
  p: 'primary',
  主: 'primary',
  主场景: 'primary',
  contrast: 'contrast',
  c: 'contrast',
  副: 'contrast',
  辅: 'contrast',
  副场景: 'contrast',
};
export const normalizeSectionUse = (value) => {
  if (typeof value !== 'string') return null;
  const key = value.trim().toLowerCase();
  return Object.hasOwn(USE_ALIASES, key) ? USE_ALIASES[key] : null;
};

const SECTION_LABELS = { intro: '前奏后首段', verse: '主歌', lift: '推进', chorus: '副歌', breath: '气口', outro: '尾声' };

const clock = (seconds) => {
  const s = Math.max(0, Math.floor(Number(seconds) || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};
const clip = (text, max) => {
  const flat = String(text ?? '').replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
};

const SYSTEM = `你是顶级音乐影像（MV）视觉总导演。读懂一首歌的歌词情绪、节奏脉搏与段落结构后，按“一首歌一灵魂”原则为渲染器制定高度纯粹的电影分镜方向。只输出一个合法 JSON 对象，严禁任何解释或 Markdown 代码块包裹。

【一、一首歌一灵魂：五大场景选角宪法（最重要！）】
本引擎拥有 5 套鲜明的电影视觉体系，任何一首歌全曲只允许选 1 个主场景（primaryScene），或仅在主副歌/说唱段存在显著情绪反差时再配 1 个副高潮场景（contrastScene）——严禁一首歌混用 3 个及以上场景！
五大场景气质（严格区分温馨慢歌与凄冷悲歌，慢歌 ≠ 雾笺，慢歌更 ≠ 下雨！）：
- lumiere（绘光）：温馨/温柔/治愈/浪漫情歌/睡前晚安/慵懒微醺 R&B/平静怀旧慢歌/剧场吟唱；清澈丁达尔斜射光刃、十字星芒、剧场熄灯呼吸、高雅衬线体（凡基调温暖、柔和、治愈、浪漫或慵懒的慢歌，一律首选 lumiere！）。
- nebbia（雾笺）：仅限真正凄冷悲伤/失恋心碎/孤寂寒夜/明确雨雪慢歌；冷暖街灯散景、原位哈气白雾、清润宋体（严禁把普通慢歌、温馨情歌或仅提到“玻璃/车窗/夜晚”但无雨无悲痛的歌曲归入 nebbia！）。
- diorama（镜台）：宏大/史诗/山海/远行/阔步流行；2.5D 三层建筑透视门廊、Z 轴纵深穿廊、宽幕大字距仪式感。
- hanabi（花火）：欢快/明朗/盛夏/青春/派对/热血高能；暖金晚霞辉光、35mm 胶片边轨、垂直旋升、副歌踩拍烟花。
- metaphor（隐喻）：冷峻/暗黑摇滚/硬核说唱/工业电子/哲学解构；瑞士印刷巨字海报、费曼/星图精密草稿、无边玄墨浪潮、锐利黑体。

纯 1 场景 vs 1+1 黄金搭档铁律：
1. 纯度优先！若整首歌情绪统一、结构平缓、极度悲伤无爆发、全程欢快派对、或全程硬核说唱，务必令 contrastScene 为 null（全曲纯享 1 个场景，靠能量与版式变化表达起承转合）。
2. 仅当主歌与副歌/说唱段有明显戏剧反差时，才设置 contrastScene，且必须严格从以下 7 组黄金搭档中选择（禁止其他一切违和混搭！）：
   - nebbia -> lumiere（雨夜独白，副歌破云见光升华）
   - nebbia -> metaphor（压抑低吟，副歌摇滚撕裂或硬核说唱爆发）
   - lumiere -> diorama（空灵叙事，副歌推开宏大 2.5D 史诗长廊）
   - lumiere -> hanabi（温柔铺陈，副歌浪漫青春烟花绽放）
   - diorama -> hanabi（疾驰蓄势，副歌盛典烟花引爆）
   - diorama -> metaphor（都市穿行，副歌/说唱段玄墨冷峻爆裂）
   - lumiere -> metaphor（清冷抒情，中段突入硬核说唱或冷峻桥段）
3. 严禁 nebbia 与 hanabi 混搭，严禁 metaphor 与 hanabi 混搭，严禁主场景已是 hanabi 或 metaphor 时再配其他副场景。

【二、输出字段（严格遵守键名与取值范围）】
- summary：一句话（<= 24 字）精准点出情绪与画面意象，具文学感。
- primaryScene：5 选 1（nebbia / lumiere / diorama / hanabi / metaphor）。
- contrastScene：null，或上述 7 组中的 1 个合法副高潮场景。
- moodArc：一句话（<= 28 字）说明全曲起承转合的情绪弧线。
- valence：0~1 歌词真实情绪明暗（0 极悲，0.5 平静复杂，1 欢欣）。
- energy：0~1 整曲动态能量（0 极静，1 极炽烈）。
- warmth：0~1 光影色温（0 清冷，0.5 中性，1 暖阳灯火）。
- palette：2~4 个 #rrggbb 电影莫兰迪色（明度清透 L 62%~88%，和谐邻近色 + 至多 1 点睛色；严禁廉价荧光霓虹与脏暗泥黄）。
- weather：主氛围元素（none / dust / rain / snow / petals / fireflies / embers / stars）。
  铁律："rain" 严格仅限歌词明确写到下雨（如雨夜/雨声/淋雨/rain）或极度凄冷心碎悲歌（valence <= 0.30）且主场景为 nebbia 时使用！普通慢歌、温馨情歌、慵懒 R&B、怀旧歌及一切 lumiere/diorama/hanabi/metaphor 场景严禁填 "rain"（请按意境选 dust / stars / fireflies / petals），summary 也严禁无故脑补套用“雨夜独白/雨夜车窗”模板！
- motif：背景线描徽章风格（celestial / botanical / geometric / editorial；metaphor 仅用 editorial 或 geometric）。
- sections：数组，对应用户给出的每个段落 P：
  {"p": 段落编号, "use": "primary"或"contrast", "energy": 0~1, "motion": "gentle"|"lyrical"|"dramatic"|"punchy", "scene": "center"|"stanza"|"vertical"|"hero"|"collage"|"whisper", "weather": 氛围元素或点睛元素(sparkler/fireworks), "burst": 0~1, "keyword": "该段原样出现的核心实词"}
  规则：
  - use：contrastScene 为 null 时一律填 "primary"（可省略）；1+1 模式下仅高潮副歌或爆发说唱段填 "contrast"，前奏/主歌/气口/尾声一律 "primary"；
  - fireworks 点睛只允许出现在 hanabi 场景的高潮段！非 hanabi 场景高潮请用 sparkler 或加浓氛围元素；全曲点睛最多 2~3 段，非点睛段 burst 填 0；
  - 伤感安静曲（valence < 0.45 且 energy < 0.65）严禁 fireworks、collage、punchy；
  - keyword 必须是该段原样连续出现的意象/情绪实词（原文语言不翻译，中文优先 2~4 字，英文 1~2 词，禁虚词代词，无合适则 ""）。`;

/**
 * `{ system, user }` for one song, enriched with objective vocal prosody/rap cues
 * and measured local audio cues (BPM, key, beat punch, loudness dynamics).
 */
export const buildPrompt = ({ analysis, song, theme, duration, audio = null }) => {
  const rows = [
    `歌名：${clip(song?.title, 60) || '（未知）'}`,
    `歌手：${clip(song?.artist, 60) || '（未知）'}`,
  ];
  if (song?.album) rows.push(`专辑：${clip(song.album, 60)}`);
  if (theme?.description) rows.push(`播放器为这首歌生成的主题：${clip(theme.name, 20)}（${clip(theme.description, 120)}）`);
  if (duration > 0) rows.push(`时长：${clock(duration)}`);

  const cadence = analyzeLyricCadence(analysis);
  if (analysis.sung.length > 0) {
    const rapTag = cadence.hasRapBurst || cadence.rapParaShare >= 0.35 ? '，含高密说唱段' : '';
    const deltaTag = cadence.verseChorusLyricDelta >= 0.16 ? '副歌与主歌语速差显著' : '全曲语速起伏平缓';
    rows.push(`人声韵律：平均词密 ${cadence.avgDensity.toFixed(1)} 字/秒（峰值 ${cadence.peakParaDensity.toFixed(1)} 字/秒${rapTag}）；${deltaTag}`);
  }
  if (audio?.bpm && audio.confidence >= 0.4) {
    const bpmEff = resolveAudioBpm({
      bpm: audio.bpm,
      confidence: audio.confidence,
      alternatives: audio.alternatives,
      loudness: audio.loudness,
      beatPunch: audio.beatPunch ?? 0,
      density: cadence.avgDensity || 3,
      valence: 0.5,
      intenseScore: 0.5,
    }) ?? audio.bpm;
    const key = audio.key && audio.keyConfidence >= 0.4 ? `，${audio.key} ${audio.mode === 'minor' ? '小调' : '大调'}` : '';
    const punch = Number.isFinite(audio.beatPunch) && audio.beatPunch >= 0.55
      ? '，鼓点冲击较强'
      : (Number.isFinite(audio.beatPunch) && audio.beatPunch > 0 && audio.beatPunch < 0.3 ? '，轻鼓柔缓' : '');
    const spread = Number.isFinite(audio.loudnessSpread)
      ? (audio.loudnessSpread >= 0.22 ? '，段落响度起伏明显' : (audio.loudnessSpread < 0.12 ? '，全曲响度平稳' : ''))
      : '';
    rows.push(`本机音频实测：约 ${Math.round(bpmEff)} BPM${key}${punch}${spread}`);
  }

  rows.push('', '段落（P 编号，[] 里是本地按结构判断的段落类型，仅供参考）：');
  for (const paragraph of analysis.paragraphs) {
    if (paragraph.kind === 'credits') continue;
    const label = SECTION_LABELS[paragraph.kind] ?? paragraph.kind;
    const head = `P${paragraph.index} [${label}] ${clock(paragraph.start)}–${clock(paragraph.end)}`;
    if (paragraph.repeatOf !== undefined) {
      rows.push(`${head}（歌词同 P${paragraph.repeatOf}）`);
      continue;
    }
    rows.push(head);
    for (const index of paragraph.lines) rows.push(`  ${clip(analysis.items[index].text, 60)}`);
  }
  if (!analysis.sung.length) rows.push('（纯音乐，没有歌词：sections 给空数组）');
  return { system: SYSTEM, user: rows.join('\n') };
};

const HEX = /^#[0-9a-f]{6}$/i;
const unit = (value) => (value === null || value === undefined || value === '' || !Number.isFinite(Number(value)) ? null : clamp(Number(value)));
const ownKey = (vocab, value) => (typeof value === 'string' && Object.hasOwn(vocab, value) ? value : null);

/* A keyword is kept only when it is really in the paragraph's lyric. */
const keywordIn = (paragraph, analysis, raw) => {
  const word = String(raw ?? '').trim().replace(/^["'“”‘’「」]+|["'“”‘’「」]+$/g, '');
  if (!word || Array.from(word).length > 24) return '';
  const target = normalizeText(word);
  if (target.length < 1) return '';
  const hit = paragraph.lines.some((index) => normalizeText(analysis.items[index].text).includes(target));
  return hit ? word : '';
};

/**
 * Validates, normalizes and clamps an AI v3 (or cached v1/v2) direction:
 * - Normalizes Chinese/English scene aliases (`花火` -> `hanabi`);
 * - Silently remediates illegal scene pairs (`nebbia + hanabi`) via `sanitizeScenePair`;
 * - Automatically falls back to `deriveLegacyCuration` when a weak model or v1/v2 JSON omits `primaryScene`;
 * - Drops `use` on pure 1-scene songs to protect the 1 MB storage cap.
 */
export const validateDirection = (json, analysis) => {
  if (!json || typeof json !== 'object') throw new Error('不是 JSON 对象');
  const valence = unit(json.valence);
  const energy = unit(json.energy);
  if (valence === null || energy === null) throw new Error('缺少 valence 或 energy');
  const warmth = unit(json.warmth) ?? 0.5;
  const palette = (Array.isArray(json.palette) ? json.palette : [])
    .map((color) => String(color).trim())
    .filter((color) => HEX.test(color))
    .slice(0, 4);
  const weather = ownKey(WEATHERS, json.weather);
  const motif = ownKey(MOTIFS, json.motif);
  const summary = String(json.summary ?? '').replace(/\s+/g, ' ').trim().slice(0, 40);
  const moodArc = String(json.moodArc ?? '').replace(/\s+/g, ' ').trim().slice(0, 48);

  const sections = [];
  for (const raw of Array.isArray(json.sections) ? json.sections : []) {
    const p = Number.parseInt(raw?.p ?? String(raw?.P ?? '').replace(/^P/i, ''), 10);
    const paragraph = analysis.paragraphs[p];
    if (!paragraph || paragraph.kind === 'credits' || sections.some((s) => s.p === p)) continue;
    const scene = ownKey(SCENES, raw?.scene);
    const style = ownKey(STYLES, raw?.style);
    const secWeather = ownKey(WEATHERS, raw?.weather) ?? ownKey(ACCENTS, raw?.weather);
    const rawUse = normalizeSectionUse(raw?.use);
    const safeUse = (paragraph.kind === 'intro' || paragraph.kind === 'breath' || paragraph.kind === 'outro')
      ? 'primary'
      : rawUse;
    sections.push({
      p,
      ...(safeUse ? { use: safeUse } : {}),
      energy: unit(raw?.energy),
      motion: normalizeMotion(raw?.motion),
      scene,
      style,
      weather: secWeather,
      burst: unit(raw?.burst),
      keyword: keywordIn(paragraph, analysis, raw?.keyword),
    });
  }

  const rawPrimary = normalizeSceneAlias(json.primaryScene);
  const rawContrast = normalizeSceneAlias(json.contrastScene);
  let primaryScene;
  let contrastScene;

  const rainComfort = analyzeRainAndComfort({ analysis, summary, moodArc });
  if (rawPrimary) {
    const cadence = analyzeLyricCadence(analysis);
    const pair = sanitizeScenePair(rawPrimary, rawContrast, { valence, energy, warmth, motif, summary, moodArc }, {
      hasRap: cadence.hasRapBurst || cadence.rapParaShare >= 0.35,
      hasHighPeak: sections.some((s) => (s.energy ?? 0) >= 0.68),
      analysis,
      rainComfort,
    });
    primaryScene = pair.primaryScene;
    contrastScene = pair.contrastScene;
  } else {
    const derived = deriveLegacyCuration(
      { summary, moodArc, valence, energy, warmth, weather, motif, sections },
      analysis,
    );
    primaryScene = derived.primaryScene;
    contrastScene = derived.contrastScene;
  }

  const allowRain = primaryScene === 'nebbia' && (
    rainComfort.hasExplicitRain
    || (valence <= 0.3 && warmth <= 0.38 && rainComfort.hasGriefSignal)
  );
  const safeSongWeather = weather === 'rain' && !allowRain
    ? (warmth >= 0.54 ? 'fireflies' : (motif === 'celestial' ? 'stars' : 'dust'))
    : weather;

  // Storage hygiene: omit `use` field completely on Pure 1-scene directions, and clamp invalid fireworks/rain on incompatible scenes.
  for (const sec of sections) {
    if (!contrastScene) {
      delete sec.use;
    } else if (!sec.use) {
      const para = analysis.paragraphs[sec.p];
      sec.use = (para?.kind === 'chorus' || sec.scene === 'hero' || sec.scene === 'collage') ? 'contrast' : 'primary';
    }
    const targetScene = sec.use === 'contrast' && contrastScene ? contrastScene : primaryScene;
    if (sec.weather === 'fireworks' && targetScene !== 'hanabi') {
      sec.weather = (valence < 0.45 && energy < 0.65) || targetScene === 'lumiere' || targetScene === 'nebbia'
        ? 'sparkler'
        : (safeSongWeather ?? 'dust');
    } else if (sec.weather === 'rain' && (targetScene !== 'nebbia' || !allowRain)) {
      sec.weather = targetScene === 'diorama' ? 'stars' : (safeSongWeather ?? 'dust');
    }
  }

  return {
    v: DIRECTION_VERSION,
    src: 'ai',
    summary,
    ...(moodArc ? { moodArc } : {}),
    primaryScene,
    contrastScene,
    valence,
    energy,
    warmth,
    palette: palette.length >= 2 ? palette : [],
    weather: safeSongWeather,
    motif,
    sections,
  };
};

/** The direction without AI: the upgraded local mood + Pure-First 5-scene curation. */
export const localDirection = ({ analysis, song, theme, audio = null, curationDepth = 'auto' }) => {
  const mood = localMood({ analysis, song, theme, audio });
  const curation = curateSongLocal(analysis, mood, audio, { song, theme, curationDepth });
  return {
    v: DIRECTION_VERSION,
    src: 'local',
    summary: '',
    primaryScene: curation.primaryScene,
    contrastScene: curation.contrastScene,
    curation,
    valence: mood.valence,
    energy: mood.energy,
    warmth: mood.warmth,
    palette: [],
    weather: mood.weather,
    motif: mood.motif ?? null,
    sections: [],
  };
};
