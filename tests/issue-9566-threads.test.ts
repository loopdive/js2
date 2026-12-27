// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #9566: the passes of a long loop run on several threads when none of them sees what another one stores. Each program
 * runs against the same source in the JS engine.
 */
import { resolveObjectURL } from "node:buffer";
import * as os from "node:os";
import type { WorkerOptions } from "node:worker_threads";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { compile, type CompileOptions } from "../src/index.js";
import {
  HELP,
  HELPERS_IMPORT,
  HELPERS_MEMORY,
  HELPERS_PRESENT,
  HELPERS_SECTION,
  HELPERS_WANTED,
  LOOP_NUMBER,
} from "../src/shared/contracts/loop-helpers-abi.js";
import { startHelpers, type ThreadedProgram } from "../src/threads.js";

const THREADS: CompileOptions = { ir: true, target: "linear", threads: true, optimize: false };

const compiled = (source: string, options: CompileOptions = THREADS) =>
  compile(source, { fileName: "main.js", allowJs: true, skipSemanticDiagnostics: true, ...options });

async function programOf(source: string, options?: CompileOptions): Promise<ThreadedProgram> {
  const result = await compiled(source, options);
  if (!result.success) throw new Error(result.errors.map(({ message }) => message).join("\n"));
  return WebAssembly.instantiate(result.binary as BufferSource) as unknown as Promise<ThreadedProgram>;
}

const helpersOf = ({ module }: ThreadedProgram): ArrayBuffer | undefined =>
  WebAssembly.Module.customSections(module, HELPERS_SECTION)[0];

/** What the program shares with its helpers, by address. */
function shared({ instance }: ThreadedProgram): (address: number) => { get(): number; set(value: number): void } {
  const words = new Int32Array((instance.exports[HELPERS_MEMORY] as WebAssembly.Memory).buffer);
  return (address) => ({
    get: () => Atomics.load(words, address / 4),
    set: (value) => void Atomics.store(words, address / 4, value),
  });
}

/** `W · H` elements are work enough. No other loop here can be divided. The hash tells every number apart, and NaN. */
const COMMON = `
  const W = 200, H = 160, N = W * H;
  function filled(a, by) { for (let i = 0, v = 1; i < a.length; i++) { v = (v * by + 5) % 101; a[i] = v - 7; } return a; }
  function hash(a) { let h = 7; for (let i = 0; i < a.length; i++) h = (h * 31 + (a[i] === a[i] ? a[i] * 8 : 5)) % 1000003; return h; }
  function rows(out, from, w, h) { for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) out[y * w + x] = from[y * w + x] * 2 + y; }
  function steps(v, most) { let n = 0; while (n < most && v < 1000) { v = v * v + 0.5; n++; if (v === 7) return -1; } return n; }
  function best(a, from) { let at = from; for (let i = from + 1; i < from + 9; i++) if (a[i] > a[at]) at = i; return at; }
  function deep(n) { let s = n; for (let i = 0; i < n; i++) s += deep(i) * 0.5; return s; }
  function idle(n) { let t = 0; for (let i = 0; i < n; i++) { t = i * 3; if (t > 100) t = t - 7; } return n * 2; }
  const shelf = new Float64Array(N);
  function fromShelf(out) { for (let i = 1; i < N; i++) out[i] = shelf[i - 1] + 2; }
  function toShelf(from) { for (let i = 1; i < N; i++) shelf[i] = from[i - 1] * 2; }
  let count = 0;
  function counted(v) { for (let i = 0; i < 3; i++) if (v > i) count++; return count; }
  const sizes = new Float64Array([W, H, 149.5, -3, NaN, 0, 10, 1000]);
  const words = new Int32Array([W, 0]);
  function tiles(out, w, size, h) { for (let y = 0; y < h; y++) if (size > 0) { const n = (w / size) | 0; for (let x = 0; x < n; x++) out[y * n + x] = y; } }
  function rests(out, w, size, h) { for (let y = 0; y < h; y++) if (size > 0) { const n = w % size; for (let x = 0; x < n; x++) out[y * n + x] = y; } }`;

