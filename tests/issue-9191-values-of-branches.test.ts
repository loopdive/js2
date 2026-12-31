// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9191) An `if` that writes a number slot gives its value instead. */
import { describe, expect, it } from "vitest";
import {
  forEachInstrDeep,
  type IrFunction,
  type IrInstr,
  type IrInstrIf,
  type IrInstrWhileLoop,
} from "../src/ir/nodes.js";
import { verifyIrFunction } from "../src/ir/verify.js";
import { slotsToValues } from "../src/ir/passes/slots-to-values.js";
import { expected, runAll } from "./helpers/number-vector-programs.js";
import { F64, bin, fn, ifStmt, jump, num, read, whileLoop, write } from "./helpers/slot-ir.js";

function rewritten(f: IrFunction) {
  const result = slotsToValues(f);
  expect(verifyIrFunction(result)).toEqual([]);
  const instrs: IrInstr[] = [];
  forEachInstrDeep({ kind: "labeled.block", body: result.blocks[0]!.instrs } as never, (instr) => instrs.push(instr));
  const slotsUsed = instrs.flatMap((instr) =>
    instr.kind === "slot.read" || instr.kind === "slot.write" ? [instr.slotIndex] : [],
  );
  const ifs = instrs.filter((instr): instr is IrInstrIf => instr.kind === "if");
  return { instrs, ifs, slotsUsed: [...new Set(slotsUsed)], slots: result.slots };
}

const TEST = bin(80, "f64.lt", 90, 90);
const SET_5 = [num(1, 5), write(1)];
const SET_6 = [num(2, 6), write(2)];
/** Uses what the slot holds in the end. */
const USE = [read(30), bin(31, "f64.add", 30, 90)];

describe("#9191 values of branches", () => {
  it.each([
    ["the value before it, where one arm writes", [...SET_5, ifStmt(80, SET_6)], [2, 1]],
    ["the values of both arms", [ifStmt(80, SET_5, SET_6)], [1, 2]],
  ])("an `if` gives %s", (_, instrs, [thenValue, elseValue]) => {
    const { instrs: all, ifs, slots } = rewritten(fn([TEST, ...instrs, ...USE]));
    expect(ifs).toEqual([expect.objectContaining({ thenValue, elseValue, resultType: F64 })]);
    expect(all.at(-1)).toMatchObject({ lhs: ifs[0]!.result });
    expect(slots).toBeUndefined();
  });

  it("an `if` inside an arm gives the value of the arm", () => {
    const { ifs } = rewritten(fn([TEST, ...SET_5, ifStmt(80, [ifStmt(80, SET_6)]), ...USE]));
    const [outer, inner] = ifs;
    expect(outer).toMatchObject({ thenValue: inner!.result, elseValue: 1 });
  });

  it("a loop carries the value of an `if` to its next pass", () => {
    const step = [num(21, 1), bin(22, "f64.add", 20, 21), write(22)];
    const body = [read(20), ifStmt(4, step)];
    const { instrs, ifs, slots } = rewritten(
      fn([num(1, 0), write(1), whileLoop([read(2), num(3, 9), bin(4, "f64.lt", 2, 3)], 4, body)]),
    );
    const loop = instrs.find((instr): instr is IrInstrWhileLoop => instr.kind === "while.loop")!;
    expect(loop.nexts).toEqual([ifs[0]!.result]);
    expect(ifs[0]).toMatchObject({ thenValue: 22, elseValue: loop.params![0]!.result });
    expect(slots).toBeUndefined();
  });

  it("an `if` that nobody asks for the value stays a statement", () => {
    expect(rewritten(fn([TEST, ...SET_5, ifStmt(80, SET_6)])).ifs).toEqual([]);
  });

  it("of two slots that one `if` writes, one stays", () => {
    const both = [...SET_6, write(2, 1)];
    const { ifs, slotsUsed } = rewritten(
      fn([TEST, ...SET_5, write(1, 1), ifStmt(80, both), ...USE, read(32, 1), bin(33, "f64.add", 32, 31)], 2),
    );
    expect(ifs).toHaveLength(1);
    expect(slotsUsed).toEqual([1]);
  });

  it("leaves a slot whose values meet behind a jump", () => {
    const f = fn([
      num(5, 0),
      write(5),
      whileLoop([], 90, [TEST, ifStmt(80, [...SET_5, jump("continue")]), ...SET_6]),
      ...USE,
    ]);
    expect(slotsToValues(f)).toBe(f);
  });
});

const PROGRAMS: Readonly<Record<string, string>> = {
  maximum: "let m = -1; for (let i = 0; i < 20; i++) { const v = (i * 7) % 11; if (v > m) m = v; } return m;",
  bothArms: "let s = 0; for (let i = 0; i < 20; i++) { if (i & 1) s += i; else s -= 0.5; } return s;",
  chain:
    "let s = 0; for (let i = 0; i < 20; i++) { if (i < 5) s += 1; else if (i < 9) s *= 2; else if (i & 1) s -= 3; } return s;",
  counterInArm:
    "let i = 0; let n = 0; while (i < 40) { if (i % 3 === 0) { i += 2; } else { i++; } n++; } return n * 100 + i;",
  two: "let at = -1; let m = -1; for (let i = 0; i < 20; i++) { const v = (i * 7) % 11; if (v > m) { m = v; at = i; } } return m * 100 + at;",
  swapInArm:
    "let a = 1; let b = 20; for (let i = 0; i < 9; i++) { if (a < b) { const t = a; a = b; b = t + 3; } } return a * 100 + b;",
  leavingArm:
    "let s = 0; for (let i = 0; i < 20; i++) { if (i === 4) { s = 50; continue; } if (i > 9) { s += 1; break; } s += i; } return s;",
  loopInArm:
    "let s = 1; for (let i = 0; i < 6; i++) { if (i > 2) { for (let j = 0; j < i; j++) if (j !== 2) s += j; } else s = s * 2; } return s;",
  readBefore:
    "let s = 3; let r = 0; for (let i = 0; i < 5; i++) { r = r * 2 + s; if (i > 1) s = i; } return r * 10 + s;",
  negativeZero: "let z = 0; for (let i = 0; i < 3; i++) if (i !== 1) z = -z; else z = z * -1; return 1 / z;",
};

describe("#9191 programs", () => {
  const rows = (row: string): string => `let s = 0; ${row.repeat(800)} return s;`;
  const bodies = {
    ...PROGRAMS,
    longRow: rows("if (s < 900) s = s + 0.5;"),
    longRowOfArms: rows("if (s > 900) s = 1; else s = s + 0.5;"),
  };
  const source = Object.entries(bodies)
    .map(([name, body]) => `export function ${name}() { ${body} }`)
    .join("\n");
  const names = Object.keys(bodies);
  it.each(["standalone", "linear"] as const)("answer what the JS engine does on %s", async (target) => {
    const { values } = await runAll(source, names, target);
    expect(values).toEqual(names.map((name) => expected(source, name)));
  });
});
