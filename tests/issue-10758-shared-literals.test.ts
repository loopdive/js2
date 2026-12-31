// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #10758: a literal of numbers whose arrays nothing changes or compares makes one array for all its runs. */
import { describe, expect, it } from "vitest";
import { compiled, engineAnswerOf, run } from "./helpers/sealed-programs.js";

const program = (body: string): string => `
function Leaf(list) { this.list = list; this.next = null; }
function show(v) { return v === 0 && 1 / v < 0 ? "-0" : String(v); }
function test() { var out = []; ${body} return out.join("|"); }`;

/** How many times it runs is what tells one array from several. */
const twice = (literal: string, rest: string): string =>
  `var made = []; for (var i = 0; i < 2; i++) made.push(new Leaf(${literal})); var a = made[0].list, b = made[1].list; ${rest}`;

const SHARED: Readonly<Record<string, string>> = {
  "integers that are read": twice("[3, 1, 4]", "out.push(a[0], b[2], a[3], a[-1], a.length + b.length);"),
  "fractions, -0 and a number past int32": twice(
    "[1.5, -0, -2.25, 1e300, 2147483648]",
    "for (var k = 0; k < 6; k++) out.push(show(a[k]), show(b[k]));",
  ),
  "a comparison with null": twice("[3, 1]", "out.push(a === null, null == b, !a, a[0]);"),
  "a literal in a loop": `var s = 0; for (var i = 0; i < 9; i++) { var t = new Leaf([3, 1, 4]).list; for (var k = 0; k < 3; k++) s = s * 3 + t[(k + i) % 3]; } out.push(s);`,
};

const MADE_EACH_TIME: Readonly<Record<string, string>> = {
  "arrays that `===` compares": twice("[3, 1]", "out.push(a === b, a !== b, a === a);"),
  "arrays that `==` compares": twice("[3, 1]", "out.push(a == b, a != b, a == a);"),
  "arrays that `indexOf` looks for": twice("[3, 1]", "var l = [a, b]; out.push(l.indexOf(b), l.indexOf(a));"),
  "arrays that `includes` looks for": twice("[3, 1]", "var l = [a]; out.push(l.includes(b), l.includes(a));"),
  "arrays that `switch` compares": twice(
    "[3, 1]",
    `switch (a) { case b: out.push("one"); break; default: out.push("two"); }`,
  ),
  "an array that is changed": twice("[3, 1]", "a[0] = 7; out.push(a[0], b[0]);"),
  "an array that grows": twice("[3, 1]", "a.push(7); out.push(a.length, b.length);"),
  "elements that are no constants": twice("[i, 1]", "out.push(a[0], b[0]);"),
  "a hole": twice("[3, , 1]", "out.push(a[1], b.length);"),
  texts: twice("['x', 'y']", "out.push(a[0], b[1]);"),
};

describe("#10758 literals that make one array", { timeout: 120_000 }, () => {
  const literalsIn = async (source: string): Promise<number> =>
    (await compiled(source, "real", { emitWat: true })).wat.match(/\(global \$literal\S* \(ref/g)?.length ?? 0;

  it.each([
    ...Object.entries(SHARED).map(([name, body]) => [name, body, 1] as const),
    ...Object.entries(MADE_EACH_TIME).map(([name, body]) => [name, body, 0] as const),
  ])("%s", async (_name, body, count) => {
    const source = program(body);
    expect((await run(source)).answer).toBe(engineAnswerOf(source));
    expect(await literalsIn(source)).toBe(count);
  });

  it("answers the same on linear memory", async () => {
    const source = program(
      Object.values({ ...SHARED, ...MADE_EACH_TIME })
        .map((body) => `(function () { ${body} })();`)
        .join("\n"),
    );
    expect((await run(source, "real", { target: "linear" })).answer).toBe(engineAnswerOf(source));
  });
});
