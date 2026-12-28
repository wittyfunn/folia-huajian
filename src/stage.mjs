// The 花笺 stage: one PixiJS canvas, drawn on the host's frame loop only when
// the song clock moved (or something changed), with a frame-cost governor that
// thins particles before the picture ever stutters.
//
// Layers, back to front: a colour field (soft palette lights), the camera (particles behind, the
// shots, particles in front, all through one post pass), a vignette and grain.

import * as PIXI from './vendor/pixi.min.mjs';
import { buildPlan, fallbackSegment, paragraphAt } from './plan.mjs';
import { clearMeasureCache } from './layouts.mjs';
import { createParticles } from './particles.mjs';
import { createShots } from './shots.mjs';
import { createPost } from './post.mjs';
import { createEar } from './audio.mjs';
import { createRhythm, keyName } from './rhythm.mjs';
import { createBokehOrbTexture, createGrainTexture, createLightBladeTexture, createParticleAtlas, createRadialTexture } from './textures.mjs';
import { WHITE, desaturate, mix, parseColor, toNumber } from './color.mjs';
import { clamp, damp, easeOutQuart, easeSeptic, lerp, progress, smoothDamp, smootherstep, smoothstep } from './motion.mjs';
import { hash01, hashString } from './random.mjs';
import { STATUS_TEXT } from './director.mjs';
import { computeStageCamera, normalizeFastStyle, resolveFastEngine, shotEngineOf, stepDollyBreath } from './kinetic.mjs';
import { FUSION_SCENE_NAMES, createNebbiaSpotState, normalizeFusionStyle, pickFireworkSkyAnchor, resolveHanabiBloom, stepNebbiaSpot } from './fusion.mjs';
import { SCENE_PROFILES, formatCurationSoul, normalizeCurationDepth } from './curator.mjs';

// Song-time math in shaders and long-lived sprites wants full precision.
PIXI.GlProgram.defaultOptions.preferredFragmentPrecision = 'highp';

const SERIF = '"Cormorant Garamond", "Georgia", "Noto Serif SC", "Source Han Serif SC", "Source Han Serif CN", "思源宋体 CN", "思源宋体", "Songti SC", "STZhongsong", "STSong", "LXGW WenKai", "Kaiti SC", "SimSun", serif';
const SANS = '"Inter", "SF Pro Display", "Segoe UI Variable Display", "Helvetica Neue", "PingFang SC", "Noto Sans SC", "Source Han Sans SC", "Source Han Sans CN", "思源黑体 CN", "HarmonyOS Sans SC", "MiSans", "Microsoft YaHei UI", "Microsoft YaHei", sans-serif';
const SEEK_JUMP_SEC = 0.6;

const numberSetting = (values, key, fallback) => (Number.isFinite(Number(values[key])) ? Number(values[key]) : fallback);

/*
 * Destroys one mount's PixiJS app WITHOUT releasing PixiJS's global resources. `app.destroy(true)`
 * would also empty the global batch pool that every mount shares, destroying batches the other
 * mounts are still drawing with (Folia keeps two mounts alive across a song change, plus the
 * mode picker's preview): their next rebuild then fails ("reading 'clear'", "reading 'geometry'"),
 * and every frame after it fails on the half-reset update queue ("reading 'renderPipeId'").
 */
const destroyApp = (app) => {
  app.destroy({ removeView: true, releaseGlobalResources: false }, { children: true, texture: true });
};

