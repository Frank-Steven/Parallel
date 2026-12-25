import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AudioSystem } from "./index";

class FakeGainParam {
  value = 1;
  setValueAtTime(v: number) { this.value = v; }
  linearRampToValueAtTime(v: number) { this.value = v; }
  exponentialRampToValueAtTime(v: number) { this.value = v; }
  cancelScheduledValues() {}
}

class FakeNode {
  gain = new FakeGainParam();
  threshold = new FakeGainParam();
  knee = new FakeGainParam();
  ratio = new FakeGainParam();
  attack = new FakeGainParam();
  release = new FakeGainParam();
  playbackRate = new FakeGainParam();
  connectedTo: FakeNode[] = [];
  connect<T extends FakeNode>(dest: T): T {
    this.connectedTo.push(dest);
    return dest;
  }
}

class FakeBufferSource extends FakeNode {
  buffer: unknown = null;
  loop = false;
  stopped = false;
  onended: (() => void) | null = null;
  start() {}
  stop() { this.stopped = true; }
}

class FakeAudioContext {
  static instances: FakeAudioContext[] = [];
  state = "running";
  currentTime = 0;
  destination = new FakeNode();
  resumeCalls = 0;
  suspendCalls = 0;
  rejectResume = false;
  sources: FakeBufferSource[] = [];

  constructor(_opts?: unknown) {
    FakeAudioContext.instances.push(this);
  }
  createGain() { return new FakeNode(); }
  createDynamicsCompressor() { return new FakeNode(); }
  createBufferSource() { const s = new FakeBufferSource(); this.sources.push(s); return s; }
  decodeAudioData(_data: ArrayBuffer) { return Promise.resolve({} as AudioBuffer); }
  resume() {
    this.resumeCalls++;
    if (this.rejectResume) return Promise.reject(new Error("autoplay denied"));
    this.state = "running";
    return Promise.resolve();
  }
  suspend() {
    this.suspendCalls++;
    this.state = "suspended";
    return Promise.resolve();
  }
}

const flushMicrotasks = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

function setupEnvironment() {
  FakeAudioContext.instances.length = 0;
  const win = new EventTarget() as EventTarget & {
    AudioContext: typeof FakeAudioContext;
    setTimeout: typeof window.setTimeout;
  };
  win.AudioContext = FakeAudioContext;
  const doc = new EventTarget() as EventTarget & { hidden: boolean };
  doc.hidden = false;
  vi.stubGlobal("window", win);
  vi.stubGlobal("document", doc);
  vi.stubGlobal("fetch", vi.fn(async () => ({
    arrayBuffer: async () => new ArrayBuffer(8),
  })));
  return { win, doc };
}

