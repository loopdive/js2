// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #10111: a loop that reads elements of arrays has a copy for its usual turns, which asks everything about a turn before its
 * first store, and what does not change once in front of the loop. The answers stay those of the JS engine.
 */
import { describe, expect, it } from "vitest";
import { annotateIr } from "../scripts/annotate-ir.mts";
import { engineAnswerOf, run } from "./helpers/sealed-programs.js";

/** The arrays are proven to hold numbers and holes only, so the loops read them as vectors. */
const SHOW = `
function show(v) { return v === 0 && 1 / v < 0 ? "-0" : String(v); }
function text(a) { if (!a) return "none"; var s = a.length + ":"; for (var i = 0; i < a.length && i < 20; i++) s += show(a[i]) + ","; return s; }
function Numbers(list) { this.array = new Array(); for (var i = 0; i < list.length; i++) this.array[i] = +list[i]; }
function numbers(list) { return new Numbers(list).array; }
function withHoles(list) { var a = numbers(list); a[a.length + 2] = 9; return a; }
`;

/** A program that calls `loop(a, b, n, i, j)` with arrays and starts, and shows what it leaves behind. */
interface Case {
  readonly loop: string;
  readonly calls: readonly string[];
  /** A test needs what the turn has stored, an arm as usual as the other stores something, or the turn makes an object. */
  readonly hasNoCopy?: true;
}

const A = "numbers([-2, -0.5, 1, 2.5, 4, 5.5, 7, 8.5])";
const B = "numbers([7, 6, 5, 4, 3, 2, 1, -0])";
const USUAL = `${A}, ${B}, 6, 0, 0`;
const STARTS = [
  "0, 0",
  "-1, 2",
  "0.5, 0",
  "-0, 1",
  "1073741822, 0",
  "1073741824, 0",
  "-1073741825, 0",
  "NaN, 0",
  "5, 0",
];
const EVERYWHERE = [
  ...STARTS.map((starts) => `${A}, ${B}, 6, ${starts}`),
  `null, ${B}, 0, 0, 0`,
  `null, ${B}, 3, 0, 0`,
  `${A}, undefined, 3, 0, 0`,
  `withHoles([1, 3, 4]), ${B}, 6, 0, 0`,
  `numbers([1, 2]), numbers([3]), 5, 0, 0`,
  `numbers([1, NaN, Infinity]), ${B}, 3, 0, 0`,
];