export const mountStage = ({ folium, container, ctx, director }) => {
  const host = document.createElement('div');
  host.style.cssText = 'position:absolute;inset:0;overflow:hidden;pointer-events:none;';
  container.appendChild(host);
  let disposed = false;
  let cleanup = () => {};

  const start = async () => {
    const live = !ctx.isPreview && !ctx.staticMode && folium.env?.context === 'main';
    const rq = live ? folium.visualizer?.getRenderQuality?.() : null;
    const dprScale = clamp(Number(rq?.scale) || 1, 0.5, 2);
    const app = new PIXI.Application();
    await app.init({
      width: Math.max(1, host.clientWidth),
      height: Math.max(1, host.clientHeight),
      backgroundAlpha: 0,
      antialias: rq?.antialias === 'on',
      preference: 'webgl',
      resolution: clamp(Math.min(window.devicePixelRatio || 1, 2) * dprScale, 0.75, 2.5),
      autoDensity: true,
      autoStart: false,
      sharedTicker: false,
      // Only the dev harness keeps the buffer, so screenshots of a still frame are not blank.
      preserveDrawingBuffer: Boolean(globalThis.__HUAJIAN_DEBUG__),
      ...(globalThis.__HUAJIAN_GC_TEST__ ? { gcMaxUnusedTime: 300, gcFrequency: 150 } : {}),
    });
    if (disposed) {
      destroyApp(app);
      return;
    }
    app.canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;';
    host.appendChild(app.canvas);

    // ------------------------------------------------------------ state

    let W = Math.max(1, host.clientWidth);
    let H = Math.max(1, host.clientHeight);
    const settings = () => ctx.getSettings();
    const quality = () => String(settings().quality ?? 'auto');
    const handle = director.attach({ song: ctx.song, lines: ctx.lines, theme: ctx.getTheme(), duration: ctx.getDuration(), live });
    const seed = hashString(ctx.seed ?? `${ctx.song?.title ?? ''}|${ctx.song?.artist ?? ''}`);
    const segment = (line) => {
      try {
        if (typeof folium.lyrics?.segmentWords === 'function') return folium.lyrics.segmentWords(line);
      } catch {
        // The host's segmenter is optional; Intl.Segmenter is close enough.
      }
      return fallbackSegment(line);
    };

    /*
     * Folia's own keyword colours for a line: the theme's wordColors, matched by the host the way its
     * builtin modes match them. Null when the theme has none (the mod's keyword and accent apply).
     */
    const wordColors = (line) => {
      const list = ctx.getTheme().wordColors;
      if (!Array.isArray(list) || !list.length || typeof folium.lyrics?.buildWordColorRanges !== 'function') return null;
      try {
        return folium.lyrics.buildWordColorRanges(String(line?.fullText ?? ''), list)
          .map((range) => ({ start: range.startOffset, end: range.endOffset, color: toNumber(parseColor(range.color)) }));
      } catch {
        return null;
      }
    };

    let plan = null;
    const atlas = createParticleAtlas();
    const particles = createParticles(atlas);
    const ear = createEar();
    // Tempo and key of the whole song, learned while it plays (and remembered across plays).
    const rhythm = createRhythm();
    let grid = null; // { period, phase, downbeat } in song seconds, once the tempo is trusted
    const useGrid = (features) => {
      grid = features?.bpm && features.confidence >= 0.45 && Number.isFinite(features.phase)
        ? { period: 60 / features.bpm, phase: features.phase, downbeat: features.downbeat ?? features.phase }
        : grid;
    };
    if (live) {
      handle.loadAudio().then((record) => {
        if (disposed || !record) return;
        rhythm.restore(record.s);
        useGrid(record.f);
      });
    }
    let estimating = false;
    let lastEstimate = 0;
    /* Estimates in idle time (a whole song's record takes a few to ~20 ms), every 5 s while playing. */
    const estimateSoon = (songTime = null) => {
      if (estimating || performance.now() - lastEstimate < 5000) return;
      estimating = true;
      const run = () => {
        estimating = false;
        lastEstimate = performance.now();
        if (disposed) return;
        const features = rhythm.estimate();
        useGrid(features);
        handle.setAudio(features, rhythm.snapshot(), songTime ?? lastTime);
      };
      if (typeof requestIdleCallback === 'function') requestIdleCallback(run, { timeout: 1500 });
      else setTimeout(run, 0);
    };
    /* A beat of the grid between the last frame and this one: 1 on a downbeat, 0.65 on the others. */
    const gridBeat = (from, to) => {
      if (!grid || !(to > from) || to - from > 0.25) return 0;
      const k = Math.floor((to - grid.phase) / grid.period);
      if (k <= Math.floor((from - grid.phase) / grid.period)) return 0;
      const bar = Math.round((grid.phase + k * grid.period - grid.downbeat) / grid.period);
      return ((bar % 4) + 4) % 4 === 0 ? 1 : 0.65;
    };

    // ------------------------------------------------------------ layers

    const washTexture = createRadialTexture('rgba(255,255,255,1)', 'rgba(255,255,255,0)');
    const vignetteTexture = createRadialTexture('rgba(0,0,0,0)', 'rgba(0,0,0,1)');
    const grainTexture = createGrainTexture();
    const lightBladeTexture = createLightBladeTexture();
    const bokehOrbTexture = createBokehOrbTexture();
    // The colour field: three soft lights in the song's palette, wandering slowly.
    const field = [0, 1, 2].map(() => {
      const light = new PIXI.Sprite(washTexture);
      light.anchor.set(0.5);
      return light;
    });
    // Five-Scene Fusion Stage Lighting Layer (strictly between background colour field and camera/textLayer):
    // 1. Lumiere v3: 5 crisp trapezoidal Tyndall light blades flanking golden negative space + airy dawn canopy glow;
    // 2. Nebbia v3: Wong Kar-wai wet rain-window cold cyan (#6eb8ff) x warm tungsten-amber (#ffb86b) out-of-focus bokeh orbs;
    // 3. Hanabi chorus festival screen-bloom wash & Diorama corridor horizon skylight.
    const stageLightLayer = new PIXI.Container();
    const lumiereCanopyGlow = new PIXI.Sprite(washTexture);
    lumiereCanopyGlow.anchor.set(0.5);
    lumiereCanopyGlow.visible = false;
    stageLightLayer.addChild(lumiereCanopyGlow);
    const lumiereCones = [0, 1, 2, 3, 4].map(() => {
      const sp = new PIXI.Sprite(lightBladeTexture);
      sp.anchor.set(0.5, 0);
      sp.visible = false;
      stageLightLayer.addChild(sp);
      return sp;
    });
    const nebbiaBokehs = [0, 1, 2, 3, 4, 5].map((idx) => {
      const sp = new PIXI.Sprite(idx === 0 || idx === 3 ? washTexture : bokehOrbTexture);
      sp.anchor.set(0.5);
      sp.visible = false;
      stageLightLayer.addChild(sp);
      return sp;
    });
    const nebbiaHalo = new PIXI.Sprite(washTexture);
    nebbiaHalo.anchor.set(0.5);
    nebbiaHalo.visible = false;
    stageLightLayer.addChild(nebbiaHalo);
    const hanabiBloomOuter = new PIXI.Sprite(washTexture);
    hanabiBloomOuter.anchor.set(0.5);
    hanabiBloomOuter.visible = false;
    stageLightLayer.addChild(hanabiBloomOuter);
    const hanabiBloomSprite = new PIXI.Sprite(washTexture);
    hanabiBloomSprite.anchor.set(0.5);
    hanabiBloomSprite.visible = false;
    stageLightLayer.addChild(hanabiBloomSprite);
    const dioramaSkylight = new PIXI.Sprite(washTexture);
    dioramaSkylight.anchor.set(0.5);
    dioramaSkylight.visible = false;
    stageLightLayer.addChild(dioramaSkylight);

    const camera = new PIXI.Container();
    const textLayer = new PIXI.Container();
    // The wipe band & ink flood pass over everything.
    const overlayLayer = new PIXI.Container();
    camera.addChild(particles.back, textLayer, particles.front, overlayLayer);
    const post = createPost();
    camera.filters = [post.filter];
    const vignette = new PIXI.Sprite(vignetteTexture);
    vignette.anchor.set(0.5);
    const grain = new PIXI.TilingSprite({ texture: grainTexture, width: W, height: H });
    app.stage.addChild(...field, stageLightLayer, camera, vignette, grain);

    // ------------------------------------------------------------ look: fonts, colors, metrics

    const fonts = (fusionScene = null) => {
      const face = String(settings().typeface ?? 'theme');
      const theme = ctx.getTheme();
      const targetScene = fusionScene ?? plan?.curation?.primaryScene ?? (plan?.calm ? 'nebbia' : 'lumiere');
      const sceneProfile = SCENE_PROFILES[targetScene] ?? SCENE_PROFILES.lumiere;
      const baseWeight = plan?.calm ? 400 : sceneProfile.verseWeight;
      if (face === 'serif') return { family: SERIF, weight: baseWeight, display: SERIF, locked: true };
      if (face === 'sans') return { family: SANS, weight: baseWeight, display: SERIF, locked: true };
      const hasCustomFamily = Boolean(theme?.fontFamily && String(theme.fontFamily).trim());
      if (hasCustomFamily && typeof folium.theme?.resolveFontStack === 'function') {
        const family = folium.theme.resolveFontStack(theme);
        const weight = typeof folium.theme?.resolveFontWeight === 'function'
          ? folium.theme.resolveFontWeight(theme, baseWeight)
          : baseWeight;
        return { family, weight, display: SERIF, locked: true };
      }
      const preferSerif = sceneProfile.fontStyle === 'serif';
      return {
        family: preferSerif ? SERIF : SANS,
        weight: baseWeight,
        display: preferSerif ? SERIF : SANS,
        locked: false,
      };
    };

    let colors = null;
    const computeColors = () => {
      const theme = ctx.getTheme();
      const daylight = Boolean(theme.isDaylight);
      const surface = ctx.getSurface?.() ?? { transparent: false };
      const transparent = Boolean(surface.transparent);
      const ink = parseColor(theme.primaryColor, daylight ? '#1b1b1f' : '#f4f1ea');
      const accent = parseColor(theme.accentColor, daylight ? '#8a5a2b' : '#e8c48a');
      const secondary = parseColor(theme.secondaryColor, daylight ? '#5c554e' : '#b8c3d4');
      const bg = parseColor(theme.backgroundColor, daylight ? '#f3eee6' : '#0b0e14');
      const palette = (plan?.palette ?? ['#ffffff']).map((css) => {
        const c = parseColor(css);
        // Daylight watercolors mix toward paper white (never dark ink, which painted muddy mold spots).
        return daylight ? mix(desaturate(c, 0.12), WHITE, 0.18) : mix(c, accent, 0.18);
      });
      const warm = daylight ? parseColor('#e6be7c') : mix(parseColor('#ffbd6e'), palette[0], 0.2);
      colors = {
        daylight,
        transparent: Boolean(surface.transparent),
        ink: toNumber(ink),
        inkColor: ink,
        accent,
        accentNumber: toNumber(accent),
        secondaryNumber: toNumber(secondary),
        coolInk: toNumber(mix(ink, secondary, 0.36)),
        paperInk: toNumber(mix(ink, bg, 0.42)),
        glow: toNumber(daylight ? mix(accent, WHITE, 0.15) : mix(accent, WHITE, 0.25)),
        palette,
        particle: (k) => toNumber(palette[k % palette.length]),
        warm: toNumber(warm),
        hot: toNumber(daylight ? parseColor('#fffaf0') : parseColor('#fff2da')),
      };
      particles.setColors({
        palette: palette.map(toNumber),
        warmTint: colors.warm,
        hotTint: colors.hot,
        rain: toNumber(daylight ? parseColor('#7e91a8') : mix(parseColor('#c4d3e6'), ink, 0.15)),
      });
      particles.setDaylight(daylight || transparent);
      field.forEach((light, i) => {
        light.visible = !transparent;
        light.tint = toNumber(daylight ? mix(palette[i % palette.length], WHITE, 0.45) : palette[i % palette.length]);
      });
      const softLightBlend = daylight || transparent ? 'normal' : 'add';
      // Lumiere v3 crystalline cyan-ivory (verse) & dawn champagne-gold (chorus) light-blade tints (sunlit paper ivory in daylight, zero grey mud!)
      colors.lumiereVerseTint = daylight
        ? toNumber(parseColor('#fffdf7'))
        : toNumber(parseColor('#cae7ff'));
      colors.lumiereChorusGold = daylight
        ? toNumber(parseColor('#fff4d8'))
        : toNumber(parseColor('#ffe3a8'));
      colors.lumiereChorusIvory = daylight
        ? toNumber(parseColor('#fffaf0'))
        : toNumber(parseColor('#edf6ff'));
      lumiereCanopyGlow.blendMode = softLightBlend;
      lumiereCanopyGlow.tint = daylight
        ? toNumber(parseColor('#fff7e6'))
        : toNumber(parseColor('#9ec5ff'));
      lumiereCones.forEach((sp) => {
        sp.blendMode = softLightBlend;
        sp.tint = colors.lumiereVerseTint;
      });
      // Nebbia v3 Wong Kar-wai wet rain-window optical bokeh: pure wet rain-cyan (#6eb8ff) x warm tungsten-amber (#ffb86b),
      // with deeper daylight contrast so streetlamp orbs remain distinctly visible on warm rice paper (`DAY-4`).
      const wetCyanTint = daylight
        ? toNumber(parseColor('#5695d8'))
        : toNumber(parseColor('#6eb8ff'));
      const wetCyanBright = daylight
        ? toNumber(parseColor('#6daee8'))
        : toNumber(parseColor('#96d1ff'));
      const tungstenAmberTint = daylight
        ? toNumber(parseColor('#d4822e'))
        : toNumber(parseColor('#ffb86b'));
      const tungstenGoldBright = daylight
        ? toNumber(parseColor('#e29944'))
        : toNumber(parseColor('#ffd28e'));
      nebbiaBokehs.forEach((sp, idx) => {
        sp.blendMode = softLightBlend;
        sp.tint = idx === 0 ? wetCyanTint
          : idx === 1 ? wetCyanBright
            : idx === 2 ? wetCyanTint
              : idx === 3 ? tungstenAmberTint
                : idx === 4 ? tungstenGoldBright
                  : tungstenAmberTint;
      });
      nebbiaHalo.blendMode = softLightBlend;
      nebbiaHalo.tint = daylight
        ? toNumber(parseColor('#fff4e2'))
        : toNumber(mix(parseColor('#8bc8ff'), parseColor('#ffc987'), 0.54));
      // Concentric dual-layer sunset bloom for Hanabi: warm coral outer wash + amber-gold inner core.
      hanabiBloomOuter.blendMode = softLightBlend;
      hanabiBloomOuter.tint = toNumber(daylight ? mix(parseColor('#ff8f73'), WHITE, 0.34) : mix(parseColor('#ff886a'), palette[0], 0.38));
      hanabiBloomSprite.blendMode = softLightBlend;
      hanabiBloomSprite.tint = toNumber(daylight ? mix(warm, WHITE, 0.28) : mix(parseColor('#ffd478'), warm, 0.48));
      dioramaSkylight.blendMode = softLightBlend;
      dioramaSkylight.tint = toNumber(daylight ? mix(accent, WHITE, 0.36) : mix(palette[0], mix(accent, WHITE, 0.55), 0.56));
      vignette.visible = !transparent;
      // Warm parchment aging in daylight instead of cement-grey ink mix (zero muddy grey/black corners on paper!).
      vignette.tint = daylight ? toNumber(mix(parseColor('#dfd3c0'), accent, 0.16)) : 0x000000;
      if (overlay) {
        overlay.style.color = daylight ? 'rgba(30,26,22,.76)' : 'rgba(244,247,252,.78)';
        overlay.style.background = daylight ? 'rgba(252,248,240,.78)' : 'rgba(9,13,22,.56)';
        overlay.style.borderColor = daylight ? 'rgba(30,26,22,.11)' : 'rgba(255,255,255,.11)';
        overlay.style.textShadow = daylight ? 'none' : '0 1px 2px rgba(0,0,0,.65)';
      }
    };

    const computeSafeRect = () => {
      const disp = ctx.getDisplay?.() ?? {};
      const harmonyOn = Boolean(disp.showHarmonySubtitle) && Boolean(handle.analysis?.hasHarmony);
      const subMode = disp.subtitleContentMode ?? 'both';
      const subOn = Boolean(disp.showSubtitleTranslation) && !disp.hideTranslationSubtitle && subMode !== 'none'
        && (Boolean(handle.analysis?.hasSubtitles) || Boolean(disp.forceSubtitles));
      const chromeHidden = Boolean(disp.isPlayerChromeHidden);
      const k = Math.min(1, Math.min(W / 960, H / 540));
      const padX = Math.max(W * 0.085, 64 * k);
      const padTop = harmonyOn ? Math.max(H * 0.165, 118 * k) : Math.max(H * 0.095, 64 * k);
      const padBottom = subOn
        ? (chromeHidden ? Math.max(H * 0.235, 172 * k) : Math.max(H * 0.27, 196 * k))
        : (chromeHidden ? Math.max(H * 0.11, 72 * k) : Math.max(H * 0.16, 112 * k));
      const left = padX;
      const right = Math.max(left + 80 * k, W - padX);
      const top = padTop;
      const bottom = Math.max(top + 72 * k, H - padBottom);
      const w = right - left;
      const h = bottom - top;
      const cx = (left + right) * 0.5;
      const cy = (top + bottom) * 0.5 - h * 0.018;
      return { left, right, top, bottom, w, h, cx, cy };
    };

    const metrics = () => {
      const u = Math.min(W, H);
      const scale = numberSetting(settings(), 'fontScale', 1) * (ctx.getDisplay?.().lyricsFontScale ?? 1);
      return { W, H, u, fs: clamp(u * 0.066, 18, 124) * scale, dpr: app.renderer.resolution, safe: computeSafeRect() };
    };

    const scenes = createShots({
      layers: { text: textLayer, overlay: overlayLayer },
      radial: washTexture,
      lightBlade: lightBladeTexture,
      bokehOrb: bokehOrbTexture,
      // Upload a texture now (in the frame that built it) rather than in the frame that first draws it.
      upload: (source) => {
        try {
          app.renderer.texture.initSource(source);
        } catch {
          // Not fatal: the texture uploads on first draw instead.
        }
      },
      particles,
      metrics,
      fonts,
      colors: () => colors,
      settings: () => ({ ornaments: settings().ornaments !== false, motion: numberSetting(settings(), 'motion', 1) * intensityOf() }),
      onError: (error) => onFrameError?.(error),
      segment,
      wordColors,
    });

    const intensityOf = () => ({ calm: 0.8, chaotic: 1.2 }[ctx.getTheme().animationIntensity] ?? 1);
    const fastStyleOf = () => normalizeFastStyle(settings().fastStyle);
    const fusionStyleOf = () => normalizeFusionStyle(settings().fusionStyle);
    const curationDepthOf = () => normalizeCurationDepth(settings().curationDepth);

    // ------------------------------------------------------------ frame state

    let dirty = true;
    let lastTime = null;
    let lastWall = null;
    let energy = 0.4;
    let stageDrift = 1;
    let shutterPulse = 0;
    const breathState = { dollyTarget: 0, dolly: 0, bloomTarget: 0, pulse: 0 };
    const nebbiaSpot = createNebbiaSpotState();
    const dioramaRig = { x: 0, y: 0, vx: 0, vy: 0, scale: 1, vs: 0 };
    let lumiereLevel = 0;
    let nebbiaLevel = 0;
    let lumiereAngle = -0.22;
    let lumierePivotX = 0.36;
    let planFastStyle = fastStyleOf();
    let planFusionStyle = fusionStyleOf();
    let planCurationDepth = curationDepthOf();
    let lastLiveShell = -Infinity;
    let currentShot = null;
    let autoBudget = 1;
    let cost = 2;
    let peak = 0;
    let rendered = 0;
    let frameCount = 0;
    let particleCount = 0;
    let current = null;

    const resetFastBeatState = () => {
      shutterPulse = 0;
      breathState.dollyTarget = 0;
      breathState.dolly = 0;
      breathState.bloomTarget = 0;
      breathState.pulse = 0;
      nebbiaSpot.init = false;
      dioramaRig.vx = 0;
      dioramaRig.vy = 0;
      dioramaRig.vs = 0;
    };

    const applyPlan = ({ rebuildAll = false } = {}) => {
      note(`plan ${handle.entry?.status ?? ''}`);
      const wasCalm = Boolean(plan?.calm);
      const nextFastStyle = fastStyleOf();
      const nextFusionStyle = fusionStyleOf();
      const nextCurationDepth = curationDepthOf();
      plan = buildPlan({
        analysis: handle.analysis,
        direction: handle.direction,
        seed,
        segment,
        song: ctx.song,
        tempo: handle.entry?.audio ?? null,
        fastStyle: nextFastStyle,
        fusionStyle: nextFusionStyle,
        curationDepth: nextCurationDepth,
      });
      planFastStyle = plan.fastStyle;
      planFusionStyle = plan.fusionStyle;
      planCurationDepth = plan.curationDepth;
      const now = lastTime ?? (ctx.staticMode ? Infinity : ctx.lyricTime.get());
      scenes.setPlan(plan, handle.analysis, ctx.song, rebuildAll ? -Infinity : now);
      particles.setPlan(plan);
      computeColors();
      const firstPara = plan.paragraphs[0];
      const initShutter = !plan.calm && firstPara?.fastEngine === 'shutter';
      if (lastTime === null) stageDrift = initShutter ? 0.36 : 1;
      if (rebuildAll) {
        resetFastBeatState();
        const activePara = lastTime !== null ? paragraphAt(plan, lastTime, 1.5) : firstPara;
        stageDrift = !plan.calm && activePara?.fastEngine === 'shutter' ? 0.36 : 1;
        scenes.rebuild();
      } else if (!wasCalm && plan.calm && lastTime !== null) {
        // Entering calm mid-song (e.g. AI confirms a sad song): drop any active fast beat state or shell.
        resetFastBeatState();
        stageDrift = 1;
        particles.onSeek(now);
        scenes.rebuild();
      }
      dirty = true;
    };

    // ------------------------------------------------------------ geometry

    const layout = () => {
      note(`layout ${host.clientWidth}x${host.clientHeight}`);
      W = Math.max(1, host.clientWidth);
      H = Math.max(1, host.clientHeight);
      app.renderer.resize(W, H);
      vignette.position.set(W / 2, H / 2);
      vignette.width = Math.hypot(W, H) * 1.05;
      vignette.height = Math.hypot(W, H) * 1.05 * (H / W) * 1.15;
      grain.width = W;
      grain.height = H;
      camera.pivot.set(W / 2, H / 2);
      camera.filterArea = new PIXI.Rectangle(0, 0, W, H);
      scenes.rebuild();
      dirty = true;
    };

    const staticTime = () => {
      const line = ctx.lines[ctx.staticLineIndex ?? -1] ?? ctx.lines.find((l) => l.fullText?.trim());
      if (!line) return 1;
      return line.startTime + (line.endTime - line.startTime) * 0.62;
    };

    const ambientTargets = (paragraph, level) => {
      const density = numberSetting(settings(), 'particles', 1);
      if (density <= 0) return {};
      const fusion = paragraph?.fusionScene ?? plan?.curation?.primaryScene ?? 'lumiere';
      const name = paragraph?.weather ?? plan.weather;
      const e = paragraph?.energy ?? plan.mood.energy * 0.8;
      const quiet = paragraph?.accent === 'sparkler' ? 0.75 : 1;
      const sceneScale = fusion === 'metaphor' ? 0.68 : 1;
      const amount = clamp((0.42 + 0.45 * e) * (0.85 + 0.3 * level) * quiet * sceneScale * Math.min(1.2, density + 0.1));
      const out = name && name !== 'none' ? { [name]: amount } : {};
      // Nebbia intimacy: ONLY emit window-rain streaks when paragraph weather is genuinely `'rain'` (Dry Nebbia stays crystal-clear motes/stars + streetlamp Bokeh!).
      if (fusion === 'nebbia') {
        if (name === 'snow') {
          out.snow = Math.max(out.snow ?? 0, amount * 0.65);
        } else if (name === 'rain') {
          out.rain = Math.max(out.rain ?? 0, amount * 0.62);
        }
        out.dust = Math.max(out.dust ?? 0, amount * 0.55);
      } else {
        delete out.rain;
        if (fusion === 'metaphor') {
          delete out.petals;
          delete out.fireflies;
          delete out.snow;
        } else if (fusion === 'hanabi' && (paragraph?.kind === 'verse' || paragraph?.kind === 'intro')) {
          out.fireflies = Math.max(out.fireflies ?? 0, amount * 0.46);
          out.dust = Math.max(out.dust ?? 0, amount * 0.5);
        }
      }
      return out;
    };

    /*
     * The host's lyric clock follows the audio element, which advances in uneven steps. Animating
     * straight off it makes motion judder even at a steady frame rate. This clock advances by the
     * wall time of each frame and leans gently (≈0.2 s) toward the host's time; a jump of more than
     * 0.3 s (a seek) is taken at once, and if the host time stops moving (buffering) it holds.
     */
    let clock = null;
    let hostLast = null;
    let hostStill = 0;
    const smoothClock = (host, wallDt, paused) => {
      if (host !== hostLast) hostStill = 0;
      else hostStill += wallDt;
      hostLast = host;
      if (clock === null || paused || wallDt <= 0 || wallDt > 0.25) {
        clock = host;
        return clock;
      }
      // Where the song really is: the host's last value plus the time since it last changed
      // (a stepped clock is exact at the moment it steps). Past 0.35 s without a step the host
      // has stalled (buffering): hold.
      if (hostStill > 0.35) return clock;
      const estimate = host + hostStill;
      const predicted = clock + wallDt;
      const error = estimate - predicted;
      if (Math.abs(error) > 0.3) {
        clock = estimate;
        return clock;
      }
      // Lean toward the estimate over ~0.4 s; never backwards.
      clock = Math.max(clock, predicted + error * Math.min(1, wallDt / 0.4));
      return clock;
    };

    // ------------------------------------------------------------ diagnostics
    // A short trail of what happened, and the first errors of each mount with their stacks, kept in
    // the mod's data file ("diag") so a failure seen in Folia can be read back exactly.
    const trail = [];
    const note = (what) => {
      trail.push(`${(lastTime ?? 0).toFixed(2)} ${what}`);
      if (trail.length > 30) trail.shift();
    };
    let errorsThisMount = 0;
    const onFrameError = (error) => {
      errorsThisMount += 1;
      const message = String(error?.message ?? error);
      if (errorsThisMount <= 3) {
        const record = {
          at: new Date().toISOString(),
          message,
          stack: String(error?.stack ?? '').slice(0, 2400),
          song: ctx.song?.title ?? '',
          t: lastTime,
          dpr: app.renderer.resolution,
          size: [W, H],
          scene: scenes.debugState?.(),
          trail: [...trail],
        };
        folium.log.error('花笺渲染出错（已自动恢复）', { message, first: record.stack.split('\n').slice(0, 3).join(' | ') });
        if (folium.env?.context === 'main') {
          Promise.resolve(folium.storage.get('diag')).then((old) => {
            const list = Array.isArray(old) ? old : [];
            list.push(record);
            return folium.storage.set('diag', list.slice(-8));
          }).catch(() => {});
        }
      }
      // An exception inside a render leaves PixiJS's queue of pending updates half processed;
      // left alone, every later frame fails on it. Force a clean rebuild of the instructions.
      const group = app.stage.renderGroup;
      if (group) {
        group.structureDidChange = true;
        if (group.childrenRenderablesToUpdate) {
          group.childrenRenderablesToUpdate.list.length = 0;
          group.childrenRenderablesToUpdate.index = 0;
        }
      }
      dirty = true;
    };

    const frame = () => {
      try {
        renderFrame();
      } catch (error) {
        onFrameError(error);
      }
    };

    const renderFrame = () => {
      if (disposed || !plan) return;
      if (quality() === 'eco' && (frameCount++ & 1)) return;
      const wall = performance.now();
      const wallDt = lastWall === null ? 0 : (wall - lastWall) / 1000;
      const t = ctx.staticMode ? staticTime() : smoothClock(ctx.lyricTime.get(), wallDt, ctx.isPaused());
      const songDt = lastTime === null ? 0 : t - lastTime;
      const seeked = lastTime !== null && (songDt < -0.05 || Math.abs(songDt - wallDt) > SEEK_JUMP_SEC);
      lastTime = t;
      lastWall = wall;
      if (seeked) {
        note(`seek to ${t.toFixed(2)}`);
        peak = 0;
        cost = 0.8;
        resetFastBeatState();
        particles.onSeek(t);
        scenes.onSeek();
        ear.reset();
      }
      const dt = seeked ? 0 : clamp(songDt, 0, 0.1);
      // Nothing moves while the clock stands still, unless something changed or the user seeked (paused or not).
      if (dt === 0 && !dirty && !seeked) return;

      const begin = performance.now();
      const playing = live && dt > 0 && !ctx.isPaused();
      const reading = playing ? ear.step(ctx.audio, t, dt) : ear.idle();
      if (playing) {
        rhythm.feed(t, ctx.audio.getSpectrum?.() ?? null, ctx.audio.getPower(), dt);
        estimateSoon(t);
      }
      const paragraph = paragraphAt(plan, t, 1.5) ?? (plan.paragraphs.length === 0 ? { weather: plan.weather, energy: plan.mood.energy, burst: 0.5, accent: plan.mood.valence > 0.6 && plan.mood.energy > 0.6 ? 'fireworks' : null } : null);
      current = paragraph;
      const motion = numberSetting(settings(), 'motion', 1) * intensityOf();
      energy = damp(energy, paragraph?.energy ?? plan.mood.energy * 0.8, 1.5, dt);

      // Live hits: on the beat grid once the tempo is known (steady, and on the beat people feel),
      // otherwise on raw onsets. Silence plays no beats. Shells in fireworks paragraphs, a push of
      // the camera in loud ones.
      const beat = grid && reading.active ? gridBeat(t - dt, t) * (0.6 + 0.6 * reading.level) : 0;
      const onset = (grid ? beat : reading.onset) * motion;
      const shellCue = grid ? beat >= 0.6 * motion && gridBeat(t - dt, t) === 1 : onset > 0.35;
      if (onset > 0 && paragraph?.accent === 'fireworks' && paragraph?.fusionScene === 'hanabi' && shellCue && t - lastLiveShell > Math.max(0.45, 1.6 - paragraph.burst)) {
        lastLiveShell = t;
        const r = (slot) => hash01(Math.floor(t * 20), slot, seed);
        const sky = pickFireworkSkyAnchor(r(1), r(2), Math.floor(t * 3));
        particles.addLiveShell({ t0: t, x: sky.x, y: sky.y, type: r(3) < 0.6 ? 'spark' : 'peony', color: Math.floor(r(4) * 8), scale: (0.5 + 0.3 * onset) * sky.scaleMul, rise: false, seed: Math.floor(r(5) * 1e9) });
      }
      // Dual-engine zero-jitter beat routing:
      // - `shutter` (Engine B v2): stage locked (1.000, XY=0), beat drives only outer 1px shutterRail caliper.
      // - `silk` (Engine A v2): critically-damped axial dolly breath (~1.010–1.015x, XY=0) + amber backlight bloom.
      // - `null` (calm / gentle / lyrical slow passages): 100% beat-immune, zero caliper, zero sweep, zero dolly.
      const temperament = paragraph?.temperament ?? 'lyrical';
      let plannedShot = null;
      for (const s of plan.shots) {
        if (t >= s.show && t < s.exitStart) plannedShot = s;
        if (s.show > t) break;
      }
      const activeEngine = plan.calm
        ? null
        : (shotEngineOf(plannedShot) ?? paragraph?.fastEngine ?? resolveFastEngine({ calm: plan.calm, temperament, fastStyle: plan.fastStyle }));

      let framePulse = 0;
      if (activeEngine === 'shutter') {
        const shutterGain = temperament === 'punchy' ? 1 : 0.85;
        if (onset > 0.22) shutterPulse = Math.max(shutterPulse, clamp(onset * shutterGain, 0, 1.15));
        shutterPulse = damp(shutterPulse, 0, 0.16, dt);
        stepDollyBreath(breathState, { onset: 0, beatGain: 0, dt });
        framePulse = shutterPulse;
      } else if (activeEngine === 'silk') {
        const silkGain = temperament === 'punchy' ? 1 : 0.82;
        stepDollyBreath(breathState, { onset, beatGain: silkGain, dt });
        shutterPulse = damp(shutterPulse, 0, 0.16, dt);
        framePulse = breathState.pulse;
      } else {
        stepDollyBreath(breathState, { onset: 0, beatGain: 0, dt });
        shutterPulse = damp(shutterPulse, 0, 0.16, dt);
        framePulse = 0;
      }

      particles.setAmbient(ambientTargets(paragraph, reading.level));
      const showText = ctx.getDisplay?.().showText !== false;
      if (textLayer.visible !== showText) note(`text ${showText ? 'shown' : 'hidden'}`);
      textLayer.visible = showText;
      const effects = scenes.update(t, { level: reading.level, motion, pulse: framePulse });
      currentShot = scenes.current(t);
      const focalTarget = scenes.activeTarget?.(t) ?? null;
      const activeFusion = currentShot?.fusionScene ?? paragraph?.fusionScene ?? (plan.calm ? 'nebbia' : 'lumiere');
      const snapFrame = ctx.staticMode || seeked || dt === 0;

      // Un-freeze shutter stage-level dead-webpage lock: allow gentle 0.36x cinema float & Diorama SmoothDamp continuity
      // while per-character coordinates inside singing dwell remain 100% locked!
      const resolvedEngine = plan.calm ? null : (shotEngineOf(currentShot) ?? activeEngine);
      const targetDrift = resolvedEngine === 'shutter' ? (plan.fastStyle === 'shutter' ? 0.28 : 0.42) : 1;
      stageDrift = snapFrame ? targetDrift : damp(stageDrift, targetDrift, 0.45, dt);
      const dolly = resolvedEngine === 'silk' ? breathState.dolly : (resolvedEngine === 'shutter' ? shutterPulse * 0.006 : 0);
      const baseCam = computeStageCamera({ t, W, H, seed, energy, motion, driftScale: stageDrift, dolly });

      // Diorama 2.5D SmoothDamp axial scale breathing (strictly centered: zero lateral rig sway!):
      let rigScale = 1;
      if (activeFusion === 'diorama' && currentShot?.diorama) {
        const goalS = 1 + 0.014 * energy * motion;
        if (snapFrame) {
          dioramaRig.scale = goalS;
          dioramaRig.vs = 0;
        } else {
          const ss = smoothDamp(dioramaRig.scale, goalS, dioramaRig.vs, 0.42, dt);
          dioramaRig.scale = ss.value;
          dioramaRig.vs = ss.velocity;
        }
        rigScale = dioramaRig.scale;
      } else if (!snapFrame) {
        const ss = smoothDamp(dioramaRig.scale, 1, dioramaRig.vs, 0.42, dt);
        dioramaRig.scale = ss.value;
        dioramaRig.vs = ss.velocity;
        rigScale = dioramaRig.scale;
      }
      dioramaRig.x = 0;
      dioramaRig.y = 0;
      dioramaRig.vx = 0;
      dioramaRig.vy = 0;
      camera.position.set(baseCam.x, baseCam.y);
      camera.scale.set(baseCam.scale * rigScale);

      // ---- Five-Scene Fusion Stage Lighting Update (Lumiere beam & ±54° lightsOut reignite, Nebbia foggy bokeh, Hanabi sunset bloom, Diorama skylight) ----
      let activeLightsOut = null;
      if (activeFusion === 'lumiere') {
        for (const lo of plan.lightsOuts ?? []) {
          const t0 = lo.t0 ?? (lo.t - 0.22);
          if (t >= t0 - 0.02 && t <= t0 + 0.96) {
            activeLightsOut = t0;
            break;
          }
        }
      }
      const transparentReignite = colors.transparent && activeLightsOut !== null && t >= activeLightsOut + 0.34 && t <= activeLightsOut + 0.94;
      const wantLumiere = (!colors.transparent || transparentReignite) && activeFusion === 'lumiere' ? 1 : 0;
      const wantNebbia = !colors.transparent && activeFusion === 'nebbia' ? 1 : 0;
      lumiereLevel = snapFrame || transparentReignite ? wantLumiere : damp(lumiereLevel, wantLumiere, 0.36, dt);
      nebbiaLevel = snapFrame ? wantNebbia : damp(nebbiaLevel, wantNebbia, 0.42, dt);

      let lightsOutVigBoost = 0;
      if (lumiereLevel > 0.004) {
        const spec = currentShot?.lumiere;
        let goalAngle = -0.31 + 0.035 * Math.sin(t * 0.28);
        if (spec && currentShot) {
          const sweepU = smootherstep(clamp((t - currentShot.show) / 0.68));
          const microOffset = clamp((spec.beamFrom + (spec.beamAngle - spec.beamFrom) * sweepU) * 0.14, -0.06, 0.06);
          goalAngle = -0.31 + microOffset;
        }
        lumiereAngle = snapFrame ? goalAngle : damp(lumiereAngle, goalAngle, 0.28, dt);
        lumierePivotX = 0.22;
        const sweepEcho = effects.lumiereSweepOffset ?? 0;

        // Lumiere 4B `lightsOut`: 0.24s pull-switch extinguish to 2% dark-theater hush -> ±54° -> ±14° dual spot grand sweep to 1.48x champagne gold!
        let lightsOutFactor = 1;
        let reigniteActive = false;
        let reigniteSweep = 1;
        let reigniteBoost = 1;
        if (activeLightsOut !== null) {
          const dt0 = t - activeLightsOut;
          if (dt0 >= 0 && dt0 < 0.24) {
            const down = smootherstep(dt0 / 0.24);
            lightsOutFactor = 1 - 0.98 * down;
            lightsOutVigBoost = (colors.daylight ? 0.16 : 0.26) * down;
          } else if (dt0 >= 0.24 && dt0 < 0.34) {
            lightsOutFactor = 0.02;
            lightsOutVigBoost = colors.daylight ? 0.16 : 0.26;
          } else if (dt0 >= 0.34 && dt0 <= 0.94) {
            reigniteActive = true;
            const uRe = progress(t, activeLightsOut + 0.34, 0.6);
            reigniteSweep = easeSeptic(uRe);
            const up = easeOutQuart(progress(t, activeLightsOut + 0.34, 0.18));
            const settle = smootherstep(progress(t, activeLightsOut + 0.52, 0.42));
            lightsOutFactor = 0.02 + 0.98 * up;
            reigniteBoost = lerp(1.48 * up, 1.0, settle);
            lightsOutVigBoost = (colors.daylight ? 0.16 : 0.26) * (1 - up);
          }
        }

        const lumiereVis = lumiereLevel * lightsOutFactor;
        const isLumiereChorus = Boolean(paragraph?.kind === 'chorus' || paragraph?.climax || energy >= 0.54 || reigniteActive);
        const diag = Math.hypot(W, H);
        lumiereCanopyGlow.visible = !colors.transparent && lumiereVis > 0.004;
        if (lumiereCanopyGlow.visible) {
          lumiereCanopyGlow.position.set(W * 0.46, H * 0.12);
          lumiereCanopyGlow.width = W * (isLumiereChorus ? 1.35 : 1.08);
          lumiereCanopyGlow.height = H * (isLumiereChorus ? 0.95 : 0.72);
          lumiereCanopyGlow.tint = colors.daylight
            ? colors.lumiereChorusGold
            : (isLumiereChorus ? colors.lumiereChorusGold : toNumber(parseColor('#7db4ff')));
          lumiereCanopyGlow.alpha = Math.min(0.46, (colors.daylight ? (isLumiereChorus ? 0.22 : 0.14) : (isLumiereChorus ? 0.21 : 0.095)) * lumiereVis * (reigniteActive ? reigniteBoost : 1));
        }

        const BLADES = [
          { x0: -0.02, w: 0.195, len: 1.1, ang: -0.02, vAlpha: 0.22, cAlpha: 0.34, dayA: 0.34, chorusOnly: false, gold: true },
          { x0: 0.085, w: 0.112, len: 1.04, ang: 0.0, vAlpha: 0.25, cAlpha: 0.38, dayA: 0.38, chorusOnly: false, gold: false },
          { x0: 0.165, w: 0.072, len: 0.94, ang: 0.015, vAlpha: 0.04, cAlpha: 0.31, dayA: 0.3, chorusOnly: true, gold: true },
          { x0: 0.725, w: 0.185, len: 1.08, ang: 0.01, vAlpha: 0.2, cAlpha: 0.36, dayA: 0.36, chorusOnly: false, gold: false },
          { x0: 0.84, w: 0.125, len: 1.0, ang: -0.015, vAlpha: 0.03, cAlpha: 0.31, dayA: 0.3, chorusOnly: true, gold: true },
        ];
        lumiereCones.forEach((cone, idx) => {
          const b = BLADES[idx];
          const isMainSpot = idx === 0 || idx === 3;
          if (colors.transparent && (!reigniteActive || !isMainSpot)) {
            cone.visible = false;
            return;
          }
          const baseA = colors.transparent
            ? 0.22 * Math.sin(Math.PI * clamp((t - (activeLightsOut + 0.34)) / 0.6))
            : colors.daylight
              ? (isLumiereChorus ? b.dayA * 1.15 : (b.chorusOnly ? b.dayA * 0.28 : b.dayA * 0.78))
              : (isLumiereChorus ? b.cAlpha : b.vAlpha);
          const shimmer = 0.92 + 0.08 * Math.sin(t * 0.85 + idx * 1.4);
          const spotGain = reigniteActive ? (isMainSpot ? reigniteBoost : reigniteSweep * 0.92) : 1;
          const a = Math.min(colors.transparent ? 0.26 : 0.72, baseA * shimmer * (colors.transparent ? 1 : lumiereVis) * spotGain);
          cone.visible = a > 0.003;
          if (!cone.visible) return;
          if (reigniteActive && isMainSpot) {
            const isLeft = idx === 0;
            const rotStart = isLeft ? -0.95 : 0.95;
            const rotEnd = isLeft ? -0.24 : 0.24;
            const xStart = isLeft ? 0.14 : 0.86;
            const xEnd = b.x0;
            const blendBack = smootherstep(clamp((t - (activeLightsOut + 0.68)) / 0.26));
            const spotRot = lerp(rotStart, rotEnd, reigniteSweep);
            cone.position.set(W * lerp(xStart, xEnd, blendBack), -H * 0.07);
            cone.rotation = lerp(spotRot, lumiereAngle + b.ang + sweepEcho, blendBack);
            cone.width = W * lerp(0.26, b.w, blendBack);
            cone.height = diag * 1.28;
            cone.tint = colors.lumiereChorusGold;
          } else {
            cone.position.set(W * b.x0, -H * 0.07);
            cone.rotation = lumiereAngle + b.ang + sweepEcho;
            cone.width = W * b.w;
            cone.height = diag * b.len;
            cone.tint = colors.daylight
              ? (b.gold ? colors.lumiereChorusGold : colors.lumiereVerseTint)
              : (isLumiereChorus ? (b.gold ? colors.lumiereChorusGold : colors.lumiereChorusIvory) : colors.lumiereVerseTint);
          }
          cone.alpha = a;
        });
      } else {
        lumiereCanopyGlow.visible = false;
        for (const cone of lumiereCones) cone.visible = false;
      }

      stepNebbiaSpot(nebbiaSpot, {
        targetX: focalTarget?.x ?? W * 0.5,
        targetY: focalTarget?.y ?? H * 0.46,
        targetR: focalTarget?.r ?? 52,
        active: Boolean(wantNebbia && focalTarget?.active),
        dt,
        snap: snapFrame,
      });
      // Nebbia v3: Wong Kar-wai wet rain-glass streetlamp bokeh orbs swell 1.38x & brighten +55% through `warmBreath` mist!
      const glassVis = nebbiaLevel * (0.66 + 0.34 * nebbiaSpot.intensity);
      const breathEnv = effects.warmBreathEnv ?? 0;
      if (glassVis > 0.004) {
        const leanX = ((nebbiaSpot.x || W * 0.5) - W * 0.5) * 0.14;
        const leanY = ((nebbiaSpot.y || H * 0.46) - H * 0.46) * 0.12;
        const u = Math.min(W, H);
        const bokehSwell = colors.daylight ? (1 + 0.45 * breathEnv) : (1 + 0.38 * breathEnv);
        const bokehGlowMul = colors.daylight ? (1 + 1.8 * breathEnv) : (1 + 0.55 * breathEnv);
        const BOKEH_LAYOUT = [
          // Left wet rain-cyan refraction wash + 2 overlapping out-of-focus streetlamp bokeh discs
          { bx: 0.17, by: 0.35, rw: 0.44, rh: 0.4, aDark: 0.15, aDay: 0.14, spd: 0.31, ph: 0.4 },
          { bx: 0.135, by: 0.31, rw: 0.21, rh: 0.21, aDark: 0.22, aDay: 0.19, spd: 0.42, ph: 1.7 },
          { bx: 0.225, by: 0.44, rw: 0.13, rh: 0.13, aDark: 0.17, aDay: 0.15, spd: 0.53, ph: 3.1 },
          // Right warm tungsten-amber streetlamp refraction halo + 2 soft-focus golden bokeh discs
          { bx: 0.83, by: 0.61, rw: 0.48, rh: 0.42, aDark: 0.17, aDay: 0.15, spd: 0.28, ph: 2.2 },
          { bx: 0.845, by: 0.57, rw: 0.23, rh: 0.23, aDark: 0.25, aDay: 0.21, spd: 0.39, ph: 4.3 },
          { bx: 0.755, by: 0.67, rw: 0.145, rh: 0.145, aDark: 0.18, aDay: 0.16, spd: 0.48, ph: 5.4 },
        ];
        nebbiaBokehs.forEach((orb, idx) => {
          const cfg = BOKEH_LAYOUT[idx];
          const wx = Math.sin(t * cfg.spd + cfg.ph) * 14;
          const wy = Math.cos(t * (cfg.spd * 0.85) + cfg.ph) * 11;
          const swell = (0.94 + 0.06 * Math.sin(t * 0.7 + cfg.ph)) * bokehSwell;
          orb.visible = true;
          orb.position.set(W * cfg.bx + leanX + wx, H * cfg.by + leanY + wy);
          orb.width = u * cfg.rw * swell;
          orb.height = u * cfg.rh * swell;
          orb.alpha = Math.min(0.82, (colors.daylight ? cfg.aDay : cfg.aDark) * bokehGlowMul * glassVis);
        });
        const focalVis = nebbiaLevel * nebbiaSpot.intensity;
        nebbiaHalo.visible = focalVis > 0.006;
        if (nebbiaHalo.visible) {
          nebbiaHalo.position.set(nebbiaSpot.x, nebbiaSpot.y);
          nebbiaHalo.width = Math.max(190, nebbiaSpot.r * 5.0) * (1 + 0.24 * breathEnv);
          nebbiaHalo.height = Math.max(138, nebbiaSpot.r * 3.4) * (1 + 0.24 * breathEnv);
          nebbiaHalo.alpha = (colors.daylight ? 0.07 : 0.135) * focalVis;
        }
      } else {
        for (const orb of nebbiaBokehs) orb.visible = false;
        nebbiaHalo.visible = false;
      }

      const hanabiBloom = !colors.transparent ? resolveHanabiBloom({ paragraph, plan, pulse: framePulse }) : 0;
      const bloomBurstWave = !colors.transparent ? (effects.hanabiBloomEnv ?? 0) : 0;
      const showHanabiBloom = hanabiBloom > 0.006 || bloomBurstWave > 0.004;
      hanabiBloomOuter.visible = showHanabiBloom;
      hanabiBloomSprite.visible = showHanabiBloom;
      if (showHanabiBloom) {
        const swell = 1 + 0.045 * framePulse;
        hanabiBloomOuter.position.set(W * 0.5, H * 0.42);
        hanabiBloomOuter.width = W * (1.36 + 0.46 * bloomBurstWave) * swell;
        hanabiBloomOuter.height = H * (1.3 + 0.36 * bloomBurstWave) * swell;
        hanabiBloomOuter.alpha = Math.min(0.66, (colors.daylight ? 0.095 * hanabiBloom + 0.14 * bloomBurstWave : 0.22 * hanabiBloom + 0.24 * bloomBurstWave));
        hanabiBloomSprite.position.set(W * 0.5, H * 0.4);
        hanabiBloomSprite.width = W * (0.86 + 0.62 * bloomBurstWave) * swell;
        hanabiBloomSprite.height = H * (0.82 + 0.48 * bloomBurstWave) * swell;
        hanabiBloomSprite.alpha = Math.min(0.6, (colors.daylight ? 0.068 * hanabiBloom + 0.12 * bloomBurstWave : 0.16 * hanabiBloom + 0.2 * bloomBurstWave));
      }
      const showDioramaSky = !colors.transparent && activeFusion === 'diorama';
      dioramaSkylight.visible = showDioramaSky;
      if (showDioramaSky) {
        const isChorus = paragraph?.kind === 'chorus' || paragraph?.climax || energy >= 0.72;
        const skyMul = isChorus ? 1.48 : 0.82;
        const pushEnv = effects.dioramaPushEnv ?? 0;
        const craneEnv = effects.dioramaCraneEnv ?? 0;
        const skyPulse = Math.max(pushEnv, craneEnv * 1.12);
        const craneShiftY = craneEnv * (effects.dioramaCraneDir ?? 1) * H * 0.14;
        dioramaSkylight.position.set(W * 0.5, H * 0.46 - craneShiftY);
        dioramaSkylight.width = W * (isChorus ? 0.56 : 0.44) * (1 + 0.48 * skyPulse);
        dioramaSkylight.height = H * (isChorus ? 0.6 : 0.48) * (1 + 0.42 * skyPulse);
        dioramaSkylight.alpha = Math.min(0.72, (colors.daylight ? 0.085 * skyMul + 0.15 * skyPulse : 0.175 * skyMul + 0.3 * skyPulse));
      }

      const safeFlash = colors.transparent ? 0 : effects.flash;
      post.set({
        rgb: 0,
        flash: safeFlash,
        distort: effects.distort * motion,
        flashColor: effects.flashColor ?? (colors.daylight ? [colors.accent.r, colors.accent.g, colors.accent.b] : [1, 0.94, 0.84]),
        transparent: colors.transparent,
      });
      // Scene-differentiated colour field, Diorama vanishing-point corridor skylight, vignette & film grain.
      const sceneTone = SCENE_PROFILES[activeFusion]?.stageTone ?? SCENE_PROFILES.lumiere.stageTone;
      const bloom = Math.max(resolvedEngine === 'silk' ? breathState.pulse : 0, hanabiBloom * 0.75);
      const baseFieldAlpha = (colors.daylight ? 0.07 : 0.085) + 0.07 * energy + 0.038 * reading.level + 0.042 * bloom;
      const fieldAlpha = baseFieldAlpha * (colors.daylight ? 1 : sceneTone.fieldAlphaMul);
      const fieldSwell = 1 + 0.048 * bloom;
      field.forEach((light, i) => {
        if (i === 0 && activeFusion === 'diorama') {
          // Diorama 2.5D corridor vanishing-point skylight at geometric horizon center.
          light.position.set(W * 0.5, H * 0.48);
          light.width = W * 0.66 * fieldSwell;
          light.height = H * 0.7 * fieldSwell;
          light.alpha = fieldAlpha * 1.18;
          return;
        }
        const phase = (seed % 11) + i * 2.1;
        light.position.set(W * (0.5 + 0.34 * Math.sin(t * 0.021 + phase)), H * (0.48 + 0.26 * Math.cos(t * 0.017 + phase * 1.3)));
        light.width = W * (0.9 + 0.1 * i) * fieldSwell;
        light.height = H * (1.05 + 0.1 * i) * fieldSwell;
        light.alpha = fieldAlpha * (i === 0 ? 1 : 0.75);
      });
      const darkVigBase = sceneTone.vignetteDark ?? (resolvedEngine === 'silk' ? 0.48 : 0.5);
      vignette.alpha = Math.min(0.88, (colors.daylight ? 0.095 : darkVigBase) + (colors.daylight ? 0.012 : 0.042) * bloom + lightsOutVigBoost);
      const grainOn = settings().grain !== false && autoBudget > 0.45 && !colors.transparent;
      grain.visible = grainOn;
      if (grainOn) {
        const tick = Math.floor(t * 24);
        grain.alpha = colors.daylight ? 0.022 : (sceneTone.grainDark ?? 0.045);
        grain.tilePosition.set(hash01(tick, 1) * 160, hash01(tick, 2) * 160);
      }

      // Only Nebbia rainy/snowy windows draw 40-64px out-of-focus bokeh ring discs in dust particles!
      particles.setBokehRings(activeFusion === 'nebbia');
      particleCount = particles.update(t, dt, { width: W, height: H, live: { onset, boost: onset * (paragraph?.burst ?? 0) }, snap: ctx.staticMode || seeked || dt === 0 });
      app.render();
      dirty = false;

      // Governor: the cost of this frame's work (JS + draw submission), averaged.
      // A frame that built a scene (atlases, sprites) is a one-off: capped so it cannot swing the average.
      const spent = performance.now() - begin;
      cost = cost * 0.94 + Math.min(spent, cost * 3 + 2) * 0.06;
      // The worst single frame of the last few seconds: what a stutter would show up as.
      peak = Math.max(spent, peak * Math.exp(-wallDt / 3));
      if (globalThis.__HUAJIAN_DEBUG__) {
        const frames = (globalThis.__huajianFrames ??= []);
        frames.push(+spent.toFixed(2));
        const steps = (globalThis.__huajianSteps ??= []);
        steps.push([+(songDt * 1000).toFixed(1), +(wallDt * 1000).toFixed(1)]);
        if (steps.length > 4000) steps.shift();
        if (spent > 6) (globalThis.__huajianSlow ??= []).push({ ms: +spent.toFixed(1), t: +t.toFixed(2), post: post.filter.enabled, particles: particleCount, built: (globalThis.__huajianBuilds ?? []).filter((b) => Math.abs(b[2] - t) < 0.01).map((b) => b[0]) });
        if (frames.length > 4000) frames.shift();
      }
      rendered += 1;
      if (rendered % 60 === 0 && quality() !== 'high') {
        if (cost > 7 && autoBudget > 0.35) autoBudget *= 0.8;
        else if (cost < 3 && autoBudget < 1) autoBudget = Math.min(1, autoBudget * 1.1);
      }
      const density = numberSetting(settings(), 'particles', 1);
      const qualityScale = quality() === 'eco' ? 0.6 : quality() === 'high' ? 1.25 : 1;
      particles.setBudget(density * qualityScale * autoBudget);
    };

    // ------------------------------------------------------------ director overlay (optional)

    var overlay = document.createElement('div');
    overlay.style.cssText = 'position:absolute;left:16px;bottom:14px;padding:8px 12px;border-radius:10px;background:rgba(9,13,22,.56);border:1px solid rgba(255,255,255,.11);backdrop-filter:blur(6px);font:11.5px/1.55 "SF Pro Text","Segoe UI","PingFang SC","Microsoft YaHei UI",system-ui,sans-serif;color:rgba(244,247,252,.78);text-shadow:0 1px 2px rgba(0,0,0,.65);white-space:pre;pointer-events:none;z-index:12;';
    computeColors();
    host.appendChild(overlay);
    const SCENE_NAMES = { center: '居中', whisper: '低语', stanza: '诗稿', vertical: '竖排', hero: '冲击', collage: '动感' };
    const LAYOUT_NAMES = {
      orbit: '环绕', impact: '冲击', column: '杂志栏', ribbon: '横带', scatter: '散布', tableau: '小诗',
      stairs: '阶梯', split: '对角', drop: '侧栏', rhythm: '交替', lyric: '流光', cloud: '云阶',
      shards: '心象', couplet: '对句', world: '浮名', page: '诗稿页', vertical: '竖排页', type: '凝彩', hero: '巨字',
    };
    const MOTIF_NAMES = { celestial: '星月', botanical: '花木', geometric: '几何', editorial: '取景' };
    const audioLine = (f) => {
      if (!f?.heard) return '节奏与调性：还在听';
      const bpm = f.bpm ? `${Math.round(f.bpm)} BPM（${f.confidence >= 0.45 ? '已对拍' : '不确定'}）` : '节奏还没听出来';
      const key = f.key && f.keyConfidence >= 0.4 ? ` · ${keyName(f)}` : '';
      return `${bpm}${key} · 已听 ${f.heard} 秒`;
    };
    const TEMPERAMENT_NAMES = { gentle: '静', lyrical: '抒', dramatic: '烈', punchy: '燃' };
    const ENGINE_NAMES = { shutter: '快门', silk: '流光' };
    const WEATHER_NAMES = { none: '无', dust: '浮尘', rain: '雨丝', snow: '飘雪', petals: '落花', fireflies: '萤火', embers: '余烬', stars: '星空', sparkler: '线香花火', fireworks: '烟花' };
    const updateOverlay = () => {
      const on = settings().showDirector === true && !ctx.isPreview;
      overlay.style.display = on ? 'block' : 'none';
      if (!on || !plan) return;
      const entry = handle.entry;
      const d = handle.direction;
      const p = current;
      const scene = p?.scene ? SCENE_NAMES[p.scene] : '—';
      const weather = WEATHER_NAMES[p?.weather ?? plan.weather] ?? '';
      const accent = p?.accent ? ` + ${WEATHER_NAMES[p.accent]}` : '';
      const motif = plan.motif && MOTIF_NAMES[plan.motif] ? ` · 意象 ${MOTIF_NAMES[plan.motif]}` : '';
      const shot = currentShot;
      const layoutLabel = shot ? (LAYOUT_NAMES[shot.layout] ?? shot.layout) : '';
      const fusionTag = (shot?.fusionScene ?? p?.fusionScene) && FUSION_SCENE_NAMES[shot?.fusionScene ?? p?.fusionScene]
        ? `【${FUSION_SCENE_NAMES[shot?.fusionScene ?? p?.fusionScene]}】`
        : '';
      const engineTag = shot?.fastEngine && ENGINE_NAMES[shot.fastEngine] ? `[${ENGINE_NAMES[shot.fastEngine]}] ` : '';
      const recipe = shot ? `${fusionTag}${engineTag}${TEMPERAMENT_NAMES[shot.temperament] ?? ''} · ${layoutLabel} · 进 ${shot.enter} · 唱 ${shot.sing} · 退 ${shot.exit} · 镜 ${shot.camera} · 转 ${shot.transIn}` : '';
      const soulBadge = plan.curation ? ` · 灵魂：${formatCurationSoul(plan.curation)}` : '';
      const statusLabel = entry.status === 'cached' && d.v && d.v < 3
        ? `AI 导演（记忆 v${d.v} · 智能定调）`
        : (STATUS_TEXT[entry.status] ?? entry.status);
      overlay.textContent = [
        `花笺 · ${statusLabel}${soulBadge}${d.summary ? ` · ${d.summary}` : ''}`,
        audioLine(entry.audio),
        `明暗 ${d.valence.toFixed(2)}  能量 ${d.energy.toFixed(2)}  冷暖 ${d.warmth.toFixed(2)}${motif}  ·  ${scene} / ${weather}${accent}`,
        recipe,
        `平均 ${cost.toFixed(1)} ms · 峰值 ${peak.toFixed(1)} ms · ${particleCount} 粒子 · 预算 ${(autoBudget * 100).toFixed(0)}%`,
      ].join('\n');
    };

    // ------------------------------------------------------------ wiring

    applyPlan();
    layout();
    // Compile post pass, resident 2-slot BlurFilter shaders & pre-baked inkFlood texture now at startup,
    // so the very first lyric transition pays 0.00ms shader compilation or texture-upload penalty.
    scenes.beginWarmUp?.();
    post.set({ rgb: 0.001 });
    app.render();
    post.set({});
    scenes.endWarmUp?.();
    app.render();
    // The dev harness sets this flag to inspect the stage; Folia never does.
    if (globalThis.__HUAJIAN_DEBUG__) globalThis.__huajian = { app, camera, post, particles, shots: scenes, PIXI, rhythm, handle, getPlan: () => plan };

    const offUpdate = handle.onUpdate(() => applyPlan());
    const wcCache = new WeakMap();
    const wordColorsSig = (list) => {
      if (!Array.isArray(list) || !list.length) return '';
      let sig = wcCache.get(list);
      if (sig === undefined) {
        sig = list.map((item) => `${item?.word ?? ''}:${item?.color ?? ''}`).join(',');
        wcCache.set(list, sig);
      }
      return sig;
    };
    let lookKey = '';
    const keyOfLook = () => {
      const theme = ctx.getTheme();
      const disp = ctx.getDisplay?.() ?? {};
      const safe = computeSafeRect();
      const font = fonts();
      return [
        font.family,
        font.weight,
        theme.primaryColor,
        theme.accentColor,
        theme.secondaryColor,
        theme.isDaylight,
        Boolean(ctx.getSurface?.()?.transparent),
        wordColorsSig(theme.wordColors),
        settings().fontScale,
        settings().typeface,
        settings().ornaments,
        disp.lyricsFontScale,
        Math.round(safe.top),
        Math.round(safe.bottom),
      ].join('|');
    };
    lookKey = keyOfLook();
    const offChange = ctx.onChange(() => {
      handle.updateTheme(ctx.getTheme());
      if (fastStyleOf() !== planFastStyle || fusionStyleOf() !== planFusionStyle || curationDepthOf() !== planCurationDepth) {
        note(`style ${fusionStyleOf()}/${fastStyleOf()}/${curationDepthOf()}`);
        applyPlan({ rebuildAll: true });
        lookKey = keyOfLook();
        return;
      }
      const next = keyOfLook();
      if (next !== lookKey) {
        lookKey = next;
        computeColors();
        note('rebuild');
        scenes.rebuild();
      }
      dirty = true;
    });
    const offResize = ctx.onResize(() => {
      if (host.clientWidth !== W || host.clientHeight !== H) layout();
    });
    const offFrame = ctx.onFrame(frame);
    const offOverlay = ctx.every(500, updateOverlay);
    // Fonts may still be loading on the first frame; redraw the glyphs once they are in.
    document.fonts?.ready?.then(() => {
      if (!disposed) {
        clearMeasureCache();
        note('rebuild');
        scenes.rebuild();
        dirty = true;
      }
    });

    cleanup = () => {
      offUpdate();
      offChange();
      offResize();
      offFrame();
      offOverlay();
      handle.detach();
      scenes.destroy();
      particles.destroy();
      post.destroy();
      atlas.destroy();
      washTexture.destroy(true);
      vignetteTexture.destroy(true);
      grainTexture.destroy(true);
      lightBladeTexture.destroy(true);
      bokehOrbTexture.destroy(true);
      destroyApp(app);
    };
  };

  start().catch((error) => {
    folium.log.error('花笺启动失败', { message: String(error?.message ?? error), stack: String(error?.stack ?? '').slice(0, 600) });
  });

  return () => {
    disposed = true;
    cleanup();
    host.remove();
  };
};
