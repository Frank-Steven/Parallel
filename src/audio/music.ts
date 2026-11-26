/**
 * 背景音乐曲目表与场景分配。
 *
 * 五首曲子是同一批生成的 110 BPM / C 大调循环，按音色与段落性格分给各章：
 * - p003 原声吉他 + 大钢琴：暖、克制，给第 1 章与结局；
 * - p002 钢琴 + 机器语言：亮、机械，给第 2 章与第 5 章；
 * - p005 古钢琴 + 808：暗、有推进力，给第 3 章与第 8 章；
 * - p004 合唱 + 钟声：空灵、体量大，给第 4 章与第 7 章；
 * - p001 螺旋式 + 银河星空：飘、有变化，给第 6 章、菜单与选关。
 *
 * 曲目文件已按循环段切好（见 docs/audio.md），整段无缝循环。
 */

export type MusicKey = "p001" | "p002" | "p003" | "p004" | "p005";

/** 曲目键 → 资源文件名（`src/audio/music/` 下的 WAV）。 */
export const MUSIC_FILES: Readonly<Record<MusicKey, string>> = {
  p001: "p001.wav",
  p002: "p002.wav",
  p003: "p003.wav",
  p004: "p004.wav",
  p005: "p005.wav",
};

/** 曲目响度配平（源文件 RMS 约 -15 ~ -18 dBFS，统一到相近的听感）。 */
export const MUSIC_GAIN: Readonly<Record<MusicKey, number>> = {
  p001: 0.45,
  p002: 0.39,
  p003: 0.45,
  p004: 0.48,
  p005: 0.38,
};

/** 章节 → 曲目（章节主题见 docs/levels-plan.md）。 */
const CHAPTER_MUSIC: Readonly<Record<string, MusicKey>> = {
  "1": "p003",
  "2": "p002",
  "3": "p005",
  "4": "p004",
  "5": "p002",
  "6": "p001",
  "7": "p004",
  "8": "p005",
};

/** 关卡 URL（"/1-1.json"）→ 本章曲目；未知章节回落到菜单曲。 */
export function musicForLevel(url: string): MusicKey {
  const file = decodeURIComponent(url.split("/").pop() ?? url).replace(/\.json$/, "");
  const chapter = file.split("-")[0] ?? "";
  return CHAPTER_MUSIC[chapter] ?? "p001";
}
