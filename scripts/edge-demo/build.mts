// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Makes what the page /demos/edge/ (#9604) shows, which is committed: the programs of `programs.mjs` as JavaScript and
 * as WebAssembly, their sizes and times, and the code around the modules. About three minutes.
 *
 *   npx tsx scripts/edge-demo/build.mts
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { compileMulti } from "../../src/index.ts";
import { type BuildFile, measureBuilds, sizeOf } from "../lib/demo-figures.mts";
import { bundled } from "./bundle.mts";
import { PROGRAMS } from "./programs.mjs";

const REPO_ROOT = resolve(import.meta.dirname, "../..");
const DEMO = join(REPO_ROOT, "website/public/demos/edge");
const BUILDS = join(DEMO, "builds");

async function compile(text: string): Promise<Uint8Array> {
  const { success, errors, binary } = await compileMulti({ "main.js": text }, "main.js", {
    allowJs: true,
    ir: true,
    optimize: true,
    prefer: "compact",
    skipSemanticDiagnostics: true,
    target: "standalone",
  });
  if (!success) throw new Error(errors.map(({ message }) => message).join("\n"));
  return binary;
}

function write(file: string, content: Uint8Array | string): BuildFile {
  writeFileSync(join(BUILDS, file), content);
  return sizeOf(file, content);
}

mkdirSync(BUILDS, { recursive: true });
writeFileSync(join(DEMO, "host.js"), await bundled(`export { startModule } from "./host.ts";`));

const programs = [];
for (const { code, globals, source, ...shown } of PROGRAMS) {
  const text = await bundled(code, globals);
  const builds = {
    javascript: { files: [write(`${shown.id}.js`, text)] },
    wasm: { files: [write(`${shown.id}.wasm`, await compile(text))] },
  };
  programs.push({ ...shown, source, text: readFileSync(join(REPO_ROOT, source), "utf8"), builds });
  console.log(`built ${shown.id}`);
}
const save = (content: object) => writeFileSync(join(DEMO, "index.json"), `${JSON.stringify(content, null, 2)}\n`);
save({ programs });
const measured = programs.map((program) => ({
  ...program,
  measured: measureBuilds(join(import.meta.dirname, "measure.mjs"), Object.keys(program.builds), program.id),
}));
save({ programs: measured });
console.table(measured.map(({ id, measured: { times } }) => ({ id, ...times.javascript, ...times.wasm })));
