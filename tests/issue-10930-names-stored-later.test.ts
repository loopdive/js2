// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #10930: a name that gets its value behind its declaration, and statements in a block at the top of a file. */
import { describe, expect, it } from "vitest";
import { typeName, viewTypes } from "../scripts/lib/type-view/spots.mts";
import { randomStartUpProgram } from "./helpers/random-start-up-program.js";
import { engineAnswerOf, run } from "./helpers/sealed-programs.js";
import { checkClaims } from "./helpers/type-claims.js";

const TIMEOUT = { timeout: 120_000 };
const agrees = async (source: string): Promise<void> => expect((await run(source)).answer).toBe(engineAnswerOf(source));

/** What `a` can be in `function test() { return a; }`, which other code calls once the program has run. */
function typeAtReturn(code: string): string {
  const source = `var out = ""; ${code} function test() { return a; } export { test };`;
  const { spots } = viewTypes("source.js", source);
  const at = source.lastIndexOf("return a");
  const { known } = spots.find(({ kind, node }) => kind === "expression" && node.pos >= at && node.getText() === "a")!;
  return known.open ? "any" : typeName(known, "expression");
}

const STORED: Record<string, string> = {
  "a later statement": "var a; a = 1;",
  "a statement in a block": "var a; { a = 1; }",
  "a block in a block": "var a; { { a = 1; } }",
  "a declaration in a block": "{ var a = 1; }",
  "a statement with parentheses": "var a; { (a = 1); }",
  "a store that gives its value to another": "var a, b; b = a = 1;",
  "the declaration of another name": "var a; var b = a = 1;",
  "a function that is called where it stands": "var a; (function () { { a = 1; } })();",
};
const PERHAPS: Record<string, string> = {
  "a condition": "var a; if (out) a = 1;",
  "a condition in a block": "var a; { if (out) a = 1; }",
  "a loop": "var a; for (; out; ) { a = 1; }",
  "a label that the block leaves": "var a; here: { if (!out) break here; a = 1; }",
  "a `try` that fails": "var a; try { { out.x.y; a = 1; } } catch (e) {}",
  "the right side of `||`": "var a; out || (a = 1);",
  "a function that nothing calls": "var a; function f() { a = 1; } out = f;",
  "a function that returns before": "var a; (function () { { if (!out) return; } a = 1; })();",
};

describe("#10930 names that are stored later", TIMEOUT, () => {
  it.each(Object.entries(STORED))("have their value for certain after %s", (_, code) => {
    expect(typeAtReturn(code)).toBe("number");
  });

  it.each(Object.entries(PERHAPS))("can be undefined after %s", (_, code) => {
    expect(typeAtReturn(code)).toBe("number | undefined");
  });

  it.each([
    ["before the statement", "var a; function f() { return a; } out += f(); a = 1; out += f();"],
    ["while the statement runs", "var a; function f() { return a; } a = [f(), 1].join(); out += a;"],
    ["in the value itself", "var a; a = [a, 1].join(); out += a;"],
    ["before it in a block", "var a; { out += typeof a; f(); a = 1; } function f() { out += a; } f();"],
    ["behind it in the same statement", "var a, b; b = (a = 2) + a; out += b;"],
    ["in a function of the block", "{ out += f(); var a = 3; function f() { return a; } out += f(); }"],
    ["in a `let` of the block", "{ let a = 1; { let a = 2; out += a; } out += a; }"],
    ["that calls itself", "var a; { a = function (n) { return n ? n + a(n - 1) : 0; }; } out += a(4);"],
  ])("are read %s", async (_, code) => {
    await agrees(`var out = ""; ${code} function test() { return out; }`);
  });

  it.each([1, 2])("have no type that a value does not have: %i", async (part) => {
    const wrong: string[] = [];
    for (let seed = part * 1_000; seed < part * 1_000 + 40; seed++)
      wrong.push(...(await checkClaims(randomStartUpProgram(seed, true))).wrong.map((claim) => `${seed}: ${claim}`));
    expect(wrong).toEqual([]);
  });

  it.each([1, 2, 3, 4])("answer as the engine does: %i", async (seed) => {
    await agrees(`${randomStartUpProgram(seed, true)} function test() { return out; }`);
  });
});
