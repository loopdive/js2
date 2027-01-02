// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #8495: neighbouring iterations of a loop over Float64Arrays run side by side, two numbers at once, when no iteration
 * sees what another one stores. Each program runs against the same source in the JS engine.
 */
import binaryen from "binaryen";
import { describe, expect, it } from "vitest";
import {
  compilePreparedBenchmark,
  type PreparedBenchmarkOptions,
  typedEntryProgram,
} from "../src/benchmarks/prepared-compile.js";
import { yieldToRpc } from "./helpers/prepared-compile-after-rpc.js";

// `b` holds numbers whose sums and products round. The hash tells apart every number, the two zeros and NaN.
const FILL =
  "const a = new Float64Array(40); const b = new Float64Array(40); const c = new Float64Array(40); for (let q = 0; q < 40; q++) { a[q] = q * 0.37 - 3; b[q] = (q % 5) * 1e15 + 0.1; c[q] = 0 - q; }";
const HASH =
  "let h = 0; for (let q = 0; q < 40; q++) for (let w = 0; w < 3; w++) { const v = w === 0 ? a[q] : w === 1 ? b[q] : c[q]; h = (h * 31 + (v !== v ? 7 : v === 0 ? (1 / v < 0 ? 11 : 13) : v % 1000003)) % 1000003; } return h;";
const programOf = (loop: string): string => `${FILL} ${loop} ${HASH}`;

async function build(
  body: string,
  options: Partial<PreparedBenchmarkOptions> = {},
  declarations = "",
): Promise<Uint8Array> {
  await yieldToRpc();
  const source = typedEntryProgram(`${declarations} export function run() { ${body} }`, [{ name: "run", arity: 0 }]);
  const result = await compilePreparedBenchmark(source, { target: "linear", ...options });
  if (!result.ok) throw new Error(result.error);
  return result.binary;
}

function runOf(binary: Uint8Array): unknown {
  const { exports } = new WebAssembly.Instance(new WebAssembly.Module(binary as BufferSource), {});
  const { run, __module_init: init } = exports as Record<string, (() => unknown) | undefined>;
  init?.();
  return run!();
}

/** How many stores of two numbers the module has. */
function wideStores(binary: Uint8Array): number {
  const module = binaryen.readBinary(binary);
  const stores = module.emitText().split("(v128.store align=8").length - 1;
  module.dispose();
  return stores;
}

/** The stores of two numbers in `loop`, which computes what the JS engine computes. */
async function widened(loop: string): Promise<number> {
  const body = programOf(loop);
  const binary = await build(body);
  expect(runOf(binary)).toBe(new Function(body)());
  return wideStores(binary);
}

const over = (body: string, head = "let i = 0; i < 39; i++"): string => `for (${head}) ${body}`;

const WIDENED: Record<string, string> = {
  "a number stored everywhere": over("c[i] = 2.5;"),
  "a factor and an addend": over("c[i] = c[i] * 0.99 + 1;"),
  "each operator": over("c[i] = (a[i] - b[i]) / (a[i] + 3) * b[i];"),
  "divisions that yield NaN, infinities and both zeros": over("{ c[i] = (c[i] * 0) / (a[i] * 0); b[i] = c[i] / 0; }"),
  "a row of a matrix product":
    "for (let i = 0; i < 6; i++) for (let k = 0; k < 6; k++) { const x = a[i * 6 + k]; for (let j = 0; j < 6; j++) c[i * 6 + j] += x * b[k * 6 + j]; }",
  "neighbours in another array": over("c[i] = (a[i - 1] + a[i + 1]) * 0.5;", "let i = 1; i < 39; i++"),
  "an element two places behind": over("c[i] = c[i - 2] + a[i];", "let i = 2; i < 40; i++"),
  "an array's own length": over("c[i] = a[i] + b[i];", "let i = 0; i < c.length; i++"),
  "a number that is the bound too": over("c[i] = a[i] * 39;"),
  "a length that is the bound too":
    "const d = [1.5, 2.5, 3.5]; if (a[9] > 0) d.push(4.5); for (let i = 0; i < d.length; i++) d[i] = d[i] * d.length; c[0] = d[2];",
  "a length only the run knows":
    "const n = a[9] > 0 ? 7 : 5; const d = new Float64Array(n); for (let i = 0; i < d.length; i++) d[i] = d[i] * 2 + 1; c[0] = d[n - 1];",
  "an array of numbers":
    "const d = [1.5, 2.5, 3.5]; d.push(4.5); for (let i = 0; i < d.length; i++) d[i] = d[i] * 2; c[0] = d[3];",
  "an element that stays the same": over("c[i] = a[i] * b[3];"),
  "a bound that belongs to the loop": over("c[i] = a[i];", "let i = 3; i <= 38; i++"),
};

// The `try` keeps the function a call.
const TICK = "let t = 0; const tick = () => { try { t = t + 1; } catch (e) { t = 0; } a[0] = t; return t; };";