const TWO = "const a = filled(new Float64Array(N), 7), b = filled(new Float64Array(N), 13);";
const over = (loop: string): string => `${TWO} ${loop} return hash(a) + hash(b);`;

/** Several threads run one loop of each. */
const DIVIDED: Record<string, string> = {
  "an element in each pass": over("for (let i = 0; i < N; i++) a[i] = b[i] * 2 + i;"),
  "a row in each pass": over(
    "for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) a[y * W + x] = b[x * H + y] + x;",
  ),
  "a column in each pass": over("for (let x = 0; x < W; x++) for (let y = 0; y < H; y++) a[y + x * H] = b[y * W + x];"),
  "a width that only the running program knows": `${TWO} rows(a, b, sizes[0], sizes[1]); return hash(a);`,
  "`while` loops": over("let y = 0; while (y < H) { let x = 0; while (x < W) { a[y * W + x] += b[x]; x++; } y++; }"),
  "a bound that belongs to the loop": over("for (let i = 0; i <= N - 1; i++) a[i] = b[N - 1 - i];"),
  "a loop that starts later": over("for (let i = 5; i < N; i++) a[i - 5] = b[i] / 3;"),
  "two elements in each pass": over("for (let i = 0; i < N >> 1; i++) { a[2 * i] = b[i]; a[2 * i + 1] = i; }"),
  "elements of a row that only its own pass reads": over(
    "for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) a[y * W + x] += a[y * W + W - 1 - x];",
  ),
  "a row that starts later": over(
    "for (let y = 0; y < H; y++) for (let x = 3; x < W - 3; x++) a[y * W + x - 3] = b[y * W + x + 3];",
  ),
  "a triangle": over("for (let y = 0; y < H; y++) for (let x = y; x < W; x++) a[y * W + x] = b[x * H + y];"),
  "a product of matrices": `const n = 32, a = filled(new Float64Array(n * n), 3), b = filled(new Float64Array(n * n), 5), c = new Float64Array(n * n);
    for (let i = 0; i < n; i++) for (let k = 0; k < n; k++) for (let j = 0; j < n; j++) c[i * n + j] += a[i * n + k] * b[k * n + j];
    return hash(c);`,
  "variables that every pass sets first": over(
    "let t = 0; for (let i = 0; i < N; i++) { t = b[i]; if (t < 0) t = -t; a[i] = t; }",
  ),
  "`continue`, and `break` in the loop inside": over(
    "for (let y = 0; y < H; y++) { if (b[y] > 50) continue; for (let x = 0; x < W; x++) { if (b[x] > 90) break; a[y * W + x] = x; } }",
  ),
  "a loop inside of unknown length": over(
    "for (let i = 0; i < N; i++) { let n = 0, v = b[i]; while (n < 40 && v < 1000) { v = v * v + 1; n++; } a[i] = n; }",
  ),
  "a row that is read once more": over(
    "for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) a[y * W + x] = a[y * W + x] * b[y] + a[y * W + x];",
  ),
  "a call of a function that computes": over("for (let i = 0; i < N; i++) a[i] = steps(b[i], i);"),
  "a call that reads another array": over("for (let i = 0; i < N; i++) a[i] = best(b, i & 31);"),
  "a remainder": over("for (let i = 0; i < N; i++) a[i] = (b[i] * 7.5 + i) % 13;"),
  "a counter that skips some": over("for (let i = 0; i < N; i += 3) { a[i] = b[i] + 1; a[i + 1] = i; }"),
  "an array by its name, and one that a function gets":
    "const a = filled(new Float64Array(N), 7); filled(shelf, 13); fromShelf(a); return hash(a);",
  "a loop inside that depends on the element before": over(
    "for (let y = 0; y < H; y++) for (let x = 1; x < W; x++) a[y * W + x] = a[y * W + x - 1] + b[y * W + x];",
  ),
  "blocks of rows": over(
    "for (let z = 0; z < H; z += 8) for (let y = z; y < z + 8; y++) for (let x = 0; x < W; x++) a[y * W + x] = b[x] * y;",
  ),
};

