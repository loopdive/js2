// #10170: a module for linear memory whose functions went through LLVM does what it did before.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { OP, SECTION } from "../src/emit/opcodes.js";
import { readSections } from "../src/emit/wasm-sections.js";
import { compile } from "../src/index.js";
import { decodeModule, NativeUnsupportedError } from "../src/native/decode-module.js";
import { moduleNames } from "../src/native/module-to-llvm.js";
import { moduleText } from "../src/native/webassembly/module-text.js";
import { optimizeModule } from "../src/native/webassembly/optimize-module.js";
import { TailCalls } from "../src/native/webassembly/tail-calls.js";
import { wasmMachine } from "../src/native/webassembly/wasm-machine.js";
import { codeImmediates } from "../src/wasm/code-immediates.js";
import { assemble, writtenInV8 } from "./native-helpers.js";

type Exports = Record<string, (...args: (number | bigint)[]) => unknown> & { readonly tag: WebAssembly.Tag };

const optimized = async (text: string): Promise<Uint8Array> => optimizeModule(await assemble(text), "-O2");
const instance = (binary: Uint8Array): WebAssembly.Instance =>
  new WebAssembly.Instance(new WebAssembly.Module(binary as BufferSource));

/** What a call gives: a value, what it throws, or a trap. Which one it was may be "unreachable" after LLVM. */
function outcome(exports: Exports, name: string, args: readonly (number | bigint)[]): unknown {
  try {
    return exports[name]!(...args);
  } catch (error) {
    if (error instanceof WebAssembly.RuntimeError) return "a trap";
    if (!(error instanceof WebAssembly.Exception)) throw error;
    return ["throws", error.is(exports.tag) && error.getArg(exports.tag, 0)];
  }
}

/** Calls the functions of a module before and after LLVM in turn, each on one instance, whose state goes on. */
async function expectSame(text: string, calls: readonly (readonly [string, ...(number | bigint)[]])[]) {
  const before = await assemble(text);
  const [own, llvm] = [before, optimizeModule(before, "-O2")].map((binary) => {
    const exports = instance(binary).exports as unknown as Exports;
    return calls.map(([name, ...args]) => [name, ...args, outcome(exports, name, args)]);
  });
  expect(llvm).toEqual(own);
  return own!.map((row) => row.at(-1));
}

