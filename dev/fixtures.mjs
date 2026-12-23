// Test songs for the harness. The lyrics are written for this project (no real
// songs), shaped like real ones: credits at the top, verses, a repeated chorus
// only partly tagged by the "source", a long instrumental break, an outro.

const build = ({ id, title, artist, duration, bpm, lines, tagged = [], theme, ai }) => {
  const rows = lines.map(([start, text], i) => {
    const next = lines[i + 1]?.[0] ?? duration;
    const end = Math.min(next - 0.35, start + Math.max(1.6, Array.from(text).length * 0.32 + 0.8));
    const tokens = /[⺀-鿿]/u.test(text)
      ? Array.from(text).map((char) => char)
      : text.split(/(?<=\s)/);
    const visible = tokens.filter((tok) => tok.trim()).length || 1;
    let cursor = start;
    const step = (end - start) / visible;
    const words = [];
    for (const token of tokens) {
      if (!token.trim()) {
        if (words.length) words[words.length - 1].text += token;
        continue;
      }
      words.push({ text: token, startTime: cursor, endTime: cursor + step * 0.92 });
      cursor += step;
    }
    return {
      fullText: text,
      words,
      startTime: start,
      endTime: end,
      isChorus: tagged.includes(i),
      renderHints: { rawDuration: end - start, timingClass: 'normal', renderEndTime: end + 0.6, lineTransitionMode: 'normal', wordRevealMode: 'normal' },
    };
  });
  return { song: { id, title, artist, album: '花笺测试集', source: 'fixture', ref: null }, duration, bpm, lines: rows, theme, ai };
};

