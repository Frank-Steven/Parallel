/**
 * Web Audio 音效系统。
 *
 * 设计约束（见 docs/audio.md）：
 * - 三组总线：music / sfx / ui（音量取自设置，0–100）；
 * - 音效是短采样，按事件名播放；同帧多角色只发一个脚步；
 * - 高频、密集的事件（脚步 / 悬停 / 被挡）有冷却与声部上限，避免叠成噪音；
 * - 菜单闲置游走不发声，只有交互反馈走 ui 总线。
 *
 * 资源由 `assets.ts` 的 glob 收集，打包器负责产物 URL；第一次用户手势
 * 解锁 AudioContext（浏览器自动播放策略）。
 */

import { SFX_URLS } from "./assets";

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
  | "saveConfirm";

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
]);

interface PlayOptions {
  gain?: number;
  rate?: number;
  bus?: Bus;
  cooldown?: number;
}

class AudioSystem {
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

  /** 启动：创建（或准备）AudioContext，装好首次手势解锁；重复调用安全。 */
  init(): void {
    if (typeof window === "undefined") return;
    this.installUnlock();
    void this.ensure();
  }

  /** 设置页三组音量（0–100）。 */
  setVolumes(volumes: { music: number; sfx: number; ui: number }): void {
    this.volumes = { ...volumes };
    this.applyVolumes();
  }

  /** 一次性音效。`cooldown` 以秒计，用于脚步/悬停/被挡等高频事件。 */
  play(key: SoundKey, opts: PlayOptions = {}): void {
    const files = SOUNDS[key];
    const file = files[Math.floor(Math.random() * files.length)];
    this.playFile(key, file, opts);
  }

  /** 角色脚步：A/B 共用同一音色；同帧多角色由调用方合并成一次。 */
  step(): void {
    this.play("step", { rate: 0.985 + Math.random() * 0.03, cooldown: 0.055 });
  }

  /** 推箱：复用脚步，略低一点；传送带上的被动位移也用它。 */
  boxPush(): void {
    this.play("step", { rate: 0.955 + Math.random() * 0.03, gain: 0.8, cooldown: 0.06 });
  }

  /** 灯点亮：按已点亮数量取五声音阶（index 0–4）。 */
  lampOn(index: number): void {
    const n = Math.max(0, Math.min(SOUNDS.lampOn.length - 1, Math.floor(index)));
    this.playFile("lampOn", SOUNDS.lampOn[n], { cooldown: 0.08 });
  }

  /** 滑条每格：6 个音高档位。 */
  sliderStep(index: number): void {
    const n = Math.max(0, Math.min(SOUNDS.sliderStep.length - 1, Math.floor(index)));
    this.playFile("sliderStep", SOUNDS.sliderStep[n], { gain: 0.8, cooldown: 0.03 });
  }

  /** 钥匙入孔三连音：滑入 → 锁芯 → 解锁。 */
  keyInsert(): void {
    this.play("keySlide", { gain: 0.9, cooldown: 0.2 });
    window.setTimeout(() => this.play("lockTurn", { gain: 0.9, cooldown: 0.2 }), 110);
    window.setTimeout(() => this.play("unlock", { gain: 0.8, cooldown: 0.2 }), 250);
  }

  /** 传送带：有物体时起循环，离开时淡出并给一个释放音。 */
  setConveyor(occupied: boolean): void {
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
    gain.gain.cancelScheduledValues(now);
    gain.gain.setValueAtTime(Math.max(gain.gain.value, 0.0001), now);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.12);
    source.stop(now + 0.16);
    this.play("conveyorRelease", { gain: 0.45, cooldown: 0.2 });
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
    source.connect(gain).connect(buses[opts.bus ?? (UI_KEYS.has(key) ? "ui" : "sfx")]);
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

  private ensure(): Promise<void> {
    if (typeof window === "undefined") return Promise.resolve();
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
    if (this.ctx.state === "suspended") void this.ctx.resume().catch(() => {});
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
    this.buses.music.gain.value = curve(this.volumes.music);
    this.buses.sfx.gain.value = curve(this.volumes.sfx);
    this.buses.ui.gain.value = curve(this.volumes.ui);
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
