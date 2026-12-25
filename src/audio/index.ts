/**
 * Web Audio 音频系统：音效 + 背景音乐。
 *
 * 设计约束（见 docs/audio.md）：
 * - 三组总线：music / sfx / ui（音量取自设置，0–100）；
 * - 音效是短采样，按事件名播放；同帧多角色只发一个脚步；
 * - 高频、密集的事件（脚步 / 悬停 / 被挡）有冷却与声部上限，避免叠成噪音；
 * - 菜单闲置游走不发声，只有交互反馈走 ui 总线；
 * - 音乐按场景切换，交叉淡化；曲目按需加载，整段无缝循环。
 *
 * 资源由 `assets.ts` / `music-assets.ts` 的 glob 收集，打包器负责产物 URL；
 * 第一次用户手势解锁 AudioContext（浏览器自动播放策略）。
 */

import { SFX_URLS } from "./assets";
import { MUSIC_URLS } from "./music-assets";
import { MUSIC_FILES, MUSIC_GAIN, type MusicKey } from "./music";

interface MusicOptions {
  /** 交叉淡化时长（秒） */
  fade?: number;
}

export type SoundKey =
  | "step"
  | "blocked"
  | "doorOpen"
  | "doorClose"
  | "cut"
  | "characterCut"
  | "mapCut"
  | "portal"
  | "diveZoom"
  | "oracleEpsilon"
  | "oracleInfinity"
  | "conveyorLoop"
  | "conveyorRelease"
  | "plateDown"
  | "plateUp"
  | "plateActivate"
  | "switch"
  | "keySlide"
  | "lockTurn"
  | "unlock"
  | "lampOn"
  | "lampOff"
  | "solve"
  | "undo"
  | "reset"
  | "condition"
  | "toast"
  | "hover"
  | "select"
  | "squeeze"
  | "sliderStep"
  | "settle"
  | "denied"
  | "exit"
  | "vpad"
  | "keyRebindStart"
  | "keyRebindBound"
  | "keyRebindReset"
  | "transitionOut"
  | "transitionIn"
  | "subpage"
  | "chapter"
  | "saveConfirm"
  | "collectibleToast"
  | "stamp";

