// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9503) `hideTime`: a program cannot measure how long its own code runs. The host's clock here moves on by a second
// with every look at it, so a program that reads it twice in one go sees the difference.
import { setImmediate } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { compile, type CompileOptions } from "../src/index.js";
import { buildCompiledImports, wrapCompiledExports } from "../src/runtime.js";

const SLOW = 120_000;
const START = 1_700_000_000_000;
const LOOK = 1000;

beforeEach(() => void vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }));
afterEach(async () => {
  vi.useRealTimers();
  await setImmediate();
});

async function build(source: string, options: CompileOptions) {
  await setImmediate();
  const result = await compile(source, { ir: true, hideTime: true, ...options });
  expect(result.errors).toEqual([]);
  return { result, module: new WebAssembly.Module(result.binary as BufferSource) };
}

const importsOf = (module: WebAssembly.Module): string[] => WebAssembly.Module.imports(module).map(({ name }) => name);

async function load(source: string, options: CompileOptions, dateNow?: () => number) {
  const { result, module } = await build(source, options);
  let looks = 0;
  const imports = buildCompiledImports(result, { dateNow: dateNow ?? (() => START + LOOK * looks++) });
  const instance = await WebAssembly.instantiate(module, imports as unknown as WebAssembly.Imports);
  imports.setInstance!(instance);
  const api = wrapCompiledExports(result, instance) as Record<string, (...args: unknown[]) => any>;
  return { api, imports: importsOf(module), looks: () => looks };
}

describe.each(["standalone", "linear"] as const)("#9503 a hidden time on %s", (target) => {
  it(
    "stands still during a call and moves on with the next one",
    async () => {
      const { api, imports } = await load(
        `export function clocks(): number { const a = Date.now(); const b = performance.now(); return (Date.now() - a) + (performance.now() - b) + (+new Date() - a); }
        export function now(): number { return Date.now(); }
        export function sleep(): number {
          const begin = performance.now();
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300);
          return performance.now() - begin;
        }`,
        { target },
      );
      expect(imports).toEqual(["__date_now"]);
      expect(api.clocks!()).toBe(0);
      const before = api.now!();
      expect([before % LOOK, api.now!() - before]).toEqual([0, LOOK]);
      expect(api.sleep!()).toBe(300);
    },
    SLOW,
  );

  it(
    "shows a call the time of its beginning, however late in it the program asks first",
    async () => {
      const worked: number[] = [];
      let look = () => START;
      const { api } = await load(
        `let work = 0;
        export function measure(): number { work++; return Date.now(); }
        export function done(): number { return work; }`,
        { target },
        () => look(),
      );
      const lookAtWork = () => {
        look = () => START;
        worked.push(api.done!());
        look = lookAtWork;
        return START;
      };
      look = lookAtWork;
      api.measure!();
      api.measure!();
      expect(worked).toEqual([0, 1]);
    },
    SLOW,
  );

  it(
    "fires a timer beside endless immediates, and under a host that keeps calling and whose clock never moves",
    async () => {
      const { api } = await load(
        `let seen = "";
        export function start(): void {
          let done = false;
          setTimeout(() => { done = true; seen += "a"; }, 20);
          const again = () => { if (!done) setImmediate(again); };
          again();
        }
        export function late(): void { setTimeout(() => { seen += "b"; }, 100); }
        export function log(): string { return seen; }`,
        { target },
        () => 0,
      );
      api.start!();
      vi.advanceTimersByTime(40);
      expect(api.log!()).toBe("a");
      api.late!();
      for (let calls = 0; calls < 3; calls++) {
        vi.advanceTimersByTime(50);
        api.log!();
      }
      expect(api.log!()).toBe("ab");
    },
    SLOW,
  );

  it(
    "moves to a timer's deadline, however late the host comes back",
    async () => {
      const { api, imports, looks } = await load(
        `let seen = "";
        export function start(): void {
          const begin = performance.now();
          const day = Date.now();
          const look = (name: string) => () => { seen += name + (performance.now() - begin) + "/" + (Date.now() - day) + " "; };
          setTimeout(look("a"), 10);
          setTimeout(() => { look("b")(); setTimeout(look("c"), 1); }, 30);
        }
        export function log(): string { return seen; }`,
        { target },
      );
      expect(imports).toEqual(["__date_now", "__wake_after"]);
      api.start!();
      const looked = looks();
      vi.advanceTimersByTime(5000);
      expect(looks()).toBe(looked);
      expect(api.log!()).toBe("a10/10 b30/30 c31/31 ");
    },
    SLOW,
  );
});

it(
  "stands still while the host reads a result, though that runs the program again and again",
  async () => {
    const { api } = await load(
      `const seen: number[] = [];
      const link = (left: number): any => ({ get next() { seen.push(Date.now(), performance.now()); return left ? Promise.resolve(link(left - 1)) : 0; } });
      export function chain(): any { seen.length = 0; seen.push(Date.now(), performance.now()); return link(3); }
      export function looked(): number { return seen.length; }
      export function differing(): number { return seen.filter((time, at) => time !== seen[at % 2]).length; }`,
      { target: "standalone" },
    );
    let { next } = api.chain!();
    while (next) ({ next } = await next);
    expect([api.looked!(), api.differing!()]).toEqual([10, 0]);
  },
  SLOW,
);