/** What one pass leaves for another decides, or may. */
const UNDIVIDED: Record<string, string> = {
  "a sum": over("let s = 0; for (let i = 0; i < N; i++) { s += b[i] * 0.1; a[i] = i; } b[0] = s;"),
  "an element of the pass before": over("for (let i = 1; i < N; i++) a[i] = a[i - 1] + b[i];"),
  "an element of the next row": over(
    "for (let y = 0; y < H - 1; y++) for (let x = 0; x < W; x++) a[y * W + x] = a[y * W + W + x];",
  ),
  "rows that overlap": over("for (let y = 0; y < H - 1; y++) for (let x = 0; x <= W; x++) a[y * W + x] = y;"),
  "the same elements in each pass": over("for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) a[x] = b[x] + y;"),
  "an index that comes back": over("for (let i = 0; i < N; i++) a[i & 63] = i;"),
  "elements at different steps": over("for (let i = 0; i < N / 2; i++) { a[i] = 1; a[2 * i] = 2; }"),
  "elements that the pass after the next one stores": over(
    "for (let i = 0; i < N - 4; i += 2) { a[i] = b[i]; a[i + 4] = i; }",
  ),
  "a loop that starts below zero": over("for (let i = -9; i < N - 9; i++) a[i + 9] = b[i + 9] + i;"),
  "a variable that is read behind the loop": over(
    "let t = 0; for (let i = 0; i < N; i++) { t = b[i]; a[i] = t; } b[1] = t;",
  ),
  "a variable from the pass before": over("let t = 0; for (let i = 0; i < N; i++) { a[i] = t; t = b[i]; }"),
  "a call that reads the array": over("for (let i = 0; i < N; i++) a[i] = best(a, i & 31);"),
  "a call of a function that calls itself": over("for (let i = 0; i < N; i++) a[i] = deep(i & 7);"),
  "a call that writes a global": over("for (let i = 0; i < N; i++) a[i] = counted(b[i]);"),
  "a loop that is left early": over("for (let i = 0; i < N; i++) { if (b[i] > 92) break; a[i] = 1; }"),
  "a function that is left early": `${TWO} for (let i = 0; i < N; i++) { if (b[i] > 92) return i; a[i] = 1; } return 0;`,
  "an array that is stored under two names": `const a = filled(new Float64Array(N + W), 7); rows(a, a, sizes[0], sizes[1]); return hash(a);`,
  "an array by its name that a function gets, too":
    "filled(shelf, 7); fromShelf(shelf); toShelf(shelf); return hash(shelf);",
  "a width with a fraction": `${TWO} rows(a, b, sizes[2], sizes[1]); return hash(a);`,
  "a height with a fraction": `${TWO} rows(a, b, sizes[0], sizes[2]); return hash(a);`,
  "a negative width": `${TWO} rows(a, b, sizes[3], sizes[1]); return hash(a);`,
  "no number": `${TWO} rows(a, b, sizes[4], sizes[1]); rows(a, b, sizes[1], sizes[4]); return hash(a);`,
  "few passes": `${TWO} rows(a, b, sizes[6], sizes[6]); return hash(a);`,
  "no passes": `${TWO} rows(a, b, sizes[0], sizes[5]); return hash(a);`,
  "no passes, and none in the loop inside": `${TWO} for (let y = sizes[7] | 0; y < sizes[1]; y++) for (let x = sizes[7] | 0; x < sizes[0]; x++) a[y * W + x] = x; return hash(a);`,
  "a call of a function with a long loop that has no use": over(
    "for (let i = 0; i < N; i++) a[i] = idle(sizes[7] + i);",
  ),
  "a quotient and a remainder that the program only computes for a divisor": `${TWO} tiles(a, words[0], words[1], H); rests(b, words[0], words[1], H); return hash(a) + hash(b);`,
  "steps so large that the share of a thread is no word": over(
    "for (let i = 0; i < 926365498; i += 252645136) { let t = i; for (let k = 0; k < N; k++) t = (t * 0.5 + k) * 3; shelf[i] = t > 0 ? 5 : 6; } a[0] = shelf[0];",
  ),
  "too little work":
    "const a = filled(new Float64Array(60), 3); for (let i = 0; i < 60; i++) a[i] *= 2; return hash(a);",
};