export const SONGS = {
  ballad: build({
    id: 'ballad',
    title: '雨停以后',
    artist: '花笺测试',
    duration: 140,
    bpm: 70,
    theme: { name: '雨夜思念', description: '雨夜里的思念与告别，安静克制', backgroundColor: '#0d1016', primaryColor: '#f1ede4', accentColor: '#d9b77e', secondaryColor: '#9aa3b2', fontStyle: 'sans', animationIntensity: 'normal', isDaylight: false },
    tagged: [12, 13],
    lines: [
      [0.5, '作词：花笺测试'],
      [1.2, '作曲：花笺测试'],
      [14.0, '窗外的雨还在下'],
      [18.2, '像那年你走的晚上'],
      [22.6, '我把伞留在门口'],
      [27.0, '却再也等不到回响'],
      [33.0, '街灯一盏一盏地亮'],
      [37.2, '照着空空的长巷'],
      [41.6, '我学着一个人走路'],
      [46.0, '学着不去想'],
      [52.0, '雨停以后 你会不会回来'],
      [57.0, '把没说完的话 说成明天'],
      [62.2, '雨停以后 我会不会明白'],
      [67.2, '有些人 只能放在从前'],
      [82.0, '旧照片里的光'],
      [86.0, '还停在你的肩上'],
      [90.4, '我轻轻擦去灰尘'],
      [94.6, '擦不掉那年夏天'],
      [101.0, '雨停以后 你会不会回来'],
      [106.0, '把没说完的话 说成明天'],
      [111.2, '雨停以后 我会不会明白'],
      [116.2, '有些人 只能放在从前'],
      [124.0, '雨停了'],
      [128.0, '天亮了'],
      [132.0, '你不在了'],
    ],
    ai: {
      summary: '雨夜里等一个不会回来的人',
      valence: 0.18, energy: 0.34, warmth: 0.32,
      palette: ['#dbe4ee', '#9fb3c8', '#e6c79a'],
      weather: 'rain', motif: 'celestial',
      byKind: {
        intro: { scene: 'vertical', motion: 'gentle', weather: 'rain', energy: 0.22, burst: 0 },
        verse: { scene: 'stanza', motion: 'gentle', weather: 'rain', energy: 0.3, burst: 0 },
        chorus: { scene: 'hero', motion: 'dramatic', weather: 'sparkler', energy: 0.62, burst: 0.65 },
        breath: { scene: 'whisper', motion: 'gentle', weather: 'stars', energy: 0.15, burst: 0 },
        outro: { scene: 'whisper', motion: 'gentle', weather: 'stars', energy: 0.15, burst: 0 },
      },
    },
  }),

  anthem: build({
    id: 'anthem',
    title: '向光奔跑',
    artist: '花笺测试',
    duration: 92,
    bpm: 128,
    theme: { name: '盛夏', description: '热烈奔放的夏日', backgroundColor: '#140d12', primaryColor: '#fff8ec', accentColor: '#ffb35c', secondaryColor: '#c9b7a8', fontStyle: 'sans', animationIntensity: 'chaotic', isDaylight: false },
    tagged: [7, 8],
    lines: [
      [0.4, '作词：花笺测试'],
      [8.0, '推开窗 风在叫我的名字'],
      [11.6, '鞋带系紧 就别再犹豫'],
      [15.2, '街角的光 一路追着影子'],
      [18.8, '心跳比鼓点还要急'],
      [22.6, '再快一点！再高一点！'],
      [26.2, '把昨天远远甩在身后！'],
      [30.0, '向光奔跑 我们一起燃烧'],
      [33.8, '烟花在头顶 为我们闪耀'],
      [37.6, '向光奔跑 谁也不能阻挠'],
      [41.4, '这一秒 就是最好'],
      [47.0, '汗水落在 滚烫的跑道'],
      [50.6, '笑声比阳光还要骄傲'],
      [54.2, '不管明天 会有多少风暴'],
      [57.8, '我们都会 准时报到'],
      [62.0, '向光奔跑 我们一起燃烧'],
      [65.8, '烟花在头顶 为我们闪耀'],
      [69.6, '向光奔跑 谁也不能阻挠'],
      [73.4, '这一秒 就是最好'],
      [80.0, 'Run to the light'],
      [83.6, '我们一起 Yeah!'],
    ],
    ai: {
      summary: '盛夏里一起奔向光',
      valence: 0.86, energy: 0.82, warmth: 0.8,
      palette: ['#ffd166', '#ff8a6b', '#7fd6ff', '#c9a7ff'],
      weather: 'dust', motif: 'geometric',
      byKind: {
        intro: { scene: 'center', motion: 'lyrical', weather: 'dust', energy: 0.6, burst: 0 },
        verse: { scene: 'center', motion: 'lyrical', weather: 'dust', energy: 0.62, burst: 0 },
        lift: { scene: 'collage', motion: 'punchy', weather: 'embers', energy: 0.8, burst: 0 },
        breath: { scene: 'collage', motion: 'punchy', weather: 'embers', energy: 0.8, burst: 0 },
        chorus: { scene: 'collage', motion: 'punchy', weather: 'fireworks', energy: 0.95, burst: 0.9 },
        outro: { scene: 'hero', motion: 'punchy', weather: 'fireworks', energy: 0.7, burst: 0.6 },
      },
    },
  }),

  lanterns: build({
    id: 'lanterns',
    title: 'Paper Lanterns',
    artist: 'Huajian Test',
    duration: 44,
    bpm: 84,
    theme: { name: 'Lanterns', description: 'tender, warm, a night by the river', backgroundColor: '#0f0d0b', primaryColor: '#f6efe2', accentColor: '#f0b56a', secondaryColor: '#b9ab98', fontStyle: 'serif', animationIntensity: 'calm', isDaylight: false },
    lines: [
      [6.0, 'We folded paper lanterns'],
      [10.0, 'and let them float away'],
      [14.0, 'every light a little promise'],
      [18.0, 'that we would find our way'],
      [23.0, 'Hold on, hold on to the glow'],
      [27.0, "even when the river's slow"],
      [31.0, 'Hold on, hold on to the glow'],
      [35.0, 'I will meet you where they go'],
    ],
    ai: {
      summary: 'a quiet promise on a night river',
      valence: 0.55, energy: 0.4, warmth: 0.75,
      palette: ['#ffe2b0', '#f3b77a', '#fff4e2'],
      weather: 'fireflies', motif: 'botanical',
      byKind: {
        intro: { scene: 'stanza', motion: 'gentle', weather: 'fireflies', energy: 0.35, burst: 0 },
        verse: { scene: 'center', motion: 'lyrical', weather: 'fireflies', energy: 0.45, burst: 0 },
        chorus: { scene: 'hero', motion: 'lyrical', weather: 'embers', energy: 0.5, burst: 0 },
        outro: { scene: 'whisper', motion: 'gentle', weather: 'fireflies', energy: 0.3, burst: 0 },
      },
    },
  }),
};