it(
  "goes on after a callback that throws, and without a timer that is due",
  async () => {
    const { result, module } = await build(
      `let seen = "";
      export function start(): void {
        const begin = performance.now();
        setTimeout(() => { throw new Error("late"); }, 10);
        setTimeout(() => { seen += performance.now() - begin; }, 20);
      }
      export function log(): string { return seen; }`,
      { target: "standalone" },
    );
    const imports = buildCompiledImports(result, { dateNow: () => START });
    const instance = await WebAssembly.instantiate(module, imports as unknown as WebAssembly.Imports);
    imports.setInstance!(instance);
    const api = wrapCompiledExports(result, instance) as Record<string, () => string>;
    (instance.exports.__js2b_resume as () => void)();
    api.start!();
    expect(() => vi.advanceTimersByTime(10)).toThrow(new Error("late"));
    vi.advanceTimersByTime(100);
    expect(api.log!()).toBe("20");
  },
  SLOW,
);

/** A WASI host whose clocks move on by a second with every look, and which waits for no time at all. */
function wasiHost() {
  const seen = { text: "", waits: [] as number[], looks: 0 };
  let shared: WebAssembly.Memory;
  // The program's memory may have grown since the last call.
  const view = () => new DataView(shared.buffer);
  const wasi_snapshot_preview1 = {
    clock_time_get(_clock: number, _precision: bigint, at: number): number {
      view().setBigUint64(at, BigInt(START + LOOK * seen.looks++) * 1_000_000n, true);
      return 0;
    },
    fd_write(_fd: number, vector: number, _count: number, written: number): number {
      const length = view().getUint32(vector + 4, true);
      seen.text += Buffer.from(shared.buffer, view().getUint32(vector, true), length).toString();
      view().setUint32(written, length, true);
      return 0;
    },
    // Whatever else the program waits for, its last subscription, the time, comes to an end.
    poll_oneoff(subscriptions: number, event: number, count: number, size: number): number {
      const time = subscriptions + 48 * (count - 1);
      seen.waits.push(Number(view().getBigUint64(time + 24, true)) / 1e6);
      view().setBigUint64(event, view().getBigUint64(time, true), true);
      view().setUint32(event + 8, 0, true);
      view().setUint32(size, 1, true);
      return 0;
    },
    fd_read: (): number => 0,
    proc_exit(): void {},
  };
  const connect = ({ exports }: WebAssembly.Instance): Record<string, Function> => {
    shared = exports.memory as WebAssembly.Memory;
    return exports as Record<string, Function>;
  };
  return { seen, imports: { wasi_snapshot_preview1 }, connect };
}

const COMMANDS: Record<string, CompileOptions> = {
  wasmgc: { target: "wasi" },
  linear: { target: "linear", environment: "wasi" },
};

it.each(Object.keys(COMMANDS))(
  "stands still in a WASI command on %s, output included",
  async (backend) => {
    const { module } = await build(
      `const [begin, day] = [performance.now(), Date.now()];
      const look = () => console.log(performance.now() - begin, Date.now() - day);
      look();
      setTimeout(look, 25);
      setTimeout(look, 40);
      export function now(): number { return Date.now(); }`,
      COMMANDS[backend]!,
    );
    const { seen, imports, connect } = wasiHost();
    const { _start, now } = connect(await WebAssembly.instantiate(module, imports));
    _start!();
    expect(seen).toEqual({ text: "0 0\n25 25\n40 40\n", waits: [25, 15], looks: 1 });
    const before = now!();
    expect(now!() - before).toBe(LOOK);
  },
  SLOW,
);

it.each(Object.keys(COMMANDS))(
  "fires a timer of a WASI command on %s that waits for input which never comes",
  async (backend) => {
    const { module } = await build(
      `process.stdin.on("data", () => {});
      setTimeout(() => { console.log("timer", performance.now()); process.stdin.destroy(); }, 100);`,
      COMMANDS[backend]!,
    );
    const { seen, imports, connect } = wasiHost();
    connect(await WebAssembly.instantiate(module, imports))._start!();
    expect(seen.text).toMatch(/^timer 10\d/);
    expect(seen.waits.filter((wait) => wait === 10).length).toBeLessThan(12);
  },
  SLOW,
);

it(
  "allows secure random numbers, which tell no time",
  async () => {
    const { module } = await build(
      "export function f(): number { return crypto.getRandomValues(new Uint8Array(4)).length + Date.now(); }",
      { target: "standalone" },
    );
    expect(importsOf(module).sort()).toEqual(["__date_now", "__random_bits"]);
  },
  SLOW,
);

it("leaves a program without clocks closed", async () => {
  const { module } = await build("export function f(a: number): number { return a + 1; }", {});
  expect(importsOf(module)).toEqual([]);
});

it.each([
  ["document.title", "'hideTime' forbids this program, which uses a page: that could tell it the time."],
  [`new Worker("a.js")`, "'hideTime' forbids this program, which uses a page: that could tell it the time."],
])("refuses a program with %s, whose host could tell the time", async (use, message) => {
  const { success, errors } = await compile(`export function f(): void { ${use}; }`, { hideTime: true, ir: true });
  expect(success).toBe(false);
  expect(errors.map((error) => error.message)).toContain(message);
});

it("refuses the legacy compiler, whose clocks run", async () => {
  await expect(compile("export const a = 1;", { hideTime: true, ir: false })).rejects.toThrow(
    "hideTime needs the IR path",
  );
});
