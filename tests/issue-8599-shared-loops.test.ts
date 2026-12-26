// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #8599: a loop whose passes are independent asks its host to divide them. The host here runs the parts one after the
 * other and the last one first, so that a pass that needed an earlier one would show. The numbers must be those of the
 * JavaScript engine to the last bit.
 */
import binaryen from "binaryen";
import { transformSync } from "esbuild";
import { describe, expect, it } from "vitest";
import { startLoopThreads } from "../scripts/loop-threads.mjs";
import { compileC } from "../src/compiler/c-program.js";
import { compileMulti } from "../src/index.js";
import { THREAD_SHARING } from "../src/ir/passes/contracts/loop-sharing.js";
import { yieldToRpc } from "./helpers/prepared-compile-after-rpc.js";

type Run = (which: number, n: number, x?: number) => number;

const PARAMETERS = "a: Float64Array, b: Float64Array, c: Float64Array, n: number, x: number";
/** `which` 1 passes one array for two of them. The hash tells apart every number, the two zeros and NaN. */
const programOf = (body: string, size: string): string => `
function kernel(${PARAMETERS}): void { ${body} }
function mix(h: number, v: number): number {
  const w = v !== v ? 7 : v === 0 ? (1 / v < 0 ? 11 : 13) : v % 1000003;
  return (h * 31 + w) % 1000003;
}
export function run(which: number, n: number): number {
  const size = ${size};
  const a = new Float64Array(size), b = new Float64Array(size), c = new Float64Array(size);
  for (let q = 0; q < size; q++) { a[q] = q * 0.37 - 3; b[q] = (q % 5) * 1e15 + 0.1; c[q] = 0 - q; }
  if (which === 1) kernel(a, b, a, n, 1.5); else kernel(a, b, c, n, 1.5);
  let h = 0;
  for (let q = 0; q < size; q++) { h = mix(h, a[q]!); h = mix(h, c[q]!); }
  return h;
}`;

async function build(source: string, shareLoops: boolean): Promise<Uint8Array> {
  await yieldToRpc();
  const result = await compileMulti({ "./app.ts": source }, "./app.ts", { ir: true, target: "linear", shareLoops });
  if (!result.success) throw new Error(result.errors[0]?.message);
  return result.binary;
}

/** An instance whose host runs the passes in three parts, and the loops that it was asked for. */
function runBackwards(binary: Uint8Array, others: WebAssembly.Imports = {}) {
  const module = new WebAssembly.Module(binary as BufferSource);
  const asked: string[] = [];
  const loops: Record<string, WebAssembly.ImportValue> = {};
  for (const { module: from, name, kind } of WebAssembly.Module.imports(module)) {
    if (from !== "loops") continue;
    const [, initial, maximum] = name.split(" ").map(Number);
    loops[name] =
      kind === "memory"
        ? new WebAssembly.Memory({ initial: initial!, maximum: maximum!, shared: true })
        : (passes: number, ...values: unknown[]) => {
            asked.push(name);
            const cuts = [passes, Math.floor(passes * 0.6), Math.floor(passes * 0.2), 0];
            for (let part = 1; part < cuts.length; part++)
              if (cuts[part]! < cuts[part - 1]!) exports[name]!(cuts[part], cuts[part - 1], ...values);
          };
  }
  const instance = new WebAssembly.Instance(module, { ...others, loops });
  const exports = instance.exports as Record<string, (...args: unknown[]) => number>;
  exports.__module_init?.();
  return { exports, asked };
}

const inEngine = async (source: string): Promise<Run> => {
  const { code } = transformSync(source, { loader: "ts" });
  return ((await import(`data:text/javascript,${encodeURIComponent(code)}`)) as { run: Run }).run;
};

const usesLanes = (binary: Uint8Array): boolean => {
  const module = binaryen.readBinary(binary);
  try {
    return module.emitText().includes("f64x2.");
  } finally {
    module.dispose();
  }
};

const MATRIX =
  "for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) { let s = 0; for (let k = 0; k < n; k++) s += a[i * n + k]! * b[k * n + j]!; c[i * n + j] = s; }";
const SQUARE = "n * n";

interface Example {
  readonly body: string;
  readonly size?: string;
  readonly n: number;
  /** Whether the host is asked where the arrays are three, and where two of them are one. */
  readonly divided: readonly [apart: boolean, same: boolean];
  readonly lanes: boolean;
}

