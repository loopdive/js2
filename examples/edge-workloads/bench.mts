// Measures what `build.mts` made. Every answer is compared with that of the source in Node.
//
//   npx tsx examples/edge-workloads/bench.mts --workerd <path> [--function-runner <path> --javy <path> --javy-plugin <path>]
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { gzipSync } from "node:zlib";
import { FUNCTIONS, outputOf, WORKERS } from "./build.mts";
import { cart } from "./shopify/inputs.js";
import { REQUESTS } from "./workers/requests.js";

const { values: tools } = parseArgs({
  options: Object.fromEntries(
    ["workerd", "function-runner", "javy", "javy-plugin"].map((name) => [name, { type: "string" as const }]),
  ),
}) as { values: Record<string, string | undefined> };

const ENGINES = ["js", "standalone", "linear"] as const;
type Engine = (typeof ENGINES)[number];
type Request = (typeof REQUESTS)[keyof typeof REQUESTS][number];

const COLD_STARTS = 10;
const ROUNDS = 15;
const median = (numbers: number[]): number => numbers.sort((a, b) => a - b)[numbers.length >> 1]!;

/** A port that nobody uses. */
const freePort = (): Promise<number> =>
  new Promise((resolve) => {
    const server = createServer().listen(0, () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });

async function send(port: number, request: Request, extra: Record<string, string> = {}): Promise<Response> {
  const { pathname, search } = new URL(request.url);
  return fetch(`http://127.0.0.1:${port}${pathname}${search}`, {
    method: request.method,
    headers: { ...request.headers, ...extra },
    body: request.method === "GET" ? undefined : request.body,
    redirect: "manual",
  });
}

/** Starts workerd with `directory`; `use` gets the port and how long the start and a first answer took. */
async function withWorker<T>(directory: string, first: Request, use: (port: number, coldMs: number) => Promise<T>) {
  const port = await freePort();
  const started = performance.now();
  const child = spawn(
    tools.workerd!,
    ["serve", join(directory, "config.capnp"), `--socket-addr=http=127.0.0.1:${port}`],
    { stdio: "ignore" },
  );
  try {
    for (;;) {
      const response = await send(port, first).catch(() => undefined);
      if (response) {
        await response.text();
        return await use(port, performance.now() - started);
      }
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
  } finally {
    child.kill();
  }
}

/** Milliseconds for one run of the program: from requests that repeat it, less a request that runs it once. */
async function perRun(port: number, requests: readonly Request[], repeats: number, extra: Record<string, string> = {}) {
  const times: number[] = [];
  for (let round = 0; round < ROUNDS; round++) {
    const timed = async (count: number): Promise<number> => {
      const started = performance.now();
      for (const request of requests) {
        const response = await send(port, request, { ...extra, "x-repeat": String(count) });
        await response.arrayBuffer();
        if (response.status >= 500) throw new Error("the Worker failed");
      }
      return performance.now() - started;
    };
    times.push((await timed(repeats)) - (await timed(1)));
  }
  return median(times) / requests.length / (repeats - 1);
}

async function checkAnswers(port: number, requests: readonly Request[], handle: (request: Request) => any) {
  for (const request of requests) {
    const { status, headers, body } = handle(request);
    const response = await send(port, request);
    assert.equal(response.status, status);
    assert.equal(await response.text(), body);
    for (const [name, value] of Object.entries(headers)) assert.equal(response.headers.get(name), value);
  }
}

/** Once the engine has compiled what is used often. An instance on linear memory frees nothing between requests yet. */
async function warmMicroseconds(port: number, requests: readonly Request[]): Promise<number | string> {
  try {
    await perRun(port, requests, 300);
    return (await perRun(port, requests, 300)) * 1000;
  } catch {
    return "fails: memory full";
  }
}

async function measureWorker(workload: (typeof WORKERS)[number], engine: Engine) {
  const directory = outputOf(workload, engine);
  const requests = REQUESTS[workload];
  const { handle } = await import(`./workers/${workload}.js`);
  const starts: number[] = [];
  for (let count = 1; count < COLD_STARTS; count++) {
    starts.push(await withWorker(directory, requests[0]!, async (_, coldMs) => coldMs));
  }
  return withWorker(directory, requests[0]!, async (port, coldMs) => {
    await checkAnswers(port, requests, handle);
    const freshMs = await perRun(port, requests, 20, { "x-instance": "fresh" });
    const files = [join(directory, "worker.js"), join(directory, "program.wasm")].filter(existsSync);
    return {
      workload,
      engine,
      kB: files.reduce((sum, file) => sum + statSync(file).size, 0) / 1000,
      gzipKB: files.reduce((sum, file) => sum + gzipSync(readFileSync(file)).length, 0) / 1000,
      coldMs: median([...starts, coldMs]),
      freshMs,
      warmUs: await warmMicroseconds(port, requests),
    };
  });
}

/** Shopify's limits for a cart of up to 200 lines, from shopify.dev/docs/api/functions/latest (2026-12-25). */
const LIMITS = { bytes: 262_144, instructions: 11_000_000, memoryKB: 10_240 };

function runFunction(module: string, exportName: string, lines: number) {
  const input = `${module}.input.json`;
  writeFileSync(input, JSON.stringify(cart(lines)));
  const args = ["--function", module, "--export", exportName, "--input", input, "--json"];
  return JSON.parse(execFileSync(tools["function-runner"]!, args, { encoding: "utf8", maxBuffer: 2 ** 30 }));
}

/** The largest cart that stays within the limit of instructions. */
function largestCart(module: string, exportName: string): number {
  let [fits, fails] = [0, 201];
  while (fails - fits > 1) {
    const lines = (fits + fails) >> 1;
    if (runFunction(module, exportName, lines).instructions <= LIMITS.instructions) fits = lines;
    else fails = lines;
  }
  return fits;
}

async function measureFunction(workload: (typeof FUNCTIONS)[number], engine: Engine) {
  const module = `${outputOf(workload, engine)}.wasm`;
  if (engine === "js") {
    const plugin = ["-C", "dynamic", "-C", `plugin=${tools["javy-plugin"]}`];
    execFileSync(tools.javy!, ["build", ...plugin, "-o", module, `${outputOf(workload, "js")}.js`]);
  }
  const exportName = engine === "js" ? "_start" : "run";
  const { run } = await import(`./shopify/${workload}.js`);
  const figures = [10, 200].map((lines) => {
    const { output, instructions, memory_usage } = runFunction(module, exportName, lines);
    assert.deepEqual(output, JSON.parse(JSON.stringify(run(cart(lines)))));
    return { instructions, memory_usage };
  });
  return {
    workload,
    engine: engine === "js" ? "Javy" : engine,
    kB: statSync(module).size / 1000,
    fitsSize: statSync(module).size <= LIMITS.bytes,
    "M instructions, 10 lines": figures[0]!.instructions / 1e6,
    "M instructions, 200 lines": figures[1]!.instructions / 1e6,
    "largest cart": largestCart(module, exportName),
    fitsMemory: figures[1]!.memory_usage <= LIMITS.memoryKB,
  };
}

const rounded = (row: object): object =>
  Object.fromEntries(
    Object.entries(row).map(([name, value]) => [
      name,
      typeof value === "number" ? Number(value.toPrecision(3)) : value,
    ]),
  );

async function table<W>(workloads: readonly W[], measure: (workload: W, engine: Engine) => Promise<object>) {
  const rows: object[] = [];
  for (const workload of workloads) for (const engine of ENGINES) rows.push(rounded(await measure(workload, engine)));
  console.table(rows);
}

if (tools.workerd) await table(WORKERS, measureWorker);
if (tools["function-runner"]) await table(FUNCTIONS, measureFunction);
