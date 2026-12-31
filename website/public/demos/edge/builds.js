// Starts a program of this page. scripts/edge-demo/build.mts makes both builds of each and lists them in index.json.
import { measureStart } from "../../shared/measure.js";
import { startModule } from "./host.js";

/** `read` gives the bytes of a file of the folder `builds`. The answer: the program's functions. */
export async function startBuild(program, build, read, onWake) {
  if (build === "javascript") return import(`./builds/${program}.js`);
  return startModule(await read(`${program}.wasm`), onWake);
}

/** One round answers `text`. */
export async function measureBuild(program, build, text, read) {
  const bytes = build === "javascript" ? undefined : await read(`${program}.wasm`);
  return measureStart(async () => {
    const { answer } = await startBuild(program, build, () => bytes);
    return (rounds) => {
      for (let round = 0; round < rounds; round++) answer(text);
    };
  });
}
