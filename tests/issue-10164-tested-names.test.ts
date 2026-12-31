// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #10164: `typeof x === "string"` says what `x` is in the code that only runs where it holds, for as long as nothing
 * stores in `x`. Each program runs, too, with a value of every type: one that the analysis does not name is a wrong claim.
 */
import { describe, expect, it } from "vitest";
import { typeName, viewTypes } from "../scripts/lib/type-view/spots.mts";
import { expected, runAll } from "./helpers/number-vector-programs.js";
import { checkClaims } from "./helpers/type-claims.ts";

const START = "const see = (value) => value;";
const VALUES = `JSON.parse('["text", "", 1, 0, true, null, {}]').concat([undefined, 5n, Symbol.iterator, see])`;
const runs = (code: string) =>
  `${START} ${code} for (const each of ${VALUES}) for (const other of ["text", 1]) try { test(each, other); } catch {}`;

/** What the analysis says of each `see(x)`, in order. */
const seen = (code: string): string[] =>
  viewTypes("source.js", runs(code)).spots.flatMap(({ kind, node, known }) =>
    kind === "expression" && /^see\(/.test(node.parent.getText()) && node.getText() === "x"
      ? [known.open ? "any" : typeName(known, "expression")]
      : [],
  );

const KNOWN: readonly (readonly [code: string, ...types: string[]])[] = [
  [`if (typeof x === "string") see(x); else see(x);`, "string", "any"],
  [`if ("string" != typeof x) see(x); else see(x);`, "any", "string"],
  [`if (!(typeof x === "number")) return; see(x);`, "number"],
  [`if (typeof x !== "bigint") { throw 1; } { see(x); }`, "bigint"],
  [`for (const _ of [1]) { if (typeof x !== "string") continue; see(x); }`, "string"],
  [`if (typeof x === "string" && see(x)) see(x);`, "string", "string"],
  [`if (typeof x !== "string" || see(x)) see(x); else see(x);`, "string", "any", "string"],
  [`(typeof x === "boolean" ? see(x) : see(x));`, "boolean", "any"],
  [`if (typeof x === "string" || typeof x === "number") see(x);`, "any"],
  [`while (typeof x === "string") { see(x); break; }`, "string"],
  [`for (; typeof x === "string"; ) { see(x); break; }`, "string"],
  [`if (typeof x === "string") [1].forEach(() => see(x));`, "string"],
  [`if (typeof x === "object") see(x);`, "any"],
  [
    `switch (typeof x) { case "string": see(x); break; case "number": see(x); case "bigint": see(x); return; default: see(x); }`,
    "string",
    "number",
    "bigint | number",
    "any",
  ],
];

/** Programs in which the value after the test, or the variable, is another one. */
const UNKNOWN: readonly (readonly [why: string, code: string])[] = [
  ["a store is in the test", `if (typeof x === "string" && ((x = other), true)) see(x);`],
  ["a loop stores behind the read", `if (typeof x === "string") for (let i = 0; i < 2; i++) { see(x); x = other; }`],
  ["a function stores", `const set = () => { x = other; }; if (typeof x === "string") { set(); see(x); }`],
  ["a function reads later", `let late; if (typeof x === "string") late = () => see(x); x = other; late?.();`],
  ["arguments store", `if (typeof x === "string") { arguments[0] = other; see(x); }`],
  ["a function is called before the test", `read(); if (typeof x !== "string") return; function read() { see(x); }`],
  [
    "a clause's function is",
    `switch (typeof x) { default: read(); break; case "string": function read() { see(x); } }`,
  ],
  ["the next clause's test reads", `switch (typeof x) { case "string": break; case see(x): break; }`],
  ["the exit is no exit", `if (typeof x !== "string") { if (other === 1) return; } see(x);`],
  [
    "the exit has another way",
    `if (typeof x !== "string") return; else other = 1; if (other === 1) x = other; see(x);`,
  ],
  ["a clause above runs on", `switch (typeof x) { case other: case "string": see(x); }`],
  ["a caught error hides it", `if (typeof x === "string") try { throw other; } catch (x) { see(x); }`],
  [
    "a var stores in a caught error",
    `try { throw x; } catch (x) { if (typeof x === "string") { var x = other; see(x); } }`,
  ],
  [
    "a generator hands over in between",
    `const all = (function* () { if (typeof x === "string") { yield; see(x); } })(); all.next(); x = other; all.next();`,
  ],
  ["the test is about another variable", `{ let y = x; if (typeof y === "string") see(x); }`],
  ["the test is about one of the same name", `const f = (x) => typeof x === "string"; if (f("a")) see(x);`],
  ["a do loop tests after its code", `do { see(x); } while (typeof x === "string" && other === 2);`],
];

/** Programs that read `other`, from another variable of the same name or from a store behind the test. */
const HIDDEN: [name: string, code: string][] = [
  ["a store follows the test", `if (typeof x === "string") { x = other; see(x); }`],
  ["a constant hides the variable", `if (typeof x === "string") { const x = other; see(x); }`],
  ["a pattern hides it", `if (typeof x === "string") { const { x } = { x: other }; see(x); }`],
  ["a parameter hides it", `if (typeof x !== "string") return; [other].map((x) => see(x));`],
  ["a parameter behind && hides it", `typeof x === "string" && ((x) => see(x))(other);`],
  ["a clause's constant hides it", `switch (typeof x) { case "string": const x = other; see(x); }`],
  ["a loop's variable hides it", `if (typeof x === "string") for (const x of [other]) see(x);`],
  [
    "a constant above in a switch hides it",
    `switch (typeof x) { case "number": const x = other; case "string": see(x); }`,
  ],
];
const inFunction = (code: string) => `function test(x, other) { ${code} }`;

describe("#10164 what a test says about a name", () => {
  it.each(KNOWN)("%s", async (code, ...types) => {
    expect(seen(inFunction(code))).toEqual(types);
    expect((await checkClaims(runs(inFunction(code)))).wrong).toEqual([]);
  });

  it.each(UNKNOWN)("says nothing where %s", async (_, code) => {
    expect(seen(inFunction(code))).toEqual(["any"]);
    expect((await checkClaims(runs(inFunction(code)))).wrong).toEqual([]);
  });

  it.each(HIDDEN)("is not mistaken where %s", async (_, code) => {
    expect(seen(inFunction(code))).toEqual(["number | string"]);
    expect((await checkClaims(runs(inFunction(code)))).wrong).toEqual([]);
  });

  it("is right about a function with a label, which is called before the test", async () => {
    const code = `read(); if (typeof x !== "string") return; label: function read() { see(x); }`;
    expect((await checkClaims(runs(inFunction(code)))).wrong).toEqual([]);
  });

  it("knows a `var` that is stored once in each pass", () => {
    const code = (use: string) =>
      `function test(a) { for (const each of [a, 1]) { var x = each; if (typeof x !== "string") continue; ${use} } }`;
    expect(seen(code("see(x);"))).toEqual(["string"]);
    // The function reads what a later pass stores.
    expect(seen(code("[1].map(() => see(x));"))).toEqual(["any"]);
  });
});

describe.each(["standalone", "linear"] as const)("#10164 compiled programs on %s", (target) => {
  it("hand a tested value on as what it is", async () => {
    const program = `
        function at(text, i) { return text.charCodeAt(i); }
        function sum(text) { let sum = 0; for (let i = 0; i < text.length; i++) sum += at(text, i); return sum; }
        function twice(n) { return n + n; }
        function measure(x) {
          switch (typeof x) {
            case "string": return sum(x);
            case "number": return twice(x);
            case "boolean": return x ? 3 : 4;
            default: return x === null ? 5 : typeof x === "object" ? sum(typeof x.a === "string" ? x.a : "b") : 6;
          }
        }
        export function run() {
          let all = 0;
          for (const each of JSON.parse('["ab", "", 1.5, -0, true, false, null, {}, {"a":"c"}]').concat([undefined, 5n]))
            all = all * 7 + measure(each);
          return all;
        }`;
    expect((await runAll(program, ["run"], target)).values).toEqual([expected(program, "run")]);
  }, 180_000);
});
