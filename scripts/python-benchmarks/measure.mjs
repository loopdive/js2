// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Prints the times of one build of build.mts, such as `nbody.linear`. A process of its own keeps it cold.
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { measureStart } from "../../website/public/shared/measure.js";
import { measureProcess } from "../lib/process-times.mjs";

const [build, folder, cpython] = process.argv.slice(2);
const [program, target] = build.split(".");
const { [program]: size } = JSON.parse(readFileSync(join(folder, "sizes.json"), "utf8"));

async function measureModule() {
  const bytes = readFileSync(join(folder, `${build}.wasm`));
  return measureStart(async () => {
    const { run } = (await WebAssembly.instantiate(bytes)).instance.exports;
    return (rounds) => {
      for (let round = 0; round < rounds; round++) run(size);
    };
  });
}

async function measureNative() {
  const file = join(folder, program, "itself");
  const { cold } = await measureProcess(file, size, "once");
  const { warm } = await measureProcess(file, size);
  return { cold, warm };
}

const measure = {
  cpython: () => measureProcess(cpython, join(folder, `${program}.py`)),
  native: measureNative,
}[target];
console.log(JSON.stringify(await (measure ?? measureModule)()));
