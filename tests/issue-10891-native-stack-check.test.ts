// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #10891: a native program compares the processor's stack with a limit where WebAssembly counts a level. */
import { execFileSync } from "node:child_process";
import { expect, it } from "vitest";
import { compile } from "../src/index.js";
import { moduleToLlvm } from "../src/native/module-to-llvm.js";
import { STACK_DEEPER } from "../src/shared/contracts/stack-depth-abi.js";
import { yieldToRpc } from "./helpers/prepared-compile-after-rpc.js";
import { assemble, nativeProgram, unoptimizedNativeProgram } from "./native-helpers.js";

/** Each recursion without end, three times: what one leaves behind must not reach the next. */
const ENDLESS = `
  const endless = {
    function() { function f() { return f() + 1; } f(); },
    getter() { const o = { get a() { return this.a + 1; } }; o.a; },
    toString() { const c = { toString() { return "" + c; } }; "" + c; },
    proxy() { const p = new Proxy({}, { get(t, k, r) { return r[k]; } }); p.x; },
    sort() { function s() { return [2, 1].sort(s)[0]; } s(); },
    replace() { function f() { return "abc".replace(/b/, f) + 1; } f(); },
    json() { const o = { toJSON() { return JSON.stringify(o) + 1; } }; JSON.stringify(o); },
    iterator() { const it = { [Symbol.iterator]() { return [...it]; } }; [...it]; },
    generator() { function f() { for (const i of g()); } function* g() { f(); yield 1; } f(); },
    regexp() { function f(k) { return new RegExp("(a|b)*" + (k % 7)).test("ab") + f(k + 1); } f(0); },
    handler() { function f() { f(); } try { f(); } catch { f(); } },
    everyLevel() { let most = 0; function r(d) { if (d > most) most = d; try { r(d + 1); } finally { most--; } } r(0); },
  };
  for (const name of Object.keys(endless))
    for (let i = 0; i < 3; i++)
      try { endless[name](); console.log(name, "went on"); } catch (e) { console.log(name, e instanceof RangeError, e.message); }
  function deep(n) { return n ? 1 + deep(n - 1) : 0; }
  try { console.log(deep(5000)); } catch (e) { console.log("too early"); }
`;

const command = async (source: string): Promise<Uint8Array> => {
  await yieldToRpc();
  const options = { target: "linear", environment: "wasi", laneWidth: "open", allowJs: true } as const;
  const result = await compile(source, { ...options, fileName: "program.js" });
  expect(result.errors.filter(({ severity }) => severity === "error")).toEqual([]);
  return result.binary;
};

it("catches every recursion without end as Node does, with and without clang's optimizer", async () => {
  const binary = await command(ENDLESS);
  const expected = execFileSync(process.execPath, ["-e", ENDLESS], { encoding: "utf8" });
  for (const build of [nativeProgram, unoptimizedNativeProgram]) {
    const program = build(binary);
    try {
      const { stdout, stderr } = program.run();
      expect(stderr).toBe("");
      expect(stdout.toString()).toBe(expected);
    } finally {
      program.remove();
    }
  }
}, 240_000);

/** `value` answers 7 if it catches a recursion without end, which a function of this name counts. */
const counting = (name: string, rest = ""): string => `(module
  (memory (export "memory") 1)
  (tag $full)
  (global $level (mut i32) (i32.const 0))
  (func $overflow (throw $full))
  (func $${name} (param i32) (result i32) (local i32)
    (local.set 1 (global.get $level))
    (if (local.get 1) (then
      (if (i32.gt_s (local.get 1) (i32.const 640000)) (then (global.set $level (i32.const 0)) (call $overflow)))
      (global.set $level (i32.add (local.get 1) (local.get 0))))) ${rest}
    (local.get 1))
  (func $endless (param i32) (result i32) (local $own i32)
    (local.set $own (call $${name} (i32.const 64)))
    (i32.add (call $endless (i32.add (local.get 0) (i32.const 1))) (i32.const 1))
    (global.set $level (local.get $own)))
  (func (export "value") (result f64)
    (global.set $level (i32.const 1))
    (block $caught
      (try_table (catch $full $caught) (drop (call $endless (i32.const 0))))
      (return (f64.const 1)))
    (global.set $level (i32.const 0))
    (f64.const 7)))`;

it("gives every stack that C calls from a limit of its own", async () => {
  const text = `#include <pthread.h>
    double js2_value(void);
    static void *other(void *at) { *(double *)at = js2_value(); return 0; }
    int main(int argc, char **argv) {
      js2_prepare(argc, argv);
      double first = js2_value(), second;
      pthread_t thread;
      pthread_attr_t attributes;
      pthread_attr_init(&attributes);
      pthread_attr_setstacksize(&attributes, 8 << 20);
      pthread_create(&thread, &attributes, other, &second);
      pthread_join(thread, 0);
      printf("%.0f %.0f %.0f", first, second, js2_value());
      return 0;
    }`;
  const program = nativeProgram(await assemble(counting(STACK_DEEPER)), {}, { entries: { names: ["value"] }, text });
  try {
    expect(program.run().stdout.toString()).toBe("7 7 7");
  } finally {
    program.remove();
  }
}, 60_000);

it("leaves a program's own function of that name alone", async () => {
  const limited = async (name: string, rest?: string) =>
    moduleToLlvm(await assemble(counting(name, rest)), { names: ["value"] }).includes("@stack_limit");
  expect(await limited(STACK_DEEPER)).toBe(true);
  expect(await limited("other")).toBe(false);
  expect(await limited(STACK_DEEPER, "(drop (call $endless (i32.const 1)))")).toBe(false);
});
