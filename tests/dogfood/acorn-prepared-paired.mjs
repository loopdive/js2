// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// One paired group of pinned Acorn self-parses. Use a separate corpus build
// for exact AST and token checks. Add --npm before the output for the npm driver.
// node tests/dogfood/acorn-prepared-paired.mjs out.json forward main=main.wasm candidate=candidate.wasm v8=tests/dogfood/.acorn/package/dist/acorn.mjs
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadRuntimeInput } from "./acorn-runtime-input.mjs";
import { NPM_COMPAT_PERF_BENCHMARK_EXPORT as entry } from "./npm-compat-perf-specs.mjs";

const here = fileURLToPath(import.meta.url);
export const acornHash = "efb0124a960b34d53f9928c4926bfcfd300bb6a3d7ab64ee949b3a8bed1c7e5f";

export function npmParse(exports, module) {
  assert.equal(typeof exports[entry], "function", "expected the npm benchmark export");
  assert.equal(exports[entry].length, 1, "expected the batch length as the only argument");
  const probe = /^__training_|^__js2_(?:pgo_|guarded_hit_|callback_hit_)|^__truth_pgo_/;
  assert(!Object.keys(exports).some((key) => probe.test(key)), "refusing an instrumented module");
  // The raw truthiness map encodes its sites in private function names.
  for (const names of WebAssembly.Module.customSections(module, "name")) {
    assert(!Buffer.from(names).includes("__truth_pgo_"), "refusing a truthiness map");
  }
  return () => exports[entry](1);
}

export function loadNpmInput(exports, source, parse) {
  loadRuntimeInput(exports, "export const probe = 1;");
  assert.equal(parse(), 1, "the npm driver ignored its replacement input");
  loadRuntimeInput(exports, source);
}

// Rotate alternating low and high offsets. Over a cycle and its reverse each
// ordered pair occurs twice, including when the number of lanes is odd.
export function blockOrder(names, block, balanced) {
  const size = names.length;
  const order = names.map((_, i) => {
    const offset = !balanced || !i ? i : i % 2 ? (i + 1) / 2 : size - i / 2;
    return names[(offset + block) % size];
  });
  return Math.floor(block / size) % 2 ? order.reverse() : order;
}

async function measure(path, warmups, sourcePath, npm) {
  const started = performance.now();
  const bytes = readFileSync(path);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const js = path.endsWith(".mjs");
  const sourceBytes = path === sourcePath ? bytes : readFileSync(sourcePath);
  const sourceSha256 = createHash("sha256").update(sourceBytes).digest("hex");
  assert.equal(sourceSha256, acornHash, "V8 lane must supply the pinned Acorn text");
  const source = sourceBytes.toString("utf8");
  let parse, compiled, exports;
  const compileStart = performance.now();
  if (js) {
    assert.equal(sha256, acornHash);
    const acorn = await import(pathToFileURL(path).href);
    compiled = performance.now();
    const options = { ecmaVersion: npm ? 2022 : 2025, sourceType: "module" };
    const { parse: parseModule } = acorn;
    parse = npm ? () => parseModule(source, options).body.length : () => acorn.parse(source, options);
  } else {
    const module = new WebAssembly.Module(bytes);
    compiled = performance.now();
    assert.deepEqual(WebAssembly.Module.imports(module), []);
    ({ exports } = new WebAssembly.Instance(module));
    if (npm) parse = npmParse(exports, module);
    else {
      exports.__module_init();
      parse = exports.parseSelf;
    }
  }
  const initialized = performance.now();
  if (exports && npm) loadNpmInput(exports, source, parse);
  else if (exports) loadRuntimeInput(exports, source);
  const inputReady = performance.now();
  function sample() {
    const allCpu = process.cpuUsage();
    const cpu = process.threadCpuUsage();
    const start = performance.now();
    const result = parse();
    const wall = performance.now() - start;
    const cost = process.threadCpuUsage(cpu);
    const allCost = process.cpuUsage(allCpu);
    if (js && !npm) {
      assert.equal(result.type, "Program");
      assert.equal(result.body.length, 422);
      assert.equal(result.end, source.length);
    } else assert.equal(result, 422);
    return { wall, processCpu: (allCost.user + allCost.system) / 1000, cpu: (cost.user + cost.system) / 1000 };
  }
  const first = sample();
  const warm = Array.from({ length: warmups }, sample);
  process.on("message", (count) => {
    if (count === "done") process.disconnect();
    else process.send(Array.from({ length: count }, sample));
  });
  process.send({
    sha256,
    bytes: bytes.length,
    childStartEpochMs: performance.timeOrigin + started,
    readHashMs: compileStart - started,
    moduleLoadOrCompileMs: compiled - compileStart,
    instanceInitMs: initialized - compiled,
    inputLoadMs: inputReady - initialized,
    sourceSha256,
    sourceLength: source.length,
    first,
    warm,
  });
}