const CASES = Object.entries({ ...DIVIDED, ...UNDIVIDED });
const SOURCE = `${COMMON}\n${CASES.map(([, body], index) => `export function run${index}() { ${body} }`).join("\n")}`;
type Runs = Record<string, () => unknown>;

describe("#9566 loops for several threads", () => {
  let program: ThreadedProgram;
  let expected: Runs;
  beforeAll(async () => {
    program = await programOf(SOURCE);
    expected = await import(/* @vite-ignore */ `data:text/javascript,${encodeURIComponent(SOURCE)}`);
  }, 120_000);

  const run = (index: number): unknown => (program.instance.exports as Runs)[`run${index}`]!();
  /** How often the program opens a loop to helpers while it runs. */
  function opened(index: number): number {
    const at = shared(program);
    at(HELPERS_PRESENT).set(1); // There is none. The program does not wait for it.
    const before = at(LOOP_NUMBER).get();
    expect(run(index)).toBe(expected[`run${index}`]!());
    at(HELPERS_PRESENT).set(0);
    // It closes a loop to all threads and then opens the next one.
    return at(LOOP_NUMBER).get() - before;
  }

  it.each(CASES.map(([name], index) => [name, index] as const))("%s", (name, index) => {
    expect(run(index)).toBe(expected[`run${index}`]!());
    expect(opened(index)).toBe(name in DIVIDED ? 1 : 0);
  });

  it("answers what the JS engine answers with helpers, again and again, and without them after that", async () => {
    const present = shared(program)(HELPERS_PRESENT);
    const rounds = (count: number): void => {
      for (let round = 0; round < count; round++)
        for (const index of CASES.keys()) expect(run(index), CASES[index]![0]).toBe(expected[`run${index}`]!());
    };
    const helpers = await startHelpers(program, 2);
    expect([helpers.count, present.get()]).toEqual([2, 2]);
    rounds(20);
    helpers.stop();
    helpers.stop();
    rounds(1);
    await vi.waitFor(() => expect(present.get()).toBe(0));
    const others = await startHelpers(program, 1);
    rounds(1);
    expect(present.get()).toBe(1);
    others.stop();
  });
});

const IMAGE = `
  const image = new Float64Array(40000);
  export function draw() {
    for (let i = 0; i < 40000; i++) image[i] = Math.floor(Math.sqrt(i * 1.5) * 3);
    return image[1] + image[39999];
  }`;
const DRAWN = 3 + Math.floor(Math.sqrt(39999 * 1.5) * 3);
const draw = ({ instance }: ThreadedProgram): unknown => (instance.exports as Runs).draw!();

/** The `Worker` of a web page, as far as `startHelpers` uses it, on a thread of Node. */
const pageWorker = (threads: typeof import("node:worker_threads")) =>
  class {
    onmessage?: () => void;
    onerror?: (error: Error) => void;
    readonly #thread: Promise<import("node:worker_threads").Worker>;

    constructor(url: string) {
      this.#thread = resolveObjectURL(url)!
        .text()
        .then((script) => {
          const thread = new threads.Worker(
            `const page = require("node:worker_threads").parentPort;
            globalThis.postMessage = (data) => page.postMessage(data);
            globalThis.close = () => process.exit();
            page.on("message", (data) => onmessage({ data }));
            ${script}`,
            { eval: true },
          );
          thread.on("message", () => this.onmessage!());
          thread.on("error", (error) => this.onerror!(error));
          return thread;
        });
    }

    postMessage(data: unknown): void {
      void this.#thread.then((thread) => thread.postMessage(data));
    }
  };