describe("#10170: LLVM as an optimizer of modules", { timeout: 120_000 }, () => {
  it("#10442 retains atomic operations and their ordering through LLVM", async () => {
    const binary = await optimized(`(module (memory 1)
      (func (export "exchange") (param i32 i32) (result i32)
        atomic.fence (i32.atomic.rmw.xchg (local.get 0) (local.get 1))))`);
    const atomic: number[] = [];
    for (const { id, content } of readSections(binary, "optimized module")) {
      if (id === SECTION.code)
        codeImmediates(content, (_, op, sub) => {
          if (op === OP.atomic_prefix) atomic.push(sub!);
        });
    }
    expect(atomic).toEqual([0x03, 0x41]);
    const { exchange } = instance(binary).exports as Exports;
    expect(exchange!(0, 17)).toBe(0);
    expect(exchange!(0, 23)).toBe(17);
  });

  it("#11077 reads and writes the globals of a function whose name has a $", async () => {
    const results = await expectSame(
      `(module (global (mut i32) (i32.const 3)) (global (mut i32) (i32.const 4))
        (func $f.general (export "f") (param i32) (result i32)
          (global.set 0 (i32.add (global.get 0) (local.get 0))) (global.get 0))
        (func $f$general (export "g") (param i32) (result i32)
          (global.set 1 (i32.add (global.get 1) (local.get 0))) (global.get 1)))`,
      [
        ["f", 2],
        ["g", 5],
        ["f", 1],
      ],
    );
    expect(results).toEqual([5, 9, 6]);
  });

  it("throws to the host and inside, and an exception that left is over", async () => {
    const results = await expectSame(
      `(module (type $f (func (param i32) (result i32)))
        (tag $tag (export "tag") (param i64)) (tag $pair (param f64 i32)) (global $g (mut i32) (i32.const 5))
        (table 3 funcref) (elem (i32.const 0) $count $throw)
        (func $count (export "count") (param i32) (result i32)
          (global.set $g (i32.add (global.get $g) (local.get 0))) (global.get $g))
        (func $throw (export "throw") (param i32) (result i32)
          (global.set $g (i32.const 100))
          (if (i32.eq (local.get 0) (i32.const 9)) (then (throw $pair (f64.const 2.5) (i32.const 4))))
          (if (local.get 0) (then (throw $tag (i64.extend_i32_s (local.get 0)))))
          (i32.const 1))
        (func (export "indirect") (param i32 i32) (result i32)
          (call_indirect (type $f) (local.get 0) (local.get 1)))
        (func (export "catch") (param i32 i32) (result i64)
          (block $tagged (result i64)
            (block $paired (result f64 i32)
              (try_table (catch $tag $tagged) (catch $pair $paired)
                (drop (call_indirect (type $f) (local.get 0) (local.get 1))))
              (return (i64.extend_i32_s (global.get $g))))
            (drop) (i64.trunc_f64_s (f64.mul (f64.const 10))))))`,
      [
        ["count", 2],
        ["throw", 7],
        ["count", 1],
        ["throw", 0],
        ["indirect", 3, 1],
        ["catch", 6, 1],
        ["catch", 9, 1],
        ["catch", 0, 0],
        ["indirect", 0, 2],
        ["indirect", 0, 3],
      ],
    );
    expect(results.slice(0, 8)).toEqual([7, ["throws", 7n], 101, 1, ["throws", 3n], 6n, 25n, 100n]);
  });

  it("orders reads and writes of globals, and calls between them", async () => {
    // LLVM's backend moved a read behind a write until the instructions said that they have an effect.
    await expectSame(
      `(module (global $top (mut i32) (i32.const 64)) (global $f (mut f64) (f64.const 1.5)) (memory 1)
        (func $take (param $n i32) (result i32) (local $old i32)
          (local.set $old (global.get $top))
          (global.set $top (i32.add (local.get $old) (local.get $n)))
          (i32.store (local.get $old) (global.get $top))
          (local.get $old))
        (func (export "swap") (param f64) (result f64)
          (global.get $f) (global.set $f (local.get 0)))
        (func (export "run") (param $n i32) (result i32) (local $sum i32)
          (loop $again
            (local.set $sum (i32.add (i32.mul (local.get $sum) (i32.const 31)) (i32.load (call $take (local.get $n)))))
            (local.set $sum (i32.sub (local.get $sum) (global.get $top)))
            (br_if $again (local.tee $n (i32.sub (local.get $n) (i32.const 1)))))
          (local.get $sum)))`,
      [
        ["run", 10],
        ["run", 3],
        ["swap", 4],
        ["swap", 8],
      ],
    );
  });

  it("#10900: returns by a call whose result no caller of the function reads", async () => {
    const results = await expectSame(
      `(module (global $sum (mut i64) (i64.const 0))
        (func $walk (param $n i32) (result i64)
          (if (i32.eqz (local.get $n)) (then (return (i64.const 5))))
          (drop (call $walk (i32.div_u (local.get $n) (i32.const 2))))
          (return_call $add (local.get $n) (i64.const 3)))
        (func $add (param $n i32) (param $by i64) (result i64)
          (if (i32.eqz (local.get $n)) (then (return (global.get $sum))))
          (global.set $sum (i64.add (i64.mul (global.get $sum) (i64.const 3)) (local.get $by)))
          (return_call $add (i32.sub (local.get $n) (i32.const 1)) (i64.extend_i32_u (local.get $n))))
        (func (export "walk") (param i32) (drop (call $walk (local.get 0))))
        (func (export "add") (param i32) (result i64) (return_call $add (local.get 0) (i64.const 1))))`,
      [
        ["walk", 3],
        ["add", 2],
      ],
    );
    expect(results).toEqual([undefined, 1076n]);
  });

  it("returns by calls between any signatures without a deeper stack", async () => {
    const [even] = await expectSame(
      `(module
        (func $even (export "even") (param i32) (result i32)
          (if (i32.eqz (local.get 0)) (then (return (i32.const 1))))
          (return_call $odd (i32.sub (local.get 0) (i32.const 1)) (i64.const 7)))
        (func $odd (param i32 i64) (result i32)
          (if (i32.eqz (local.get 0)) (then (return (i32.const 0))))
          (return_call $even (i32.sub (local.get 0) (i32.const 1)))))`,
      [["even", 3000001]],
    );
    expect(even).toBe(0);
    // LLVM knows what these return, or that they never do, so that nothing of a call would stand in front of a return.
    const [constant, never] = await expectSame(
      `(module
        (func $one (export "one") (param i32) (result i64)
          (if (i32.eqz (local.get 0)) (then (return (i64.const 5))))
          (return_call $other (i32.sub (local.get 0) (i32.const 1)) (i64.const 1)))
        (func $other (param i32 i64) (result i64)
          (if (i32.eqz (local.get 0)) (then (return (i64.const 5))))
          (return_call $one (i32.sub (local.get 0) (i32.const 1))))
        (tag $tag (export "tag") (param i64))
        (func $never (export "never") (param i32) (result i64)
          (if (i32.eqz (local.get 0)) (then (throw $tag (i64.const 8))))
          (return_call $neither (i32.sub (local.get 0) (i32.const 1)) (i64.const 1)))
        (func $neither (param i32 i64) (result i64)
          (if (i32.eqz (local.get 0)) (then (throw $tag (i64.const 9))))
          (return_call $never (i32.sub (local.get 0) (i32.const 1)))))`,
      [
        ["one", 1000001],
        ["never", 1000001],
      ],
    );
    expect([constant, never]).toEqual([5n, ["throws", 9n]]);
  });

  it("keeps such a call where a function returns in several places", async () => {
    // LLVM merges the places and then makes plain calls, unless a relay stands between the two signatures.
    const results = await expectSame(
      `(module (type $two (func (param i32 f64) (result i32 i64))) (type $one (func (param i32) (result i32 i64)))
        (type $many (func (param f64 i64 i32 f32 i32 v128) (result i32 i64)))
        (table 4 funcref) (elem (i32.const 0) $first $second $third) (global $sum (mut f64) (f64.const 0))
        (func $first (export "first") (param i32) (result i32 i64)
          (if (i32.eqz (local.get 0)) (then (return (i32.const 1) (i64.trunc_f64_s (global.get $sum)))))
          (if (i32.eq (local.get 0) (i32.const 5)) (then (return_call $second (i32.const 4) (f64.const 0.5))))
          (if (i32.and (local.get 0) (i32.const 1))
            (then (return_call $second (i32.sub (local.get 0) (i32.const 1)) (f64.const 2))))
          (return_call_indirect (type $many) (f64.const 3) (i64.const 4) (i32.sub (local.get 0) (i32.const 1))
            (f32.const 5) (local.get 0) (v128.const i64x2 6 7) (i32.const 2)))
        (func $second (param i32 f64) (result i32 i64)
          (global.set $sum (f64.add (global.get $sum) (local.get 1)))
          (if (i32.eqz (local.get 0)) (then (return (i32.const 2) (i64.const 0))))
          (return_call_indirect (type $one) (i32.sub (local.get 0) (i32.const 1)) (i32.const 0)))
        (func $third (param f64 i64 i32 f32 i32 v128) (result i32 i64)
          (global.set $sum (f64.add (f64.add (global.get $sum) (local.get 0)) (f64.convert_i32_s (i32.wrap_i64
            (i64.add (local.get 1) (i64x2.extract_lane 1 (local.get 5)))))))
          (if (i32.eqz (local.get 2)) (then (return (i32.const 3) (i64.const 0))))
          (if (i32.ne (local.get 2) (i32.sub (local.get 4) (i32.const 1))) (then (unreachable)))
          (return_call $first (i32.sub (local.get 2) (i32.trunc_f32_s (f32.sub (local.get 3) (f32.const 5))))))
        (func (export "wrong") (param i32) (result i32 i64)
          (if (local.get 0) (then (return (i32.const 1) (i64.const 1))))
          (return_call_indirect (type $two) (i32.const 1) (f64.const 1) (i32.const 0))))`,
      [
        ["first", 3000000],
        ["first", 3000001],
        ["first", 3],
        ["wrong", 0],
      ],
    );
    expect(results[0]).not.toBe("a trap");
    expect(results[3]).toBe("a trap");
  });

  it("stops where WebAssembly stops, and grows the same memory", async () => {
    const results = await expectSame(
      `(module (memory (export "memory") 1 3) (data (i32.const 65532) "abcd")
        (func (export "read") (param i32) (result i32) (i32.load offset=4 (local.get 0)))
        (func (export "furthest") (result i32) (i32.load offset=4294967295 (i32.const -1)))
        (func (export "far") (param i32) (result i32) (i32.load offset=2147483648 (local.get 0)))
        (func (export "fill") (param i32 i32) (memory.fill (local.get 0) (i32.const 7) (local.get 1)))
        (func (export "copy") (param i32 i32 i32) (memory.copy (local.get 0) (local.get 1) (local.get 2)))
        (func (export "grow") (param i32) (result i32) (memory.grow (local.get 0)))
        (func (export "divide") (param i32 i32) (result i32) (i32.div_s (local.get 0) (local.get 1)))
        (func (export "wide") (param i64) (result i64) (i64.div_s (local.get 0) (i64.const 1000000007)))
        (func (export "whole") (param f64) (result i32) (i32.trunc_f64_s (local.get 0))))`,
      [
        ["read", 65528],
        ["read", 65529],
        ["fill", 65530, 7],
        ["grow", 1],
        ["read", 65529],
        ["fill", 65530, 7],
        ["copy", 65529, 65528, 7],
        ["read", 65526],
        ["grow", 5],
        ["furthest"],
        ["far", -2147483640],
        ["far", 8],
        ["divide", 1, 0],
        ["divide", -2147483648, -1],
        ["wide", -1234567890123456789n],
        ["whole", 1e10],
        ["whole", -7.9],
      ],
    );
    expect(results.map((result) => result === "a trap").lastIndexOf(true)).toBe(15);
    expect(results[1]).toBe("a trap");
  });

  it("#11103 gives the text of each function as a piece of its own", async () => {
    const functions = ["a", "b"].map((name) => `(func (export "${name}") (result i32) (i32.const 1))`);
    const module = decodeModule(await assemble(`(module ${functions.join(" ")})`));
    const tailCalls = new TailCalls();
    const { text } = moduleText(
      module,
      moduleNames(module, () => wasmMachine(tailCalls)),
      tailCalls,
    );
    const bodies = text.filter((piece) => piece.includes("ret i32 1"));
    expect(bodies).toHaveLength(2);
  });

  it("keeps imports, exports, data, other sections and the names of functions", async () => {
    const before = await assemble(`(module
      (import "wasi_snapshot_preview1" "fd_write" (func $write (param i32 i32 i32 i32) (result i32)))
      (memory (export "memory") 1 2) (global $g (export "state") (mut i64) (i64.const 11))
      (data (i32.const 0) "\\08\\00\\00\\00\\03\\00\\00\\00hi!") (start $prepare)
      (func $prepare (i32.store8 (i32.const 10) (i32.const 63)))
      (func $say (export "_start") (drop (call $write (i32.const 1) (i32.const 0) (i32.const 1) (i32.const 16)))))`);
    const [own, llvm] = [before, optimizeModule(before, "-O2")].map((binary) => {
      const module = new WebAssembly.Module(binary as BufferSource);
      return {
        imports: WebAssembly.Module.imports(module),
        exports: WebAssembly.Module.exports(module),
        written: String(writtenInV8(binary)),
        names: ["prepare", "say", "write"].filter((name) =>
          Buffer.from(WebAssembly.Module.customSections(module, "name")[0]!).includes(name),
        ),
      };
    });
    expect(llvm).toEqual(own);
    expect(llvm!.written).toBe("hi?");
    expect(llvm!.names).toHaveLength(3);
  });

  it("refuses what it does not know", async () => {
    for (const [text, reason] of [
      [`(module (import "env" "f" (func)))`, "the import env.f"],
      [`(module (memory 1) (memory 1))`, "more than one memory"],
      [`(module (table (export "t") 1 funcref))`, "an exported table"],
      [`(module (memory 1) (data "later"))`, "a passive data segment"],
      [`(module (memory 1) (data (i32.const 0) "") (func (data.drop 0)))`, "an instruction for a data segment"],
      [`(module (func (export "f") (param externref)))`, "a value of the type externref"],
      [`(module (global (export "g") funcref (ref.null func)))`, "a value of the type funcref"],
      [
        `(module (func (drop (block (result exnref) (try_table (catch_all_ref 0)) (unreachable)))))`,
        "a function or an exception as a value",
      ],
    ] as const)
      await expect(optimized(text)).rejects.toThrow(new NativeUnsupportedError(reason));
  });
});

