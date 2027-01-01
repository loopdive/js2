// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #10111: a loop that reads elements of arrays has a copy for its usual turns, which asks everything about a turn before its
 * first store, and what does not change once in front of the loop. The answers stay those of the JS engine.
 */
import { describe, expect, it } from "vitest";
import { annotateIr } from "../scripts/annotate-ir.mts";
import { A, agree, type ArrayCode, B, EVERYWHERE, randomArrayCode, USUAL, withoutCopy } from "./helpers/array-code.js";
import { engineAnswerOf, run } from "./helpers/sealed-programs.js";

/** In the slots of the copy. */
const COPY = "#turn";
const HEADS = ["for (var k = 0; k < n; k++)", "for (var k = n; k-- > 0; )", "for (var k = 1; k <= n; ++k)"];

/** `hasNoCopy`: a test needs what the turn has stored, an arm as usual as the other stores something, or the turn makes an object. */
const LOOPS: Readonly<Record<string, ArrayCode>> = {
  "a sum of neighbours that is stored": {
    code: "for (var k = 0; k < n; k++) { a[i] = (a[i] + a[i + 1]) * 0.5; ++i; }",
    calls: EVERYWHERE,
  },
  "two stores in a turn": {
    code: "for (var k = 0; k < n; k++) { a[i] = b[j]; b[j] = a[i + 1]; i++; j++; }",
    calls: [...EVERYWHERE, "SAME, 6, 0, 1"],
  },
  "a read of what the turn has stored": {
    code: "for (var k = 0; k < n; k++) { a[++i] = k; b[j++] = a[i] + a[i - 1]; }",
    calls: [...EVERYWHERE, "SAME, 5, 0, 1"],
  },
  "a stored number that says which element comes next": {
    code: "for (var k = 0; k < n; k++) { a[i] = k + 1; i = b[a[i]] & 7; }",
    calls: [USUAL, "SAME, 6, 0, 0"],
    hasNoCopy: true,
  },
  "two differences that are taken away": {
    code: "for (var k = 0; k < n; k++) { a[++i] -= 2 * (b[j + 1] - b[j]); b[i] -= a[++j]; }",
    calls: [...EVERYWHERE, "SAME, 5, 0, 0"],
  },
  "arms that change a variable": {
    code: `var x, y = 1; for (var k = 0; k < n; k++) { x = k - a[i]; if (x < 0.5) x = 0.5; else if (x > 3) { y = y + x; x = 3; }
      b[j] = a[x | 0] * y; i++; j++; } a[0] = x; b[0] = y;`,
    calls: EVERYWHERE,
  },
  "an arm that writes a variable only sometimes": {
    code: "var last; for (var k = 0; k < n; k++) { if (a[i] > b[j]) last = a[i]; i++; j++; } a[0] = last;",
    calls: EVERYWHERE,
  },
  "an arm that stores": {
    code: "for (var k = 0; k < n; k++) { if (a[i] > 1) b[j] = a[i]; i++; j++; }",
    calls: EVERYWHERE,
    hasNoCopy: true,
  },
  "an array that ends the loop": {
    code: "for (; a[i] < 5; i++) b[j++] = a[i];",
    calls: [USUAL, `numbers([1, 2]), ${B}, 0, 0, 0`, `null, ${B}, 0, 0, 0`],
  },
  "steps of two and backwards": {
    code: "for (var k = n; k-- > 0; ) { a[i] = b[j] - a[k]; i += 2; j -= 1; }",
    calls: [USUAL, `${A}, ${B}, 4, 1, 7`, `${A}, ${B}, 3, 6, 2`],
  },
  "an array that grows": {
    code: "for (var k = 0; k < n + 4; k++) { a[i] = b[j]; i++; j = k & 3; }",
    calls: EVERYWHERE,
  },
  "a length that is asked in each turn": {
    code: "for (; i < a.length; i++) { a[i] = a[i] * 2 + b[0]; b[j] = a.length; }",
    calls: [USUAL, `numbers([]), ${B}, 0, 0, 0`, `numbers([1, 2]), numbers([]), 0, 0, 0`],
  },
  "a length of which only the low bits count": {
    code: "for (var k = 0; k < n; k++) { b[j] = a[i] + (a.length & 1) * 10 + a[(a.length - 1) & k]; i++; j++; }",
    calls: EVERYWHERE,
  },
  "a loop in the loop": {
    code: "for (var k = 0; k < n; k++) { for (var m = 0; m < 2; m++) a[i + m] = b[j] + m; i++; j = k & 3; }",
    calls: EVERYWHERE,
  },
  "an object made in each turn": {
    code: "var o; for (var k = 0; k < n; k++) { o = { at: a[i] }; b[j] = o.at; i++; j++; } if (o) b[0] = o.at + 1;",
    calls: EVERYWHERE,
    hasNoCopy: true,
  },
  "a condition that asks what it has stored": {
    code: "for (var k = 0; b[j] = a[i] + 1, b[j] < 6 && k < n; k++) { i++; j++; }",
    calls: EVERYWHERE,
    hasNoCopy: true,
  },
  "a condition with reads in an arm": {
    code: "while (i < n && (a[i] > 0 || b[i] > 4) && a[i] < 7) { b[j++] = a[i++] + 1; } b[0] = j;",
    calls: [...EVERYWHERE, `${A}, ${B}, 6, 2, 0`],
  },
  "a condition that stores": {
    code: "while (a[i] = b[i] + 1, ++i < n) j = i; b[0] = j;",
    calls: EVERYWHERE.filter((call) => !call.includes("-1073741825")),
  },
};

