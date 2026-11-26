/**
 * 背景音乐资源表：文件名 → Vite 产物 URL。
 *
 * 与音效一样用 glob 交给打包器处理；曲目按需加载（进入场景时才 fetch），
 * 不在启动时阻塞。
 */
const modules = import.meta.glob("./music/*.wav", {
  eager: true,
  query: "?url",
  import: "default",
}) as Record<string, string>;

export const MUSIC_URLS: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries(modules).map(([path, url]) => [path.split("/").pop()!, url]),
);
