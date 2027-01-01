// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) Whether the answers depend on how a program is spelled (`scripts/lib/value-census/spellings.mts`): the
// instances of a class get the same answers in the three spellings that the bundles of "Are We Fast Yet" have, and
// what a class has itself does not yet, where a function makes the class.
import { describe, expect, it } from "vitest";
import { spellingSaid, unpairedLines } from "../scripts/lib/value-census/checks.mts";
import { sameAnswers } from "../scripts/lib/value-census/spellings.mts";
import { analysed, analysisOf, observed, rowAt, SLOW, said } from "./helpers/value-census.js";

const USES = `
export function run(reps: number): number {
  var shapes = [new Square("a", 2), new Square("b", 3)];
  var total = 0;
  for (var r = 0; r < reps; r++) for (var i = 0; i < shapes.length; i++) total += shapes[i].area() + shapes[i].name.length;
  return total + USED;
}
`;
const CLASSES = `
class Shape { constructor(name) { this.name = name; } area() { return 0; } }
OWN
class Square extends Shape { constructor(name, side) { super(name); this.side = side; } area() { return this.side * this.side; } }
`;

/** `own`: what the class gets itself, and `used`: an expression that reads it. */
function spellingsOf(own = "", used = "0"): { declared: string; expressed: string; wrapped: string } {
  const classes = CLASSES.replace("OWN", own);
  const uses = USES.replace("USED", used);
  const asExpressions = classes.replace(/class (\w+)/g, "var $1 = class").replace(/\}\n/g, "};\n");
  return {
    declared: `${classes}${uses}`,
    expressed: `${asExpressions}${uses}`,
    wrapped: `
var __commonJS = (cb, mod) => function __require() { return mod || (0, cb[Object.keys(cb)[0]])((mod = { exports: {} }).exports, mod), mod.exports; };
var require_shapes = __commonJS({ "shapes.js"(exports, module) {${classes}module.exports = { Square, Shape };
} });
var { Square, Shape } = require_shapes();
${uses}`,
  };
}

const analysedSpellings = async (spellings: ReturnType<typeof spellingsOf>) =>
  (await observed(Object.values(spellings))).map(analysisOf);

/** The operations of the wrapper itself, which the other spellings do not have. */
const WRAPPER = [
  "mod || (0, cb[Object.keys(cb)[0]])((mod = { exports: {} }).exports, mo",
  "(0, cb[Object.keys(cb)[0]])((mod = { exports: {} }).exports, mod)",
  "cb[Object.keys(cb)[0]]",
  "Object.keys(cb)[0]",
  "Object.keys(cb)",
  "(mod = { exports: {} }).exports",
  "mod.exports",
  '__commonJS({ "shapes.js"(exports, module) { class Shape { constructor(',
  "module.exports = { Square, Shape }",
  "var { Square, Shape } = require_shapes()",
  "require_shapes()",
];

/** The rows of each spelling without a pair, by their texts. */
const unpairedIn = ({ unpaired }: ReturnType<typeof sameAnswers>): string[][] =>
  unpaired.map((lines) => lines.map((line) => line.replace(/^\S+ /, "")));

