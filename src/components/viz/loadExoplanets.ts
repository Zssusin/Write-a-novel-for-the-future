import { EXOPLANET_SCHEMA, type ExoplanetFile } from "@/data/exoplanets";

/*
  在浏览器里取系外行星的数据文件。几张图用的是同一个文件（浏览器只下载一次），
  也就共用这一个取法 —— 尤其是那道版本检查：数据文件的格式哪天变了，
  老的图应当说一句「我不认识这个版本」，而不是照着错位的列画出一张错图。
*/
export async function loadExoplanets(
  src: string,
  signal: AbortSignal
): Promise<ExoplanetFile> {
  const response = await fetch(src, { signal });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const file = (await response.json()) as ExoplanetFile;
  if (file.schema !== EXOPLANET_SCHEMA) {
    throw new Error(
      `数据文件的格式版本是 ${file.schema}，这张图只认 ${EXOPLANET_SCHEMA}`
    );
  }
  return file;
}
