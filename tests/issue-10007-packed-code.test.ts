// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { type Instr, SOURCE_POS } from "../src/wasm/model/instructions.js";
import type { LoweredInstr } from "../src/wasm/model/neutral-instructions.js";
import { opNumber } from "../src/wasm/physical/operation-numbers.js";
import { PackedCode } from "../src/wasm/physical/packed-code.js";

const at = (line: number) => ({ file: "a.js", line, column: 0 });
const packedOnce = (body: LoweredInstr[]) => {
  const code = new PackedCode(true, 1);
  const list = code.pack(body);
  return { code, list, read: () => code.unpack(list, new Map()) };
};

describe("#10007 code in columns", () => {
  it("gives back every operand as it was", () => {
    const body: Instr[] = [
      { op: "i32.const", value: -5 },
      { op: "i32.const", value: 0xffffffff },
      { op: "i64.const", value: -(2n ** 63n) },
      { op: "f64.const", value: -0 },
      { op: "f64.const", value: 0.1 },
      { op: "f32.const", value: 0.1 },
      { op: "i32.load", align: 2, offset: 2 ** 31 },
      { op: "struct.get", typeIdx: 7, fieldIdx: 2 },
      { op: "br_table", targets: [0, 1], defaultDepth: 2 },
      { op: "block", blockType: { kind: "empty" }, body: [{ op: "nop" }] },
      { op: "return" },
    ];
    expect(packedOnce(body).read()).toEqual(body);
  });

  it("holds object operations as GC instructions", () => {
    expect(packedOnce([{ op: "record.get", type: 7, field: 2 }, { op: "object.null" }]).read()).toEqual([
      { op: "struct.get", typeIdx: 7, fieldIdx: 2 },
      { op: "ref.null", typeIdx: -18 },
    ]);
  });

  it("holds a shared list once, and refuses one that contains itself", () => {
    const shared: Instr[] = [{ op: "nop" }];
    const arms: Instr = { op: "if", blockType: { kind: "empty" }, then: shared, else: shared };
    const { code, read } = packedOnce([arms]);
    expect(code.lists).toBe(2);
    const [back] = read();
    expect(back).toEqual(arms);
    expect(back!.op === "if" && back.then === back.else).toBe(true);

    const cyclic: Instr[] = [];
    cyclic.push({ op: "block", blockType: { kind: "empty" }, body: cyclic });
    expect(() => packedOnce(cyclic)).toThrow("cyclic instruction-array graph");
  });

  it("puts new rows, at the position of the old one, into a list that keeps its number", () => {
    const inner: Instr[] = [
      { op: "global.get", index: 1, [SOURCE_POS]: at(1) },
      { op: "drop", [SOURCE_POS]: at(2) },
    ];
    const { code, read } = packedOnce([{ op: "block", blockType: { kind: "empty" }, body: inner }]);
    const global = opNumber("global.get");
    for (let list = 0; list < code.lists; list++)
      code.replaceRows(list, (row) =>
        code.op[row] === global
          ? [
              { op: "global.get", index: 9 },
              { op: "call", funcIdx: 3 },
            ]
          : undefined,
      );
    const [block] = read();
    const body = block!.op === "block" ? block.body : [];
    expect(body.map(({ op }) => op)).toEqual(["global.get", "call", "drop"]);
    expect(body[0]).toMatchObject({ index: 9 });
    expect(body.map((instr) => instr[SOURCE_POS]?.line)).toEqual([1, 1, 2]);
  });
});