describe("音频前后台生命周期", () => {
  let env: ReturnType<typeof setupEnvironment>;
  beforeEach(() => { env = setupEnvironment(); });
  afterEach(() => { vi.unstubAllGlobals(); });

  it("切后台挂起 AudioContext 且不重头播音乐，回前台恢复同一播放源", async () => {
    const sys = new AudioSystem();
    sys.init();
    sys.playMusic("p001", { fade: 0 });
    await flushMicrotasks();
    const ctx = FakeAudioContext.instances[0];
    expect(ctx).toBeDefined();
    expect(ctx.state).toBe("running");
    const musicSourceBefore = ctx.sources.at(-1);
    expect(musicSourceBefore).toBeDefined();

    env.doc.hidden = true;
    env.doc.dispatchEvent(new Event("visibilitychange"));
    await flushMicrotasks();
    expect(ctx.suspendCalls).toBe(1);
    expect(ctx.state).toBe("suspended");
    // 挂起而非停止重播：源未 stop
    expect(musicSourceBefore!.stopped).toBe(false);

    // 后台期间手势触发 ensure/unlock 也不得恢复 AudioContext
    env.win.dispatchEvent(new Event("pointerdown"));
    env.win.dispatchEvent(new Event("keydown"));
    await flushMicrotasks();
    expect(ctx.resumeCalls).toBe(0);
    expect(ctx.state).toBe("suspended");

    env.doc.hidden = false;
    env.doc.dispatchEvent(new Event("visibilitychange"));
    await flushMicrotasks();
    expect(ctx.resumeCalls).toBe(1);
    expect(ctx.state).toBe("running");
    // 没有新建第二段音乐循环源（原地恢复）
    expect(ctx.sources.filter((s) => s.loop)).toHaveLength(1);
  });

  it("pagehide 同样暂停；tauri 原生 pause/resume 事件兜底", async () => {
    const pauseHandlers: (() => void)[] = [];
    const resumeHandlers: (() => void)[] = [];
    (env.win as unknown as Record<string, unknown>).__TAURI__ = {
      event: {
        listen: vi.fn(async (name: string, cb: () => void) => {
          if (name === "tauri://pause") pauseHandlers.push(cb);
          if (name === "tauri://resume") resumeHandlers.push(cb);
          return () => {};
        }),
      },
    };
    const sys = new AudioSystem();
    sys.init();
    await flushMicrotasks();
    const ctx = FakeAudioContext.instances[0];

    env.win.dispatchEvent(new Event("pagehide"));
    await flushMicrotasks();
    expect(ctx.state).toBe("suspended");

    env.doc.hidden = false;
    env.win.dispatchEvent(new Event("pageshow"));
    await flushMicrotasks();
    expect(ctx.state).toBe("running");

    pauseHandlers.forEach((cb) => cb());
    await flushMicrotasks();
    expect(ctx.state).toBe("suspended");

    env.doc.hidden = false;
    resumeHandlers.forEach((cb) => cb());
    await flushMicrotasks();
    expect(ctx.state).toBe("running");
    void ctx;
  });

  it("回前台 resume 被自动播放策略拒绝时，下一次手势恢复播放", async () => {
    const sys = new AudioSystem();
    sys.init();
    await flushMicrotasks();
    const ctx = FakeAudioContext.instances[0];
    ctx.rejectResume = true;

    env.doc.hidden = true;
    env.doc.dispatchEvent(new Event("visibilitychange"));
    await flushMicrotasks();
    env.doc.hidden = false;
    env.doc.dispatchEvent(new Event("visibilitychange"));
    await flushMicrotasks();
    expect(ctx.state).toBe("suspended");

    ctx.rejectResume = false;
    env.win.dispatchEvent(new Event("pointerdown"));
    await flushMicrotasks();
    expect(ctx.state).toBe("running");
  });

  it("音量为 0 时总线静音且不再创建音效声部；收藏品 toast 与盖章音效走 UI 总线", async () => {
    const sys = new AudioSystem();
    sys.init();
    await flushMicrotasks();
    const ctx = FakeAudioContext.instances[0];
    const buses = (
      sys as unknown as {
        buses: Record<"music" | "sfx" | "ui", { gain: { value: number } }>;
      }
    ).buses;

    sys.setVolumes({ music: 0, sfx: 0, ui: 0 });
    expect(buses.music.gain.value).toBe(0);
    expect(buses.sfx.gain.value).toBe(0);
    expect(buses.ui.gain.value).toBe(0);

    const beforeSources = ctx.sources.length;
    sys.play("step");
    sys.play("collectibleToast");
    sys.play("stamp");
    expect(ctx.sources.length).toBe(beforeSources);

    // 仅打开 UI 音量时，collectibleToast 与 stamp 正常播放，sfx 仍静默
    sys.setVolumes({ music: 0, sfx: 0, ui: 60 });
    expect(buses.sfx.gain.value).toBe(0);
    expect(buses.ui.gain.value).toBeGreaterThan(0);

    sys.play("step");
    expect(ctx.sources.length).toBe(beforeSources);

    sys.play("collectibleToast");
    sys.play("stamp");
    expect(ctx.sources.length).toBe(beforeSources + 2);
  });

  it("step(gain) 与 lampOn(index, gain) 按指定增益缩放并路由至 sfx 总线，sfx 为 0 时不创建声部", async () => {
    const sys = new AudioSystem();
    sys.init();
    await flushMicrotasks();
    const ctx = FakeAudioContext.instances[0];
    const buses = (
      sys as unknown as {
        buses: Record<"music" | "sfx" | "ui", FakeNode>;
      }
    ).buses;

    sys.setVolumes({ music: 0, sfx: 80, ui: 0 });
    const sourcesBefore = ctx.sources.length;
    sys.step(0.8);
    expect(ctx.sources.length).toBe(sourcesBefore + 1);
    const stepGain = ctx.sources.at(-1)!.connectedTo[0];
    expect(stepGain.gain.value).toBeCloseTo(0.8);
    expect(stepGain.connectedTo).toContain(buses.sfx);

    sys.lampOn(0, 0.8);
    expect(ctx.sources.length).toBe(sourcesBefore + 2);
    const lampGain = ctx.sources.at(-1)!.connectedTo[0];
    expect(lampGain.gain.value).toBeCloseTo(0.8);
    expect(lampGain.connectedTo).toContain(buses.sfx);

    sys.setVolumes({ music: 0, sfx: 0, ui: 80 });
    ctx.currentTime += 1;
    const sourcesSilent = ctx.sources.length;
    sys.step(0.8);
    sys.lampOn(0, 0.8);
    expect(ctx.sources.length).toBe(sourcesSilent);
  });
});
