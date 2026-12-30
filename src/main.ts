import { WorldRenderer } from "./renderer/world";
import { audio } from "./audio";
import { Stage } from "./ui/stage";
import { awardAchievement } from "./ui/achievements";
import { IdleWatcherTimer } from "./ui/idle-watcher";
import { SceneManager } from "./ui/scene";
import { loadLevelIndex } from "./ui/levels";
import { loadExLevelIndex } from "./ui/ex-levels";
import {
  GAMEBOY_SUSPENDED,
  gameboyFraming,
  gameboyLayout,
  gameboySuspended,
  installVpadVars,
} from "./ui/gameboy";
import { VirtualPad } from "./ui/gamepad";
import { playOpening } from "./ui/opening";
import { installUiScale } from "./ui/scale";
import { SETTINGS_CHANGED, loadSettings } from "./ui/store";
import { canApplyAtStartup, setFullscreen } from "./ui/fullscreen";
import { initStatusBarAndSafeArea } from "./ui/status-bar";
import { collectibleFlow } from "./ui/collectible-flow";
import { guide } from "./ui/guide";
import { installBlackbox } from "./health/blackbox";
import { HealthOrchestrator } from "./health/orchestrator";
import { consumeResumeIntent, markBootStart, writeResumeIntent } from "./health/resume";
import type { KeyValueStore } from "./health/resume";
import { installEmergencyGestures, openLifeboat } from "./recovery/lifeboat";
import { buildDiagnosticReport } from "./recovery/report";
import { MainMenuPage } from "./ui/pages/main-menu";
import { SettingsPage } from "./ui/pages/settings";
import { SavesPage } from "./ui/pages/saves";
import { LevelSelectPage } from "./ui/pages/level-select";
import { LevelPage } from "./ui/pages/level";
import "./ui/ui.css";

/**
 * 启动：一个常驻世界（WorldRenderer：镜头/实体/特效/黑场）+ 一个常驻舞台
 * （Stage：角色们全程连续存在）+ 场景管理器（SceneManager：主菜单/设置/
 * 存档/选关/关卡都是场景——一座岛 + 一层 DOM，任何 tiles 变化的切换统一走
 * 同一套黑场转场，见 ui/scene.ts）。
 * 正常启动先播开场动画（黑屏睁眼 → 黄角色亮相 → 拉远右走），再套用转场
 * 后半段进入主菜单（见 ui/opening.ts）。
 * 开发深链：#settings / #saves / #levels 直达对应界面（启动直落，无转场）；
 * #level:/1-1.json 直达关卡（经同一套转场进入）。
 */
