// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9257) `compile(source, { ir: true })`: a program with timers returns to its host, which enters it again when the next
// one is due. The host's clock is the test's own, so nothing here depends on the speed of the machine.
import { setImmediate } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { compile, compileMulti } from "../src/index.js";
import { buildCompiledImports, wrapCompiledExports } from "../src/runtime.js";

type Target = "standalone" | "linear";
const SLOW = 120_000;

beforeEach(() => void vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] }));
afterEach(async () => {
  vi.useRealTimers();
  await setImmediate();
});

async function load(source: string, target: Target = "standalone") {
  await setImmediate();
  const result = await compile(source, { ir: true, target });
  expect(result.errors).toEqual([]);
  expect(result.capabilityProviderDiagnostics ?? []).toEqual([]);
  const imports = buildCompiledImports(result);
  const module = new WebAssembly.Module(result.binary as BufferSource);
  const instance = await WebAssembly.instantiate(module, imports as unknown as WebAssembly.Imports);
  imports.setInstance!(instance);
  return wrapCompiledExports(result, instance) as Record<string, (...args: unknown[]) => any>;
}

describe.each(["standalone", "linear"] as const)("#9257 timers of the embedder on %s", (target) => {
  it(
    "fires what an exported function started, in the order of the deadlines",
    async () => {
      const { start, log } = await load(
        `const seen: string[] = [];
        export function start(): number {
          setTimeout(() => { seen.push("40"); }, 40);
          setTimeout((a: number, b: number) => { seen.push("10 " + (a + b)); Promise.resolve().then(() => seen.push("job")); }, 10, 1, 2);
          setTimeout(() => { seen.push("10 again"); }, 10);
          return seen.length;
        }
        export function log(): string { return seen.join(", "); }`,
        target,
      );
      expect(start!()).toBe(0);
      await vi.advanceTimersByTimeAsync(9);
      expect(log!()).toBe("");
      await vi.advanceTimersByTimeAsync(1);
      expect(log!()).toBe("10 3, job, 10 again");
      await vi.advanceTimersByTimeAsync(29);
      expect(log!()).toBe("10 3, job, 10 again");
      await vi.advanceTimersByTimeAsync(1);
      expect(log!()).toBe("10 3, job, 10 again, 40");
      expect(vi.getTimerCount()).toBe(0);
    },
    SLOW,
  );
});

// The linear backend takes no async exports yet.
it(
  "settles the promise of an exported function that awaits a timer",
  async () => {
    const { wait } = await load(
      `const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
      export async function wait(ms: number, fails: boolean): Promise<string> {
        await sleep(ms);
        await sleep(ms);
        if (fails) throw new RangeError("late");
        return "waited";
      }`,
    );
    const settled: string[] = [];
    wait!(20, false).then((text: string) => settled.push(text));
    wait!(30, true).catch((error: Error) => settled.push(`${error.name}: ${error.message}`));
    await vi.advanceTimersByTimeAsync(39);
    expect(settled).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toEqual(["waited"]);
    await vi.advanceTimersByTimeAsync(20);
    expect(settled).toEqual(["waited", "RangeError: late"]);
  },
  SLOW,
);

it(
  "counts the time of a timer of the start from the instance's start, however late the host loads it",
  async () => {
    vi.advanceTimersByTime(5000);
    const { ticks } = await load(
      `let count = 0;
      const every = setInterval(() => { if (++count === 3) clearInterval(every); }, 20);
      export function ticks(): number { return count; }`,
    );
    for (const count of [0, 1, 2, 3, 3]) {
      expect(ticks!()).toBe(count);
      await vi.advanceTimersByTimeAsync(20);
    }
    expect(vi.getTimerCount()).toBe(0);
  },
  SLOW,
);

it(
  "leaves no timer with the host when the program cleared its last one",
  async () => {
    const { start, stop } = await load(
      `let timer: any;
      export function start(): void { timer = setTimeout(() => {}, 3_600_000); }
      export function stop(): void { clearTimeout(timer); }`,
    );
    start!();
    expect(vi.getTimerCount()).toBe(1);
    stop!();
    expect(vi.getTimerCount()).toBe(0);
  },
  SLOW,
);

it(
  "throws a callback's error to the host and runs the other timers",
  async () => {
    const { start, count } = await load(
      `let ran = 0;
      export function start(): void {
        setTimeout(() => { throw new TypeError("in a timer"); }, 10);
        setTimeout(() => { ran++; }, 10);
        setTimeout(() => { ran++; }, 30);
      }
      export function count(): number { return ran; }`,
    );
    start!();
    expect(() => vi.advanceTimersByTime(10)).toThrow(new TypeError("in a timer"));
    vi.advanceTimersByTime(1);
    expect(count!()).toBe(1);
    vi.advanceTimersByTime(20);
    expect(count!()).toBe(2);
  },
  SLOW,
);

