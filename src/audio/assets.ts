/**
 * 音效资源表：文件名 → Vite 产物 URL。
 *
 * 用 glob 让打包器把 wav 当资源处理（web 与 Tauri 共用同一套产物）；
 * `src/audio/index.ts` 的调音表用文件名引用，新增音效只需丢进 `sfx/`。
 */
const modules = import.meta.glob("./sfx/*.wav", {
  eager: true,
  query: "?url",
  import: "default",
}) as Record<string, string>;

export const SFX_URLS: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries(modules).map(([path, url]) => [path.split("/").pop()!, url]),
);
