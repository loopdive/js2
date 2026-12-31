import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { inputs, load, measure, verify } from "./measure.mjs";

const [dir, name, target, seed, mode] = process.argv.slice(2);
const order = inputs(name, Number(seed));
const reference = join(dir, name + ".reference.json");
const output = join(dir, name + "-" + target + "-" + mode + ".json");

let phase = "initialization";
async function execute() {
  const start = performance.now();
  const api = await load(dir, name, target);
  const setupMs = performance.now() - start;
  const idleBytes = process.memoryUsage.rss();
  phase = "first call";
  const first = performance.now();
  const hash = api.run(order[0]);
  const firstUs = (performance.now() - first) * 1000;
  const expected = mode === "verify" && target === "node" ? undefined : JSON.parse(readFileSync(reference));
  if (mode === "verify") {
    phase = "verification";
    const { outputs, checks, ...result } = verify(api, order, expected);
    if (!outputs) return result;
    if (hash !== checks[0]) return { status: "divergent", passed: 0, input: order[0] };
    if (!expected) {
      if (name === "api-in-memory") {
        const counts = [200, 422, 400, 404].map(
          (code) => outputs.filter((value) => value.startsWith(code + ":")).length,
        );
        if (counts.join() !== "7000,1500,500,1000") throw new Error("Unexpected API response distribution");
      }
      writeFileSync(reference, JSON.stringify({ outputs, checks }));
    }
    return result;
  }
  if (hash !== expected.checks[0]) throw new Error("First call changed");
  phase = "measurement";
  return {
    setupMs,
    idleBytes,
    firstUs,
    ...measure(api, order, expected.checks),
    peakBytes: process.resourceUsage().maxRSS * 1024,
  };
}

try {
  writeFileSync(output, JSON.stringify(await execute()));
} catch (error) {
  console.error(error);
  writeFileSync(
    output,
    JSON.stringify({
      status: "failed",
      phase,
      error: error instanceof WebAssembly.Exception ? "WebAssembly exception" : error.name || "Execution failed",
    }),
  );
}