// The program's own loop over all numbers is divided too where it has enough of them; `kernel` is what counts here.
const EXAMPLES: Readonly<Record<string, Example>> = {
  "a matrix product": { body: MATRIX, size: SQUARE, n: 61, divided: [true, false], lanes: true },
  "a matrix product over fewer elements than the arrays have": {
    body: MATRIX,
    size: "n * n + 5",
    n: 62,
    divided: [true, false],
    lanes: true,
  },
  "an index behind the end": {
    body: MATRIX,
    size: "Math.max(0, n * n - 1)",
    n: 61,
    divided: [false, false],
    lanes: true,
  },
  "a store in the array that is read": {
    body: "for (let i = 0; i < n; i++) c[i] = a[i]! * x + b[i]!;",
    n: 60_001,
    divided: [true, false],
    lanes: true,
  },
  "the average of the neighbours": {
    body: "for (let i = 1; i < n - 1; i++) for (let j = 1; j < n - 1; j++) c[i * n + j] = 0.25 * (a[(i - 1) * n + j]! + a[(i + 1) * n + j]! + a[i * n + j - 1]! + a[i * n + j + 1]!);",
    size: SQUARE,
    n: 203,
    divided: [true, false],
    lanes: true,
  },
  "two stores that meet in neighbouring passes of the inner loop": {
    body: "for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) { c[i * (n + 1) + j] = a[j]! * x; c[i * (n + 1) + j + 1] = b[j]! - x; }",
    size: "(n + 1) * n",
    n: 203,
    divided: [true, false],
    lanes: false,
  },
  // The lanes are passes of the outer loop.
  "a store that all passes of the inner loop make": {
    body: "for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) c[i] = c[i]! * 0.5 + a[j]!;",
    n: 301,
    divided: [true, false],
    lanes: true,
  },
  "several sums, and functions of Math": {
    body: "for (let i = 0; i < n; i++) { let s = 0, t = x; for (let j = 0; j < n; j++) { const d = a[j]! - a[i]!; s += Math.sqrt(Math.abs(d)); t -= d / (1 + d * d); } c[i] = s * -t; }",
    n: 301,
    divided: [true, false],
    lanes: true,
  },
  "a loop that ends early": {
    body: "for (let i = 0; i < n; i++) { let u = a[i]!, e = 0; while (e < 90 && u < 5000) { u = u * 1.01 + 1; e++; } c[i] = u + e; }",
    n: 20_001,
    divided: [true, false],
    lanes: false,
  },
  "a pass that needs the one before it": {
    body: "for (let i = 1; i < n; i++) c[i] = c[i - 1]! * 0.5 + b[i]!;",
    n: 60_001,
    divided: [false, false],
    lanes: false,
  },
  "the counter as a number": {
    body: "for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) c[i * n + j] = j * 1.5 + i;",
    size: SQUARE,
    n: 203,
    divided: [true, true],
    lanes: false,
  },
  "steps of three": {
    body: "for (let i = 1; i < n; i += 3) c[i] = a[i]! * 2 + b[i - 1]!;",
    n: 60_001,
    divided: [true, false],
    lanes: false,
  },
  "a store in the update": {
    body: "for (let i = 0; i < n; c[i + 9] = 77, i++) a[i] = b[i]! + i * 3;",
    n: 60_001,
    divided: [false, false],
    lanes: false,
  },
  "a store in the condition": {
    body: "for (let i = 0; i < ((c[i] = c[i - 1]! + 1), n); i++) a[i] = b[i]! * 2;",
    n: 60_001,
    divided: [false, false],
    lanes: false,
  },
  "a step that no i32 is": {
    body: "for (let i = 0; i < n; i += 2147483648) c[i] = 1;",
    n: 9,
    divided: [false, false],
    lanes: false,
  },
  "few passes, known when compiling": {
    body: "for (let i = 0; i < 3; i++) c[i] = a[i]! * 2;",
    n: 9,
    divided: [false, false],
    lanes: false,
  },
  "a sum over all passes": {
    body: "let s = 0; for (let i = 0; i < n; i++) s += a[i]! * b[i]!; c[0] = s;",
    n: 60_001,
    divided: [false, false],
    lanes: false,
  },
};

