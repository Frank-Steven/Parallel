import { WorldRenderer } from "./renderer/world";
import { Stage } from "./ui/stage";
import { SceneManager } from "./ui/scene";
import { loadLevelIndex } from "./ui/levels";
import {
  GAMEBOY_FRAMING,
  GAMEBOY_SUSPENDED,
  gameboyLayout,
  gameboySuspended,
  landscapeCenterBias,
} from "./ui/gameboy";
import { VirtualPad } from "./ui/gamepad";
import { SETTINGS_CHANGED, loadSettings } from "./ui/store";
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
 * 开发深链：#settings / #saves / #levels 直达对应界面（启动直落，无转场）；
 * #level:/1-1.json 直达关卡（经同一套转场进入）。
 */
async function main(): Promise<void> {
  // 关卡清单（章节/流程顺序）先就位，选关页与进度链都依赖它
  await loadLevelIndex();
  const container = document.getElementById("app")!;

  const world = new WorldRenderer(container);
  const stage = new Stage(world);
  const manager = new SceneManager(
    container,
    stage,
    (level, url, s, m) => new LevelPage(level, url, s, m),
  );
  manager.register(new MainMenuPage(stage, manager));
  manager.register(new SettingsPage(stage, manager));
  manager.register(new SavesPage(stage, manager));
  manager.register(new LevelSelectPage(stage, manager));

  // 虚拟按键（gameboy 模式）：按设置与屏幕比例切换镜头取景有效区 +
  // 容器模式类（虚拟按键呈现的挂载点）；旋转窗口/改动设置时重评估
  const applyGameboy = () => {
    // 页面级暂停（如键位设置页）：恢复全屏取景、隐藏虚拟按键
    const layout = gameboySuspended() ? null : gameboyLayout(loadSettings());
    world.setFraming(layout ? GAMEBOY_FRAMING[layout] : null);
    container.classList.toggle("gameboy", layout !== null);
    container.classList.toggle("gameboy-portrait", layout === "portrait");
    container.classList.toggle("gameboy-landscape", layout === "landscape");
    // 横屏按键居中系数：比例越接近正方形按键越靠屏幕中央（见 ui.css）
    container.style.setProperty(
      "--gb-center",
      layout === "landscape" ? landscapeCenterBias().toFixed(3) : "0",
    );
  };
  applyGameboy();
  window.addEventListener("resize", applyGameboy);
  window.addEventListener(SETTINGS_CHANGED, applyGameboy);
  window.addEventListener(GAMEBOY_SUSPENDED, applyGameboy);
  // 虚拟按键常驻：显隐由容器模式类控制（见 ui/gamepad.ts、ui.css）
  new VirtualPad(container);

  const hash = location.hash.slice(1);
  if (hash.startsWith("level:")) {
    manager.start("menu");
    void manager.startLevel(hash.slice("level:".length));
    return;
  }
  const start = hash === "load" ? "saves" : hash;
  manager.start(start === "settings" || start === "saves" || start === "levels" ? start : "menu");
}

void main();
