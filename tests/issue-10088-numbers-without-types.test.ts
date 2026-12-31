// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #10088 — every step of the compiler has to answer alike what is a number and what may be `undefined`, also for code
// that the type analysis sees no call of, and where it gives up, as it does on a very large program.
import { beforeAll, describe, expect, it, vi } from "vitest";
import { compile } from "../src/index.js";
import * as knownTypes from "../src/ir/analysis/object-flow/known-types.js";
import { itAnswersAsNode, itCompletesAsNode } from "./helpers/answers-as-node.js";

vi.mock("../src/ir/analysis/object-flow/known-types.js", { spy: true });

/** A script whose method `m` adds the number of an operator over `a`, an element without a type, to a local. */
const reader = (sum: string): string => `
  function Reader(bytes) { this.bytes = bytes; }
  Reader.prototype.m = function () { let r = 0, i = 0; while (true) { let a = this.bytes[i++]; r = ${sum}; if (i > 1) break; } return r; };
  globalThis.Reader = Reader;`;
/** The same, and what `m` answers for some bytes. */
const checkedReader = (sum: string, answers: Readonly<Record<string, string>>): string => `${reader(sum)}
  const answer = (...bytes) => { try { return String(new Reader(bytes).m()); } catch (error) { return error.name; } };
  const wanted = [${Object.entries(answers).map(([bytes, wanted]) => `[answer(${bytes}), "${wanted}"]`)}];
  for (const [answered, wants] of wanted) if (answered !== wants) throw new Error(answered);`;

const isUndefined = (value: string): string => `${value} === undefined ? "none" : ${value}`;

describe("#10088 a sum with the number of an operator over an untyped value", () => {
  itCompletesAsNode({
    "adds a masked number": checkedReader("r * 128 + (a & 127)", { "200, 5": "9221" }),
    "adds the right operand of a comma": checkedReader("1 + (0, a & 2)", { "1, 6": "3" }),
    "adds the number of an assignment": checkedReader("1 + (a &= 3)", { "1, 7": "4" }),
    "adds one of two numbers": checkedReader("1 + (a & 1 || a & 2)", { "1, 6": "3", "2, 5": "2" }),
    "adds a sum": checkedReader("1 + ((a & 1) + (a & 2))", { "1, 7": "4" }),
    "adds a string that one operand may be": checkedReader("1 + (a & 1 || a)", { "1, 'x'": "1x" }),
    "adds a product that may be a BigInt": checkedReader("1 + (a *= 2)", { "1, 7": "15", "2n, 3n": "TypeError" }),
  });
  it.each([
    "1 + (a & 127)",
    "1 + (0, a & 2)",
    "1 + (a &= 3)",
    "1 + (a & 1 || a & 2)",
    "1 + ((a & 1) + (a & 2))",
    "1 + (i += a & 1)",
  ])("compiles %s in a method that nothing calls", async (sum) => {
    const { success, errors } = await compile(reader(sum), {
      fileName: "script.js",
      ir: true,
      prefer: "quick-build",
    });
    expect({ success, errors }).toEqual({ success: true, errors: [] });
  });
});

describe("#10088 a program that the type analysis gives up on", () => {
  beforeAll(() => {
    vi.mocked(knownTypes.knownTypesWhile).mockReturnValue(undefined);
    vi.mocked(knownTypes.knownTypesInTime).mockReturnValue(undefined);
  });
  itAnswersAsNode([
    [
      "compares a parameter with undefined that is a number in every call",
      `function write(bits: any, value: any) { const v = value === void 0 ? 0 : value; return bits + v; }
       function other(value: any) { return value !== undefined; }
       export function run() { return [write(1, 2), write(3, NaN), other(0)].join(" "); }`,
      { run: [] },
    ],
    [
      "finds the undefined of a name",
      `function parameter(x: any) { return ${isUndefined("x")}; }
       function missing(x?: number) { return ${isUndefined("x")}; }
       function late(c: boolean) { var x; if (c) x = 1; return ${isUndefined("x")}; }
       function early() { const r = ${isUndefined("y")}; var y = 3; return r + y; }
       function element(a: number[], i: number) { let x = 0; x = a[i]; return ${isUndefined("x")}; }
       function erased() { const x = void 0; return ${isUndefined("x")}; }
       function loop(n: number) { let x: any = 5; for (let i = 0; i < n; i++) { if (x === undefined) return i; x = void 0; } return -1; }
       function unwritten() { let x: number; const read = () => x === undefined; const before = read(); x = 1; return before + "" + read(); }
       export function run() {
         return [parameter(1), parameter(undefined), missing(), missing(2), late(true), late(false), early(), element([1], 0),
           element([1], 4), erased(), loop(3), unwritten()].join(" ");
       }`,
      { run: [] },
    ],
  ]);
});