const LOOPS: Readonly<Record<string, Case>> = {
  "a sum of neighbours that is stored": {
    loop: "for (var k = 0; k < n; k++) { a[i] = (a[i] + a[i + 1]) * 0.5; ++i; }",
    calls: EVERYWHERE,
  },
  "two stores in a turn": {
    loop: "for (var k = 0; k < n; k++) { a[i] = b[j]; b[j] = a[i + 1]; i++; j++; }",
    calls: [...EVERYWHERE, "SAME, 6, 0, 1"],
  },
  "a read of what the turn has stored": {
    loop: "for (var k = 0; k < n; k++) { a[++i] = k; b[j++] = a[i] + a[i - 1]; }",
    calls: [...EVERYWHERE, "SAME, 5, 0, 1"],
  },
  "a stored number that says which element comes next": {
    loop: "for (var k = 0; k < n; k++) { a[i] = k + 1; i = b[a[i]] & 7; }",
    calls: [USUAL, "SAME, 6, 0, 0"],
    hasNoCopy: true,
  },
  "two differences that are taken away": {
    loop: "for (var k = 0; k < n; k++) { a[++i] -= 2 * (b[j + 1] - b[j]); b[i] -= a[++j]; }",
    calls: [...EVERYWHERE, "SAME, 5, 0, 0"],
  },
  "arms that change a variable": {
    loop: `var x, y = 1; for (var k = 0; k < n; k++) { x = k - a[i]; if (x < 0.5) x = 0.5; else if (x > 3) { y = y + x; x = 3; }
      b[j] = a[x | 0] * y; i++; j++; } a[0] = x; b[0] = y;`,
    calls: EVERYWHERE,
  },
  "an arm that writes a variable only sometimes": {
    loop: "var last; for (var k = 0; k < n; k++) { if (a[i] > b[j]) last = a[i]; i++; j++; } a[0] = last;",
    calls: EVERYWHERE,
  },
  "an arm that stores": {
    loop: "for (var k = 0; k < n; k++) { if (a[i] > 1) b[j] = a[i]; i++; j++; }",
    calls: EVERYWHERE,
    hasNoCopy: true,
  },
  "an array that ends the loop": {
    loop: "for (; a[i] < 5; i++) b[j++] = a[i];",
    calls: [USUAL, `numbers([1, 2]), ${B}, 0, 0, 0`, `null, ${B}, 0, 0, 0`],
  },
  "steps of two and backwards": {
    loop: "for (var k = n; k-- > 0; ) { a[i] = b[j] - a[k]; i += 2; j -= 1; }",
    calls: [USUAL, `${A}, ${B}, 4, 1, 7`, `${A}, ${B}, 3, 6, 2`],
  },
  "an array that grows": {
    loop: "for (var k = 0; k < n + 4; k++) { a[i] = b[j]; i++; j = k & 3; }",
    calls: EVERYWHERE,
  },
  "a length that is asked in each turn": {
    loop: "for (; i < a.length; i++) { a[i] = a[i] * 2 + b[0]; b[j] = a.length; }",
    calls: [USUAL, `numbers([]), ${B}, 0, 0, 0`, `numbers([1, 2]), numbers([]), 0, 0, 0`],
  },
  "a length of which only the low bits count": {
    loop: "for (var k = 0; k < n; k++) { b[j] = a[i] + (a.length & 1) * 10 + a[(a.length - 1) & k]; i++; j++; }",
    calls: EVERYWHERE,
  },
  "a loop in the loop": {
    loop: "for (var k = 0; k < n; k++) { for (var m = 0; m < 2; m++) a[i + m] = b[j] + m; i++; j = k & 3; }",
    calls: EVERYWHERE,
  },
  "an object made in each turn": {
    loop: "var o; for (var k = 0; k < n; k++) { o = { at: a[i] }; b[j] = o.at; i++; j++; } if (o) b[0] = o.at + 1;",
    calls: EVERYWHERE,
    hasNoCopy: true,
  },
  "a condition that asks what it has stored": {
    loop: "for (var k = 0; b[j] = a[i] + 1, b[j] < 6 && k < n; k++) { i++; j++; }",
    calls: EVERYWHERE,
    hasNoCopy: true,
  },
  "a condition with reads in an arm": {
    loop: "while (i < n && (a[i] > 0 || b[i] > 4) && a[i] < 7) { b[j++] = a[i++] + 1; } b[0] = j;",
    calls: [...EVERYWHERE, `${A}, ${B}, 6, 2, 0`],
  },
  "a condition that stores": {
    loop: "while (a[i] = b[i] + 1, ++i < n) j = i; b[0] = j;",
    calls: EVERYWHERE.filter((call) => !call.includes("-1073741825")),
  },
};

const callIn = (name: string, call: string): string =>
  call.startsWith("SAME, ")
    ? `(function (a) { return call_${name}(a, a, ${call.slice(6)}); })(${A})`
    : `call_${name}(${call})`;

const programOf = ({ loop, calls }: Case, name: string): string => `
function ${name}(a, b, n, i, j) { ${loop} return show(i) + "|" + show(j); }
function call_${name}(a, b, n, i, j) {
  var answer; try { answer = ${name}(a, b, n, i, j); } catch (e) { answer = e instanceof TypeError ? "TypeError" : "other"; }
  return answer + "|" + text(a) + "|" + text(b);
}
function p_${name}() { return [${calls.map((call) => callIn(name, call)).join(",\n")}].join("\\n"); }`;