/** Extra Folia 0.8.4 showcase fixtures (furigana rubies, duet agentId, bilingual subtitles, harmony). */
export const EXTRA_SONGS = {
  jpduet: {
    song: { id: 'jpduet', title: '夜明けの詩', artist: 'Aoi / Ren', album: 'Folia 0.8 Showcase', source: 'fixture', ref: null },
    duration: 42,
    bpm: 78,
    theme: { name: '暁の紙', description: '静かな二重唱', backgroundColor: '#0c1018', primaryColor: '#f2efe9', accentColor: '#dfb888', secondaryColor: '#94b4d8', fontStyle: 'serif', animationIntensity: 'normal', isDaylight: false },
    ai: {
      summary: '夜明け前の静かな対話',
      valence: 0.36,
      energy: 0.38,
      warmth: 0.44,
      palette: ['#e4eef8', '#a8c2dc', '#f5e3cf'],
      weather: 'stars',
      motif: 'celestial',
      byKind: {
        intro: { scene: 'stanza', motion: 'gentle', weather: 'stars', energy: 0.3, burst: 0 },
        verse: { scene: 'center', motion: 'gentle', weather: 'stars', energy: 0.36, burst: 0 },
        chorus: { scene: 'hero', motion: 'lyrical', weather: 'sparkler', energy: 0.48, burst: 0.55 },
        outro: { scene: 'whisper', motion: 'gentle', weather: 'stars', energy: 0.25, burst: 0 },
      },
    },
    lines: [
      {
        fullText: '夜明けの風 君の声がする',
        agentId: 'v1',
        translation: '黎明的风里 传来你的声音',
        romanization: 'yoake no kaze kimi no koe ga suru',
        backgroundVocals: [{ fullText: 'ah...', startTime: 4.0, endTime: 7.5 }],
        startTime: 4.0,
        endTime: 8.4,
        isChorus: false,
        renderHints: { rawDuration: 4.4, timingClass: 'normal', renderEndTime: 9.0 },
        words: [
          {
            text: '夜明け',
            startTime: 4.0,
            endTime: 5.2,
            syllables: [{ text: '夜明け', startTime: 4.0, endTime: 5.2, ruby: [{ text: 'よあ', startTime: 4.0, endTime: 4.8 }] }],
          },
          { text: 'の', startTime: 5.2, endTime: 5.5 },
          {
            text: '風',
            startTime: 5.5,
            endTime: 6.2,
            syllables: [{ text: '風', startTime: 5.5, endTime: 6.2, emptyBeat: 1, ruby: [{ text: 'かぜ', startTime: 5.5, endTime: 6.2 }] }],
          },
          {
            text: '君',
            startTime: 6.4,
            endTime: 7.0,
            syllables: [{ text: '君', startTime: 6.4, endTime: 7.0, ruby: [{ text: 'きみ', startTime: 6.4, endTime: 7.0 }] }],
          },
          { text: 'の', startTime: 7.0, endTime: 7.3 },
          {
            text: '声',
            startTime: 7.3,
            endTime: 7.9,
            syllables: [{ text: '声', startTime: 7.3, endTime: 7.9, ruby: [{ text: 'こえ', startTime: 7.3, endTime: 7.9 }] }],
          },
          { text: 'がする', startTime: 7.9, endTime: 8.4 },
        ],
      },
      {
        fullText: '遠い空へ 光を探して',
        agentId: 'v2',
        translation: '向着遥远天空 寻觅微光',
        romanization: 'tooi sora e hikari o sagashite',
        startTime: 9.2,
        endTime: 13.6,
        isChorus: false,
        renderHints: { rawDuration: 4.4, timingClass: 'normal', renderEndTime: 14.2 },
        words: [
          {
            text: '遠い',
            startTime: 9.2,
            endTime: 10.1,
            syllables: [{ text: '遠', startTime: 9.2, endTime: 9.8, ruby: [{ text: 'とお', startTime: 9.2, endTime: 9.8 }] }, { text: 'い', startTime: 9.8, endTime: 10.1 }],
          },
          {
            text: '空',
            startTime: 10.1,
            endTime: 10.8,
            syllables: [{ text: '空', startTime: 10.1, endTime: 10.8, ruby: [{ text: 'そら', startTime: 10.1, endTime: 10.8 }] }],
          },
          { text: 'へ', startTime: 10.8, endTime: 11.2 },
          {
            text: '光',
            startTime: 11.4,
            endTime: 12.3,
            syllables: [{ text: '光', startTime: 11.4, endTime: 12.3, ruby: [{ text: 'ひかり', startTime: 11.4, endTime: 12.3 }] }],
          },
          { text: 'を', startTime: 12.3, endTime: 12.6 },
          {
            text: '探',
            startTime: 12.6,
            endTime: 13.2,
            syllables: [{ text: '探', startTime: 12.6, endTime: 13.2, ruby: [{ text: 'さが', startTime: 12.6, endTime: 13.2 }] }],
          },
          { text: 'して', startTime: 13.2, endTime: 13.6 },
        ],
      },
      {
        fullText: '未来の約束 忘れないで',
        agentId: 'v1',
        translation: '未来的约定 请不要遗忘',
        startTime: 16.0,
        endTime: 20.6,
        isChorus: true,
        renderHints: { rawDuration: 4.6, timingClass: 'normal', renderEndTime: 21.2 },
        words: [
          {
            text: '未来',
            startTime: 16.0,
            endTime: 17.2,
            syllables: [{ text: '未来', startTime: 16.0, endTime: 17.2, ruby: [{ text: 'みらい', startTime: 16.0, endTime: 17.2 }] }],
          },
          { text: 'の', startTime: 17.2, endTime: 17.5 },
          {
            text: '約束',
            startTime: 17.5,
            endTime: 19.0,
            syllables: [{ text: '約束', startTime: 17.5, endTime: 19.0, ruby: [{ text: 'やくそく', startTime: 17.5, endTime: 19.0 }] }],
          },
          {
            text: '忘',
            startTime: 19.2,
            endTime: 19.9,
            syllables: [{ text: '忘', startTime: 19.2, endTime: 19.9, ruby: [{ text: 'わす', startTime: 19.2, endTime: 19.9 }] }],
          },
          { text: 'れないで', startTime: 19.9, endTime: 20.6 },
        ],
      },
      {
        fullText: '朝焼けの海 二人で歩く',
        agentId: 'v2',
        translation: '朝霞映照的海边 两人并肩同行',
        startTime: 21.4,
        endTime: 26.0,
        isChorus: true,
        renderHints: { rawDuration: 4.6, timingClass: 'normal', renderEndTime: 26.6 },
        words: [
          {
            text: '朝焼け',
            startTime: 21.4,
            endTime: 22.8,
            syllables: [{ text: '朝焼け', startTime: 21.4, endTime: 22.8, ruby: [{ text: 'あさやけ', startTime: 21.4, endTime: 22.8 }] }],
          },
          { text: 'の', startTime: 22.8, endTime: 23.1 },
          {
            text: '海',
            startTime: 23.1,
            endTime: 23.9,
            syllables: [{ text: '海', startTime: 23.1, endTime: 23.9, ruby: [{ text: 'うみ', startTime: 23.1, endTime: 23.9 }] }],
          },
          {
            text: '二人',
            startTime: 24.1,
            endTime: 25.0,
            syllables: [{ text: '二人', startTime: 24.1, endTime: 25.0, ruby: [{ text: 'ふたり', startTime: 24.1, endTime: 25.0 }] }],
          },
          { text: 'で', startTime: 25.0, endTime: 25.3 },
          {
            text: '歩',
            startTime: 25.3,
            endTime: 25.7,
            syllables: [{ text: '歩', startTime: 25.3, endTime: 25.7, ruby: [{ text: 'ある', startTime: 25.3, endTime: 25.7 }] }],
          },
          { text: 'く', startTime: 25.7, endTime: 26.0 },
        ],
      },
    ],
  },

  cur_nebbia: build({
    id: 'cur_nebbia',
    title: '雨巷空城',
    artist: '花笺五景展演',
    duration: 46,
    bpm: 68,
    theme: { name: '冷雨街灯', description: '雨夜思念，冷青与旧街灯暖金交织', backgroundColor: '#090d14', primaryColor: '#eef2f7', accentColor: '#e8cfa6', secondaryColor: '#90a6c2', fontStyle: 'sans', animationIntensity: 'calm', isDaylight: false },
    lines: [
      [3.0, '窗外细雨 淋湿旧街灯'],
      [8.2, '伞下留白 等不到归人'],
      [15.0, '长巷尽头 冷风吹散从前'],
      [21.4, '玻璃起雾 模糊了思念'],
      [28.5, '雨夜无声 慢一点遗忘'],
      [34.2, '灯影微凉 替我把你藏'],
    ],
    ai: {
      summary: '雨夜街灯下的静默独白与哈气留白',
      primaryScene: 'nebbia',
      contrastScene: null,
      moodArc: '全程沉浸湿冷雨夜与街灯留白',
      valence: 0.16, energy: 0.28, warmth: 0.34,
      palette: ['#c7dbf6', '#97b2d4', '#f4e1c4'],
      weather: 'rain', motif: 'celestial',
      byKind: {
        intro: { scene: 'stanza', motion: 'gentle', weather: 'rain', energy: 0.22, burst: 0 },
        verse: { scene: 'center', motion: 'gentle', weather: 'rain', energy: 0.28, burst: 0 },
        chorus: { scene: 'center', motion: 'gentle', weather: 'rain', energy: 0.34, burst: 0 },
        outro: { scene: 'whisper', motion: 'gentle', weather: 'rain', energy: 0.2, burst: 0 },
      },
    },
  }),

  cur_lumiere: build({
    id: 'cur_lumiere',
    title: '微光与风的诗',
    artist: '花笺五景展演',
    duration: 48,
    bpm: 80,
    tagged: [4, 5, 6, 7],
    theme: { name: '晨曦微光', description: '空灵治愈，丁达尔体积光束与对角双星芒', backgroundColor: '#0c101b', primaryColor: '#faf4ea', accentColor: '#f4c987', secondaryColor: '#b5c7e3', fontStyle: 'sans', animationIntensity: 'normal', isDaylight: false },
    lines: [
      [3.0, '微风吹落 透明的花瓣'],
      [7.8, '月色停在 安静的窗台'],
      [12.6, '每次呼吸 都被温柔照亮'],
      [17.4, '沉睡的梦 慢慢醒过来'],
      [24.0, '微光穿云 拥抱整片星海'],
      [29.2, '牵你的手 走向纯白未来'],
      [34.4, '微光入眼 化作永恒期待'],
      [39.6, '在风怀里 自由盛开'],
    ],
    ai: {
      summary: '穿过晨雾的丁达尔体积光束与温柔诗行',
      primaryScene: 'lumiere',
      contrastScene: null,
      moodArc: '主歌微光轻抚，副歌体积光柱与星芒盛放',
      valence: 0.58, energy: 0.45, warmth: 0.68,
      palette: ['#fff1d6', '#f4c587', '#c5dcff'],
      weather: 'petals', motif: 'botanical',
      byKind: {
        intro: { scene: 'stanza', motion: 'gentle', weather: 'petals', energy: 0.36, burst: 0 },
        verse: { scene: 'center', motion: 'lyrical', weather: 'petals', energy: 0.42, burst: 0 },
        chorus: { scene: 'hero', motion: 'lyrical', weather: 'sparkler', energy: 0.6, burst: 0.65, keyword: '微光' },
        outro: { scene: 'whisper', motion: 'gentle', weather: 'stars', energy: 0.32, burst: 0 },
      },
    },
  }),

  cur_hanabi: build({
    id: 'cur_hanabi',
    title: '夏夜花火祭',
    artist: '花笺五景展演',
    duration: 42,
    bpm: 134,
    tagged: [4, 5, 6, 7],
    theme: { name: '盛夏花火', description: '明快热烈的夏夜祭典与胶片色彩', backgroundColor: '#160b14', primaryColor: '#fff9ef', accentColor: '#ffad54', secondaryColor: '#e0b8c8', fontStyle: 'sans', animationIntensity: 'chaotic', isDaylight: false },
    lines: [
      [3.0, '汽水气泡 在夏夜里跳动'],
      [6.6, '橘色晚风 吹过热闹街头'],
      [10.2, '胶片定格 你灿烂的笑容'],
      [13.8, '倒数三秒 心跳开始失重'],
      [19.0, '花火升空 照亮整个盛夏！'],
      [22.8, '我们奔跑 在金色星空下！'],
      [26.6, '花火绽放 把黑夜都融化！'],
      [30.4, '这刻欢呼 永远不落下！'],
    ],
    ai: {
      summary: '夏夜祭典胶片记忆与漫天绚烂花火',
      primaryScene: 'hanabi',
      contrastScene: null,
      moodArc: '主歌胶片微光跃动，副歌双层晚霞与花火齐绽',
      valence: 0.88, energy: 0.84, warmth: 0.84,
      palette: ['#ffd464', '#ff7b6b', '#73d8ff', '#ff9ed2'],
      weather: 'fireflies', motif: 'celestial',
      byKind: {
        intro: { scene: 'center', motion: 'lyrical', weather: 'fireflies', energy: 0.6, burst: 0 },
        verse: { scene: 'center', motion: 'lyrical', weather: 'fireflies', energy: 0.62, burst: 0 },
        chorus: { scene: 'collage', motion: 'punchy', weather: 'fireworks', energy: 0.95, burst: 0.95, keyword: '花火' },
        outro: { scene: 'hero', motion: 'punchy', weather: 'fireworks', energy: 0.82, burst: 0.7 },
      },
    },
  }),

  cur_metaphor: build({
    id: 'cur_metaphor',
    title: '黑曜石公理',
    artist: '花笺五景展演',
    duration: 42,
    bpm: 138,
    tagged: [4, 5, 6, 7],
    theme: { name: '黑曜石秩序', description: '冷峻高对比暗黑解构与科学草稿', backgroundColor: '#05080e', primaryColor: '#f2f6fc', accentColor: '#7eb6ed', secondaryColor: '#8d9cb3', fontStyle: 'sans', animationIntensity: 'chaotic', isDaylight: false },
    lines: [
      [3.0, '深渊法则 切割沉默象限'],
      [6.8, '冷银刻度 锁定坍缩奇点'],
      [10.4, '打破虚伪 秩序重新改写'],
      [13.8, '黑曜石面 映出锋利边界'],
      [18.2, '重构公理 撕裂暗夜枷锁！'],
      [23.6, '钢铁脉搏 风暴中心觉醒！'],
      [27.6, '绝对零度 审判荒谬迷宫！'],
      [31.6, '向着奇点 引爆最后轰鸣！'],
    ],
    ai: {
      summary: '冷银刀刻黑体海报与精密科学手稿解构',
      primaryScene: 'metaphor',
      contrastScene: null,
      moodArc: '全程冷峻黑曜石张力与玄墨潮切场',
      valence: 0.26, energy: 0.86, warmth: 0.18,
      palette: ['#e6eef8', '#79b2ea', '#9aa9be'],
      weather: 'embers', motif: 'editorial',
      byKind: {
        intro: { scene: 'hero', motion: 'dramatic', weather: 'dust', energy: 0.8, burst: 0, keyword: '深渊' },
        verse: { scene: 'hero', motion: 'dramatic', weather: 'embers', energy: 0.84, burst: 0, keyword: '奇点' },
        chorus: { scene: 'collage', motion: 'dramatic', weather: 'embers', energy: 0.92, burst: 0, keyword: '公理' },
        outro: { scene: 'center', motion: 'dramatic', weather: 'dust', energy: 0.76, burst: 0 },
      },
    },
  }),

  cur_diorama: build({
    id: 'cur_diorama',
    title: '苍穹回廊',
    artist: '花笺五景展演',
    duration: 46,
    bpm: 112,
    tagged: [4, 5, 6, 7],
    theme: { name: '苍穹纪念碑', description: '史诗中轴建筑透视回廊与灭点天光', backgroundColor: '#070f1c', primaryColor: '#f4f7fc', accentColor: '#e6c387', secondaryColor: '#8eb1d9', fontStyle: 'sans', animationIntensity: 'normal', isDaylight: false },
    lines: [
      [3.0, '远方天际 升起古老晨星'],
      [7.2, '长廊石柱 回荡时代呼吸'],
      [11.4, '一步一步 丈量山海距离'],
      [15.6, '静默拱门 望见辽阔天际'],
      [21.6, '跨越苍穹 奔赴无垠星海！'],
      [26.0, '穿越光年 直抵世界尽头！'],
      [30.4, '荣耀之巅 听见万物回响！'],
      [34.8, '永恒天光 照耀命运征途！'],
    ],
    ai: {
      summary: '穿越三层建筑回廊奔赴天际灭点天光',
      primaryScene: 'diorama',
      contrastScene: null,
      moodArc: '主歌沉稳中轴叙事，副歌三层透视门廊与天光全开',
      valence: 0.58, energy: 0.68, warmth: 0.5,
      palette: ['#eef4ff', '#8bc2fa', '#ecc786'],
      weather: 'stars', motif: 'geometric',
      byKind: {
        intro: { scene: 'center', motion: 'lyrical', weather: 'stars', energy: 0.52, burst: 0 },
        verse: { scene: 'center', motion: 'lyrical', weather: 'stars', energy: 0.54, burst: 0 },
        chorus: { scene: 'hero', motion: 'dramatic', weather: 'stars', energy: 0.84, burst: 0, keyword: '苍穹' },
        outro: { scene: 'center', motion: 'lyrical', weather: 'stars', energy: 0.5, burst: 0 },
      },
    },
  }),
};

/** A stand-in for the AI: reads the paragraph list in the prompt and answers as the fixture says. */
export const fakeAiAnswer = (fixture, prompt) => {
  const sections = [];
  const pattern = /^P(\d+) \[([^\]]+)\]/gm;
  const kinds = { 前奏后首段: 'intro', 主歌: 'verse', 推进: 'lift', 副歌: 'chorus', 气口: 'breath', 尾声: 'outro' };
  for (const match of prompt.matchAll(pattern)) {
    const kind = kinds[match[2]] ?? 'verse';
    const pick = fixture.ai.byKind[kind] ?? fixture.ai.byKind.verse;
    const block = prompt.slice(match.index).split('\n').slice(1, 2)[0]?.trim() ?? '';
    // Like a model would: the first real word of the chorus (here, the first space-separated phrase).
    const keyword = pick.keyword ?? (kind === 'chorus' || kind === 'outro' ? (block.split(/\s+/)[0] ?? '') : '');
    sections.push({ p: Number(match[1]), ...pick, keyword });
  }
  const { byKind, ...song } = fixture.ai;
  return { ...song, sections };
};
