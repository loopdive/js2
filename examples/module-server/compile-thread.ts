/** The thread that compiles, so that the server still answers during a build that takes minutes. */
import { parentPort } from "node:worker_threads";
import { compileProgram, type Build } from "./compile.ts";
import type { Program } from "./program.ts";

parentPort!.on("message", async ({ program, build }: { program: Program; build: Build }) => {
  try {
    parentPort!.postMessage({ compiled: await compileProgram(program, build) });
  } catch (error) {
    parentPort!.postMessage({ failure: error instanceof Error ? error.message : String(error) });
  }
});
