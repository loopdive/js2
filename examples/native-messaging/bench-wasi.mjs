// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9442) The same Native Messaging host on WASI 0.1, 0.2 and 0.3 in Wasmtime, and in Node.js: how long until the first
// answer (cold), and how long a message takes once the host runs (warm).
//
//   node examples/native-messaging/bench-wasi.mjs [--json out.json]
//
// Needs `wasmtime` (46 or later) and `node` (24 or later, which runs the .ts files itself) on PATH.

import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { adaptToPreview2Component } from "../../scripts/wasi-p2-component.mjs";
import { toPreview3Component } from "../../scripts/wasi-p3-component.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..", "..");
const FLAGS = ["-W", "gc=y,function-references=y,tail-call=y,exceptions=y"];
/** The first answers a big array through `node:fs`, the second with raw calls of WASI 0.1; only the first runs in Node. */
const HOSTS = { "node:fs": "nm_js2wasm_node_fs", "WASI calls": "nm_js2wasm_wasi_p1" };
const COLD_RUNS = 25;
const SMALL = { bytes: 100, warmUp: 2000, rounds: 5000 };
const LARGE = { bytes: 8 << 20, warmUp: 3, rounds: 8 };

const work = mkdtempSync(join(tmpdir(), "bench-wasi-"));
process.on("exit", () => rmSync(work, { recursive: true, force: true }));

/** Rounded to three digits. */
const median = (values) => Number([...values].sort((a, b) => a - b)[values.length >> 1].toPrecision(3));

/** A frame whose body is a JSON array of about `bytes` bytes. */
function arrayFrame(bytes) {
  const body = `[${Array(Math.floor(bytes / 5))
    .fill("null")
    .join(",")}]`;
  const frame = Buffer.alloc(4 + body.length);
  frame.writeUInt32LE(body.length);
  frame.write(body, 4, "latin1");
  return frame;
}

/** A running host. A body above its limit comes back in several frames, which together hold the elements sent. */
class Host {
  #child;
  #done;
  #pending = Buffer.alloc(0);
  #elements = 0;

  constructor([command, ...args]) {
    this.#child = spawn(command, args, { stdio: ["pipe", "pipe", "ignore"] });
    this.#child.stdout.on("data", (bytes) => this.#receive(bytes));
    this.#child.on("exit", (code, signal) => this.#done?.reject(new Error(`the host ended: ${signal ?? code}`)));
    this.#child.stdin.on("error", () => {});
  }

  /** Milliseconds until the whole answer is here. */
  async ask(frame) {
    const started = performance.now();
    const answered = new Promise((resolve, reject) => (this.#done = { resolve, reject }));
    this.#elements = (frame.length - 4 - 1) / 5;
    this.#child.stdin.write(frame);
    await answered;
    return performance.now() - started;
  }

  async end() {
    this.#done = undefined;
    const ended = new Promise((resolve) => this.#child.on("exit", resolve));
    this.#child.stdin.end();
    await ended;
  }

  #receive(bytes) {
    this.#pending = this.#pending.length ? Buffer.concat([this.#pending, bytes]) : bytes;
    while (this.#pending.length >= 4) {
      const end = 4 + this.#pending.readUInt32LE(0);
      if (this.#pending.length < end) return;
      if (this.#pending[4] !== 0x5b || this.#pending[end - 1] !== 0x5d)
        return this.#done.reject(new Error("a frame of the answer is not an array"));
      this.#elements -= (end - 4 - 1) / 5;
      this.#pending = this.#pending.subarray(end);
    }
    if (this.#elements === 0) this.#done.resolve();
    if (this.#elements < 0) this.#done.reject(new Error("the answer is longer than the question"));
  }
}

async function cold(command) {
  const frame = arrayFrame(SMALL.bytes);
  const times = [];
  for (let run = 0; run < COLD_RUNS; run++) {
    const started = performance.now();
    const host = new Host(command);
    await host.ask(frame);
    times.push(performance.now() - started);
    await host.end();
  }
  return median(times);
}

async function warm(command, { bytes, warmUp, rounds }) {
  const frame = arrayFrame(bytes);
  const host = new Host(command);
  for (let round = 0; round < warmUp; round++) await host.ask(frame);
  const times = [];
  for (let round = 0; round < rounds; round++) times.push(await host.ask(frame));
  await host.end();
  return median(times);
}

/** The program for each version of WASI, as a file and compiled ahead of time. */
async function build(name) {
  execFileSync(
    process.execPath,
    ["--import", "tsx", "src/cli.ts", join(HERE, `${name}.ts`), "--no-ir", "--target", "wasi", "-o", work, "--quiet"],
    { cwd: ROOT, stdio: "ignore" },
  );
  const program = join(work, `${name}.wasm`);
  const files = {
    "WASI 0.1": program,
    "WASI 0.2": join(work, `${name}.p2.wasm`),
    "WASI 0.3": join(work, `${name}.p3.wasm`),
  };
  adaptToPreview2Component(program, files["WASI 0.2"]);
  writeFileSync(files["WASI 0.3"], await toPreview3Component(readFileSync(program)));
  return Object.entries(files).map(([version, file]) => {
    execFileSync("wasmtime", ["compile", ...FLAGS, file, "-o", `${file}.aot`]);
    return {
      version,
      bytes: statSync(file).size,
      jit: ["wasmtime", "run", ...FLAGS, file],
      aot: ["wasmtime", "run", ...FLAGS, "--allow-precompiled", `${file}.aot`],
    };
  });
}

const orFailure = (measured) => measured.catch((error) => error.message);

const rows = [];
for (const [api, name] of Object.entries(HOSTS)) {
  const inNode = [process.execPath, "--no-warnings", join(HERE, `${name}.ts`)];
  const variants = await build(name);
  if (api === "node:fs") variants.push({ version: "Node.js", bytes: 0, jit: inNode, aot: inNode });
  for (const { version, bytes, jit, aot } of variants)
    rows.push({
      api,
      version,
      kilobytes: bytes && Math.round(bytes / 1000),
      "cold ms": await orFailure(cold(aot)),
      "cold ms, compiled at start": version === "Node.js" ? undefined : await orFailure(cold(jit)),
      "warm ms, 100 bytes": await orFailure(warm(aot, SMALL)),
      "warm ms, 8 MiB": await orFailure(warm(aot, LARGE)),
    });
}

const versions = {
  node: process.version,
  wasmtime: execFileSync("wasmtime", ["--version"], { encoding: "utf8" }).trim(),
  commit: execFileSync("git", ["rev-parse", "HEAD"], { cwd: ROOT, encoding: "utf8" }).trim(),
};
console.log(versions);
console.table(rows);
const jsonAt = process.argv.indexOf("--json");
if (jsonAt > 0) writeFileSync(process.argv[jsonAt + 1], `${JSON.stringify({ versions, rows }, null, 2)}\n`);
