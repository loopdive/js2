// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #9656: an index that a literal's array has from the start is read and written without a test of the length. */
import { describe, expect, it } from "vitest";
import { checkArrays } from "./helpers/array-claims.js";
import { engineAnswerOf, run, textOf } from "./helpers/sealed-programs.js";

const program = (body: string, more = ""): string => `
class M {
  constructor() { this.e = [1.5, 2, 3, 4]; }
  first() { return this.e[0]; }
  last() { return this.lastAfter(1); }
  lastAfter(n) { return n > 0 ? this.lastAfter(n - 1) : this.e[3]; }
  after() { return this.e[4]; }
  at(i) { return this.e[i]; }
  put(i, v) { this.e[i] = v; return this; }
  set(a, d) { const e = this.e; e[0] = a; e[3] = d; return this; }
  ${more}
}
function test() { var m = new M(), log = []; function all() { log.push(m.first(), m.last(), m.after(), m.e.length); }
  all(); ${body} all(); return log.map(String).join(" "); }`;

async function agrees(source: string): Promise<void> {
  const { makers, met, wrong, thrown } = checkArrays(`${source}\ntest();`);
  expect({ wrong, thrown }).toEqual({ wrong: [], thrown: undefined });
  expect(makers).toContain("[1.5, 2, 3, 4]");
  expect(met).toBeGreaterThan(0);
  const { answer, sealed } = await run(source);
  expect(answer).toBe(engineAnswerOf(source));
  expect(sealed).toContain("M");
}

/** Whether the read of the last element, in a function that calls itself and so stays one, tests the length. */
async function testsLength(source: string): Promise<boolean> {
  const text = await textOf(source, "M_lastAfter__of_call_0");
  expect(text).toMatch(/array\.get|call \$__vec_get/);
  return /i32\.(lt|le|gt|ge)_u/.test(text);
}

describe("#9656 indexes in bounds", { timeout: 120_000 }, () => {
  it.each([
    ["stores", "m.set(5, 6);"],
    ["stores of what may be no number", "m.set(undefined, 7); m.put(1, undefined);"],
    ["stores behind the end", "m.put(9, 1).put(1e9, 2).put(-1, 3).put(0.5, 4);"],
    ["elements added", "m.e.push(5, 6);"],
  ])("need no test of the length with %s", async (_, body) => {
    const source = program(body);
    await agrees(source);
    expect(await testsLength(source)).toBe(false);
  });

  it.each([
    ["an element taken away", "m.drop();", "drop() { return this.e.pop(); }"],
    ["a length that is set", "m.cut(2);", "cut(n) { this.e.length = n; }"],
    ["a length that is counted down", "m.e.length--; m.e.length--;", ""],
    ["a shorter array in the same place", "m.swap();", "swap() { this.e = [9]; }"],
    [
      "an array of a computed length in the same place",
      "m.swap(2);",
      "swap(n) { this.e = new Array(n); this.e[0] = 9; }",
    ],
    ["an array that another name shortens", "var other = m.e; m.set(8, 9); other.pop();", ""],
    [
      "an array that a function shortens",
      "shorten(m.e);",
      "} function shorten(list) { list.length = 1; } class Rest {",
    ],
  ])("are tested with %s", async (_, body, more) => {
    const source = program(body, more);
    await agrees(source);
    expect(await testsLength(source)).toBe(true);
  });

  it("find the holes of a literal", () =>
    agrees(
      program(
        "var h = m.holes(); log.push(h[0], h[1], h[2]); h[1] = 5; log.push(h[1]);",
        "holes() { return [1, , 3]; }",
      ),
    ));

  it("find instances, null and undefined", () =>
    agrees(
      program(
        "var p = pair(1), q = p[0]; log.push(p[0].n, p[1], p[2], p[0] === q); p[1] = new P(7); p[2] = null; log.push(p[1].n, p[2]);",
        "} class P { constructor(n) { this.n = n; } } function pair(n) { return [new P(n), null, undefined]; } class Rest {",
      ),
    ));

  it("count in steps and with operators", () =>
    agrees(program("var e = m.e; log.push(e[0]++, ++e[3], e[1] *= 5, e[(2)] -= 0.5, e[0], e[1], e[2]);")));

  it("throw on null and undefined", () =>
    agrees(
      program(
        "log.push(m.maybe(0)[2]); for (var i = 1; i < 3; i++) try { log.push(m.maybe(i)[2]); } catch (x) { log.push(x.name); } try { m.maybe(1)[0] = log.push('value'); } catch (x) { log.push(x.name); }",
        "maybe(i) { return i === 0 ? this.e : i === 1 ? null : undefined; }",
      ),
    ));
});
