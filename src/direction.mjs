// A song's "direction": how it feels and how each paragraph should be staged.
// The AI director writes one per song (one call, cached); the local reading in
// mood.mjs stands in when there is no AI, no network, or while the call runs.
// The planner (plan.mjs) turns a direction into the exact scene schedule, so a
// direction only names choices from fixed vocabularies and never draws anything.

import { clamp } from './motion.mjs';
import { localMood } from './mood.mjs';
import { normalizeText } from './lyrics.mjs';

export const DIRECTION_VERSION = 2;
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

const SECTION_LABELS = { intro: '前奏后首段', verse: '主歌', lift: '推进', chorus: '副歌', breath: '气口', outro: '尾声' };

const clock = (seconds) => {
  const s = Math.max(0, Math.floor(Number(seconds) || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};
const clip = (text, max) => {
  const flat = String(text ?? '').replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
};
const list = (vocab) => Object.entries(vocab).map(([key, text]) => `  - ${key}：${text}`).join('\n');

const SYSTEM = `你是高级音乐影像（MV）与平面排版视觉导演。读懂一首歌的词意、情绪暗流与段落起伏后，为渲染器写一份克制、有电影感的分镜方向。只输出一个 JSON 对象，不要任何解释或 Markdown 包裹。

字段（严格遵守键名与取值范围）：
- summary：一句话（不超过 24 字）精准点出这首歌的核心情绪与画面意象，有文学感，避免空洞套话。
- valence：0~1，歌词真实情绪明暗。0 极度悲伤破碎，0.45 惆怅克制，0.55 平静温暖，1 明亮欢欣。
- energy：0~1，整首歌的动态能量。0 极静谧，1 极炽烈。
- warmth：0~1，整体光影色温。0 清冷月色/雨雪，0.5 中性，1 暖阳/夕照/灯火。
- palette：2~4 个 #rrggbb 十六进制色，用于氛围粒子与极细装饰。遵循“电影胶片莫兰迪调色法则”：
  - 主色与辅色必须在色相上彼此和谐（同类色或低饱和邻近色 + 至多 1 个克制点睛色），明度保持清透（L 约 62%~88%）；
  - 严禁廉价荧光霓虹色（如 #ff00ff、#00ffff、#00ff00）与浑浊暗泥色/脏土黄（如深褐 #7a5533、暗土黄 #997733）；
  - 伤感冷歌偏向月白、雾蓝、淡靛、银灰；怀旧暖歌偏向象牙纸白、柔杏金、浅陶粉；只有高能欢快燃曲才适度提高饱和度，仍须像晚霞与电影灯光般协调，不要彩虹糖拼盘。
- weather：整首歌的主氛围元素，从下面选一个：
${list(WEATHERS)}
- motif：整首歌背景水印线描的意象风格，从下面选一个：
${list(MOTIFS)}
- sections：数组。对用户给出的每个段落 P 各给一项：{"p": 段落编号, "energy": 0~1 这一段的能量, "motion": 动态风格, "scene": 版式, "style": 镜头语言偏好, "weather": 这一段的元素, "burst": 0~1 点睛火花强度, "keyword": 这一段最具画面感的核心词}
  motion 从下面选：
${list(MOTIONS)}
  scene 从下面选：
${list(SCENES)}
  style 可选，从下面选（不确定填 auto）：
${list(STYLES)}
  weather 可以沿用整首的元素，也可以选下面的点睛元素：
${list(ACCENTS)}
  点睛元素务必留白省用：全曲最多 2~3 个段落用 sparkler 或 fireworks（只给副歌或最高潮），其余保持氛围元素；burst 仅在 sparkler/fireworks 时非 0，其他填 0。
  keyword 选词铁律：
  - 必须是该段歌词里原样连续出现的词，使用原文语言（绝不翻译）；
  - 优先挑最具诗意、具象画面或情绪重锤的【实词/意象词】（中文严格优先 2~4 字，如“雨停”“长巷”“烟花”“明天”；英文优先 1~2 个核心实词，如“lanterns”“glow”“fireworks”）；
  - 严禁挑选虚词、代词、助词或平庸口语连接词（如“你的”“我们的”“会不会”“然后”“just”“and the”），也不要挑超过 5 字的半句；若整段无合适焦点词则留空字符串 ""。

导演美学原则：
1. 情绪以歌词内核为准：旋律轻快但词意悲凉（强颜欢笑、遗憾告别）时，压低 valence（< 0.42）而保留适度 energy。
2. 伤感与安静铁律（valence < 0.45 且 energy < 0.65）：严禁使用 fireworks、collage、shards 和 punchy；高潮克制地通过 hero 大字比例、dramatic/lyrical 柔光呼吸、sparkler（线香花火）或加浓雨雪来传达撕裂与不舍。
3. 电影剪辑级起承转合（呼吸感 > 堆砌感）：
   - 前奏/首段主歌以 whisper、stanza 或 vertical（仅限中文短句古风/抒情）沉静铺垫，motion 用 gentle；
   - 推进段（lift）或第一遍副歌开始展开（center / hero），motion 升一级；
   - 桥段或气口（breath）果断收束留白（whisper + gentle），为终极高潮蓄力；
   - 最后一次副歌给全曲最饱满的视觉重心（hero / collage + 点睛火花），尾声（outro）回归 whisper / stanza 与 gentle 余韵散场。
4. 相邻段落尽量避免重复同一 scene；重复出现的副歌可在首次与终次拉开能量层次（首副克制、终副最满）。
5. 留白是最高级的镜头语言，绝不让每一段都塞满特效。`;

/**
 * `{ system, user }` for one song. Paragraph numbers are the analysis' paragraph
 * indexes; credits are left out; a repeated paragraph is shown once and referenced.
 */
export const buildPrompt = ({ analysis, song, theme, duration, audio = null }) => {
  const rows = [
    `歌名：${clip(song?.title, 60) || '（未知）'}`,
    `歌手：${clip(song?.artist, 60) || '（未知）'}`,
  ];
  if (song?.album) rows.push(`专辑：${clip(song.album, 60)}`);
  if (theme?.description) rows.push(`播放器为这首歌生成的主题：${clip(theme.name, 20)}（${clip(theme.description, 120)}）`);
  if (duration > 0) rows.push(`时长：${clock(duration)}`);
  if (audio?.bpm && audio.confidence >= 0.4) {
    const key = audio.key && audio.keyConfidence >= 0.4 ? `，${audio.key} ${audio.mode === 'minor' ? '小调' : '大调'}` : '';
    rows.push(`本机听出的音频特征：约 ${Math.round(audio.bpm)} BPM${key}（自动估算，可能有半拍或倍拍误差）`);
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
  // 24: two English words ("summertime sadness") are often longer than 16 characters.
  if (!word || Array.from(word).length > 24) return '';
  const target = normalizeText(word);
  if (target.length < 1) return '';
  const hit = paragraph.lines.some((index) => normalizeText(analysis.items[index].text).includes(target));
  return hit ? word : '';
};

/**
 * Checks and clamps a model's answer. Throws when the song-level reading is
 * missing (nothing usable); drops any section field outside the vocabularies.
 */
export const validateDirection = (json, analysis) => {
  if (!json || typeof json !== 'object') throw new Error('不是 JSON 对象');
  const valence = unit(json.valence);
  const energy = unit(json.energy);
  if (valence === null || energy === null) throw new Error('缺少 valence 或 energy');
  const palette = (Array.isArray(json.palette) ? json.palette : [])
    .map((color) => String(color).trim())
    .filter((color) => HEX.test(color))
    .slice(0, 4);
  const motif = ownKey(MOTIFS, json.motif);
  const sections = [];
  for (const raw of Array.isArray(json.sections) ? json.sections : []) {
    const p = Number.parseInt(raw?.p ?? String(raw?.P ?? '').replace(/^P/i, ''), 10);
    const paragraph = analysis.paragraphs[p];
    if (!paragraph || paragraph.kind === 'credits' || sections.some((s) => s.p === p)) continue;
    const scene = ownKey(SCENES, raw?.scene);
    const style = ownKey(STYLES, raw?.style);
    const weather = ownKey(WEATHERS, raw?.weather) ?? ownKey(ACCENTS, raw?.weather);
    sections.push({
      p,
      energy: unit(raw?.energy),
      motion: normalizeMotion(raw?.motion),
      scene,
      style,
      weather,
      burst: unit(raw?.burst),
      keyword: keywordIn(paragraph, analysis, raw?.keyword),
    });
  }
  return {
    v: DIRECTION_VERSION,
    src: 'ai',
    summary: String(json.summary ?? '').replace(/\s+/g, ' ').trim().slice(0, 40),
    valence,
    energy,
    warmth: unit(json.warmth) ?? 0.5,
    palette: palette.length >= 2 ? palette : [],
    weather: ownKey(WEATHERS, json.weather),
    motif,
    sections,
  };
};

/** The direction without AI: the local mood, no per-section choices (the planner decides). */
export const localDirection = ({ analysis, song, theme, audio = null }) => {
  const mood = localMood({ analysis, song, theme, audio });
  return {
    v: DIRECTION_VERSION,
    src: 'local',
    summary: '',
    valence: mood.valence,
    energy: mood.energy,
    warmth: mood.warmth,
    palette: [],
    weather: mood.weather,
    motif: mood.motif ?? null,
    sections: [],
  };
};