describe("#9566 the option `threads`", () => {
  it.each([false, 3])("lends threads to a program with `optimize: %s`", async (optimize) => {
    const program = await programOf(IMAGE, { ...THREADS, optimize });
    const helpers = await startHelpers(program, 2);
    for (let round = 0; round < 50; round++) expect(draw(program)).toBe(DRAWN);
    expect(shared(program)(LOOP_NUMBER).get()).toBeGreaterThan(0);
    helpers.stop();
  });

  it("divides a loop of a function that calls itself", async () => {
    const program = await programOf(`
      const a = new Float64Array(30000);
      function halves(from, to) {
        if (to - from < 2) return 0;
        for (let i = 0; i < 30000; i++) a[i] = i * 2 + from;
        const middle = (from + to) >> 1;
        halves(from, middle);
        halves(middle, to);
        return a[3];
      }
      export function draw() { return halves(0, 4) + a[29999]; }`);
    shared(program)(HELPERS_PRESENT).set(1);
    expect(draw(program)).toBe(6 + 2 + 59998 + 2);
    expect(shared(program)(LOOP_NUMBER).get()).toBeGreaterThanOrEqual(3);
  });

  it("runs in a helper what the program runs", async () => {
    const program = await programOf(`
      const from = new Float64Array(200), image = new Float64Array(40000);
      let shade = 1;
      export function draw() {
        shade++;
        for (let y = 0; y < 200; y++) for (let x = 0; x < 200; x++) image[y * 200 + x] = (from[x] - y) * 0.5 + shade;
        return sum();
      }
      export function sum() { let all = 0; for (let i = 0; i < 40000; i++) all = (all * 3 + image[i]) % 10007; return all; }
      export function clear() { image.fill(0); }`);
    const { draw, sum, clear } = program.instance.exports as Runs;
    const memory = program.instance.exports[HELPERS_MEMORY] as WebAssembly.Memory;
    const helper = await WebAssembly.instantiate(helpersOf(program)!, { [HELPERS_IMPORT]: { memory } });
    const help = helper.instance.exports[HELP] as () => number;
    const at = shared(program);
    at(HELPERS_PRESENT).set(1);
    at(HELPERS_WANTED).set(1);
    const expected = draw!();
    expect(at(LOOP_NUMBER).get()).toBe(1);
    at(HELPERS_PRESENT).set(0); // Otherwise the program divides the loop that clears the array, too.
    clear!();
    expect(sum!()).not.toBe(expected);
    // The loop is still described. Its first pass is again the first one that nobody has taken.
    const taken = at(LOOP_NUMBER - 4);
    let shares = 0;
    for (taken.set(0); taken.get() < 200; shares++) expect(help()).toBe(1);
    expect(shares).toBeGreaterThan(1);
    expect(sum!()).toBe(expected);
  });

  it("keeps the vector code of a loop, in each of its copies", async () => {
    const source = `
      export function draw() {
        const a = new Float64Array(40000), b = new Float64Array(40000);
        for (let i = 0; i < 40000; i++) a[i] = b[i] * 2.5 + 1;
        return a[7];
      }`;
    const [threaded, plain] = await Promise.all(
      [true, false].map(async (threads) => {
        const { wat } = await compiled(source, { ...THREADS, threads, emitWat: true });
        return wat.match(/f64x2\.mul/g)?.length;
      }),
    );
    expect([plain, threaded]).toEqual([1, 2]);
  });

  it("goes on with the threads that the host does start", async () => {
    const program = await programOf(IMAGE);
    const threads = process.getBuiltinModule("node:worker_threads");
    let started = 0;
    class Worker extends threads.Worker {
      constructor(script: string, options: WorkerOptions) {
        super(started++ === 1 ? "throw new Error('no thread')" : script, options);
      }
    }
    const load = vi
      .spyOn(process, "getBuiltinModule")
      .mockImplementation(((name: string) => (name === "node:worker_threads" ? { Worker } : os)) as never);
    const helpers = await startHelpers(program, 3);
    load.mockRestore();
    const at = shared(program);
    expect([started, helpers.count, at(HELPERS_PRESENT).get()]).toEqual([3, 2, 2]);
    for (let round = 0; round < 20; round++) expect(draw(program)).toBe(DRAWN);
    helpers.stop();
    await vi.waitFor(() => expect(at(HELPERS_PRESENT).get()).toBe(0));
  });

  it("starts the threads of a web page", async () => {
    const program = await programOf(IMAGE);
    const load = process.getBuiltinModule;
    const threads = load("node:worker_threads");
    process.getBuiltinModule = undefined as never;
    vi.stubGlobal("Worker", pageWorker(threads));
    vi.stubGlobal("navigator", { hardwareConcurrency: 3 });
    const helpers = await startHelpers(program);
    vi.unstubAllGlobals();
    process.getBuiltinModule = load;
    const present = shared(program)(HELPERS_PRESENT);
    expect([helpers.count, present.get()]).toEqual([2, 2]);
    for (let round = 0; round < 20; round++) expect(draw(program)).toBe(DRAWN);
    helpers.stop();
    await vi.waitFor(() => expect(present.get()).toBe(0));
  });

  it("optimizes what the helpers run", async () => {
    const [plain, optimized] = await Promise.all(
      [false, 3].map(async (optimize) => helpersOf(await programOf(IMAGE, { ...THREADS, optimize }))!),
    );
    expect(optimized!.byteLength).toBeLessThan(plain!.byteLength);
  });

  it("lends them memory that grows meanwhile", async () => {
    const program = await programOf(`
      let size = 20000;
      export function draw() {
        size *= 2;
        const a = new Float64Array(size);
        for (let i = 0; i < size; i++) a[i] = i * 3 + 1;
        return a[1] + a[size - 1];
      }`);
    const helpers = await startHelpers(program, 2);
    for (let size = 40_000; size < 3_000_000; size *= 2) expect(draw(program)).toBe(4 + 3 * size - 2);
    helpers.stop();
  });

  it("changes nothing without a long loop", async () => {
    const source = "const a = [1, 2]; export function draw() { return a[0] + a[1]; }";
    const program = await programOf(source);
    expect(Object.keys(program.instance.exports)).not.toContain(HELPERS_MEMORY);
    expect((await startHelpers(program, 2)).count).toBe(0);
    const [threaded, plain] = await Promise.all(
      [true, false].map((threads) => compiled(source, { ...THREADS, threads })),
    );
    expect(threaded!.binary).toEqual(plain!.binary);
  });

  it("is off unless asked for", async () => {
    const program = await programOf(IMAGE, { ...THREADS, threads: undefined });
    expect(helpersOf(program)).toBeUndefined();
    expect(draw(program)).toBe(DRAWN);
  });

  it.each(["standalone", "wasi"] as const)("is refused for the target %s", async (target) => {
    const { success, errors } = await compiled(IMAGE, { ...THREADS, target });
    expect(success).toBe(false);
    expect(errors[0]!.message).toContain("'threads' for anything but linear memory");
  });

  it("prints atomic instructions", async () => {
    const { wat } = await compiled(IMAGE, { ...THREADS, emitWat: true });
    expect(wat).toContain("i64.atomic.rmw.cmpxchg");
    expect(wat).toMatch(/\(memory .*shared\)/);
  });
});