const PROGRAM = `
  class Account {
    constructor(balance) { this.balance = balance; }
    take(n) { if (n > this.balance) throw new RangeError("only " + this.balance); this.balance -= n; return this; }
  }
  const seen = new Map();
  for (const n of [5, 90, 7, 3]) try { seen.set(n, new Account(50).take(n).balance); } catch (e) { seen.set(n, e.message); }
  console.log([...seen].join(), [3, 1, 2].sort().join("-"), 0.1 + 0.2);`;

describe("#10170: the option", { timeout: 240_000 }, () => {
  const linear = { target: "linear", environment: "wasi", fileName: "program.js" } as const;

  it("gives a program with the same output, which is another one", async () => {
    const [own, llvm] = await Promise.all([
      compile(PROGRAM, { ...linear, optimize: true }),
      compile(PROGRAM, { ...linear, optimizer: "llvm" }),
    ]);
    expect(llvm.errors.filter(({ severity }) => severity === "error")).toEqual([]);
    expect(String(writtenInV8(llvm.binary))).toBe(String(writtenInV8(own.binary)));
    expect(String(writtenInV8(llvm.binary))).toContain("5,45,90,only 50,7,43,3,47 1-2-3 0.3000");
    expect(Buffer.from(llvm.binary).equals(own.binary)).toBe(false);
  });

  it("returns by calls through methods without a deeper stack", async () => {
    const source = `"use strict";
      class A { m(n, o) { return n === 0 ? 1 : o.m(n - 1, this); } }
      class B extends A { m(n, o) { return n === 0 ? 2 : o.m(n - 1, this); } }
      console.log(new A().m(300000, new B()));`;
    const { binary } = await compile(source, { ...linear, optimizer: "llvm" });
    expect(String(writtenInV8(binary))).toBe("1\n");
  });

  it("fails without a clang, and where LLVM would be left out", async () => {
    const source = "export function f(a) { return a + 1; }";
    const failure = async (options: Parameters<typeof compile>[1]) => {
      const { success, errors } = await compile(source, { fileName: "f.js", optimizer: "llvm", ...options });
      expect(success).toBe(false);
      return errors.map(({ message }) => message).join();
    };
    expect(await failure({ target: "standalone" })).toContain(`'optimizer' with target "standalone"`);
    expect(await failure({ target: "standalone", besideLinear: true })).toContain(`only with target "linear"`);
    for (const without of [{ optimize: false }, { prefer: "quick-build" }] as const)
      expect(await failure({ target: "linear", ...without })).toContain("'optimizer' in a build without optimizers");
    expect(await failure({ target: "linear", optimizer: "foo" as "llvm" })).toContain("the optimizer 'foo'");
    expect(await failure({ target: "linear", sourceMap: true })).toContain("'optimizer' with a source map");
    const empty = mkdtempSync(join(tmpdir(), "js2-no-clang-"));
    try {
      vi.stubEnv("CC", undefined);
      vi.stubEnv("PATH", empty);
      expect(await failure({ target: "linear" })).toContain("needs clang 18 or newer that can make WebAssembly");
    } finally {
      vi.unstubAllEnvs();
      rmSync(empty, { recursive: true });
    }
  });
});
