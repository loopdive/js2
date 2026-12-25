// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Makes what the page /demos/module-sandbox/ (#9505) shows, which is committed: the builds, their sizes and times, and
 * the compiled loop with the accessors in it.
 *
 *   npx tsx scripts/module-sandbox/build.mts
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { cpus, tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

import { compileBoxes, compileMerged, DEMO, EXPORTS, SOURCES } from "./compile.mts";

const REPO_ROOT = join(import.meta.dirname, "../..");
const BUILDS = join(DEMO, "builds");
const INDEX = join(DEMO, "index.json");
const SAMPLES = 9;

interface BuildFile {
  readonly file: string;
  readonly bytes: number;
  readonly gzipBytes: number;
}

const sizeOf = (file: string, content: Uint8Array | string): BuildFile => ({
  file,
  bytes: Buffer.byteLength(content),
  gzipBytes: gzipSync(content, { level: 9 }).length,
});

function write(file: string, binary: Uint8Array): BuildFile {
  writeFileSync(join(BUILDS, file), binary);
  return sizeOf(file, binary);
}

/** The function of the package that reads the payments, as compiled. Fails if it still calls an accessor. */
function compiledLoop(named: Uint8Array): string {
  const folder = mkdtempSync(join(tmpdir(), "module-sandbox-"));
  try {
    const input = join(folder, "named.wasm");
    writeFileSync(input, named);
    const flags = ["--all-features", "-g", "-O3", "--no-inline=total", "-S", "-o", "-"];
    const text = execFileSync(join(REPO_ROOT, "node_modules/.bin/wasm-opt"), [input, ...flags], {
      encoding: "utf8",
      maxBuffer: 1 << 28,
    });
    const loop = /^ \(func \$total [\s\S]*?^ \)/m.exec(text)?.[0];
    if (!loop) throw new Error("the compiled module has no function `total`");
    if (/\(call/.test(loop)) throw new Error(`an accessor is not inlined:\n${loop}`);
    return loop.replace(/^ /gm, "");
  } finally {
    rmSync(folder, { recursive: true });
  }
}

const median = (values: number[]): number => values.sort((a, b) => a - b)[values.length >> 1]!;

function measure(build: string): { cold: number; warm: number } {
  const samples = Array.from({ length: SAMPLES }, () =>
    JSON.parse(execFileSync(process.execPath, [join(import.meta.dirname, "measure.mjs"), build], { encoding: "utf8" })),
  );
  const middle = (key: string) => Number(median(samples.map((sample) => sample[key])).toPrecision(3));
  return { cold: middle("cold"), warm: middle("warm") };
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
const times = Object.fromEntries(Object.keys(index.builds).map((build) => [build, measure(build)]));
const measured = {
  date: new Date().toISOString().slice(0, 10),
  engine: `Node ${process.versions.node}`,
  processor: cpus()[0]!.model,
  samples: SAMPLES,
  times,
};
save({ ...index, measured });
console.log(measured);
