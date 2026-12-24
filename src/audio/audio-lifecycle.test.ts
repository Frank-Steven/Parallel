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
  connect<T extends FakeNode>(dest: T): T { return dest; }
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
});