describe("#10111 loops over plain arrays", { timeout: 240_000 }, () => {
  it.each(Object.keys(LOOPS))("answers what the JS engine does: %s", async (name) => {
    await agree([LOOPS[name]!]);
  });

  it("gives a copy to the loops that can have one", () => {
    const loops = Object.values(LOOPS);
    expect(withoutCopy(loops, COPY)).toEqual(loops.filter((each) => each.hasNoCopy).map(({ code }) => code));
  });

  it("agrees in random loops", async () => {
    const loops = randomArrayCode(60, 10111, (turn, pick) => `${pick(HEADS)} { ${turn} }`);
    expect(withoutCopy(loops, COPY).length).toBeLessThan(45);
    await agree(loops);
  });

  it.each([
    ["a number", "o.d[i] = o.e[k] * o.s; o.s = o.d[i] + 1;"],
    ["an array", "o.d[i] = o.e[k] + k; if (k == 2) o.d = o.e;"],
  ])("reads %s again that a turn puts into a field", async (_, turn) => {
    const source = `function Pair() {
        this.d = new Array(); this.e = new Array(); this.s = 1;
        for (var i = 0; i < 8; i++) { this.d[i] = i / 2; this.e[i] = 8 - i; }
      }
      function mix(o, n, i) { for (var k = 0; k < n; k++) { ${turn} i++; } return i; }
      function all(list) { var s = ""; for (var i = 0; i < list.length; i++) s += list[i] + ","; return s; }
      function test() { var o = new Pair(), i = mix(o, 6, 1); return [i, o.s, all(o.d), all(o.e)].join("|"); }`;
    expect(annotateIr("main.js", `${source}\nexport function start() { return test().length; }`)).toContain("k#turn");
    expect((await run(source)).answer).toBe(engineAnswerOf(source));
  });

  it("asks what does not change once, and has no call and no f64 index in a turn", () => {
    const ir = annotateIr(
      "main.js",
      `function Grid(n) {
        var x = new Array(n), y = new Array(n);
        for (var i = 0; i < n; i++) { x[i] = i; y[i] = i / 2; }
        function mix(a, b, width) { var at = 1, before = 0; for (var i = 1; i <= width; i++) before = a[at] = (b[at] + before + a[++at]) * 0.5; }
        this.go = function () { mix(x, y, n - 2); return x[3]; };
      }
      export function start() { return new Grid(9).go(); }`,
    );
    const turns = ir.slice(ir.indexOf("while.loop", ir.indexOf("function mix")));
    const turn = turns.slice(0, turns.indexOf("slot.write %", turns.indexOf("vec.set")));
    expect(turn).toContain("vec.get");
    expect(turn).toMatch(/i32 = (loop\.param name=|slot\.read \$)at#turn/);
    expect(turn).not.toMatch(/call |class\.get|vec\.len|is_null|trunc_sat|reinterpret/);
  });
});