/** 事件 → 候选文件名（同族的多个文件随机轮换；lamp/slider 按音高索引取）。 */
const SOUNDS = {
  step: [
    "step-slide__synth-v1__01.wav",
    "step-slide__synth-v2__01.wav",
    "step-slide__synth-v3__01.wav",
    "step-slide__synth-v4__01.wav",
  ],
  blocked: ["blocked__synth-thud100__01.wav"],
  doorOpen: ["door-open-soft__synth-v1__01.wav"],
  doorClose: ["door-close-soft__synth-v1__01.wav"],
  cut: ["cut-soft__synth-v1__01.wav"],
  characterCut: ["character-cut-soft__synth-v1__01.wav"],
  mapCut: ["map-cut-soft__synth-v1__01.wav"],
  portal: ["portal-in__freesound-877978__01.wav"],
  diveZoom: ["dive-zoom-soft__synth-v1__01.wav"],
  oracleEpsilon: ["oracle-epsilon__freesound-879281__03.wav"],
  oracleInfinity: ["oracle-infinity__freesound-877964__01.wav"],
  conveyorLoop: ["conveyor-loop__freesound-677227__01.wav"],
  conveyorRelease: ["conveyor-release__freesound-679204__01.wav"],
  plateDown: ["plate-down__synth-v1__01.wav"],
  plateUp: ["plate-up__synth-v1__01.wav"],
  plateActivate: ["plate-activate__synth-v1__01.wav"],
  switch: ["switch__synth-v1__01.wav"],
  keySlide: ["key-slide__freesound-662888__01.wav"],
  lockTurn: ["lock-turn__mixkit-2858__01.wav"],
  unlock: ["unlock__mixkit-951__01.wav"],
  lampOn: [
    "lamp-on__synth-c5__01.wav",
    "lamp-on__synth-d5__01.wav",
    "lamp-on__synth-e5__01.wav",
    "lamp-on__synth-g5__01.wav",
    "lamp-on__synth-a5__01.wav",
  ],
  lampOff: ["lamp-off__synth-v1__01.wav"],
  solve: ["solve-shimmer__freesound-880767__01.wav"],
  undo: ["undo-fast__synth-v1__01.wav"],
  reset: ["reset__synth-revthud__01.wav"],
  condition: ["condition__synth-confirm-a__01.wav"],
  toast: ["toast__synth-tick-b__02.wav"],
  hover: ["hover__synth-tick__01.wav"],
  select: ["select__synth-warm__01.wav"],
  squeeze: ["squeeze__synth-squish__01.wav"],
  sliderStep: [
    "slider-step__synth-plate__01.wav",
    "slider-step__synth-plate__02.wav",
    "slider-step__synth-plate__03.wav",
    "slider-step__synth-plate__04.wav",
    "slider-step__synth-plate__05.wav",
    "slider-step__synth-plate__06.wav",
  ],
  settle: ["settle__synth-third__01.wav"],
  denied: ["denied__mixkit-2569__01.wav"],
  exit: ["exit__mixkit-2575__01.wav"],
  vpad: ["vpad-click__freesound-528561__01.wav"],
  keyRebindStart: ["key-rebind__synth-start__01.wav"],
  keyRebindBound: ["key-rebind__synth-bound__02.wav"],
  keyRebindReset: ["key-rebind__synth-reset__03.wav"],
  transitionOut: ["scene-transition__freesound-657795__01.wav"],
  transitionIn: ["scene-transition__freesound-657795__01-in.wav"],
  subpage: ["subpage-swish__freesound-877976__02.wav"],
  chapter: ["chapter-switch__freesound-528561__01.wav"],
  saveConfirm: ["save-confirm__mixkit-2867__01.wav"],
  collectibleToast: ["collectible-toast__synth-chime__01.wav"],
  stamp: ["stamp__synth-seal__01.wav"],
} as const satisfies Record<string, readonly string[]>;

type Bus = "sfx" | "ui";

/** 默认走 UI 总线的事件（设置页的「界面」音量）；其余走音效总线。 */
const UI_KEYS: ReadonlySet<SoundKey> = new Set<SoundKey>([
  "hover",
  "select",
  "squeeze",
  "sliderStep",
  "settle",
  "denied",
  "exit",
  "vpad",
  "keyRebindStart",
  "keyRebindBound",
  "keyRebindReset",
  "transitionOut",
  "transitionIn",
  "subpage",
  "chapter",
  "saveConfirm",
  "toast",
  "collectibleToast",
  "stamp",
]);

interface PlayOptions {
  gain?: number;
  rate?: number;
  bus?: Bus;
  cooldown?: number;
}

export class AudioSystem {
  private ctx: AudioContext | null = null;
  private buses: Record<"music" | "sfx" | "ui", GainNode> | null = null;
  private readonly buffers = new Map<string, AudioBuffer>();
  private loadPromise: Promise<void> | null = null;
  private volumes = { music: 80, sfx: 80, ui: 80 };
  private active = 0;
  private readonly lastPlayed = new Map<string, number>();
  private conveyor: { source: AudioBufferSourceNode; gain: GainNode } | null = null;
  private conveyorDucked = false;
  private unlockInstalled = false;
  /** 页面/应用处于后台（AudioContext 已原地挂起）：期间禁止恢复播放 */
  private backgrounded = false;
  private lifecycleInstalled = false;
  private resumeGestureCleanup: (() => void) | null = null;

