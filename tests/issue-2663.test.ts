// #2663 Slice 1 — `with` statement Tier 2: dynamic-scope READ.
//
// Tier 1 (#1387) only handles `with(target)` when `target` is a statically
// closed object literal. Tier 2 adds the dynamic case — `with(variable)`,
// `with(fn())`, etc. — where a bare identifier inside the block is resolved at
// runtime: HasBinding (own and inherited) gates a
// `Get`; absent ⇒ fall through to the outer
// (next `with`, then lexical) binding. §14.11 / §9.1.1.2.
import { describe, expect, it } from "vitest";
import { printedLines } from "./helpers/both-answers.js";

/** What the function body answers in a script: a module has no `with`. */
async function run(body: string): Promise<unknown> {
  const [line] = await printedLines(`function test() { ${body} } console.log(JSON.stringify(test()));`);
  return JSON.parse(line!);
}

describe("#2663 Slice 1 — dynamic with READ", () => {
  it("reads a present property off a non-literal `with` target (variable)", async () => {
    const answer = await run(`var o = { x: 42 }; var r; with (o) { r = x; } return r;`);
    expect(answer).toBe(42);
  });

  it("falls through to the outer lexical binding when the property is absent", async () => {
    const answer = await run(`var x = 7; var o = { y: 1 }; var r; with (o) { r = x; } return r;`);
    expect(answer).toBe(7);
  });

  it("nested with: a name absent on the inner object cascades to the outer with", async () => {
    const answer = await run(`var a = { p: 1 }; var b = { q: 2 }; var r; with (a) { with (b) { r = p; } } return r;`);
    expect(answer).toBe(1);
  });

  it("nested with: inner object shadows the outer for a shared name", async () => {
    const answer = await run(`var a = { v: 1 }; var b = { v: 2 }; var r; with (a) { with (b) { r = v; } } return r;`);
    expect(answer).toBe(2);
  });

  it("a body-declared lexical (let) shadows the with object's property", async () => {
    const answer = await run(`var o = { x: 99 }; var r; with (o) { let x = 5; r = x; } return r;`);
    expect(answer).toBe(5);
  });

  it("the `with` target is computed by a call expression", async () => {
    const answer = await run(`function mk() { return { z: 11 }; } var r; with (mk()) { r = z; } return r;`);
    expect(answer).toBe(11);
  });

  it("absent on object, absent in scope → cascades to a true outer global read", async () => {
    const answer = await run(
      `var g = 3; function inner() { var o = { nope: 0 }; var r; with (o) { r = g; } return r; } return inner();`,
    );
    expect(answer).toBe(3);
  });

  it("Tier-1 static closed-literal `with` read still works (no regression)", async () => {
    const answer = await run(`var r; with ({ a: 5 }) { r = a; } return r;`);
    expect(answer).toBe(5);
  });

  it("Tier-1 static closed-literal `with` write still works (no regression)", async () => {
    const answer = await run(`var o2; with ({ a: 0 }) { a = 9; o2 = a; } return o2;`);
    expect(answer).toBe(9);
  });

  it("ToObject(undefined) throws a TypeError (§14.11.7)", async () => {
    const answer = await run(
      `var u; var threw = 0; try { with (u) { var z = 1; } } catch (e) { threw = 1; } return threw;`,
    );
    // u is undefined → entering the with must throw; caught → threw === 1.
    expect(answer).toBe(1);
  });
});

