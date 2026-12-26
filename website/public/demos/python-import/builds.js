// Starts one of the builds of the program. scripts/python-import/build.mts makes them and lists them in index.json.
import { measureStart } from "../../shared/measure.js";

/** `read` gives the bytes of a file of the folder `builds`. The answer: the program's functions. */
export async function startBuild(build, index, read) {
  if (build === "javascript") return import("./builds/main.js");
  const { instance } = await WebAssembly.instantiate(await read(index.builds[build].files[0].file));
  return instance.exports;
}

/** What a WebAssembly build has printed. */
export const printed = (program) =>
  Array.from({ length: program.__stdout_prepare() }, (_, i) => String.fromCharCode(program.__stdout_char(i))).join("");

export async function measureBuild(build, index, read) {
  const files = new Map();
  for (const { file } of index.builds[build].files) files.set(file, await read(file));
  return measureStart(async () => (await startBuild(build, index, (file) => files.get(file))).measure);
}
