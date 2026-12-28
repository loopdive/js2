// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10178) The optimizer drops object fields that nothing reads, in a program that is one module. Programs in two
// modules, whose types stay as they are, are in tests/issue-9737 and tests/issue-9862.
import binaryen from "binaryen";
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import { optimizeBinaryAsync, optimizerArgs } from "../src/optimize.js";
import { stdoutOf } from "./helpers/prepared-stdout.js";

/** Its objects have a field that is written and never read, and a host may hold them. */
const MODULE = `(module
  (type $leaf (sub (struct (field (mut i32)) (field (mut (ref null eq))))))
  (func (export "make") (param i32) (result eqref)
    (struct.new $leaf (local.get 0) (struct.new $leaf (i32.const 7) (ref.null none))))
  (func (export "read") (param eqref) (result i32)
    (struct.get $leaf 0 (ref.cast (ref $leaf) (local.get 0)))))`;

const PROGRAM = `
class Leaf { constructor(key) { this.key = key; this.text = "String for key " + key; this.list = [key, key + 1]; } }
class Node { constructor(left, right) { this.left = left; this.right = right; } }
const make = (depth) => (depth ? new Node(make(depth - 1), make(depth - 1)) : new Leaf(depth + 5));
const sum = (tree) => (tree instanceof Leaf ? tree.key : sum(tree.left) + sum(tree.right));
console.log(sum(make(6)), Object.keys(new Leaf(1)).join());
try { null.x; } catch (error) { console.log(error instanceof TypeError); }`;

function textOf(binary: Uint8Array): string {
  const module = binaryen.readBinary(binary);
  try {
    return module.emitText();
  } finally {
    module.dispose();
  }
}

describe("#10178 — a whole program", { timeout: 120_000 }, () => {
  it.each([false, true])("loses the unread field: %s", async (isWholeProgram) => {
    const parsed = binaryen.parseText(MODULE);
    parsed.setFeatures(binaryen.Features.GC | binaryen.Features.ReferenceTypes);
    const { binary, optimized } = await optimizeBinaryAsync(new Uint8Array(parsed.emitBinary()), { isWholeProgram });
    parsed.dispose();
    expect(optimized).toBe(true);
    expect(textOf(binary)).toMatch(isWholeProgram ? /struct \(field (\(mut )?i32\)*\n/ : /\(ref null eq\)|eqref/);
    const { instance } = await WebAssembly.instantiate(binary as BufferSource);
    const { make, read } = instance.exports as { make(key: number): object; read(leaf: object): number };
    expect(read(make(42))).toBe(42);
  });

  it("asks Binaryen for it", () => {
    expect(optimizerArgs({ isWholeProgram: true })[0]).toBe("--closed-world");
    expect(optimizerArgs({})).not.toContain("--closed-world");
  });

  it.each([false, 3, 4] as const)("prints the same: optimize %s", async (optimize) => {
    const result = await compile(PROGRAM, { ir: true, fileName: "input.js", target: "standalone", optimize });
    expect(result.errors.filter(({ severity }) => severity === "error")).toEqual([]);
    const { instance } = await WebAssembly.instantiate(result.binary as BufferSource);
    expect(stdoutOf(instance.exports)).toBe("320 key,text,list\ntrue\n");
  });
});
