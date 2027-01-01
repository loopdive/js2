// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #10941: a name or a property that holds null or a boolean wherever it is read is that value, as one that holds a number
 * is (#9508). Each program runs compiled and in the JS engine.
 */
import { describe, expect, it } from "vitest";
import { agrees, checkModules, compiled, programOf } from "./helpers/sealed-programs.js";
import { watFunction, watInstructionCount } from "./helpers/wat-functions.js";

const TIMEOUT = { timeout: 120_000 };

/** The constants count in programs with structs only. */
const LINK = "class Link { constructor(v, next) { this.v = v; this.next = next; } }";
const CHAIN = `${LINK} var chain = new Link(1, new Link(2, new Link(3, null)));`;

/** The instructions of `walk` and of `test`, which may hold its code. What only runs at the start has no code left. */
async function sizeOf(code: string): Promise<number> {
  const { wat } = await compiled(`${code} function test() { return walk(chain); }`, "real", { emitWat: true });
  return watInstructionCount(watFunction(wat, "walk")) + watInstructionCount(watFunction(wat, "test"));
}

/** What `walk` does with `NONE`, which the declaration in front of it makes null. */
const USES: readonly (readonly [what: string, body: string])[] = [
  ["the end of a list", "var s = 0; while (l !== NONE) { s += l.v; l = l.next; } return s;"],
  ["the end of a list, loosely", "var s = 0; while (l != NONE) { s += l.v; l = l.next; } return s;"],
  ["a test from the left", "var s = 0; for (; NONE !== l; l = l.next) s += l.v; return s;"],
  ["an arm", "return l === NONE ? 0 : l.v + walk(l.next);"],
  ["a stored value", "var n = l.next; l.next = NONE; return n === null ? 0 : n.v + walk(n);"],
];

/** `isAsGood`: a test against the name tells as much about the other side as one against the literal (`tested-values.ts`). */
const DECLARED: readonly (readonly [code: string, name: string, isAsGood: boolean])[] = [
  ["const NONE = null;", "NONE", true],
  ["let NONE = null;", "NONE", true],
  ["var NONE = null;", "NONE", true],
  ["var FIRST = null; var NONE = FIRST;", "NONE", true],
  ["function Names() {} Names.NONE = null;", "Names.NONE", true],
  // The flow does not know yet that a static field is there before any read.
  ["class Names { static NONE = null; }", "Names.NONE", false],
];

describe("#10941 a constant that is null", TIMEOUT, () => {
  it.each(USES)("is as good as the literal for %s", async (_, body) => {
    const walk = `function walk(l) { ${body} }`;
    const ofLiteral = await sizeOf(CHAIN + walk.replaceAll("NONE", "null"));
    expect(ofLiteral).toBeGreaterThan(5);
    for (const [code, name, isAsGood] of DECLARED) {
      const program = `${code} ${CHAIN} ${walk.replaceAll("NONE", name)}`;
      await agrees(programOf(`${program} see(walk(chain));`));
      if (isAsGood) expect([code, await sizeOf(program)]).toEqual([code, ofLiteral]);
    }
  });

  it.each([
    [
      "in every operator",
      `see(NONE + 1); see(NONE + "x"); see(-NONE); see(!NONE); see(~NONE); see(typeof NONE); see(NONE == undefined); see(NONE === undefined); see(NONE >= 0);
       see(NONE == 0); see(NONE ?? 3); see(NONE || 4); see(NONE && 5); see(NONE?.x); see(NONE === NONE); see(NONE == NONE); see(NONE !== null); see(NONE in { null: 1 });`,
    ],
    [
      "as a value",
      `see([NONE, 1].length); see(JSON.stringify({ a: NONE })); see(String(NONE)); see({ null: 7 }[NONE]); function same(v) { return v === null; } see(same(NONE)); see(same(chain));
       var { a = 3 } = { a: NONE }; see(a); see([NONE].indexOf(null)); see(new Link(NONE, NONE).v); var f = () => NONE; see(f());`,
    ],
    [
      "where it is no object",
      `function t(f) { try { return f(); } catch (e) { return e instanceof TypeError; } } see(t(() => NONE.x)); see(t(() => NONE())); see(t(() => new NONE())); see(t(() => { NONE.x = 1; }));
       see(t(() => { var { x } = NONE; })); see(t(() => [...NONE])); see(t(() => 1 in NONE)); see(t(() => 1 instanceof NONE));`,
    ],
  ])("%s", async (_, code) => {
    for (const [declaration, name] of DECLARED)
      await agrees(programOf(`${declaration} ${CHAIN} ${code.replaceAll("NONE", name)}`));
  });
});

/** Names that look like constants, and hold something else for some of the code. */
const OTHERS: readonly (readonly [what: string, code: string])[] = [
  [
    "a var that is read before its statement",
    "function is(l) { return l === NONE; } see(is(null)); see(is(undefined)); see(is(chain)); see(NONE); var NONE = null; see(is(null)); see(is(undefined)); see(NONE);",
  ],
  [
    "a const that is read before its statement",
    "function is(l) { return l === NONE; } try { is(null); } catch (e) { see(e.name); } const NONE = null; see(is(null)); see(is(undefined));",
  ],
  [
    "a name that gets another value",
    "var NONE = null; function is(l) { return l === NONE ? 1 : l.v; } see(is(null)); see(is(chain)); NONE = chain; see(is(chain)); see(is(chain.next));",
  ],
  [
    "a parameter of the same name",
    "var NONE = null; function is(l, NONE) { return l === NONE ? 1 : l.v; } see(is(chain, chain)); see(is(chain, null));",
  ],
  [
    "a variable of a function that runs again",
    "function make(k) { var NONE = k ? null : undefined; return function (l) { return l === NONE; }; } see(make(1)(null)); see(make(0)(null)); see(make(0)(undefined));",
  ],
  [
    "a loose test, which undefined passes too",
    "var NONE = null; function value(l) { return l != NONE ? l.v : l; } var some = [chain, null, undefined]; for (var i = 0; i < 4; i++) see(value(some[i]));",
  ],
  [
    "a strict test, which undefined does not pass",
    "var NONE = null; function value(l) { return l !== NONE ? typeof l : 0; } var some = [chain, null, undefined]; for (var i = 0; i < 4; i++) see(value(some[i]));",
  ],
  [
    "undefined under a name",
    "var NOTHING = void 0; function value(l) { return l === NOTHING ? 1 : typeof l; } var some = [chain, null, undefined]; for (var i = 0; i < 4; i++) see(value(some[i]));",
  ],
  [
    "a property that only some objects have",
    "function is(l, o) { return l === o.end ? 1 : typeof l; } var ends = [{ end: null }, {}]; for (var i = 0; i < 4; i++) { see(is(null, ends[i % 2])); see(is(undefined, ends[i % 2])); see(is(chain, ends[i % 2])); }",
  ],
  [
    "a property that is set later",
    "var Names = {}; function is(l) { return l === Names.NONE ? 1 : typeof l; } see(is(null)); see(is(undefined)); Names.NONE = null; see(is(null)); see(is(undefined)); see(is(chain));",
  ],
  [
    "a value that a function gives",
    "function none() { return null; } function value(l) { return l === none() ? 1 : l.v; } see(value(null)); see(value(chain)); function late(k) { if (k) return null; } function other(l, k) { return l === late(k) ? 1 : typeof l; } see(other(null, 1)); see(other(undefined, 0)); see(other(null, 0));",
  ],
  [
    "two variables that are compared",
    "function same(a, b) { return a === b ? 1 : a == b ? 2 : typeof a + typeof b; } see(same(null, null)); see(same(null, undefined)); see(same(chain, null)); function both(a, b) { if (a !== b) return typeof a; return b; } see(both(null, null)); see(both(undefined, null)); see(both(chain, null));",
  ],
  [
    "an element of a list",
    "var l = chain, ends = [null]; function is(l, i) { return l === ends[i] ? 1 : typeof l; } see(is(null, 0)); see(is(undefined, 1)); see(is(null, 1)); see(is(chain, 0)); ends.push(chain); see(is(chain, 1));",
  ],
  [
    "a property that is replaced",
    "function Names() {} Names.NONE = null; function is(l) { return l === Names.NONE ? 1 : l.v; } see(is(null)); Names.NONE = chain; see(is(chain));",
  ],
  [
    "a property that is deleted",
    "function Names() {} Names.NONE = null; function is(l) { return l === Names.NONE; } see(is(null)); delete Names.NONE; see(is(null)); see(is(undefined));",
  ],
  [
    "a property with a getter",
    "var n = 0; var Names = { get NONE() { n++; return null; } }; function is(l) { return l === Names.NONE; } see(is(null)); see(is(chain)); see(n);",
  ],
  [
    "a name that a loop stores each time",
    "var l = chain, s = 0; do { var NONE = null; s += l.v; l = l.next; } while (l !== NONE); see(s);",
  ],
];

describe("#10941 no constant, or not everywhere:", TIMEOUT, () => {
  it.each(OTHERS)("%s", (_, code) => agrees(programOf(`${CHAIN} ${code}`)));
});

/** What a struct has under names that values spell which are no texts. */
const KEYS: readonly (readonly [what: string, code: string])[] = [
  ["a boolean", "see({ true: 7 }[true]); see({ false: 7 }[true]); see({ true: 1, false: 2 }[chain.v > 1]);"],
  [
    "null or undefined",
    "function f(k) { return { null: 7, undefined: 8 }[k ? null : undefined]; } see(f(0)); see(f(1));",
  ],
  ["a text or undefined", 'function f(k) { return chain[k ? "v" : undefined]; } see(f(0)); see(f(1));'],
  ["a text or a boolean", 'function f(k) { return { v: 1, true: 2 }[k ? "v" : !k]; } see(f(0)); see(f(1));'],
  ["a boolean in a store", "var o = { true: 1, false: 2 }; o[chain.v === 1] = 9; see(o.true); see(o.false);"],
];

describe("#10941 a property under", TIMEOUT, () => {
  it.each(KEYS)("%s", (_, code) => agrees(programOf(`${CHAIN} ${code}`)));
});

describe("#10941 a constant that is a boolean", TIMEOUT, () => {
  it.each([
    ["false", "const DEBUG = false;"],
    ["false", "var DEBUG = !1;"],
    ["true", "let DEBUG = true;"],
    ["true", "var DEBUG = !0;"],
    ["true", "const QUIET = false; const DEBUG = !QUIET;"],
  ])("is %s behind `%s`", async (value, declaration) => {
    const walk = "function walk(l) { if (DEBUG) return l.v; return l.next.v; }";
    await agrees(programOf(`${declaration} ${CHAIN} ${walk} see(walk(chain));`));
    const ofLiteral = await sizeOf(CHAIN + walk.replace("DEBUG", value));
    expect(await sizeOf(`${declaration} ${CHAIN} ${walk}`)).toBe(ofLiteral);
  });
  it("keeps its kind in every operator", () =>
    agrees(
      programOf(`var ON = true, OFF = !ON, MIN = !0; ${CHAIN}
        see(typeof ON); see(ON + 1); see(ON + "x"); see(-OFF); see(ON === true); see(ON == 1); see(OFF === 0); see(OFF == ""); see(ON & OFF); see(ON ? 1 : 2); see(ON && chain.v); see(OFF || "no");
        see(JSON.stringify([ON, OFF])); see(MIN === ON); see(new Link(ON, OFF).v); see({ true: 5 }[ON]); see([OFF].includes(false)); see(!MIN); see(ON > OFF); see(String(OFF)); function f(v) { return v; } see(f(ON)); see(f(3));`),
    ));
  it("is read before its statement", () =>
    agrees(
      programOf(
        `${CHAIN} function on() { return ON ? 1 : 2; } see(on()); see(ON); var ON = true; see(on()); function off() { return OFF; } try { off(); } catch (e) { see(e.name); } const OFF = false; see(off());`,
      ),
    ));
});

describe("#10941 a constant of another module", TIMEOUT, () => {
  it.each(["standalone", "linear"] as const)("answers as in the engine on %s", (target) =>
    checkModules(
      {
        "names.mjs":
          "export const NONE = null; export const ON = true; export let changed = null; export function change(v) { changed = v; }",
        "main.mjs": `import { NONE, ON, changed, change } from "./names.mjs"; ${LINK}
          const chain = new Link(1, new Link(2, NONE)); let s = 0;
          for (let l = chain; l !== NONE; l = l.next) s += ON ? l.v : 100;
          const before = chain === changed; change(chain);
          export const test = () => [s, before, chain === changed, NONE, ON].join();`,
      },
      ["Link"],
      target,
    ),
  );
});
