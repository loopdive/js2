// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Makes what the page /demos/module-sandbox/ (#9505) shows, which is committed: the builds, their sizes and times, and
 * the compiled loop with the accessors in it.
 *
 *   npx tsx scripts/module-sandbox/build.mts
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { type BuildFile, measureBuilds, optimizedFunction, sizeOf } from "../lib/demo-figures.mts";
import { compileBoxes, compileMerged, DEMO, EXPORTS, SOURCES } from "./compile.mts";

const BUILDS = join(DEMO, "builds");
const INDEX = join(DEMO, "index.json");

function write(file: string, binary: Uint8Array): BuildFile {
  writeFileSync(join(BUILDS, file), binary);
  return sizeOf(file, binary);
}

/** The function of the package that reads the payments, as compiled. Fails if it still calls an accessor. */
function compiledLoop(named: Uint8Array): string {
  const loop = optimizedFunction(named, "total");
  if (/\(call/.test(loop)) throw new Error(`an accessor is not inlined:\n${loop}`);
  return loop;
}

mkdirSync(BUILDS, { recursive: true });
const [boxes, merged] = [await compileBoxes(), await compileMerged()];
const index = {
  exports: EXPORTS.map(({ name }) => name),
  loop: compiledLoop(merged.named),
  builds: {
    javascript: { files: Object.entries(SOURCES).map(([file, source]) => sizeOf(`../program/${file}`, source)) },
    separate: {
      files: boxes.parts.map(({ name, binary, imports }, i) => ({
        ...write(`separate-${i}.wasm`, binary),
        name,
        imports: imports.map(({ module, name: imported }) => ({ module, name: imported })),
      })),
    },
    joined: { files: [write("joined.wasm", boxes.binary)] },
    merged: { files: [write("merged.wasm", merged.binary)] },
  },
};
const save = (content: object) => writeFileSync(INDEX, `${JSON.stringify(content, null, 2)}\n`);
save(index);
const measured = measureBuilds(join(import.meta.dirname, "measure.mjs"), Object.keys(index.builds));
save({ ...index, measured });
console.log(measured);