const sourceOf = (
  cases: readonly Case[],
): string => `${SHOW}\n${cases.map((each, i) => programOf(each, `loop${i}`)).join("\n")}
function test() { return [${cases.map((_, i) => `p_loop${i}()`).join()}].join("\\n"); }`;

/** The loops without a copy. */
function withoutCopy(cases: readonly Case[]): readonly string[] {
  const ir = annotateIr("main.js", `${sourceOf(cases)}\nexport function start() { return test().length; }`);
  const loops = ir.split(/^function loop\d+/m).slice(1);
  const hasCopy = loops.map((each) => each.slice(0, each.indexOf("\nfunction call_")).includes("#turn"));
  return cases.filter((_, i) => !hasCopy[i]).map(({ loop }) => loop);
}

async function agree(cases: readonly Case[]): Promise<void> {
  const source = sourceOf(cases);
  const [answers, expected] = [(await run(source)).answer.split("\n"), engineAnswerOf(source).split("\n")];
  const calls = cases.flatMap(({ loop, calls: each }) => each.map((call) => `${loop} (${call})`));
  expect(answers.length).toBe(expected.length);
  expect(calls.filter((_, i) => answers[i] !== expected[i])).toEqual([]);
}

/** Loops of random reads and stores. The same seed gives the same ones. */
function randomLoops(count: number, seed: number): Case[] {
  let state = seed;
  const below = (n: number): number => {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    return (state >>> 8) % n;
  };
  const pick = <T>(of: readonly T[]): T => of[below(of.length)]!;
  const key = () =>
    pick(["i", "j", "k", "i + 1", "j - 1", "i + j", "(x | 0)", "(x & 3)", "(a.length - 1 & k)", "++i", "j++", "i * 2"]);
  const term = () =>
    pick([
      () => `a[${key()}]`,
      () => `b[${key()}]`,
      () => "x",
      () => "k",
      () => "(b.length & 3)",
      () => pick(["0.5", "2", "-1"]),
    ])();
  const sum = () => `${term()} ${pick(["+", "-", "*"])} ${term()}`;
  const store = () => `${pick(["a", "b"])}[${key()}] ${pick(["=", "=", "+=", "-="])} ${sum()};`;
  const step = () => `x = ${sum()};`;
  const statement = () =>
    pick([
      store,
      store,
      step,
      () => `if (x ${pick(["<", ">"])} ${term()}) ${pick([store, step])()}`,
      () => pick(["i++;", "j--;", "j += 2;"]),
    ])();
  return Array.from({ length: count }, () => {
    const head = pick(["for (var k = 0; k < n; k++)", "for (var k = n; k-- > 0; )", "for (var k = 1; k <= n; ++k)"]);
    return {
      loop: `var x = ${pick(["0", "1.5", "a[0]"])}; ${head} { ${Array.from({ length: 1 + below(5) }, statement).join(" ")} } b[0] = x;`,
      calls: [
        USUAL,
        `${A}, ${B}, ${below(9)}, ${below(4) - 1}, ${below(9) - 1}`,
        "SAME, 5, 1, 2",
        "SAME, 7, 0, 7",
        `withHoles([1, 3e9, 4]), ${A}, 6, 0, 1`,
      ],
    };
  });
}

describe("#10111 loops over plain arrays", { timeout: 240_000 }, () => {
  it.each(Object.keys(LOOPS))("answers what the JS engine does: %s", async (name) => {
    await agree([LOOPS[name]!]);
  });

  it("gives a copy to the loops that can have one", () => {
    const loops = Object.values(LOOPS);
    expect(withoutCopy(loops)).toEqual(loops.filter((each) => each.hasNoCopy).map(({ loop }) => loop));
  });

  it("agrees in random loops", async () => {
    const loops = randomLoops(60, 10111);
    expect(withoutCopy(loops).length).toBeLessThan(45);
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