  /** 背景音乐：按需解码缓存、当前声部与待启动曲目（自动播放策略） */
  private readonly musicBuffers = new Map<string, AudioBuffer>();
  private readonly musicLoading = new Map<string, Promise<AudioBuffer | null>>();
  private musicSource: AudioBufferSourceNode | null = null;
  private musicGain: GainNode | null = null;
  private musicKey: MusicKey | null = null;
  private wantedMusic: MusicKey | null = null;
  /** 曲目请求代际：切歌时丢弃迟到的解码结果 */
  private musicSeq = 0;
  private pendingMusic: { key: MusicKey; fade: number } | null = null;

  /** 启动：创建（或准备）AudioContext，装好首次手势解锁；重复调用安全。 */
  init(): void {
    if (typeof window === "undefined") return;
    this.installLifecycle();
    this.installUnlock();
    void this.ensure();
  }

  /** 设置页三组音量（0–100）。 */
  setVolumes(volumes: { music: number; sfx: number; ui: number }): void {
    this.volumes = { ...volumes };
    this.applyVolumes();
  }

  /**
   * 切换背景音乐（整段循环，交叉淡化）。
   * `null` = 淡出停止；同一首曲目重复调用不会重头播放。
   * 首次用户手势前调用会挂起，解锁 AudioContext 后自动接上。
   */
  playMusic(key: MusicKey | null, opts: MusicOptions = {}): void {
    const fade = opts.fade ?? 1.8;
    this.wantedMusic = key;
    if (key === null) {
      this.pendingMusic = null;
      this.fadeOutMusic(fade);
      return;
    }
    if (this.ctx && this.ctx.state === "running") {
      this.startMusic(key, fade);
      return;
    }
    this.pendingMusic = { key, fade };
    this.installUnlock();
    void this.ensure();
  }

  /** 停止背景音乐（淡出）。 */
  stopMusic(fade = 1.2): void {
    this.wantedMusic = null;
    this.pendingMusic = null;
    this.fadeOutMusic(fade);
  }

  private startMusic(key: MusicKey, fade: number): void {
    if (this.musicKey === key && this.musicSource) return;
    const token = ++this.musicSeq;
    void this.loadMusic(key).then((buffer) => {
      if (!buffer || token !== this.musicSeq || this.wantedMusic !== key) return;
      const ctx = this.ctx;
      const bus = this.buses?.music;
      if (!ctx || !bus || ctx.state !== "running") return;
      const now = ctx.currentTime;
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.loop = true;
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(MUSIC_GAIN[key], now + fade);
      source.connect(gain).connect(bus);
      source.start(now);
      const oldSource = this.musicSource;
      const oldGain = this.musicGain;
      this.musicSource = source;
      this.musicGain = gain;
      this.musicKey = key;
      if (oldSource && oldGain) this.fadeOutNode(oldSource, oldGain, fade);
    });
  }

  private flushPendingMusic(): void {
    const pending = this.pendingMusic;
    const ctx = this.ctx;
    if (!pending || !ctx || ctx.state !== "running") return;
    this.pendingMusic = null;
    this.startMusic(pending.key, pending.fade);
  }

  private fadeOutMusic(fade: number): void {
    const source = this.musicSource;
    const gain = this.musicGain;
    this.musicSource = null;
    this.musicGain = null;
    this.musicKey = null;
    if (source && gain) this.fadeOutNode(source, gain, fade);
  }

