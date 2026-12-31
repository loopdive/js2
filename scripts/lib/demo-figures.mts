// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What the pages under /demos/ show of their builds: sizes, times, and the text of a compiled function. */
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

const REPO_ROOT = join(import.meta.dirname, "../..");
const SAMPLES = 15;

export interface BuildFile {
  readonly file: string;
  readonly bytes: number;
  readonly gzipBytes: number;
}

export const sizeOf = (file: string, content: Uint8Array | string): BuildFile => ({
  file,
  bytes: Buffer.byteLength(content),
  gzipBytes: gzipSync(content, { level: 9 }).length,
});

/** The ignored folder `.tmp/<name>` of the repository, which keeps what a build loads or writes on its way. */
export function scratchFolder(name: string): string {
  const folder = join(REPO_ROOT, ".tmp", name);
  mkdirSync(folder, { recursive: true });
  return folder;
}

/** The function `name` of a module with names, as optimized for speed: its body for direct calls (#9045) where it has one. */
export function optimizedFunction(named: Uint8Array, name: string): string {
  const body = `${name}__body_0`;
  const input = join(scratchFolder("demo-figures"), "named.wasm");
  writeFileSync(input, named);
  const flags = ["--all-features", "-g", `--no-inline=${name}`, `--no-inline=${body}`, "-O3", "-S", "-o", "-"];
  const optimizer = join(REPO_ROOT, "node_modules/.bin/wasm-opt");
  const lines = execFileSync(optimizer, [input, ...flags], { encoding: "utf8", maxBuffer: 1 << 28 }).split("\n");
  const [start = -1] = [body, name]
    .map((one) => lines.findIndex((line) => line.startsWith(` (func $${one} `)))
    .filter((at) => at >= 0);
  if (start < 0) throw new Error(`the compiled module has no function '${name}'`);
  const text = lines.slice(start, lines.indexOf(" )", start) + 1);
  return text.map((line) => line.replace(/^ /, "")).join("\n");
}

/** Sorts `values`. */
export const median = (values: number[]): number => values.sort((a, b) => a - b)[values.length >> 1]!;

/**
 * The median times of each build. `script` prints those of the build it is given, in a process of its own. The builds
 * take turns, so that a machine that gets slower or faster changes the times of all.
 */
export function measureBuilds(script: string, builds: readonly string[], ...args: readonly string[]) {
  const run = (build: string): { cold: number; warm: number } =>
    JSON.parse(execFileSync(process.execPath, [script, build, ...args], { encoding: "utf8" }));
  const samples = Array.from({ length: SAMPLES }, () => builds.map(run));
  const times = builds.map((build, at) => {
    const middle = (key: "cold" | "warm") => Number(median(samples.map((turn) => turn[at]![key])).toPrecision(3));
    return [build, { cold: middle("cold"), warm: middle("warm") }];
  });
  return {
    date: new Date().toISOString().slice(0, 10),
    engine: `Node ${process.versions.node}`,
    processor: cpus()[0]!.model,
    samples: SAMPLES,
    times: Object.fromEntries(times),
  };
}