async function main(): Promise<void> {
  installBlackbox();
  // 游戏窗口不提供系统右键菜单（画布与控件都没有上下文操作）
  window.addEventListener("contextmenu", (event) => event.preventDefault());
  // 关卡清单（章节/流程顺序）先就位，选关页与进度链都依赖它
  await Promise.all([loadLevelIndex(), loadExLevelIndex()]);
  audio.init();
  audio.setVolumes(loadSettings().volumes);
  window.addEventListener(SETTINGS_CHANGED, () => audio.setVolumes(loadSettings().volumes));
  const container = document.getElementById("app")!;

  const world = new WorldRenderer(container);
  const stage = new Stage(world);
  stage.setHooks({
    onTease: () => awardAchievement("stage-tease"),
  });
  const manager = new SceneManager(
    container,
    stage,
    (level, url, s, m) => new LevelPage(level, url, s, m),
  );
  manager.register(new MainMenuPage(stage, manager));
  manager.register(new SettingsPage(stage, manager));
  manager.register(new SavesPage(stage, manager));
  manager.register(new LevelSelectPage(stage, manager));

  // ---------- 运行时健康系统（自检自愈 + 手动救生 + 诊断留证） ----------
  const healthStore: KeyValueStore = (() => {
    const mem = new Map<string, string>();
    try {
      sessionStorage.getItem("x");
      return sessionStorage;
    } catch {
      return { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => void mem.set(k, v) };
    }
  })();
  const uncleanBoot = markBootStart(healthStore, Date.now());
  let health: HealthOrchestrator | null = null;
  const isLifeboatOpenSafe = () => document.body?.dataset.lifeboatActive === "1";

  const openManagedLifeboat = (reason: string, getReportJson: () => string) => {
    world.setPaused(true);
    openLifeboat({
      reason,
      getReportJson,
      onOpen: () => {
        guide.dismissForSceneChange();
        guide.reconcile();
      },
      onSoftRecover: () => {
        const ok = manager.recoverToMenu();
        if (ok) world.setPaused(false);
        return ok;
      },
      onReload: () => {
        writeResumeIntent(healthStore, { kind: "menu", ts: Date.now() });
        location.reload();
      },
      onClose: () => {
        if (!manager.locked()) world.setPaused(false);
      },
    });
  };

  health = new HealthOrchestrator({
    collectInput: () => {
      const loop = world.healthLoopSnapshot();
      const mgr = manager.healthSnapshot();
      const view = world.cameraViewSnapshot();
      const viewFinite =
        Number.isFinite(view.cx) && Number.isFinite(view.cy) && Number.isFinite(view.h) && view.h > 0;
      const scene = manager.currentScene();
      const isLevel = scene instanceof LevelPage;
      const ls = isLevel ? scene.healthSnapshot() : null;
      return {
        now: performance.now(),
        foreground: typeof document === "undefined" || !document.hidden,
        worldPaused: loop.paused,
        lifeboatOpen: isLifeboatOpenSafe(),
        loopBeat: loop.beat,
        loopErrorStreak: loop.errorStreak,
        blackout: loop.blackout,
        viewFinite,
        manager: mgr,
        lastKeyEventAt: -1,
        flow: collectibleFlow.healthSnapshot(),
        guide: guide.healthSnapshot(),
        tiling: { actual: world.isTiling(), expected: ls ? ls.tilingExpected : null },
        level: ls
          ? {
              levelUrl: ls.levelUrl,
              queueLength: ls.queueLength,
              playing: ls.playing,
              poemActive: ls.poemActive,
              clearShown: ls.clearShown,
            }
          : null,
      };
    },
    levelStateJson: () => {
      const s = manager.currentScene();
      return s instanceof LevelPage ? s.stateJson() : undefined;
    },
    sceneSummary: () => {
      const s = manager.currentScene();
      const base: Record<string, unknown> = { sceneName: s?.name ?? null, isTiling: world.isTiling() };
      if (s instanceof LevelPage) {
        base.levelUrl = s.levelUrl;
        const h = s.healthSnapshot();
        base.introOpen = h.introOpen;
        base.poemActive = h.poemActive;
        base.clearShown = h.clearShown;
      }
      base.flowOpen = collectibleFlow.isOpen();
      return base;
    },
    l1: {
      kickLoop: () => world.kickAnimationLoop(),
      forceSettleTransition: () => manager.forceSettleTransition(),
      reconcileGuide: () => guide.reconcile(),
      reconcileFlow: () => collectibleFlow.reconcile(),
      recoverCamera: () => world.recoverCameraView(),
      clearHeldKeys: () => manager.clearHeldKeys(),
      clearBlackout: () => world.blackout.forceClear(),
      clearMoveQueue: () => {
        const s = manager.currentScene();
        if (s instanceof LevelPage) s.clearQueueForRecovery();
      },
      collapseTiling: () => {
        if (world.isTiling()) world.setViewportRequests(null);
      },
    },
    l2: { rebuildCurrentLevel: () => manager.rebuildCurrentLevelForRecovery() },
    recoverToMenu: () => manager.recoverToMenu(),
    reloadPage: () => location.reload(),
    toast: (text) => manager.toast(text, "info"),
    openLifeboat: openManagedLifeboat,
    sessionStore: healthStore,
  });
  health.start();
  installEmergencyGestures((reason) => {
    if (health) health.triggerManualLifeboat(reason);
    else openManagedLifeboat(reason, () => JSON.stringify(buildDiagnosticReport({ trigger: reason })));
  });

  // 「摸鱼观察员」：仅在无弹窗的可游走菜单上、用户完全无操作时连续计时满 20s（阈值常量见 idle-watcher.ts）
  new IdleWatcherTimer({
    canCount: () => {
      const scene = manager.currentScene();
      if (!scene || scene.gameplay || manager.locked() || document.hidden) return false;
      if (!stage.isWanderCapable()) return false;
      if (
        document.querySelector(
          ".collectible-modal, .confirm-modal, .guide-overlay, .level-intro",
        )
      ) {
        return false;
      }
      return !document.getElementById("overlay")?.classList.contains("show");
    },
    onTrigger: () => {
      awardAchievement("idle-watcher");
    },
  }).start();

  // dev 调试函数：在控制台调用 getStateJson() 返回当前游戏状态的序列化 JSON
  // （可直接作为关卡 JSON 回读，与 solver --state / levelStateJson 格式一致）
  if (import.meta.env.DEV) {
    window.__sceneManager = manager;
    window.getStateJson = () => {
      const scene = manager.currentScene();
      if (!(scene instanceof LevelPage)) {
        throw new Error("当前不在关卡中，无法导出游戏状态");
      }
      return scene.stateJson();
    };
  }

  // 虚拟按键（gameboy 模式）：按设置与屏幕比例切换镜头取景有效区 +
  // 容器模式类（虚拟按键呈现的挂载点）；旋转窗口/改动设置时重评估。
  // 三种状态切换平滑过渡（ui.css 的 vpad-off 滑出态 + transform 补间）：
  // 无 → 有：从屏幕边缘滑入；有 → 无：向屏幕边缘滑出后卸载；
  // 横 ↔ 竖：先按旧布局滑出，换新布局再从边缘滑入
  let gbShown: "portrait" | "landscape" | null = null;
  let gbTimer: number | null = null;
  /** 滑出定时器的目标布局：拖动窗口产生的连续 resize 不断重评估，
   *  目标不变时不重排定时器（否则整场拖动期间交换永不发生） */
  let gbPending: "portrait" | "landscape" | null = null;
  const GB_SLIDE_MS = 320;
  const setGameboyClasses = (layout: "portrait" | "landscape" | null) => {
    container.classList.toggle("gameboy", layout !== null);
    container.classList.toggle("gameboy-portrait", layout === "portrait");
    container.classList.toggle("gameboy-landscape", layout === "landscape");
  };
  const applyGameboy = () => {
    // 页面级暂停（如键位设置页）：恢复全屏取景、隐藏虚拟按键
    const layout = gameboySuspended() ? null : gameboyLayout(loadSettings());
    world.setFraming(layout ? gameboyFraming(layout) : null);
    const exiting = container.classList.contains("vpad-off");
    if (gbTimer !== null && layout === gbPending) return;
    if (gbTimer !== null) {
      window.clearTimeout(gbTimer);
      gbTimer = null;
      gbPending = null;
    }
    if (layout === gbShown && !exiting) return;
    if (layout === gbShown) {
      // 滑出途中折返：取消滑出，原布局滑回
      container.classList.remove("vpad-off");
      return;
    }
    if (gbShown === null) {
      // 无 → 有：先以滑出态挂载，强制重排后放开，从边缘滑入
      setGameboyClasses(layout);
      container.classList.add("vpad-off");
      void container.offsetHeight;
      container.classList.remove("vpad-off");
      gbShown = layout;
      return;
    }
    // 有 → 无 / 横 ↔ 竖：先滑出，到位后切换（新布局从边缘滑入）
    container.classList.add("vpad-off");
    gbPending = layout;
    gbTimer = window.setTimeout(() => {
      gbTimer = null;
      gbPending = null;
      const swap = layout !== null && layout !== gbShown;
      setGameboyClasses(layout);
      gbShown = layout;
      if (swap) {
        // 换布局时滑出方向不同（竖屏向下/横屏向两侧）：瞬间换形不参与补间，
        // 否则按钮会从一侧滑出态斜滑到下滑出态
        container.classList.add("vpad-cut");
        void container.offsetHeight;
        container.classList.remove("vpad-cut");
        void container.offsetHeight;
      }
      container.classList.remove("vpad-off");
    }, GB_SLIDE_MS);
  };
  applyGameboy();
  window.addEventListener("resize", applyGameboy);
  window.addEventListener(SETTINGS_CHANGED, applyGameboy);
  window.addEventListener(GAMEBOY_SUSPENDED, applyGameboy);
  // 全局 UI 比例尺（--ui-scale）：HUD/提示/虚拟按键边缘距共用（见 ui/scale.ts）
  installUiScale();
  // 虚拟按键几何（--vbtn/--gb-m/--gb-cy/--gb-band 等，见 ui/gameboy.ts）
  installVpadVars();
  // 虚拟按键常驻：显隐由容器模式类控制（见 ui/gamepad.ts、ui.css）
  new VirtualPad(container);
  initStatusBarAndSafeArea();

  // 记住全屏设置：Tauri 原生全屏启动时直接应用；web 全屏只允许在用户手势中
  // 进入——启动后第一次按键/点击时按上次的设置恢复（系统级 Esc 退出会由
  // 设置页回同步并保存为关，见 settings.ts 的 onFullscreenChange 监听）
  if (loadSettings().fullscreen) {
    if (canApplyAtStartup()) {
      void setFullscreen(true);
    } else if (!document.fullscreenElement) {
      const restore = () => {
        if (!document.fullscreenElement) {
          void document.documentElement.requestFullscreen().catch(() => {});
        }
      };
      window.addEventListener("keydown", restore, { once: true });
      window.addEventListener("pointerdown", restore, { once: true });
    }
  }

  // L3 热重载或手动重载后的现场恢复（有效期 30s；上次启动未完成则不回自动跳关防死循环）
  const resumeIntent = consumeResumeIntent(healthStore, Date.now());
  if (resumeIntent && !uncleanBoot) {
    manager.start("menu");
    if (resumeIntent.kind === "level" && resumeIntent.url) {
      void manager.enterLevelImmediateForRecovery(resumeIntent.url).finally(() => HealthOrchestrator.markBootOk(healthStore));
      return;
    }
    if (resumeIntent.kind === "levels") {
      manager.landNamedImmediate("levels");
    }
    HealthOrchestrator.markBootOk(healthStore);
    return;
  }

  const hash = location.hash.slice(1);
  if (hash.startsWith("level:")) {
    manager.start("menu");
    void manager.startLevel(hash.slice("level:".length));
    HealthOrchestrator.markBootOk(healthStore);
    return;
  }
  const start = hash === "load" ? "saves" : hash;
  if (start === "settings" || start === "saves" || start === "levels") {
    // 开发深链：直达对应界面（启动直落，无转场、无开场动画）
    manager.start(start);
    HealthOrchestrator.markBootOk(healthStore);
    return;
  }
  // 正常启动：开场动画（黑屏睁眼 → 黄角色亮相 → 拉远右走），随后套用
  // 转场后半段流程进入主菜单（见 ui/opening.ts）
  playOpening(stage, manager);
  // 主流程启动路由已同步完成：标记启动完成（只有启动代码自身抛异常未走到这里才留下 booting=true）
  HealthOrchestrator.markBootOk(healthStore);
}

void main().catch((error) => {
  console.error("[Parallel] 启动过程异常，进入救生面板", error);
  openLifeboat({
    reason: "startup-failure",
    getReportJson: () => JSON.stringify(buildDiagnosticReport({ trigger: "startup-failure" })),
    onReload: () => location.reload(),
  });
});
