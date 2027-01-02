// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// node --import tsx benchmarks/npm-worker-batches.mjs marked linear
// Optional third argument sets iterations per job for short operations.
// Independent batches of the dynamic npm workload. Each worker owns a realm,
// including RegExp.lastIndex and the matcher's stack. Only code is shared.
// Measures throughput including messaging. Not a single-document latency score.
import { once } from "node:events";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import { checksumMismatch } from "../scripts/lib/npm-compat-perf.mjs";
import { NPM_COMPAT_CATALOG_NAMES } from "../tests/dogfood/npm-compat-catalog.mjs";
import {
  buildNpmCompatPerfDriver,
  NPM_COMPAT_PERF_BENCHMARK_EXPORT,
  NPM_COMPAT_PERF_SPECS,
} from "../tests/dogfood/npm-compat-perf-specs.mjs";
import { packageNamespace } from "../tests/dogfood/workloads/workload.mjs";

const jobs = 4;
const iterations = isMainThread ? Number(process.argv[4] ?? 110) : workerData.iterations;
if (!Number.isSafeInteger(iterations) || iterations < 1 || iterations > 0x7fffffff)
  throw Error("Expected a positive i32 iteration count per job");
const now = () => performance.now();

async function nativeDriver(name, entry) {
  const spec = NPM_COMPAT_PERF_SPECS[name],
    pkg = await packageNamespace(entry, spec.parts);
  return (n, seed) => {
    let total = 0;
    for (let i = 0; i < n; i++)
      total += Number(spec.nativeOperation(pkg, spec.dynamicInput(spec.staticInput, seed, i)));
    return total;
  };
}

async function serve({ module, name, entry }) {
  const native = await nativeDriver(name, entry);
  const instance = new WebAssembly.Instance(module, {});
  instance.exports.__module_init?.();
  const run = instance.exports[NPM_COMPAT_PERF_BENCHMARK_EXPORT];
  parentPort.on("message", ({ seeds, engine }) => {
    const op = engine === "V8" ? native : run;
    parentPort.postMessage(seeds.map((seed) => op(iterations, seed)));
  });
  parentPort.postMessage("ready");
}

async function measure(pool, oracle) {
  const cases = ["V8", "IR"].flatMap((engine) => [1, 2, 4].map((count) => ({ engine, count, elapsed: [], empty: [] })));
  for (let round = 0; round < 30; round++) {
    const seeds = Array.from({ length: jobs }, (_, i) => 4381 + round * jobs + i);
    const expected = seeds.map((seed) => oracle(iterations, seed));
    const order = cases.slice(round % cases.length).concat(cases.slice(0, round % cases.length));
    if (Math.floor(round / cases.length) % 2) order.reverse();
    for (const sample of order) {
      const { count, engine } = sample;
      const width = jobs / count;
      const send = (inputs) =>
        Promise.all(
          pool.slice(0, count).map(async (worker, i) => {
            const reply = once(worker, "message");
            worker.postMessage({ engine, seeds: inputs.slice(i * width, (i + 1) * width) });
            return (await reply)[0];
          }),
        );
      const start = now();
      await send([]);
      const t = now();
      const responses = await send(seeds);
      const elapsed = now() - t;
      const values = responses.flat();
      if (values.length !== expected.length) throw Error("missing batch result");
      for (const [i, value] of values.entries()) {
        const error = checksumMismatch(value, expected[i]);
        if (error) throw Error(engine + " " + seeds[i] + " " + error);
      }
      if (round >= 6) {
        sample.elapsed.push(elapsed);
        sample.empty.push(t - start);
      }
    }
  }
  const median = (a) => {
    a.sort((x, y) => x - y);
    const middle = Math.floor(a.length / 2);
    return a.length % 2 ? a[middle] : (a[middle - 1] + a[middle]) / 2;
  };
  return cases.map(({ count, engine, elapsed, empty }) => ({
    engine,
    workers: count,
    operationsPerSecond: Math.round((1000 * jobs * iterations) / median(elapsed)),
    emptyBatchUs: 1000 * median(empty),
  }));
}

async function benchmark(name = "marked", target = "linear") {
  const workloads = ["marked", ...NPM_COMPAT_CATALOG_NAMES].filter((n) => Object.hasOwn(NPM_COMPAT_PERF_SPECS, n));
  if (!["linear", "standalone"].includes(target) || !workloads.includes(name))
    throw Error(`Expected one of ${workloads.join(", ")} and linear or standalone`);
  const { compilePreparedBenchmark } = await import("../src/benchmarks/prepared-compile.ts");
  const { setupNpmCompatPackage } = await import("../tests/dogfood/npm-compat-setup.mjs");
  const { packagePerfEntry, resolvedDriverProgram } = await import("../scripts/lib/npm-compat-driver-program.mjs");
  const setup = setupNpmCompatPackage(name);
  const spec = NPM_COMPAT_PERF_SPECS[name];
  const entry = packagePerfEntry(setup, spec);
  const oracle = await nativeDriver(name, entry);
  const lane = "standalone-dynamic";
  const driver = buildNpmCompatPerfDriver(spec, entry.specifier, lane);
  const program = await resolvedDriverProgram(entry.driverRoot, lane, driver, {
    privateFs: setup.privateFs ?? spec.privateFs,
    platform: spec.platform,
  });
  const start = now();
  const built = await compilePreparedBenchmark(program, { target, optimizeLevel: 4 });
  if (!built.ok || !built.optimized) throw Error(built.error ?? "Missing optimized module");
  const compiled = now();
  const module = new WebAssembly.Module(built.binary);
  const loaded = now();
  const pool = [];
  try {
    await Promise.all(
      Array.from({ length: jobs }, async () => {
        const worker = new Worker(new URL(import.meta.url), {
          workerData: { module, name, entry, iterations },
          execArgv: [],
        });
        pool.push(worker);
        await once(worker, "message");
      }),
    );
    const ready = now();
    const results = await measure(pool, oracle);
    console.log(
      JSON.stringify(
        {
          name,
          target,
          operationsPerBatch: jobs * iterations,
          compilerMs: compiled - start,
          wasmCompileMs: loaded - compiled,
          poolInitMs: ready - loaded,
          results,
        },
        null,
        2,
      ),
    );
  } finally {
    await Promise.all(pool.map((worker) => worker.terminate()));
  }
}
if (isMainThread) {
  // The workers and the driver take the same build of the package.
  process.env.NODE_ENV = "production";
  await benchmark(...process.argv.slice(2));
} else await serve(workerData);
