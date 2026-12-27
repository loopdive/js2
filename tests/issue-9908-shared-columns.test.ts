// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9908 — the columns of a function are views on larger buffers, and a pass can add instructions to them.
import { describe, expect, it } from "vitest";
import { asAllocSiteId, asBlockId, asValueId, irVal, type IrFunction, type IrInstr } from "../src/ir/nodes.js";
import {
  addBufferInFront,
  appendTo,
  changeInstruction,
  copyInstruction,
  insertInFront,
  rewriteInstructions,
} from "../src/ir/packed/edits.js";
import { FixedParts } from "../src/ir/packed/fixed-parts.js";
import { NONE } from "../src/ir/packed/packed-function.js";
import { readFunction } from "../src/ir/packed/read-function.js";
import { unpackFunction } from "../src/ir/packed/unpack-function.js";
import { claimWords, withRows } from "../src/shared/contracts/word-memory.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";

const identities = createTestIrFunctionIdentityFactory("issue-9908");
const F64 = irVal({ kind: "f64" });
const v = asValueId;

const sum = (id: number, lhs: number, rhs: number): IrInstr => ({
  kind: "binary",
  op: "f64.add",
  lhs: v(lhs),
  rhs: v(rhs),
  result: v(id),
  resultType: F64,
});

/** `f(p)` that returns the last of `instrs`. */
const functionOf = (instrs: IrInstr[]): IrFunction => ({
  ...identities.next("f"),
  params: [{ value: v(0), type: F64, name: "p" }],
  resultTypes: [F64],
  exported: true,
  valueCount: instrs.length + 1,
  blocks: [
    {
      id: asBlockId(0),
      blockArgs: [],
      blockArgTypes: [],
      instrs,
      terminator: { kind: "return", values: [instrs.at(-1)!.result!] },
    },
  ],
});

describe("the memory of columns", () => {
  it("gives out zeroed room that starts at a multiple of 16 bytes and overlaps no other", () => {
    const rooms = [5, 1, 600_000, 16, 3].map((count) => claimWords(count).fill(count));
    for (const [index, count] of [5, 1, 600_000, 16, 3].entries()) {
      expect(rooms[index]).toHaveLength(count);
      expect(rooms[index]!.byteOffset % 16).toBe(0);
      expect(rooms[index]!.every((word) => word === count)).toBe(true);
    }
    expect([...claimWords(7)]).toEqual(new Array(7).fill(0));
  });

  it("holds no buffer for a column without rows", () => {
    expect(claimWords(0).buffer.byteLength).toBe(0);
  });

  it("keeps what columns hold when they get more rows", () => {
    const [one, other] = withRows([Int32Array.of(1, 2, 3), Int32Array.of(4, 5, 6)], 6);
    expect([[...one], [...other]]).toEqual([
      [1, 2, 3, 0, 0, 0],
      [4, 5, 6, 0, 0, 0],
    ]);
    expect(other.byteOffset % 16).toBe(0);
  });
});

describe("a pass on columns", () => {
  it("adds more instructions than there was room for", () => {
    const fn = functionOf([sum(1, 0, 0), sum(2, 1, 0)]);
    const packed = readFunction(fn, new FixedParts());
    rewriteInstructions(packed, (instr, out) => {
      for (let copy = 0; copy < 50; copy++) out.add(copyInstruction(packed, instr, packed.newValue()));
      out.add(instr);
    });
    const after = unpackFunction(packed);
    const copies = (from: number, lhs: number) => Array.from({ length: 50 }, (_, copy) => sum(from + copy, lhs, 0));
    expect(after.blocks[0]!.instrs).toEqual([...copies(3, 0), sum(1, 0, 0), ...copies(53, 1), sum(2, 1, 0)]);
    expect(after.valueCount).toBe(103);
    expect(after.blocks[0]!.instrs[50]).toBe(fn.blocks[0]!.instrs[0]);
  });

  it("gives a copy no part in the allocation of its original", () => {
    const text: IrInstr = { kind: "string.const", value: "a", result: v(1), resultType: { kind: "string" } };
    const original = { ...text, alloc: asAllocSiteId(7) };
    const packed = readFunction(functionOf([original]), new FixedParts());
    rewriteInstructions(packed, (instr, out) => {
      out.add(instr);
      out.add(copyInstruction(packed, instr, packed.newValue()));
    });
    expect(unpackFunction(packed).blocks[0]!.instrs).toStrictEqual([original, { ...text, result: 2 }]);
  });

  it("leaves instructions out", () => {
    const packed = readFunction(functionOf([sum(1, 0, 0), sum(2, 0, 0)]), new FixedParts());
    rewriteInstructions(packed, (instr, out) => {
      if (packed.result[instr] === 2) out.add(instr);
    });
    expect(unpackFunction(packed).blocks[0]!.instrs).toEqual([sum(2, 0, 0)]);
  });

  /** `while (p) {}`, whose condition computes `p + p`. */
  const loop = (body: IrInstr[]): IrInstr => ({
    kind: "while.loop",
    cond: [sum(1, 0, 0)],
    condValue: v(1),
    body,
    result: null,
    resultType: null,
  });

  it("changes what an instruction says and keeps what is inside of it", () => {
    const packed = readFunction(functionOf([loop([sum(2, 0, 0)]), sum(3, 0, 0)]), new FixedParts());
    const [place] = packed.inOrder();
    const param: IrInstr = { kind: "loop.param", name: "n", result: v(4), resultType: F64 };
    addBufferInFront(packed, place!);
    changeInstruction(packed, place!, { ...loop([]), params: [], inits: [v(0)], nexts: [v(2)] } as IrInstr);
    appendTo(packed, packed.buffers[place!]!, [param]);
    appendTo(packed, packed.buffers[place!]! + 2, [sum(5, 4, 0)]);
    expect(unpackFunction(packed).blocks[0]!.instrs[0]).toEqual({
      ...loop([sum(2, 0, 0), sum(5, 4, 0)]),
      params: [param],
      inits: [v(0)],
      nexts: [v(2)],
    });
  });

  it("has room for the value that a changed instruction answers from then on", () => {
    const packed = readFunction(functionOf([sum(1, 0, 0)]), new FixedParts());
    changeInstruction(packed, 0, sum(9, 0, 0));
    expect(packed.valueRange).toBe(10);
  });

  it("puts instructions in front of others, in nested buffers too", () => {
    const inner = sum(2, 0, 0);
    const outer = loop([inner]);
    const packed = readFunction(functionOf([outer, sum(3, 0, 0)]), new FixedParts());
    const added = new Map<IrInstr, IrInstr[]>([
      [inner, [sum(4, 0, 0), sum(5, 4, 0)]],
      [outer, [sum(6, 0, 0)]],
    ]);
    insertInFront(packed, added);
    expect(unpackFunction(packed).blocks[0]!.instrs).toEqual([
      sum(6, 0, 0),
      loop([sum(4, 0, 0), sum(5, 4, 0), inner]),
      sum(3, 0, 0),
    ]);
    expect([...packed.inOrder()].map((instr) => packed.result[instr])).toEqual([6, NONE, 1, 4, 5, 2, 3]);
  });
});