describe("#8599 loops that a host divides", () => {
  it.each(Object.entries(EXAMPLES))("%s", async (_, { body, size = "n", n, divided, lanes }) => {
    const source = programOf(body, size);
    const binary = await build(source, true);
    const engine = await inEngine(source);
    const { exports, asked } = runBackwards(binary);
    const own = (name: string): boolean => name.startsWith("kernel");
    for (const which of [0, 1]) {
      asked.length = 0;
      expect(exports.run!(which, n)).toBe(engine(which, n));
      expect(asked.some(own)).toBe(divided[which]);
    }
    for (const few of [0, 1, 7.5]) expect(exports.run!(0, few)).toBe(engine(0, few));
    expect(usesLanes(binary)).toBe(lanes);
  });

  // `Infinity * 0` is no index, and 1 / -0 is not 1 / 0.
  it.each([
    ["c[i] = a[i + x * 0]! + 1", "0", Infinity],
    ["c[i + x * 0] = 1", "0", Infinity],
    ["c[i] = 1 / i + a[i]!", "x", -0],
    ["c[i] = 1 / i + a[i]!", "-0", 1],
    ["c[i] = 1 / i + a[i]!", "x * 0", -1],
    ["c[i] = 1 / i + a[i]!", "0 * x", Infinity],
  ])("%s from %s on, where x is %d", async (store, first, x) => {
    const source = `
function kernel(a: Float64Array, c: Float64Array, n: number, x: number): void {
  for (let i = ${first}; i < n; i++) ${store};
}
export function run(at: number, n: number, x: number): number {
  const a = new Float64Array(n), c = new Float64Array(n);
  for (let i = 0; i < n; i++) a[i] = i % 7;
  kernel(a, c, n, x);
  return c[at]!;
}`;
    const { exports } = runBackwards(await build(source, true));
    const engine = await inEngine(source);
    for (const at of [0, 1, 2, 70_000]) expect(exports.run!(at, 70_001, x)).toBe(engine(at, 70_001, x));
  });

  it("asks nobody without the option", async () => {
    const binary = await build(programOf(MATRIX, SQUARE), false);
    expect(WebAssembly.Module.imports(new WebAssembly.Module(binary as BufferSource))).toEqual([]);
  });

  it("runs on threads", async () => {
    const source = programOf(MATRIX, SQUARE);
    const { instance, stop } = await startLoopThreads(await build(source, true), {}, 3);
    const { run, __module_init: start } = instance.exports as unknown as { run: Run; __module_init?: () => void };
    start?.();
    const engine = await inEngine(source);
    for (const n of [61, 80, 61]) expect(run(0, n)).toBe(engine(0, n));
    await stop();
  });

  it("divides the loops of a C program", () => {
    const text = `
int printf(const char *, ...);
void *malloc(unsigned long);
void product(float *out, const float *a, const float *b, int n) {
  for (int i = 0; i < n; i++)
    for (int j = 0; j < n; j++) {
      float s = 0;
      for (int k = 0; k < n; k++) s += a[i * n + k] * b[k * n + j];
      out[i * n + j] = s;
    }
}
int main(void) {
  int n = 70;
  float *a = malloc(n * n * 4), *b = malloc(n * n * 4), *c = malloc(n * n * 4);
  for (int i = 0; i < n * n; i++) { a[i] = i % 17; b[i] = 1.0f / (1 + i % 13); }
  product(c, a, b, n);
  product(a + 1, a, b, n - 1);
  float s = 0;
  for (int i = 0; i < n * n; i++) s = s * 0.5f + c[i] + a[i];
  printf("%.9g\\n", s);
  return 0;
}`;
    const outputOf = (sharesLoops?: typeof THREAD_SHARING): { output: string; asked: readonly string[] } => {
      let output = "";
      const binary = compileC({ name: "product.c", text }, { sharesLoops });
      const imports = {
        wasi_snapshot_preview1: new Proxy(
          {
            fd_write(_: number, vectors: number, count: number, written: number): number {
              const view = new DataView(memory.buffer);
              let total = 0;
              for (let at = vectors; at < vectors + count * 8; at += 8) {
                const [start, length] = [view.getUint32(at, true), view.getUint32(at + 4, true)];
                output += new TextDecoder().decode(new Uint8Array(memory.buffer, start, length).slice());
                total += length;
              }
              view.setUint32(written, total, true);
              return 0;
            },
          },
          { get: (own, name) => Reflect.get(own, name) ?? (() => 0) },
        ),
      };
      const { exports, asked } = runBackwards(binary, imports as unknown as WebAssembly.Imports);
      const memory = exports.memory as unknown as WebAssembly.Memory;
      exports._start!();
      return { output, asked };
    };
    const divided = outputOf(THREAD_SHARING);
    expect(divided.output).toBe(outputOf().output);
    expect(divided.output).not.toBe("");
    // The second product stores into the array that it reads.
    expect(divided.asked.filter((name) => name.startsWith("product"))).toHaveLength(1);
  });
});