  private fadeOutNode(source: AudioBufferSourceNode, gain: GainNode, fade: number): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const now = ctx.currentTime;
    gain.gain.cancelScheduledValues(now);
    gain.gain.setValueAtTime(Math.max(gain.gain.value, 0.0001), now);
    gain.gain.linearRampToValueAtTime(0.0001, now + fade);
    try {
      source.stop(now + fade + 0.05);
    } catch {
      // 已经停止：忽略
    }
  }

  private loadMusic(key: MusicKey): Promise<AudioBuffer | null> {
    const file = MUSIC_FILES[key];
    const cached = this.musicBuffers.get(file);
    if (cached) return Promise.resolve(cached);
    const inFlight = this.musicLoading.get(file);
    if (inFlight) return inFlight;
    const ctx = this.ctx;
    const url = MUSIC_URLS[file];
    if (!ctx || !url) return Promise.resolve(null);
    const task = (async () => {
      try {
        const response = await fetch(url);
        const data = await response.arrayBuffer();
        const buffer = await ctx.decodeAudioData(data);
        this.musicBuffers.set(file, buffer);
        return buffer;
      } catch (error) {
        console.warn(`[audio] failed to load music ${file}`, error);
        return null;
      } finally {
        this.musicLoading.delete(file);
      }
    })();
    this.musicLoading.set(file, task);
    return task;
  }

  /** 一次性音效。`cooldown` 以秒计，用于脚步/悬停/被挡等高频事件。 */
  play(key: SoundKey, opts: PlayOptions = {}): void {
    const files = SOUNDS[key];
    const file = files[Math.floor(Math.random() * files.length)];
    this.playFile(key, file, opts);
  }

  /** 角色脚步：A/B 共用同一音色；同帧多角色由调用方合并成一次。 */
  step(gain = 1): void {
    this.play("step", { gain, rate: 0.985 + Math.random() * 0.03, cooldown: 0.055 });
  }

  /** 灯点亮：按已点亮数量取五声音阶（index 0–4）。 */
  lampOn(index: number, gain = 1): void {
    const n = Math.max(0, Math.min(SOUNDS.lampOn.length - 1, Math.floor(index)));
    this.playFile("lampOn", SOUNDS.lampOn[n], { gain, cooldown: 0.08 });
  }

  /** 滑条每格：6 个音高档位。 */
  sliderStep(index: number): void {
    const n = Math.max(0, Math.min(SOUNDS.sliderStep.length - 1, Math.floor(index)));
    this.playFile("sliderStep", SOUNDS.sliderStep[n], { gain: 0.8, cooldown: 0.03 });
  }

  /** 钥匙入孔三连音：滑入 → 锁芯 → 解锁。 */
  keyInsert(gain = 1): void {
    this.play("keySlide", { gain: 0.9 * gain, cooldown: 0.2 });
    window.setTimeout(() => this.play("lockTurn", { gain: 0.9 * gain, cooldown: 0.2 }), 110);
    window.setTimeout(() => this.play("unlock", { gain: 0.8 * gain, cooldown: 0.2 }), 250);
  }

  /** 传送带：有物体时起循环，离开时淡出并给一个释放音；silent = true 时平滑静默淡出（终末之诗离场）。 */
  setConveyor(occupied: boolean, silent = false): void {
    const ctx = this.ctx;
    const buses = this.buses;
    if (!ctx || !buses || ctx.state !== "running") return;
    const now = ctx.currentTime;
    if (occupied) {
      if (this.conveyor) return;
      const buffer = this.buffers.get(SOUNDS.conveyorLoop[0]);
      if (!buffer) return;
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.loop = true;
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.exponentialRampToValueAtTime(this.conveyorDucked ? 0.06 : 0.14, now + 0.25);
      source.connect(gain).connect(buses.sfx);
      source.start(now);
      this.conveyor = { source, gain };
      return;
    }
    if (!this.conveyor) return;
    const { source, gain } = this.conveyor;
    this.conveyor = null;
    this.conveyorDucked = false;
    const fade = silent ? 0.5 : 0.12;
    gain.gain.cancelScheduledValues(now);
    gain.gain.setValueAtTime(Math.max(gain.gain.value, 0.0001), now);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + fade);
    source.stop(now + fade + 0.04);
    if (!silent) this.play("conveyorRelease", { gain: 0.45, cooldown: 0.2 });
  }

  /** 通关后把传送带循环压低一点；撤销/重置/离开时恢复。 */
  setConveyorDucked(ducked: boolean): void {
    this.conveyorDucked = ducked;
    const ctx = this.ctx;
    if (!ctx || !this.conveyor) return;
    const now = ctx.currentTime;
    const gain = this.conveyor.gain;
    const target = ducked ? 0.06 : 0.14;
    gain.gain.cancelScheduledValues(now);
    gain.gain.setValueAtTime(Math.max(gain.gain.value, 0.0001), now);
    gain.gain.exponentialRampToValueAtTime(target, now + 0.4);
  }

  private playFile(key: SoundKey, file: string, opts: PlayOptions): void {
    const ctx = this.ctx;
    const buses = this.buses;
    if (!ctx || !buses || ctx.state !== "running") return;
    const bus = opts.bus ?? (UI_KEYS.has(key) ? "ui" : "sfx");
    if (this.volumes[bus] <= 0) return;
    const now = ctx.currentTime;
    const cooldown = opts.cooldown ?? 0;
    const last = this.lastPlayed.get(key) ?? -Infinity;
    if (now - last < cooldown) return;
    const buffer = this.buffers.get(file);
    if (!buffer) return;
    if (this.active >= 24) return;
    this.lastPlayed.set(key, now);
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = opts.rate ?? 1;
    const gain = ctx.createGain();
    gain.gain.value = opts.gain ?? 1;
    source.connect(gain).connect(buses[bus]);
    this.active++;
    source.onended = () => {
      this.active = Math.max(0, this.active - 1);
    };
    source.start(now);
  }

  private installUnlock(): void {
    if (this.unlockInstalled || typeof window === "undefined") return;
    this.unlockInstalled = true;
    const unlock = () => {
      void this.ensure();
    };
    window.addEventListener("pointerdown", unlock, { once: true, capture: true });
    window.addEventListener("keydown", unlock, { once: true, capture: true });
    window.addEventListener("touchstart", unlock, { once: true, capture: true });
  }

  /** 前后台生命周期：后台挂起整个 AudioContext（音乐与循环音效原地暂停，进度保留），
   *  回前台恢复；处理移动端 WebView 后台仍持续播放音乐的问题。 */
  private installLifecycle(): void {
    if (this.lifecycleInstalled || typeof window === "undefined") return;
    this.lifecycleInstalled = true;
    const syncVisibility = () => {
      this.setBackgrounded(typeof document !== "undefined" ? document.hidden : false);
    };
    document.addEventListener("visibilitychange", syncVisibility);
    window.addEventListener("pagehide", () => this.setBackgrounded(true));
    window.addEventListener("pageshow", syncVisibility);
    // Tauri 原生移动端暂停/恢复事件作兜底（部分 WebView 后台不派发 visibilitychange）
    const listen = window.__TAURI__?.event?.listen;
    if (listen) {
      void listen("tauri://pause", () => this.setBackgrounded(true)).catch(() => {});
      void listen("tauri://resume", () => {
        if (typeof document === "undefined" || !document.hidden) this.setBackgrounded(false);
      }).catch(() => {});
    }
  }

  private setBackgrounded(backgrounded: boolean): void {
    if (this.backgrounded === backgrounded) return;
    this.backgrounded = backgrounded;
    if (backgrounded) {
      this.clearResumeGesture();
      const ctx = this.ctx;
      if (ctx && ctx.state !== "closed") void ctx.suspend().catch(() => {});
      return;
    }
    this.resumeFromBackground();
  }

  private resumeFromBackground(): void {
    if (this.backgrounded) return;
    if (!this.ctx) {
      void this.ensure();
      return;
    }
    const ctx = this.ctx;
    if (ctx.state === "closed") return;
    if (ctx.state === "running") {
      this.flushPendingMusic();
      return;
    }
    void ctx
      .resume()
      .then(() => {
        if (this.backgrounded) return;
        if (ctx.state === "running") this.flushPendingMusic();
        else this.armResumeOnGesture();
      })
      .catch(() => this.armResumeOnGesture());
  }

  /** 浏览器自动播放策略拒绝自动 resume 时，等下一次用户手势恢复 */
  private armResumeOnGesture(): void {
    this.clearResumeGesture();
    if (typeof window === "undefined" || this.backgrounded) return;
    const handler = () => {
      this.clearResumeGesture();
      void this.ensure();
    };
    window.addEventListener("pointerdown", handler, true);
    window.addEventListener("keydown", handler, true);
    window.addEventListener("touchstart", handler, true);
    this.resumeGestureCleanup = () => {
      window.removeEventListener("pointerdown", handler, true);
      window.removeEventListener("keydown", handler, true);
      window.removeEventListener("touchstart", handler, true);
    };
  }

  private clearResumeGesture(): void {
    if (!this.resumeGestureCleanup) return;
    this.resumeGestureCleanup();
    this.resumeGestureCleanup = null;
  }

  private ensure(): Promise<void> {
    if (typeof window === "undefined") return Promise.resolve();
    // 后台（或 document 已隐藏但尚未处理事件）绝不创建/恢复 AudioContext
    if (this.backgrounded || (typeof document !== "undefined" && document.hidden)) {
      return this.loadPromise ?? Promise.resolve();
    }
    if (!this.ctx) {
      const Ctor =
        window.AudioContext ??
        (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) return Promise.resolve();
      try {
        this.ctx = new Ctor({ latencyHint: "interactive" });
      } catch {
        return Promise.resolve();
      }
      this.build();
      this.loadPromise = this.loadAll();
    }
    if (this.ctx.state === "suspended") {
      void this.ctx
        .resume()
        .then(() => {
          if (!this.backgrounded) this.flushPendingMusic();
        })
        .catch(() => {});
    } else if (this.ctx.state === "running") {
      this.flushPendingMusic();
    }
    return this.loadPromise ?? Promise.resolve();
  }

  private build(): void {
    const ctx = this.ctx!;
    const master = ctx.createGain();
    master.gain.value = 0.9;
    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.value = -12;
    compressor.knee.value = 18;
    compressor.ratio.value = 4;
    compressor.attack.value = 0.003;
    compressor.release.value = 0.25;
    const music = ctx.createGain();
    const sfx = ctx.createGain();
    const ui = ctx.createGain();
    music.connect(master);
    sfx.connect(master);
    ui.connect(master);
    master.connect(compressor).connect(ctx.destination);
    this.buses = { music, sfx, ui };
    this.applyVolumes();
  }

  private applyVolumes(): void {
    if (!this.buses) return;
    const curve = (value: number) => Math.min(1, Math.max(0, value / 100) ** 2 * 1.15);
    const setBus = (node: GainNode, value: number) => {
      const target = curve(value);
      if (this.ctx) {
        const now = this.ctx.currentTime;
        node.gain.cancelScheduledValues(now);
        node.gain.setValueAtTime(target, now);
      }
      node.gain.value = target;
    };
    setBus(this.buses.music, this.volumes.music);
    setBus(this.buses.sfx, this.volumes.sfx);
    setBus(this.buses.ui, this.volumes.ui);
  }

  private async loadAll(): Promise<void> {
    const ctx = this.ctx;
    if (!ctx) return;
    const names = new Set<string>();
    for (const files of Object.values(SOUNDS)) {
      for (const file of files) names.add(file);
    }
    await Promise.all(
      [...names].map(async (file) => {
        const url = SFX_URLS[file];
        if (!url) {
          console.warn(`[audio] missing asset: ${file}`);
          return;
        }
        try {
          const response = await fetch(url);
          const data = await response.arrayBuffer();
          this.buffers.set(file, await ctx.decodeAudioData(data));
        } catch (error) {
          console.warn(`[audio] failed to load ${file}`, error);
        }
      }),
    );
  }
}

/** 全局唯一音效系统。 */
export const audio = new AudioSystem();
