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
import { ACCESSORS, APP, compileBoxes, compileMerged, DEMO } from "./compile.mts";

const BUILDS = join(DEMO, "builds");
const INDEX = join(DEMO, "index.json");

function write(file: string, binary: Uint8Array): BuildFile {
  writeFileSync(join(BUILDS, file), binary);
  return sizeOf(file, binary);
}

/** The compiled loop `name`. Fails if it calls one of `functions`, a pattern. */
function compiledLoop(named: Uint8Array, name: string, functions: RegExp): string {
  const loop = optimizedFunction(named, name);
  if ((loop.match(/\(call \S+/g) ?? []).some((call) => functions.test(call)))
    throw new Error(`an accessor is not inlined:\n${loop}`);
  return loop;
}

const scriptIn = (file: string): string => join(import.meta.dirname, file);

/** (#9591) The times of the loop for each kind of accessor, in JavaScript and in one module. */
async function buildAccessors() {
  const { binary, named } = await compileMerged(ACCESSORS);
  const loops = ACCESSORS.exports.map(({ name }) => name);
  for (const loop of loops) compiledLoop(named, loop, /At\b|amount/);
  const file = write("accessors.wasm", binary);
  const timesOf = (loop: string) =>
    measureBuilds(scriptIn("measure-accessors.mjs"), ["javascript", "merged"], loop).times;
  return { ...file, times: Object.fromEntries(loops.map((loop) => [loop, timesOf(loop)])) };
}

mkdirSync(BUILDS, { recursive: true });
const [boxes, merged] = [await compileBoxes(APP), await compileMerged(APP)];
const index = {
  exports: APP.exports.map(({ name }) => name),
  loop: compiledLoop(merged.named, "total", /./),
  builds: {
    javascript: { files: Object.entries(APP.sources).map(([file, source]) => sizeOf(`../program/${file}`, source)) },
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
const measured = measureBuilds(scriptIn("measure.mjs"), Object.keys(index.builds));
const accessors = await buildAccessors();
save({ ...index, measured, accessors });
console.log(measured, accessors);
