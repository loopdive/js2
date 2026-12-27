// #10170: a module for linear memory whose functions went through LLVM does what it did before.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import { NativeUnsupportedError } from "../src/native/decode-module.js";
import { optimizeModule } from "../src/native/webassembly/optimize-module.js";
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
  });

  it("stops where WebAssembly stops, and grows the same memory", async () => {
    const results = await expectSame(
      `(module (memory (export "memory") 1 3) (data (i32.const 65532) "abcd")
        (func (export "read") (param i32) (result i32) (i32.load offset=4 (local.get 0)))
        (func (export "furthest") (result i32) (i32.load offset=4294967295 (i32.const -1)))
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
        ["divide", 1, 0],
        ["divide", -2147483648, -1],
        ["wide", -1234567890123456789n],
        ["whole", 1e10],
        ["whole", -7.9],
      ],
    );
    expect(results.map((result) => result === "a trap").lastIndexOf(true)).toBe(13);
    expect(results[1]).toBe("a trap");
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

  it("fails without a clang, for another target and with a source map", async () => {
    const source = "export function f(a) { return a + 1; }";
    const failure = async (options: Parameters<typeof compile>[1]) => {
      const { success, errors } = await compile(source, { fileName: "f.js", optimizer: "llvm", ...options });
      expect(success).toBe(false);
      return errors.map(({ message }) => message).join();
    };
    expect(await failure({ target: "standalone" })).toContain(`'optimizer' with target "standalone"`);
    expect(await failure({ target: "linear", sourceMap: true })).toContain("'optimizer' with a source map");
    const { PATH: path } = process.env;
    const empty = mkdtempSync(join(tmpdir(), "js2-no-clang-"));
    process.env.PATH = empty;
    try {
      expect(await failure({ target: "linear" })).toContain("needs clang 18 or newer that can make WebAssembly");
    } finally {
      process.env.PATH = path;
      rmSync(empty, { recursive: true });
    }
  });
});