const LEFT: Record<string, string> = {
  "a call in the update": `${TICK} ${over("c[i] = a[0] * 2;", "let i = 0; i < 40; i++, tick()")}`,
  "a call in the condition": `${TICK} ${over("c[i] = a[0] * 2;", "let i = 0; tick(), i < 40; i++")}`,
  "a call in the bound": `${TICK} ${over("c[i] = a[0] * 2;", "let i = 0; i < (tick(), c.length); i++")}`,
  "the element behind": over("c[i] = c[i - 1] + a[i];", "let i = 1; i < 40; i++"),
  "the element in front": over("c[i] = c[i + 1] * 2;"),
  "one element that all iterations read and one stores": over("c[i] = c[3] + a[i];"),
  "a sum": "let s = 0; for (let i = 0; i < 40; i++) s += b[i]; c[0] = s;",
  "a sum beside a store": "let s = 0; for (let i = 0; i < 40; i++) { s += b[i]; a[i] = s; }",
  "one element stored again and again": over("c[3] = a[i];"),
  "every second element": over("c[i * 2] = a[i];", "let i = 0; i < 20; i++"),
  "steps of two": over("c[i] = a[i];", "let i = 0; i < 40; i += 2"),
  "elements from the end": over("c[39 - i] = a[i];", "let i = 0; i < 40; i++"),
  "the counter as a number": over("c[i] = a[i] * i;"),
  "a test": over("if (a[i] > 2) c[i] = a[i];"),
  "a call": over("c[i] = Math.sin(a[i]);"),
  "a jump": over("{ if (a[i] > 5) break; c[i] = a[i]; }"),
  "an index that may lie outside": over("c[i] = a[i + 1];", "let i = 0; i < 40; i++"),
  "a single iteration": over("c[i] = a[i];", "let i = 0; i < 1; i++"),
  integers:
    "const d = new Int32Array(40); for (let i = 0; i < 40; i++) d[i] = 3; for (let q = 0; q < 40; q++) c[q] = d[q] > 0 ? 1 : d[q];",
  "numbers of 32 bits":
    "const d = new Float32Array(40); const e = new Float32Array(40); for (let i = 0; i < 40; i++) d[i] = e[i] + 0.1; for (let q = 0; q < 40; q++) c[q] = d[q] > 1 ? 1 : d[q];",
};

describe("#8495 loops over Float64Arrays", () => {
  for (const [name, loop] of Object.entries(WIDENED))
    it(`widens ${name}`, async () => expect(await widened(loop)).toBeGreaterThan(0));
  for (const [name, loop] of Object.entries(LEFT))
    it(`leaves ${name}`, async () => expect(await widened(loop)).toBe(0));

  it("widens a loop over a parameter", async () => {
    const scale = "{ for (let i = 0; i < x.length; i++) x[i] = x[i] * 1.5 + 1; }";
    const body = programOf("scale(a); scale(c);");
    const binary = await build(body, {}, `function scale(x: Float64Array): void ${scale}`);
    expect(runOf(binary)).toBe(new Function(`function scale(x) ${scale} ${body}`)());
    expect(wideStores(binary)).toBeGreaterThan(0);
  });

  it("runs any number of iterations", async () => {
    const lengths = [0, 1, 2, 3, 4, 5];
    const loops = lengths.map((n) => over(`c[i + ${n * 6}] = a[i] * 3;`, `let i = 0; i < ${n}; i++`));
    // (#11009) A loop of four turns or fewer is written out.
    expect(await widened(loops.join(" "))).toBe(2);
    const ofLength = lengths.map(
      (n) =>
        `{ const d = new Float64Array(${n}); for (let i = 0; i < d.length; i++) d[i] = 1.5; let s = ${n}; for (let i = 0; i < d.length; i++) s = s * 3 + d[i]; c[${n}] = s; }`,
    );
    expect(await widened(ofLength.join(" "))).toBeGreaterThan(0);
  });

  it("stores through views of one buffer in order", async () => {
    const stores = await widened(
      "const s = c.subarray(1); for (let i = 0; i < 39; i++) s[i] = c[i] + 1; const u = new Float64Array(a.buffer, 8, 30); for (let i = 0; i < 30; i++) u[i] = a[i] * 2;",
    );
    expect(stores).toBe(0);
  });

  it("leaves the loop open for a compiler behind this one, and one loop in a compact build", async () => {
    const body = programOf(WIDENED["a factor and an addend"]!);
    const expected = new Function(body)();
    for (const options of [{ laneWidth: "open" }, { prefer: "compact" }] as const) {
      const binary = await build(body, options);
      expect(wideStores(binary)).toBe(0);
      expect(runOf(binary)).toBe(expected);
    }
  });

  it("changes nothing for WasmGC, which has no such instruction", async () => {
    const body = programOf(WIDENED["a factor and an addend"]!);
    const standalone = await build(body, { target: "standalone" });
    expect(await build(body, { target: "standalone", laneWidth: "open" })).toEqual(standalone);
    expect(runOf(standalone)).toBe(new Function(body)());
  });
});
