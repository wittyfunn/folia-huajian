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
import { createGrainTexture, createParticleAtlas, createRadialTexture } from './textures.mjs';
import { WHITE, desaturate, mix, parseColor, toNumber } from './color.mjs';
import { clamp, damp, smoothDamp, smootherstep, smoothstep } from './motion.mjs';
import { hash01, hashString } from './random.mjs';
import { STATUS_TEXT } from './director.mjs';
import { computeStageCamera, normalizeFastStyle, resolveFastEngine, shotEngineOf, stepDollyBreath } from './kinetic.mjs';
import { FUSION_SCENE_NAMES, createNebbiaSpotState, normalizeFusionStyle, resolveHanabiBloom, stepNebbiaSpot } from './fusion.mjs';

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
    const estimateSoon = () => {
      if (estimating || performance.now() - lastEstimate < 5000) return;
      estimating = true;
      const run = () => {
        estimating = false;
        lastEstimate = performance.now();
        if (disposed) return;
        const features = rhythm.estimate();
        useGrid(features);
        handle.setAudio(features, rhythm.snapshot());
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
    // The colour field: three soft lights in the song's palette, wandering slowly.
    const field = [0, 1, 2].map(() => {
      const light = new PIXI.Sprite(washTexture);
      light.anchor.set(0.5);
      return light;
    });
    // Five-Scene Fusion Stage Lighting Layer (strictly between background colour field and camera/textLayer):
    // 1. Lumiere volumetric sweeping stage spotlight cones;
    // 2. Nebbia dual critically-damped soft streetlamp/window beams + condensation focus halo;
    // 3. Hanabi chorus festival screen-bloom wash.
    const stageLightLayer = new PIXI.Container();
    const lumiereCones = [0, 1, 2].map((idx) => {
      const sp = new PIXI.Sprite(washTexture);
      sp.anchor.set(0.5, idx === 2 ? 0.5 : 0.34);
      sp.visible = false;
      stageLightLayer.addChild(sp);
      return sp;
    });
    const nebbiaBeams = [0, 1].map(() => {
      const sp = new PIXI.Sprite(washTexture);
      sp.anchor.set(0.5, 0.64);
      sp.visible = false;
      stageLightLayer.addChild(sp);
      return sp;
    });
    const nebbiaHalo = new PIXI.Sprite(washTexture);
    nebbiaHalo.anchor.set(0.5);
    nebbiaHalo.visible = false;
    stageLightLayer.addChild(nebbiaHalo);
    const hanabiBloomSprite = new PIXI.Sprite(washTexture);
    hanabiBloomSprite.anchor.set(0.5);
    hanabiBloomSprite.visible = false;
    stageLightLayer.addChild(hanabiBloomSprite);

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

    const fonts = () => {
      const face = String(settings().typeface ?? 'theme');
      const theme = ctx.getTheme();
      const baseWeight = plan?.calm ? 400 : 500;
      if (face === 'serif') return { family: SERIF, weight: baseWeight, display: SERIF };
      if (face === 'sans') return { family: SANS, weight: baseWeight, display: SERIF };
      const hasCustomFamily = Boolean(theme?.fontFamily && String(theme.fontFamily).trim());
      const preferSerif = theme?.fontStyle === 'serif' || (Boolean(plan?.calm) && !theme?.fontStyle);
      const family = hasCustomFamily && typeof folium.theme?.resolveFontStack === 'function'
        ? folium.theme.resolveFontStack(theme)
        : (preferSerif ? SERIF : SANS);
      const weight = typeof folium.theme?.resolveFontWeight === 'function'
        ? folium.theme.resolveFontWeight(theme, baseWeight)
        : baseWeight;
      return { family, weight, display: SERIF };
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
      const beamTint = daylight
        ? toNumber(mix(accent, WHITE, 0.35))
        : toNumber(mix(palette[0], mix(accent, WHITE, 0.42), 0.55));
      lumiereCones.forEach((sp, i) => {
        sp.blendMode = softLightBlend;
        sp.tint = i === 2 ? colors.hot : beamTint;
      });
      const spotTint = daylight
        ? toNumber(mix(accent, WHITE, 0.28))
        : toNumber(mix(parseColor('#cfe0f8'), accent, 0.34));
      nebbiaBeams.forEach((sp) => {
        sp.blendMode = softLightBlend;
        sp.tint = spotTint;
      });
      nebbiaHalo.blendMode = softLightBlend;
      nebbiaHalo.tint = spotTint;
      hanabiBloomSprite.blendMode = softLightBlend;
      hanabiBloomSprite.tint = toNumber(daylight ? mix(warm, WHITE, 0.3) : mix(warm, palette[0], 0.45));
      vignette.visible = !transparent;
      vignette.tint = daylight ? toNumber(mix(ink, WHITE, 0.65)) : 0x000000;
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
      plan = buildPlan({
        analysis: handle.analysis,
        direction: handle.direction,
        seed,
        segment,
        song: ctx.song,
        tempo: handle.entry?.audio ?? null,
        fastStyle: nextFastStyle,
        fusionStyle: nextFusionStyle,
      });
      planFastStyle = plan.fastStyle;
      planFusionStyle = plan.fusionStyle;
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
      const name = paragraph?.weather ?? plan.weather;
      const e = paragraph?.energy ?? plan.mood.energy * 0.8;
      const quiet = paragraph?.accent === 'sparkler' ? 0.75 : 1;
      const amount = clamp((0.42 + 0.45 * e) * (0.85 + 0.3 * level) * quiet * Math.min(1.2, density + 0.1));
      const out = name && name !== 'none' ? { [name]: amount } : {};
      // Nebbia rainy-night intimacy: subtly layer window-rain streaks & soft bokeh condensation motes.
      if (paragraph?.fusionScene === 'nebbia' && density > 0 && name !== 'none') {
        out.rain = Math.max(out.rain ?? 0, amount * 0.58);
        out.dust = Math.max(out.dust ?? 0, amount * 0.52);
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
        Promise.resolve(folium.storage.get('diag')).then((old) => {
          const list = Array.isArray(old) ? old : [];
          list.push(record);
          return folium.storage.set('diag', list.slice(-8));
        }).catch(() => {});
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
        estimateSoon();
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
        particles.addLiveShell({ t0: t, x: 0.15 + 0.7 * r(1), y: 0.12 + 0.3 * r(2), type: r(3) < 0.6 ? 'spark' : 'peony', color: Math.floor(r(4) * 8), scale: 0.5 + 0.3 * onset, rise: false, seed: Math.floor(r(5) * 1e9) });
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

      // ---- Five-Scene Fusion Stage Lighting Update (Lumiere beam, Nebbia dual spots, Hanabi chorus bloom) ----
      const wantLumiere = !colors.transparent && activeFusion === 'lumiere' ? 1 : 0;
      const wantNebbia = !colors.transparent && activeFusion === 'nebbia' ? 1 : 0;
      lumiereLevel = snapFrame ? wantLumiere : damp(lumiereLevel, wantLumiere, 0.36, dt);
      nebbiaLevel = snapFrame ? wantNebbia : damp(nebbiaLevel, wantNebbia, 0.42, dt);

      if (lumiereLevel > 0.004) {
        const spec = currentShot?.lumiere;
        let goalAngle = spec?.beamAngle ?? (0.24 * Math.sin(t * 0.22));
        let goalPivot = spec?.beamPivotX ?? 0.38;
        if (spec && currentShot) {
          const sweepU = smootherstep(clamp((t - currentShot.show) / 0.68));
          goalAngle = spec.beamFrom + (spec.beamAngle - spec.beamFrom) * sweepU;
        } else if (focalTarget) {
          goalAngle = clamp(((focalTarget.x / W) - goalPivot) * 0.85, -0.46, 0.46);
        }
        lumiereAngle = snapFrame ? goalAngle : damp(lumiereAngle, goalAngle, 0.24, dt);
        lumierePivotX = snapFrame ? goalPivot : damp(lumierePivotX, goalPivot, 0.32, dt);
        // Lights-out transition dimming: smoothly dims volumetric beam & stage glow without exposing harsh light background.
        let lightsOutFactor = 1;
        for (const lo of plan.lightsOuts ?? []) {
          const u = (t - lo.t) / Math.max(0.2, lo.dur);
          if (u > -0.45 && u < 0.85) {
            const dip = Math.sin(Math.PI * clamp((u + 0.45) / 1.3));
            lightsOutFactor = Math.min(lightsOutFactor, 1 - 0.94 * dip);
          }
        }
        const beamBase = (colors.daylight ? 0.085 : 0.22) * lumiereLevel * lightsOutFactor;
        const diag = Math.hypot(W, H);
        lumiereCones.forEach((cone, idx) => {
          cone.visible = beamBase > 0.003;
          if (!cone.visible) return;
          if (idx === 2) {
            // Top stage-batten projector source hotspot
            cone.position.set(W * lumierePivotX, H * 0.04);
            cone.rotation = 0;
            cone.width = W * 0.28;
            cone.height = H * 0.28;
            cone.alpha = beamBase * 0.95;
          } else {
            cone.position.set(W * lumierePivotX, H * 0.08);
            cone.rotation = lumiereAngle + (idx === 0 ? -0.025 : 0.025);
            cone.width = W * (idx === 0 ? 0.56 : 0.26);
            cone.height = diag * 1.18;
            cone.alpha = beamBase * (idx === 0 ? 0.78 : 1.05);
          }
        });
      } else {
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
      const spotVis = nebbiaLevel * nebbiaSpot.intensity;
      if (spotVis > 0.004) {
        const spotAlpha = (colors.daylight ? 0.078 : 0.185) * spotVis;
        const origins = [W * 0.14, W * 0.86];
        nebbiaBeams.forEach((beam, idx) => {
          const ox = origins[idx];
          const oy = H * 0.96;
          const dx = nebbiaSpot.x - ox;
          const dy = nebbiaSpot.y - oy;
          const len = Math.hypot(dx, dy);
          beam.visible = true;
          beam.position.set(ox, oy);
          beam.rotation = Math.atan2(dy, dx) + Math.PI / 2;
          beam.width = Math.max(165, nebbiaSpot.r * 3.8);
          beam.height = len * 1.48;
          beam.alpha = spotAlpha;
        });
        nebbiaHalo.visible = true;
        nebbiaHalo.position.set(nebbiaSpot.x, nebbiaSpot.y);
        nebbiaHalo.width = Math.max(180, nebbiaSpot.r * 4.8);
        nebbiaHalo.height = Math.max(130, nebbiaSpot.r * 3.2);
        nebbiaHalo.alpha = spotAlpha * 0.92;
      } else {
        nebbiaBeams[0].visible = false;
        nebbiaBeams[1].visible = false;
        nebbiaHalo.visible = false;
      }

      const hanabiBloom = !colors.transparent ? resolveHanabiBloom({ paragraph, plan, pulse: framePulse }) : 0;
      hanabiBloomSprite.visible = hanabiBloom > 0.006;
      if (hanabiBloomSprite.visible) {
        hanabiBloomSprite.position.set(W * 0.5, H * 0.42);
        hanabiBloomSprite.width = W * 1.26;
        hanabiBloomSprite.height = H * 1.22;
        hanabiBloomSprite.alpha = (colors.daylight ? 0.065 : 0.14) * hanabiBloom;
      }

      post.set({
        rgb: 0,
        flash: effects.flash,
        distort: effects.distort * motion,
        flashColor: colors.daylight ? [colors.accent.r, colors.accent.g, colors.accent.b] : [1, 0.97, 0.92],
      });
      // Soft optical bloom swell on Silk & Hanabi passages; pure steady palette light on Calm/Slow passages.
      const bloom = Math.max(resolvedEngine === 'silk' ? breathState.pulse : 0, hanabiBloom * 0.75);
      const fieldAlpha = (colors.daylight ? 0.07 : 0.085) + 0.07 * energy + 0.038 * reading.level + 0.042 * bloom;
      const fieldSwell = 1 + 0.048 * bloom;
      field.forEach((light, i) => {
        const phase = (seed % 11) + i * 2.1;
        light.position.set(W * (0.5 + 0.34 * Math.sin(t * 0.021 + phase)), H * (0.48 + 0.26 * Math.cos(t * 0.017 + phase * 1.3)));
        light.width = W * (0.9 + 0.1 * i) * fieldSwell;
        light.height = H * (1.05 + 0.1 * i) * fieldSwell;
        light.alpha = fieldAlpha * (i === 0 ? 1 : 0.75);
      });
      vignette.alpha = (colors.daylight ? 0.14 : (resolvedEngine === 'silk' ? 0.48 : 0.5)) + (colors.daylight ? 0.018 : 0.042) * bloom;
      const grainOn = settings().grain !== false && autoBudget > 0.45 && !colors.transparent;
      grain.visible = grainOn;
      if (grainOn) {
        const tick = Math.floor(t * 24);
        grain.alpha = colors.daylight ? 0.03 : 0.045;
        grain.tilePosition.set(hash01(tick, 1) * 160, hash01(tick, 2) * 160);
      }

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

    const overlay = document.createElement('div');
    overlay.style.cssText = 'position:absolute;left:14px;bottom:12px;font:11px/1.5 system-ui,sans-serif;color:rgba(255,255,255,.6);text-shadow:0 1px 2px rgba(0,0,0,.6);white-space:pre;';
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
      overlay.textContent = [
        `花笺 · ${STATUS_TEXT[entry.status] ?? entry.status}${d.summary ? ` · ${d.summary}` : ''}`,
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
    if (globalThis.__HUAJIAN_DEBUG__) globalThis.__huajian = { app, camera, post, particles, shots: scenes, PIXI, rhythm, handle };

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
      if (fastStyleOf() !== planFastStyle || fusionStyleOf() !== planFusionStyle) {
        note(`style ${fusionStyleOf()}/${fastStyleOf()}`);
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