describe("#2663 Slice 2 — dynamic with WRITE", () => {
  it("writes a present property through the with object", async () => {
    const answer = await run(`var o = { x: 1 }; with (o) { x = 9; } return o.x;`);
    expect(answer).toBe(9);
  });

  it("an assignment expression in a with yields the RHS value", async () => {
    const answer = await run(`var o = { x: 1 }; var r; with (o) { r = (x = 5); } return r;`);
    expect(answer).toBe(5);
  });

  it("an absent name writes the outer binding, not the object", async () => {
    // "x" must NOT become an own key of o (HasBinding miss → outer var write).
    const answer = await run(`var x = 1; var o = { y: 0 }; with (o) { x = 7; } return (("x" in o) ? 0 : x);`);
    expect(answer).toBe(7);
  });

  it("nested write cascades to the outer with object", async () => {
    const answer = await run(`var a = { p: 1 }; var b = { q: 2 }; with (a) { with (b) { p = 8; } } return a.p;`);
    expect(answer).toBe(8);
  });

  it("the RHS is evaluated exactly once", async () => {
    const answer = await run(
      `var n = 0; function inc() { n = n + 1; return n; } var o = { x: 0 }; with (o) { x = inc(); } return n;`,
    );
    expect(answer).toBe(1);
  });

  it("inner-object write shadows the outer for a shared name", async () => {
    const answer = await run(
      `var a = { v: 1 }; var b = { v: 2 }; with (a) { with (b) { v = 9; } } return a.v * 10 + b.v;`,
    );
    // a.v stays 1 (inner b shadows), b.v becomes 9 → 1*10 + 9 = 19.
    expect(answer).toBe(19);
  });

  // (#2061 regression guard) §13.15.2: the LHS Reference (HasBinding) is resolved
  // BEFORE the RHS. test262 S11.13.1_A6_T3 — "PutValue uses the initially-created
  // Reference even if a more local binding is available". Here `x` is NOT on
  // `scope` when the assignment's Reference is resolved, so the write goes to the
  // OUTER `x`, even though the RHS `(scope.x = 2, 1)` adds `x` to `scope` mid-eval.
  it("a write's binding is resolved before the RHS (PutValue pre-RHS reference)", async () => {
    const answer = await run(
      `var x = 0; var scope = {}; with (scope) { x = (scope.x = 2, 1); } return (scope.x === 2 ? 10 : 0) + (x === 1 ? 1 : 0);`,
    );
    // scope.x === 2 (set by the RHS comma-expr) AND x === 1 (outer x, the pre-RHS
    // reference) → 10 + 1 = 11. Pre-fix: the post-RHS HasBinding saw the newly
    // added scope.x and mis-routed → wrong/throw.
    expect(answer).toBe(11);
  });
});

describe("#2663 Slice 3 — dynamic with DELETE + var/object precedence", () => {
  it("`delete name` on a present configurable with-binding returns true", async () => {
    const answer = await run(`var o = { x: 1 }; var r; with (o) { r = delete x; } return r ? 1 : 0;`);
    expect(answer).toBe(1);
  });

  it("`delete name` for an absent name returns false (bare variable not deletable)", async () => {
    const answer = await run(`var x = 1; var o = { y: 0 }; var r; with (o) { r = delete x; } return r ? 1 : 0;`);
    expect(answer).toBe(0);
  });

  it("`delete name` cascades the HasBinding gate to the outer with object", async () => {
    // p is on the outer `a`, absent on inner `b` → inner gate misses, outer hits
    // → delete a.p returns true.
    const answer = await run(
      `var a = { p: 1 }; var b = { q: 2 }; var r; with (a) { with (b) { r = delete p; } } return r ? 1 : 0;`,
    );
    expect(answer).toBe(1);
  });

  // var/object precedence (lexical-only blockedNames, §9.1.x Object Environment
  // Record precedence): a `var`-declared name does NOT shadow the with object —
  // a plain assignment routes to the object when it owns the name.
  it("a `var`-bound name + plain assign in with writes the OBJECT when it owns the name", async () => {
    const answer = await run(`var foo; var o = { foo: "obj" }; with (o) { foo = "hi"; } return o.foo;`);
    expect(answer).toBe("hi");
  });

  it("a `let` inside with DOES shadow the with object (lexical binding wins)", async () => {
    const answer = await run(`var o = { x: "obj" }; var r; with (o) { let x = "lex"; r = x; } return r;`);
    expect(answer).toBe("lex");
  });

  it("a `var`-bound name absent on the object falls through to the variable", async () => {
    const answer = await run(`var foo; var o = { y: 0 }; with (o) { foo = "hi"; } return foo;`);
    expect(answer).toBe("hi");
  });
});
