// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8917) Timers, top-level `await` and unhandled rejections of the ordinary pipeline's WASI commands. What each
 * program prints is what node prints; the clock of the WASI imports here moves only when the program waits.
 */
import { describe, expect, it } from "vitest";
import { compile, compileMulti } from "../src/index.js";
import { yieldToRpc } from "./helpers/yield-to-rpc.js";

interface Outcome {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
}

class Exit extends Error {
  constructor(readonly code: number) {
    super(`exit ${code}`);
  }
}

function runCommand(binary: Uint8Array): Outcome {
  const written: Record<number, string> = { 1: "", 2: "" };
  let nanoseconds = 0n;
  const wasi = {
    fd_write(fd: number, vectors: number, count: number, size: number): number {
      const view = new DataView(memory.buffer);
      let total = 0;
      for (let at = vectors; at < vectors + 8 * count; at += 8) {
        const length = view.getUint32(at + 4, true);
        written[fd] += new TextDecoder().decode(new Uint8Array(memory.buffer, view.getUint32(at, true), length));
        total += length;
      }
      view.setUint32(size, total, true);
      return 0;
    },
    clock_time_get(_clock: number, _precision: bigint, at: number): number {
      new DataView(memory.buffer).setBigUint64(at, nanoseconds, true);
      return 0;
    },
    /** One relative clock subscription: its timeout is at offset 24. */
    poll_oneoff(subscriptions: number, _events: number, _count: number, happened: number): number {
      const view = new DataView(memory.buffer);
      nanoseconds += view.getBigUint64(subscriptions + 24, true);
      view.setUint32(happened, 1, true);
      return 0;
    },
    proc_exit(code: number): never {
      throw new Exit(code);
    },
  };
  const { exports } = new WebAssembly.Instance(new WebAssembly.Module(binary as BufferSource), {
    wasi_snapshot_preview1: wasi,
  });
  const memory = exports.memory as WebAssembly.Memory;
  let exitCode = 0;
  try {
    (exports._start as () => void)();
  } catch (error) {
    if (!(error instanceof Exit)) throw error;
    exitCode = error.code;
  }
  return { stdout: written[1]!, stderr: written[2]!, exitCode };
}

async function run(source: string, fileName = "input.ts"): Promise<Outcome> {
  await yieldToRpc();
  const result = await compile(source, { fileName, target: "wasi", allowJs: fileName.endsWith(".js") });
  expect(result.success, result.errors.map((error) => error.message).join("\n")).toBe(true);
  return runCommand(result.binary);
}

const prints = (...lines: string[]): Outcome => ({ stdout: `${lines.join("\n")}\n`, stderr: "", exitCode: 0 });

describe("#8917 timer callbacks", () => {
  it("calls a promise's resolver", async () => {
    const source = `
      const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
      async function main() { await wait(10); console.log("a"); }
      main();`;
    expect(await run(source)).toEqual(prints("a"));
  });

  it("passes the further arguments on", async () => {
    const source = `
      function named(x: string, y?: number) { console.log(x + " " + y); }
      setTimeout(named, 1, "one", 2);
      setTimeout((x: string) => console.log(x), 2, "arrow");
      setTimeout(console.log, 3, "direct");
      const id = setInterval((x: string) => { console.log(x); clearInterval(id); }, 4, "interval");
      new Promise<string>((r) => setTimeout(r, 5, "value")).then((x) => console.log(x));`;
    expect(await run(source)).toEqual(prints("one 2", "arrow", "direct", "interval", "value"));
  });

  it("calls a method that is a value, and a callback chosen at run time", async () => {
    const source = `
      class Counter { n = 4; show = () => { console.log("n " + this.n); }; }
      setTimeout(new Counter().show, 1);
      const callbacks = [() => console.log("first"), () => console.log("second")];
      for (const callback of callbacks) setTimeout(callback, 2);`;
    expect(await run(source)).toEqual(prints("n 4", "first", "second"));
  });

  it("refuses a callback that is no function", async () => {
    const source = `
      const missing: any = undefined;
      try { setTimeout(missing, 1); } catch (error) { console.log(String(error)); }`;
    expect(await run(source)).toEqual(prints('TypeError: The "callback" argument must be of type function.'));
  });

  it("leaves the program's own setTimeout alone", async () => {
    const source = `
      const setTimeout = (x: string, y: number, z: string) => console.log(x + y + z);
      setTimeout("a", 1, "b"); export {};`;
    expect(await run(source)).toEqual(prints("a1b"));
  });

  it("runs the timers by deadline, each with the microtasks behind it", async () => {
    const source = `
      setTimeout(() => console.log("late"), 5);
      setTimeout(() => { console.log("1"); Promise.resolve().then(() => console.log("microtask")); }, 1);
      setTimeout(() => console.log("2"), 1);`;
    expect(await run(source)).toEqual(prints("1", "microtask", "2", "late"));
  });

  it("serves JavaScript and every file of a program", async () => {
    const source = `const wait = (ms) => new Promise((r) => setTimeout(r, ms)); wait(3).then(() => console.log("js"));`;
    expect(await run(source, "input.js")).toEqual(prints("js"));
    const files = {
      "./main.ts": `import { wait } from "./wait.js"; wait(2).then((x) => console.log(x));`,
      "./wait.ts": `export const wait = (ms: number) => new Promise<string>((r) => setTimeout(r, ms, "file"));`,
    };
    const result = await compileMulti(files, "./main.ts", { target: "wasi" });
    expect(result.success, result.errors.map((error) => error.message).join("\n")).toBe(true);
    expect(runCommand(result.binary)).toEqual(prints("file"));
  });
});

