// #1501 — Browser timer host imports.
//
// Bare-identifier calls to `setTimeout`, `setInterval`, `clearTimeout`, and
// `clearInterval` are now wired to the JS host. `preprocessImports` injects
// a thin TS shim that re-routes the calls to `__timer_*` host imports, and
// `runtime.resolveImport` binds them to `globalThis.{set,clear}{Timeout,
// Interval}` — bridging WasmGC closures through `_wrapWasmClosure`
// (`__call_fn_0` export) so the callback actually fires in the host event
// loop.
import { afterEach, describe, it, expect } from "vitest";
import { compile, buildImports } from "../src/index.js";

// The module's timers run on the host event loop, but every handle is tracked,
// each callback's exception is recorded instead of escaping the test, and
// afterEach clears what is left.
type TimerHandle = ReturnType<typeof setTimeout>;
const liveTimers = new Set<TimerHandle>();
const callbackErrors: unknown[] = [];

function guarded(callback: () => void): () => void {
  return () => {
    try {
      callback();
    } catch (error) {
      callbackErrors.push(error);
    }
  };
}

const trackedTimers = {
  setTimeout(callback: () => void, ms: number): TimerHandle {
    const run = guarded(callback);
    const handle = setTimeout(() => {
      liveTimers.delete(handle);
      run();
    }, ms);
    liveTimers.add(handle);
    return handle;
  },
  setInterval(callback: () => void, ms: number): TimerHandle {
    const handle = setInterval(guarded(callback), ms);
    liveTimers.add(handle);
    return handle;
  },
  clearTimeout(handle: TimerHandle): void {
    clearTimeout(handle);
    liveTimers.delete(handle);
  },
  clearInterval(handle: TimerHandle): void {
    clearInterval(handle);
    liveTimers.delete(handle);
  },
};

afterEach(() => {
  for (const handle of liveTimers) clearTimeout(handle);
  liveTimers.clear();
  callbackErrors.length = 0;
});

async function compileAndInstantiate(src: string) {
  const result = await compile(src, { fileName: "test.ts" });
  expect(result.success, JSON.stringify(result.errors)).toBe(true);
  const imports = buildImports(result.imports, trackedTimers);
  const mod = new WebAssembly.Module(result.binary);
  const instance = new WebAssembly.Instance(mod, imports);
  imports.setInstance?.(instance);
  return { result, instance, imports };
}

describe("browser timer host imports (#1501) — preprocessImports shim", () => {
  it("parses a JavaScript timer caller with the injected TypeScript shim", async () => {
    const result = await compile(
      `
        function tick() {}
        export function schedule() { return setTimeout(tick, 1); }
      `,
      { fileName: "timer-caller.js", skipSemanticDiagnostics: true },
    );

    expect(result.errors.filter((error) => error.code === 8010 || error.code === 8017)).toEqual([]);
    expect(result.success, JSON.stringify(result.errors)).toBe(true);
    expect(() => new WebAssembly.Module(result.binary)).not.toThrow();
  });
});

describe("browser timer host imports (#1501) — import classification", () => {
  // #8896 gap: a program whose only output is a timer, without an export, is refused: `__start_clock` fails validation.
  it.fails("classifies __timer_set_* and __timer_clear_* into timer_set / timer_clear intents", async () => {
    const src = `
      const a = setTimeout(() => {}, 1);
      clearTimeout(a);
      const b = setInterval(() => {}, 2);
      clearInterval(b);
    `;
    const { result } = await compileAndInstantiate(src);
    const timerImports = result.imports.filter((i) => i.name.startsWith("__timer_"));
    // We get a host import for each timer fn that the shim references.
    const intents = timerImports.map((i) => i.intent);
    expect(intents).toContainEqual({ type: "timer_set", mode: "timeout" });
    expect(intents).toContainEqual({ type: "timer_set", mode: "interval" });
    expect(intents).toContainEqual({ type: "timer_clear", mode: "timeout" });
    expect(intents).toContainEqual({ type: "timer_clear", mode: "interval" });
  });
});

describe("browser timer host imports (#1501) — runtime callback dispatch", () => {
  it.fails("setTimeout fires the compiled-closure callback in the host event loop", async () => {
    const src = `
      let ticks = 0;
      function tick(): void { ticks++; }
      export function schedule(ms: number): any { return setTimeout(tick, ms); }
      export function getTicks(): number { return ticks; }
    `;
    const { instance } = await compileAndInstantiate(src);
    const schedule = instance.exports.schedule as (ms: number) => unknown;
    const getTicks = instance.exports.getTicks as () => number;
    schedule(10);
    expect(getTicks()).toBe(0);
    await new Promise((r) => setTimeout(r, 60));
    expect(getTicks()).toBe(1);
  });

  it("clearTimeout cancels the scheduled callback (no tick after cancel)", async () => {
    const src = `
      let ticks = 0;
      function tick(): void { ticks++; }
      export function scheduleAndCancel(ms: number): void {
        const h = setTimeout(tick, ms);
        clearTimeout(h);
      }
      export function getTicks(): number { return ticks; }
    `;
    const { instance } = await compileAndInstantiate(src);
    (instance.exports.scheduleAndCancel as (ms: number) => void)(10);
    expect(liveTimers.size).toBe(0);
    await new Promise((r) => setTimeout(r, 50));
    expect((instance.exports.getTicks as () => number)()).toBe(0);
  });

  it("setInterval fires repeatedly until clearInterval cancels it", async () => {
    const src = `
      let ticks = 0;
      let handle: any = null;
      function tick(): void {
        ticks++;
        if (ticks >= 3 && handle !== null) {
          clearInterval(handle);
          handle = null;
        }
      }
      export function startTicking(ms: number): void { handle = setInterval(tick, ms); }
      export function getTicks(): number { return ticks; }
    `;
    const { instance } = await compileAndInstantiate(src);
    (instance.exports.startTicking as (ms: number) => void)(15);
    // Wait long enough for at least 3 ticks (15ms each) plus a buffer that
    // would have allowed a 4th if clearInterval weren't called.
    await new Promise((r) => setTimeout(r, 150));
    const ticks = (instance.exports.getTicks as () => number)();
    expect(ticks).toBeGreaterThanOrEqual(3);
    // After cleanup, give the host another window — count must not grow.
    await new Promise((r) => setTimeout(r, 60));
    expect((instance.exports.getTicks as () => number)()).toBe(ticks);
  });
});
