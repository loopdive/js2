// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) Whether the answers depend on how a program is spelled (`scripts/lib/value-census/spellings.mts`): the
// instances of a class get the same answers in the three spellings that the bundles of "Are We Fast Yet" have, and
// what a class has itself does not yet, where a function makes the class.
import { describe, expect, it } from "vitest";
import { sameAnswers, spellingSaid } from "../scripts/lib/value-census/spellings.mts";
import { analysisOf, observed, rowAt, SLOW, said } from "./helpers/value-census.js";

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

describe("#10777 the answers in each spelling of a program", () => {
  it(
    "are the same for the instances of a class, and hold in each",
    async () => {
      const [declared, expressed, wrapped] = await analysedSpellings(spellingsOf());
      const answers = said(declared!.rows);
      expect(answers).toContain("this.side = side: direct field");
      expect(answers).toContain("shapes[i].area(): direct target");
      for (const other of [expressed!, wrapped!]) {
        const compared = sameAnswers(declared!.rows, other.rows);
        expect(compared).toMatchObject({ pairs: answers.length, unpaired: 0, unreached: 0, different: [] });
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
      expect(sameAnswers(declared!.rows, expressed!.rows)).toMatchObject({ unpaired: 0, different: [] });
      // The analysis does not know that the function runs once (#10773): its class and the prototype are many to it.
      const { different, unpaired } = sameAnswers(declared!.rows, wrapped!.rows);
      expect(unpaired).toBe(0);
      const texts = different.map((line) => line.replace(/^\S+ (.*): direct .*, and at \S+: (\w+) .*$/, "$1: $2"));
      expect(texts.sort()).toEqual([
        "Shape.count = 2: closed",
        "Shape.count: closed",
        'Shape.prototype.kind = "shape": closed',
        "Shape.prototype: closed",
        "shapes[0].kind: closed",
      ]);
      expect(spellingSaid(sameAnswers(declared!.rows, wrapped!.rows), ["declared", "wrapped"]).failure).toBe(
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
      unpaired: 1,
      unreached: 1,
      different: ["a:2 p.x: direct field, and at b:6: closed no layout"],
      codeDiffers: 1,
    });
    expect(spellingSaid(compared, ["one.js", "other.js"])).toEqual({
      head:
        "other.js against one.js: 4 places paired by their text, 1 without a pair; 1 with another answer, " +
        "1 that only one spelling gets to, 1 where the finished code proves only one of the two",
      failure: "1 places of other.js have another answer than in one.js",
    });
    // A text that the two do not have equally often has no pair, and two spellings with no pair show nothing.
    expect(sameAnswers(first, second.slice(1))).toMatchObject({ pairs: 2, unpaired: 3 });
    const apart = sameAnswers(first.slice(2, 3), second.slice(2, 3));
    expect(apart).toMatchObject({ pairs: 0, unpaired: 1, different: [] });
    expect(spellingSaid(apart, ["one.js", "other.js"]).failure).toBe(
      "no place of other.js is paired with one of one.js",
    );
    expect(spellingSaid(sameAnswers(first, first), ["one.js", "other.js"]).failure).toBeUndefined();
  });
});