function response(child) {
  return new Promise((resolve, reject) => {
    function cleanup() {
      child.off("message", message);
      child.off("exit", exit);
      child.off("error", error);
    }
    function message(value) {
      cleanup();
      resolve(value);
    }
    function error(err) {
      cleanup();
      reject(err);
    }
    function exit(code, signal) {
      error(new Error(`benchmark child exited (${code}, ${signal})`));
    }
    child.once("message", message);
    child.once("exit", exit);
    child.once("error", error);
  });
}

async function group(out, direction, args, npm) {
  assert.ok(["forward", "reverse"].includes(direction));
  const paths = new Map();
  for (const arg of args) {
    const split = arg.indexOf("=");
    const name = arg.slice(0, split);
    assert.ok(
      split > 0 && split < arg.length - 1 && /^[a-zA-Z][\w-]*$/.test(name) && !paths.has(name),
      "expected unique name=path arguments",
    );
    paths.set(name, resolve(arg.slice(split + 1)));
  }
  const names = [...paths.keys()];
  assert.ok(names.length >= 2);
  const source = [...paths.values()].find((path) => path.endsWith(".mjs"));
  assert.ok(source, "expected a V8 lane supplying the pinned Acorn .mjs source");
  if (npm)
    assert(
      [...paths.values()].some((path) => path.endsWith(".wasm")),
      "expected an npm Wasm lane",
    );
  if (direction === "reverse") names.reverse();
  const warmups = Number(process.env.ACORN_WARMUPS ?? (npm ? 72 : 20));
  const cycle = 2 * names.length;
  const count = Number(process.env.ACORN_BLOCKS ?? (npm ? cycle : 15));
  if (npm) assert.equal(count % cycle, 0, "npm blocks must cover whole cycles");
  assert.ok(Number.isSafeInteger(warmups) && warmups > 0 && Number.isSafeInteger(count) && count > 0);
  const perLane = 2;
  const children = new Map();
  const receipts = Object.create(null);
  const blocks = [],
    discarded = [];
  try {
    for (const name of names) {
      const t = performance.now();
      const p = fork(here, [...(npm ? ["--npm"] : []), "--child", paths.get(name), String(warmups), source], {
        stdio: ["ignore", "ignore", "inherit", "ipc"],
      });
      children.set(name, p);
      const receipt = await response(p);
      receipts[name] = {
        ...receipt,
        childReadyMs: performance.now() - t,
        processHarnessStartupMs: receipt.childStartEpochMs - (performance.timeOrigin + t),
      };
    }
    // Warm up the IPC loop in exactly the same order as the timed blocks.
    const preheat = npm ? count : 0;
    for (let b = 0; b < count + preheat; b++) {
      const order = blockOrder(names, b, npm);
      const samples = Object.create(null);
      for (const name of order) {
        const child = children.get(name);
        assert.ok(child.connected);
        const ready = response(child);
        child.send(perLane);
        samples[name] = await ready;
      }
      (b < preheat ? discarded : blocks).push({ order, samples });
    }
    writeFileSync(
      out,
      JSON.stringify(
        {
          direction,
          node: process.version,
          v8: process.versions.v8,
          engineFlags: process.execArgv,
          warmups,
          count,
          perLane,
          inputMode: "runtime-utf16",
          ...(npm && { driver: "npm", discarded }),
          receipts,
          blocks,
        },
        null,
        2,
      ) + "\n",
    );
  } finally {
    await Promise.all(
      [...children.values()].map(async (child) => {
        if (!child.connected) return;
        const closed = once(child, "exit");
        child.send("done");
        await closed;
      }),
    );
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const npm = process.argv[2] === "--npm";
  const [out, direction, ...args] = process.argv.slice(npm ? 3 : 2);
  if (out === "--child") await measure(direction, Number(args[0]), args[1], npm);
  else await group(out, direction, args, npm);
}