it(
  "goes on after the await of a module's top level, and throws to the host what rejects there",
  async () => {
    await load(`const five = await new Promise<number>((resolve) => { setTimeout(() => resolve(5), 10); });
      if (five === 5) throw new Error("got " + five);
      export {};`);
    expect(() => vi.advanceTimersByTime(9)).not.toThrow();
    expect(() => vi.advanceTimersByTime(1)).toThrow(new Error("got 5"));
  },
  SLOW,
);

it(
  "gives the host its turn although timers are always due, and runs none of them inside another call",
  async () => {
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { start, count } = await load(
      `let ran = 0;
      const again = () => {
        ran++;
        setTimeout(again, 1);
        const begin = performance.now();
        while (performance.now() - begin < 3) {}
      };
      export function start(): void { again(); }
      export function count(): number { return ran; }`,
    );
    start!();
    expect(count!()).toBe(1);
    vi.advanceTimersToNextTimer();
    expect(count!()).toBe(2);
    vi.advanceTimersToNextTimer();
    expect(count!()).toBe(3);
  },
  SLOW,
);

it(
  "throws to the host, and not to the caller, each error of a job and each rejection nobody handles",
  async () => {
    const { start, half } = await load(
      `export function start(): number {
        setImmediate(() => { throw new Error("immediate"); });
        queueMicrotask(() => { throw new Error("job"); });
        Promise.reject(new Error("first"));
        Promise.reject(new Error("second"));
        Promise.reject(new Error("handled")).catch(() => {});
        return 1;
      }
      export function half(value: number): number { return value / 2; }`,
    );
    expect(start!()).toBe(1);
    expect(half!(8)).toBe(4);
    for (const message of ["first", "second", "job", "immediate"])
      expect(() => vi.advanceTimersToNextTimer()).toThrow(new Error(message));
    vi.runAllTimers();
    expect(vi.getTimerCount()).toBe(0);
  },
  SLOW,
);

it(
  "goes on with an interval whose callback throws",
  async () => {
    const { count } = await load(
      `let ran = 0;
      const every = setInterval(() => { if (++ran === 3) clearInterval(every); throw new Error("tick " + ran); }, 10);
      export function count(): number { return ran; }`,
    );
    for (const tick of [1, 2, 3]) expect(() => vi.advanceTimersByTime(10)).toThrow(new Error(`tick ${tick}`));
    vi.runAllTimers();
    expect(count!()).toBe(3);
  },
  SLOW,
);

it(
  "asks nothing of the host for a program whose start failed",
  async () => {
    await expect(load(`setTimeout(() => {}, 10); throw new Error("start");`)).rejects.toBeInstanceOf(
      WebAssembly.Exception,
    );
    expect(vi.getTimerCount()).toBe(0);
  },
  SLOW,
);

it(
  "runs the timers of a script",
  async () => {
    await load(`const state = { ran: 0 };
      const every = setInterval(() => { if (++state.ran === 3) { clearInterval(every); throw new Error("done"); } }, 10);`);
    expect(() => vi.advanceTimersByTime(29)).not.toThrow();
    expect(() => vi.advanceTimersByTime(1)).toThrow(new Error("done"));
  },
  SLOW,
);

it(
  "blocks in Atomics.wait for as long as it says",
  async () => {
    vi.useRealTimers();
    const { block } = await load(
      `const place = new Int32Array(new SharedArrayBuffer(4));
      export function block(ms: number): string { return Atomics.wait(place, 0, 0, ms); }`,
    );
    const start = performance.now();
    expect(block!(30)).toBe("timed-out");
    expect(performance.now() - start).toBeGreaterThanOrEqual(30);
  },
  SLOW,
);

it(
  "queues microtasks before immediates, those before timers, and measures time",
  async () => {
    const { start, log, elapsed } = await load(
      `const seen: string[] = [];
      export function start(): void {
        setTimeout(() => seen.push("timer"), 1);
        setImmediate((text: string) => seen.push(text), "immediate");
        clearImmediate(setImmediate(() => seen.push("never")));
        queueMicrotask(() => { seen.push("microtask"); });
      }
      export function log(): string { return seen.join(", "); }
      export function elapsed(): number { return performance.now(); }`,
    );
    start!();
    expect(log!()).toBe("microtask");
    await vi.advanceTimersByTimeAsync(5);
    expect(log!()).toBe("microtask, immediate, timer");
    expect(elapsed!()).toBe(5);
  },
  SLOW,
);

it("keeps the constants of the other files of a program that queues jobs", async () => {
  const files = {
    "./values.js": "export const table = { a: 2 }; export const one = 1;",
    "./later.js": `import { one, table } from "./values.js";
      export const later = () => new Promise((resolve) => { resolve(one + table.a); });`,
    "./main.js": `import { later } from "./later.js"; let sum = 0;
      export function start() { later().then((value) => { sum += value; }); return 5; }`,
  };
  const { success, errors } = await compileMulti(files, "./main.js", { ir: true, allowJs: true });
  expect({ success, errors }).toEqual({ success: true, errors: [] });
});
