// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #9904: a test262 run also runs each program for linear memory as a native one, and judges both in the same way.
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CompilerPool } from "../scripts/compiler-pool.js";
import { type ObservedExports, runObserved } from "../src/native/observed-program.js";
import {
  irThrownText,
  type NativeExceptionExports,
  type NativeStdoutExports,
  printedText,
} from "../src/shared/contracts/native-output.js";
import { compile } from "../src/test262/test262-prepared-entry.js";
import { runnerOptions } from "./helpers/prepared-node-agreement.js";

/** What a host sees of a module: how each step ended, and what was printed. */
function outcome(exports: ObservedExports): string[] {
  const ended = (name: string): string => {
    try {
      (exports[name] as (() => void) | undefined)?.();
      return "done";
    } catch (error) {
      const tag = exports.__exn_tag as WebAssembly.Tag | undefined;
      // V8 and a native program have different names for a stack that is full.
      if (!(error instanceof WebAssembly.Exception)) return "stopped";
      if (!tag) return "threw what the module cannot tell";
      return `threw ${irThrownText(exports as unknown as NativeExceptionExports, error.getArg(tag, 0))}`;
    }
  };
  const start = ended("__module_init");
  if (start !== "done") return [start];
  return [start, ended("__drain_microtasks"), printedText(exports as unknown as NativeStdoutExports)];
}

const NO_NAME_IN_C = `☿ "`;

const PROGRAMS: Record<string, [source: string, first: string]> = {
  "has nothing to run": ["// only a comment", "done"],
  "prints, also beyond ASCII": [`console.log("grün \\ud83d\\ude00", 1.5);`, "done"],
  "prints from a job": [`Promise.resolve(1).then(function (n) { console.log("job", n); });`, "done"],
  "throws an error": [`throw new TypeError("no");`, "threw"],
  "throws another value": [`throw 42;`, "threw"],
  "does not come back from a recursion": [`function f(n) { return n === 0 ? 0 : 1 + f(n - 1); } f(1e9);`, "stopped"],
  "exports a name that is no name in C": [
    `function f() { return 1; } export { f as ${JSON.stringify(NO_NAME_IN_C)} }; console.log(f());`,
    "done",
  ],
};

describe("#9904 a native program tells what the module does in V8", () => {
  it.each(Object.entries(PROGRAMS))("that %s", { timeout: 120_000 }, async (_name, [source, first]) => {
    const { binary, errors } = await compile(source, {
      ...runnerOptions(),
      scriptGoal: !source.includes("export {"),
      exceptionKindExport: true,
      target: "linear",
      backend: "linear",
    });
    expect(errors).toEqual([]);
    const { exports } = new WebAssembly.Instance(new WebAssembly.Module(binary as BufferSource));
    if (source.includes("export {")) expect(Object.keys(exports)).toContain(NO_NAME_IN_C);
    const native = outcome(runObserved(binary));
    expect(native).toEqual(outcome(exports));
    expect(native[0]).toContain(first);
  });
});

describe("#9904 the pool runs the native program behind the one for linear memory", () => {
  let pool: CompilerPool | undefined;
  afterEach(() => pool?.shutdown());

  it("from the program that the first job compiled", { timeout: 120_000 }, async () => {
    pool = new CompilerPool(1);
    await pool.ready();
    const options = {
      wholeProgram: { kind: "prepared-program-required", version: 1 } as const,
      originalHarness: true,
      scriptGoal: true,
    };
    for (const [source, status] of [
      [`if ([3, 1, 2].sort().join() !== "1,2,3") throw new Error("order");`, "pass"],
      [`throw new TypeError("no");`, "fail"],
    ] as const) {
      const { linear, native } = pool.runTestBesideLinear(source, options, 60_000, true);
      const { error } = await linear;
      expect(await native).toMatchObject({ status, compileMs: expect.closeTo(0, 0), ...(error ? { error } : {}) });
    }
  });

  it("and tells each job what the others need", async () => {
    pool = new CompilerPool(1, join(import.meta.dirname, "fixtures", "compiler-pool-beside-worker.mjs"));
    await pool.ready();
    const seen = async (result: Promise<{ error?: string }>) => JSON.parse((await result).error!);
    const { standalone, linear, native } = pool.runTestBesideLinear("all", {}, 5_000, true);
    const [first, second, third] = [await seen(standalone), await seen(linear), await seen(native!)];
    expect(second).toMatchObject({ call: 2, target: "linear", keepsProgram: true, compiledWith: first.id });
    expect(second.asNative).toBeUndefined();
    expect(third).toMatchObject({ call: 3, target: "linear", asNative: true, compiledWith: first.id, pid: first.pid });
  });
});
