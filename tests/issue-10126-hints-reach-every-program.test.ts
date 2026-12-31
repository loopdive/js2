// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { applyStaticBranchHints } from "../src/emit/branch-hints.js";
import { WasmEncoder } from "../src/emit/encoder.js";
import { OPCODES } from "../src/emit/opcode-tables.js";
import { CodeWriter } from "../src/emit/instr-encoding.js";
import { compile } from "../src/index.js";
import { moduleToLlvm } from "../src/native/module-to-llvm.js";
import { codeImmediates } from "../src/wasm/code-immediates.js";
import { PackedCode } from "../src/wasm/physical/packed-code.js";
import { hintsOf } from "./helpers/branch-hint-modules.js";
import { assemble, nativeProgram, writtenInV8 } from "./native-helpers.js";

const VECTOR_PREFIX = 0xfd;
const vectorOperations = [...OPCODES].flatMap(([op, code]) =>
  Array.isArray(code) && code[0] === VECTOR_PREFIX ? [op] : [],
);

/** A code section with one function that holds `instructions`. */
const codeOf = (instructions: Uint8Array | readonly number[]): Uint8Array =>
  Uint8Array.from([1, instructions.length + 2, 0, ...instructions, 0x0b]);
const opcodesIn = (code: Uint8Array): number[] => {
  const seen: number[] = [];
  codeImmediates(code, (_, opcode) => seen.push(opcode));
  return seen;
};

describe("#10126 the decoder of finished code", () => {
  it.each(vectorOperations)("knows how long %s is", (op) => {
    const code = new WasmEncoder();
    // Read as instructions, these operands would be two `if`s and a call.
    const operands = { align: 2, offset: 0x10, lane: 1, bytes: new Uint8Array(16).fill(4) };
    const rows = new PackedCode(false);
    new CodeWriter(rows, code).write(rows.pack([{ op, ...operands } as never]));
    expect(opcodesIn(codeOf(code.finish()))).toEqual([VECTOR_PREFIX, 0x0b]);
  });

  it.each([
    ["a shuffle", [0x0d, ...Array(16).fill(4)]],
    ["a load of one lane", [0x54, 0, 4, 4]],
    ["a store of one lane", [0x5b, 3, 4, 4]],
    ["the last relaxed instruction", [0x93, 0x02]],
  ])("knows how long %s is, which js2 does not write by this table", (_, bytes) => {
    expect(opcodesIn(codeOf([VECTOR_PREFIX, ...bytes]))).toEqual([VECTOR_PREFIX, 0x0b]);
  });

  it("names what it does not know", () => {
    expect(() => opcodesIn(codeOf([VECTOR_PREFIX, 0x94, 0x02]))).toThrow("the opcode 0xfd 276 is not decoded");
  });
});

it("#10126: a program on linear memory with a regular expression has hints", { timeout: 120_000 }, async () => {
  const source = `export function run(text: string): number { return text.search(/<\\w+/); }`;
  const { binary, success } = await compile(source, { target: "linear", optimize: 3 });
  expect(success).toBe(true);
  const sections = WebAssembly.Module.customSections(
    new WebAssembly.Module(binary as BufferSource),
    "metadata.code.branch_hint",
  );
  expect(sections).toHaveLength(1);
});

describe("#10126 native programs", { timeout: 120_000 }, () => {
  // The import takes the first index of a function, and the locals stand between the start of the body and the code.
  const PROGRAM = `(module
    (import "wasi_snapshot_preview1" "fd_write" (func $write (param i32 i32 i32 i32) (result i32)))
    (memory (export "memory") 1)
    (data (i32.const 0) "\\10\\00\\00\\00\\01\\00\\00\\00")
    (func $say (param $letter i32)
      (i32.store8 (i32.const 16) (local.get $letter))
      (drop (call $write (i32.const 1) (i32.const 0) (i32.const 1) (i32.const 8))))
    (func $hinted (param $n i32) (result i32) (local $a i64) (local $b i32)
      (if (local.get $n) (then (local.set $b (i32.const 65))) (else (unreachable)))
      (if (i32.gt_s (local.get $n) (i32.const 9)) (then (unreachable)))
      (block $out
        (br_if $out (i32.eq (local.get $n) (local.get $b)))
        (local.set $b (i32.add (local.get $b) (local.get $n))))
      (local.get $b))
    (func (export "_start")
      (call $say (call $hinted (i32.const 1)))
      (call $say (call $hinted (i32.const 2)))))`;

  const hintsIn = (llvm: string) =>
    llvm
      .split(/^(?=define )/m)
      .flatMap((fn) => (/br i1 .*%T/.test(fn) ? fn.match(/br i1 .*/g)! : []))
      .map((line) => /!prof.*/.exec(line)?.[0]);

  it("preserve the direction of static hints with moderate odds in native code", async () => {
    const plain = await assemble(PROGRAM);
    const hinted = applyStaticBranchHints(plain).binary;
    expect(hintsOf(hinted)).toEqual([[2, 1, 0, 0]]);
    expect(hintsIn(moduleToLlvm(plain))).toEqual(Array(3).fill(undefined));
    const llvm = moduleToLlvm(hinted);
    expect(hintsIn(llvm)).toEqual(["!prof !3", "!prof !0", "!prof !0"]);
    expect(llvm).toContain('!0 = !{!"branch_weights", i32 1, i32 16}');
    expect(llvm).toContain('!3 = !{!"branch_weights", i32 16, i32 1}');
  });

  it("give the same answers with the hints", async () => {
    const hinted = applyStaticBranchHints(await assemble(PROGRAM)).binary;
    const program = nativeProgram(hinted);
    const { stdout, stderr } = program.run();
    program.remove();
    expect(stderr).toBe("");
    expect(String(stdout)).toBe("BC");
    expect(String(writtenInV8(hinted))).toBe("BC");
  });
});