describe("#8917 top-level await", () => {
  it("waits for a timer", async () => {
    const source = `
      const v = await new Promise<number>((r) => { setTimeout(() => r(5), 5); });
      console.log("v " + v);
      await new Promise<void>((r) => setTimeout(r, 1));
      console.log("after"); export {};`;
    expect(await run(source)).toEqual(prints("v 5", "after"));
  });

  it("waits for microtasks in a program without timers", async () => {
    const source = `
      const v = await Promise.resolve(1).then((x) => x + 1);
      console.log("v " + v); export {};`;
    expect(await run(source)).toEqual(prints("v 2"));
  });

  it("throws the reason of a rejection", async () => {
    const source = `
      try { await new Promise((_, reject) => setTimeout(() => reject(new Error("no")), 1)); }
      catch (error) { console.log(String(error)); }
      export {};`;
    expect(await run(source)).toEqual(prints("Error: no"));
  });

  it("ends with 13 when nothing can settle the promise", async () => {
    const source = `console.log("a"); await new Promise(() => {}); console.log("b"); export {};`;
    expect(await run(source)).toEqual({
      ...prints("a"),
      stderr: expect.stringContaining("unsettled top-level await"),
      exitCode: 13,
    });
  });
});

describe("#8917 unhandled rejections", () => {
  const rejected = (reason: string, ...lines: string[]): Outcome => ({
    stdout: lines.map((line) => `${line}\n`).join(""),
    stderr: `${reason}\n`,
    exitCode: 1,
  });

  it("reports what an async function throws", async () => {
    const source = `
      async function f(n: number) { if (n > 1) throw new Error("bad" + n); return n; }
      async function main() { console.log(String(await f(1))); console.log(String(await f(2))); }
      main();`;
    expect(await run(source)).toEqual(rejected("Error: bad2", "1"));
  });

  it("reports an error that no statement of the program throws", async () => {
    const source = `async function f() { return JSON.parse("{"); } f(); console.log("x");`;
    const { stderr, ...rest } = await run(source);
    expect(rest).toEqual({ stdout: "x\n", exitCode: 1 });
    expect(stderr).toMatch(/^SyntaxError: /);
  });

  it("ends the program before the next timer", async () => {
    const source = `
      const p = Promise.reject(new TypeError("no"));
      setTimeout(() => { p.catch(() => console.log("caught")); }, 1);
      Promise.reject(1).catch((e) => console.log("ok " + e));`;
    expect(await run(source)).toEqual(rejected("TypeError: no", "ok 1"));
  });

  it("does not report one that is awaited or caught in time", async () => {
    const source = `
      const p = (async () => { throw new RangeError("r"); })();
      try { await p; } catch (e) { console.log(String(e)); }
      const q = (async () => { throw new RangeError("s"); })();
      q.catch((e) => console.log(String(e)));
      setTimeout(() => console.log("end"), 1); export {};`;
    expect(await run(source)).toEqual(prints("RangeError: r", "RangeError: s", "end"));
  });
});
