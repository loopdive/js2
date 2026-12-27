import { load } from "../../shared/demo.js";
import { answerPage } from "../../shared/measure.js";
import { loadBuild, runProgram } from "./builds.js";

answerPage(async ({ program, files }) => {
  const module = await loadBuild(program, (file) => load(`./builds/${file}`));
  const started = performance.now();
  const result = runProgram(module, program, files);
  return { ...result, time: performance.now() - started };
});
