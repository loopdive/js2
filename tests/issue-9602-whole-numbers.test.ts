// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9602 — A comparison of whole numbers uses them as they are, and a character is read once.
import { describe, expect, it } from "vitest";
import { operateOnWords } from "../src/backend/wasmgc/program/word-operations.js";
import type { NeutralInstr } from "../src/wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../src/wasm/physical/module-reservations.js";
import { BACKENDS } from "./helpers/neutral-programs.js";
import { printsAsNode } from "./helpers/prepared-print-agreement.js";

const word = (index: number): NeutralInstr => ({ op: "local.get", index });
const convert: NeutralInstr = { op: "f64.convert_i32_s" };
const truncate: NeutralInstr = { op: "i32.trunc_sat_f64_s" };
const number = (value: number): NeutralInstr => ({ op: "f64.const", value });
const small = (value: number): NeutralInstr => ({ op: "i32.const", value });
const choice = (type: "i32" | "f64", then: NeutralInstr[], otherwise: NeutralInstr[]): NeutralInstr => ({
  op: "if",
  blockType: { kind: "val", type: { kind: type } },
  then,
  else: otherwise,
});

function rewritten(body: NeutralInstr[]): NeutralInstr[] {
  const type = { kind: "func", params: [{ kind: "i32" }, { kind: "i32" }], results: [{ kind: "i32" }] } as const;
  const fn = { name: "f", typeIdx: 0, locals: [], body, exported: false };
  const module = { types: [type], imports: [], functions: [fn], globals: [], exports: [], tables: [], memories: [] };
  return operateOnWords(module as unknown as PhysicalModuleStorage<NeutralInstr>).functions[0]!.body;
}

describe("#9602 the pass", () => {
  it.each<[string, NeutralInstr[], NeutralInstr[]]>([
    ["a conversion there and back", [word(0), convert, truncate], [word(0)]],
    [
      "a comparison of two",
      [word(0), convert, word(1), convert, { op: "f64.lt" }],
      [word(0), word(1), { op: "i32.lt_s" }],
    ],
    ["one with a constant", [word(0), convert, number(10), { op: "f64.eq" }], [word(0), small(10), { op: "i32.eq" }]],
    [
      "a choice of which one arm is NaN, for a conversion",
      [word(0), choice("f64", [word(1), convert], [number(NaN)]), truncate],
      [word(0), choice("i32", [word(1)], [small(0)])],
    ],
    ["a constant outside, for a conversion", [number(-1e20), truncate], [small(-(2 ** 31))]],
  ])("%s", (_, body, expected) => expect(rewritten(body)).toEqual(expected));

  it.each<[string, NeutralInstr[]]>([
    ["a fraction", [word(0), convert, number(0.5), { op: "f64.lt" }]],
    ["a constant past int32", [word(0), convert, number(2 ** 31), { op: "f64.lt" }]],
    ["NaN in a comparison", [word(0), choice("f64", [word(1), convert], [number(NaN)]), number(3), { op: "f64.ne" }]],
    ["an unsigned word", [word(0), { op: "f64.convert_i32_u" }, truncate]],
    [
      "an arm that leaves the choice with its number",
      [
        word(0),
        choice("f64", [number(1.5), word(1), { op: "br_if", depth: 0 }, { op: "drop" }, word(1), convert], [number(2)]),
        truncate,
      ],
    ],
  ])("leaves %s", (_, body) => expect(rewritten(body)).toEqual(body));
});

const TEXTS = `const texts = ["", "a", "a\\u{1F600}b", "\\uD83D", "\\uDE00", "\\uD83Dx", "\\uDE00\\uD83D", "\\u{10FFFF}", "\\uFFFF\\uD7FF\\uE000"];
const strings = [...texts, texts[2] + texts[3] + texts[4]];
`;

describe("#9602 programs", () => {
  it(
    "code points as node",
    () =>
      printsAsNode(
        TEXTS +
          `for (const s of strings) {
          const seen = [];
          for (let i = -1; i <= s.length; i++) seen.push(s.codePointAt(i), s.charCodeAt(i));
          print(seen.join() + " " + [...s].length + " " + s.isWellFormed() + " " + s.codePointAt(NaN) + " " + s.codePointAt(1e20));
        }`,
        BACKENDS,
      ),
    240_000,
  );

  it(
    "comparisons as node",
    () =>
      printsAsNode(
        `function all(a, b) { return [a < b, a <= b, a > b, a >= b, a == b, a != b, a === b].map(Number).join(""); }
      const values = [0, -0, 1, -1, 10, 97, 0.5, NaN, Infinity, 2147483647, -2147483648, 2147483648, 4294967295, "10", null, undefined];
      for (const a of values) print(values.map((b) => all(a, b)).join(" "));
      const s = "ab\\n"; let n = "";
      for (let i = 0; i < 5; i++) { const c = s.charCodeAt(i); n += c === 10 ? "n" : c !== c ? "-" : c < 98 ? "a" : c; n += s.length > i ? 1 : 0; }
      print(n);`,
        BACKENDS,
      ),
    240_000,
  );
});