describe("#10777 the answers in each spelling of a program", () => {
  it(
    "are the same for the instances of a class, and hold in each",
    async () => {
      const [declared, expressed, wrapped] = await analysedSpellings(spellingsOf());
      const answers = said(declared!.rows);
      expect(answers).toContain("this.side = side: direct field");
      expect(answers).toContain("shapes[i].area(): direct target");
      // Every place of the first spelling has its pair, and the wrapper adds its own.
      for (const [other, added] of [[expressed!, []] as const, [wrapped!, WRAPPER] as const]) {
        const compared = sameAnswers(declared!.rows, other.rows);
        expect(compared).toMatchObject({ pairs: answers.length, unreached: 0, different: [] });
        expect(unpairedIn(compared)).toEqual([[], added]);
        expect(spellingSaid(compared, ["declared", "other"]).failure).toBeUndefined();
      }
      for (const each of [declared!, expressed!, wrapped!]) {
        expect(each.run()).toMatchObject({ wrong: [], errors: [] });
        expect(each.compare().different).toEqual([]);
      }
    },
    SLOW,
  );

  it(
    "differ for what a class has itself, where a function makes the class",
    async () => {
      const own = 'Shape.count = 2;\nShape.prototype.kind = "shape";';
      const spellings = spellingsOf(own, "Shape.count + shapes[0].kind.length");
      const [declared, expressed, wrapped] = await analysedSpellings(spellings);
      expect(sameAnswers(declared!.rows, expressed!.rows)).toMatchObject({ unpaired: [[], []], different: [] });
      // The analysis does not know that the function runs once (#10773): its class and the prototype are many to it.
      const inWrapper = sameAnswers(declared!.rows, wrapped!.rows);
      expect(unpairedIn(inWrapper)).toEqual([[], WRAPPER]);
      const { different } = inWrapper;
      const texts = different.map((line) => line.replace(/^\S+ (.*): direct .*, and at \S+: (\w+) .*$/, "$1: $2"));
      expect(texts.sort()).toEqual([
        "Shape.count = 2: closed",
        "Shape.count: closed",
        'Shape.prototype.kind = "shape": closed',
        "Shape.prototype: closed",
        "shapes[0].kind: closed",
      ]);
      expect(spellingSaid(inWrapper, ["declared", "wrapped"]).failure).toBe(
        "5 places of wrapped have another answer than in declared",
      );
      for (const each of [declared!, expressed!, wrapped!]) expect(each.run()).toMatchObject({ wrong: [], errors: [] });
    },
    SLOW,
  );

  it("are paired by the text of their places, with the places that one spelling does not get to counted apart", () => {
    const first = [
      rowAt("a:1", "p.x", "direct", "proven"),
      rowAt("a:2", "p.x", "direct", "proven"),
      rowAt("a:3", "q()", "direct", "proven"),
      rowAt("a:4", "s.z", "direct", "removed"),
      rowAt("a:5", "t.u", "direct", "proven"),
    ];
    const second = [
      rowAt("b:5", "p.x", "direct", "dynamic"),
      rowAt("b:6", "p.x", "closed", "proven"),
      rowAt("b:7", "r.y", "direct", "proven"),
      rowAt("b:8", "s.z", "direct", "proven"),
      rowAt("b:9", "t.u", "unreached", "proven"),
    ];
    // The code proves `p.x` at a:1 and not at b:5. It has no `s.z` at a:4, so that pair says nothing of the code.
    const compared = sameAnswers(first, second);
    expect(compared).toEqual({
      pairs: 4,
      unpaired: [["a:3 q()"], ["b:7 r.y"]],
      unreached: 1,
      different: ["a:2 p.x: direct field, and at b:6: closed no layout"],
      codeDiffers: 1,
    });
    const names = ["one.js", "other.js"] as const;
    expect(spellingSaid(compared, names)).toEqual({
      lines: [
        "other.js against one.js: 4 places paired by their text, 1 of one.js and 1 of other.js without a pair; " +
          "1 with another answer, 1 that only one spelling gets to, 1 where the finished code proves only one of the two",
        "  a:2 p.x: direct field, and at b:6: closed no layout",
      ],
      failure: "1 places of other.js have another answer than in one.js",
    });
    expect(unpairedLines(compared, names)).toEqual([
      "places of one.js without a pair",
      "  a:3 q()",
      "places of other.js without a pair",
      "  b:7 r.y",
    ]);
    // A text that the two do not have equally often has no pair in either, and two spellings with no pair show nothing.
    expect(sameAnswers(first, second.slice(1)).unpaired).toEqual([
      ["a:1 p.x", "a:2 p.x", "a:3 q()"],
      ["b:6 p.x", "b:7 r.y"],
    ]);
    const apart = sameAnswers(first.slice(2, 3), second.slice(2, 3));
    expect(apart).toMatchObject({ pairs: 0, unpaired: [["a:3 q()"], ["b:7 r.y"]], different: [] });
    expect(spellingSaid(apart, names).failure).toBe("no place of other.js is paired with one of one.js");
    expect(spellingSaid(sameAnswers(first, first), names).failure).toBeUndefined();
  });

  it(
    "are paired by the whole text of a place, of which a table shows the start",
    async () => {
      // Two calls, and their sum, that are alike for more than the table shows of them.
      const start = "sum(1000000, 2000000, 3000000, 4000000, 5000000, 6000000, 7000000, 8000000";
      const { rows } = await analysed(`
function Point(x) { this.x = x; }
function sum(...parts) { var total = 0; for (var part of parts) total += part; return total; }
export function run(reps: number): number { var p = new Point(reps); return ${start}, p.x) + ${start}, 1); }
`);
      const alike = rows.filter(({ text }) => start.startsWith(text));
      expect(new Set(alike.map(({ text }) => text))).toEqual(new Set([start.slice(0, 70)]));
      expect(new Set(alike.map(({ whole }) => whole)).size).toBe(3);
      // However the text is broken into lines, it is the same one.
      const broken = await analysed(`
function Point(x) { this.x = x; }
function sum(...parts) { var total = 0; for (var part of parts) total += part; return total; }
export function run(reps: number): number {
  var p = new Point(reps);
  return ${start},
    p.x) + ${start},   1);
}
`);
      expect(sameAnswers(rows, broken.rows)).toMatchObject({ pairs: rows.length, unpaired: [[], []], different: [] });
      // By the start alone, the three would be one text in each, paired in the order of the rows: a call with the sum.
      const swapped = [...broken.rows].reverse();
      expect(sameAnswers(rows, swapped)).toMatchObject({ pairs: rows.length, unpaired: [[], []], different: [] });
    },
    SLOW,
  );
});
