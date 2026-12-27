// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #5271 — ES2015 statements. Every script prints what it does in Node.
import { describe, expect, it } from "vitest";
import { scriptLines } from "./helpers/script-lines.js";

async function expectLines(body: string, expected: string[]): Promise<void> {
  expect(await scriptLines(body)).toEqual(expected);
}

describe("#5271 step 1 — elision-only array patterns step the iterator exactly once", () => {
  it("`let [,] = g()` resumes the generator once and stops", async () => {
    await expectLines(
      `
      var first = 0, second = 0;
      function* g() { first = first + 1; yield 1; second = second + 1; }
      let [,] = g();
      LOG("first=" + first);
      LOG("second=" + second);
    `,
      ["first=1", "second=0"],
    );
  });

  it("a two-hole pattern steps twice, not to completion", async () => {
    await expectLines(
      `
      var steps = 0, after = 0;
      function* g() { steps = steps + 1; yield 1; steps = steps + 1; yield 2; after = after + 1; }
      let [, ,] = g();
      LOG("steps=" + steps);
      LOG("after=" + after);
    `,
      ["steps=2", "after=0"],
    );
  });

  it("a named-element pattern still binds its values (no elision involved)", async () => {
    await expectLines(
      `
      function* g() { yield 10; yield 20; yield 30; }
      let [a, b] = g();
      LOG("a=" + a);
      LOG("b=" + b);
    `,
      ["a=10", "b=20"],
    );
  });

  it("a REST element keeps the unbounded drain", async () => {
    await expectLines(
      `
      var after = 0;
      function* g() { yield 1; yield 2; yield 3; after = after + 1; }
      let [x, ...rest] = g();
      LOG("x=" + x);
      LOG("restLen=" + rest.length);
      LOG("rest1=" + rest[1]);
      LOG("after=" + after);
    `,
      ["x=1", "restLen=2", "rest1=3", "after=1"],
    );
  });

  it("a plain array literal destructure with an elision is unchanged", async () => {
    await expectLines(
      `
      let [, second] = [1, 2, 3];
      LOG("second=" + second);
    `,
      ["second=2"],
    );
  });

  it("defaults past the generator's end still fire", async () => {
    await expectLines(
      `
      function* g() { yield 7; }
      let [p, q = 99] = g();
      LOG("p=" + p);
      LOG("q=" + q);
    `,
      ["p=7", "q=99"],
    );
  });
});

describe("#5271 step 2 — module-level lexical shadowing", () => {
  it("a top-level for-head `let` does not write the same-spelled top-level binding", async () => {
    await expectLines(
      `
      let x = 'outside';
      var probeBefore = function() { return x; };
      for (let x = 'inside'; false; ) {}
      LOG("after=" + x);
      LOG("closure=" + probeBefore());
    `,
      ["after=outside", "closure=outside"],
    );
  });

  it("a block `let` stops shadowing the same-spelled global once the block closes", async () => {
    await expectLines(
      `
      var probe;
      let x = 'a';
      { let x = 'inside'; probe = function() { return x; }; }
      x = 'outside';
      LOG("outer=" + x);
      LOG("block=" + probe());
    `,
      ["outer=outside", "block=inside"],
    );
  });

  it("a closure built in a block BEFORE the block's `let` captures the block binding", async () => {
    await expectLines(
      `
      var probeBlock;
      let x = 'outside';
      { probeBlock = function() { return x; }; let x = 'inside'; }
      LOG("block=" + probeBlock());
    `,
      ["block=inside"],
    );
  });

  it("the same, in a catch block", async () => {
    await expectLines(
      `
      var probeBlock;
      let x = 'outside';
      try { throw 1; } catch (e) { probeBlock = function() { return x; }; let x = 'inside'; }
      LOG("block=" + probeBlock());
    `,
      ["block=inside"],
    );
  });

  it("CreatePerIterationEnvironment runs before the first test (head closure keeps C0)", async () => {
    await expectLines(
      `
      var probeBefore; var run = true;
      for (let x = 'outside', _ = probeBefore = function() { return x; }; run && (x = 'inside'); ) run = false;
      LOG("head=" + probeBefore());
    `,
      ["head=outside"],
    );
  });

  it("an indirect eval reads the global, not the block binding of the same name", async () => {
    await expectLines(
      `
      let x = 'outside';
      var r;
      { let x = 'inside'; r = (0, eval)('x;'); }
      LOG("r=" + r);
      LOG("r2=" + (0, eval)('x;'));
    `,
      ["r=outside", "r2=outside"],
    );
  });

  it("a plain block `let` that shadows nothing is unchanged", async () => {
    await expectLines(
      `
      { let a = 1; LOG("a=" + a); }
      { let a = 2; LOG("a2=" + a); }
    `,
      ["a=1", "a2=2"],
    );
  });

  it("a top-level `for (let i…)` counter with no outer twin still works", async () => {
    await expectLines(
      `
      var total = 0;
      for (let i = 0; i < 4; i++) total = total + i;
      LOG("total=" + total);
    `,
      ["total=6"],
    );
  });

  it("per-iteration closures still see distinct bindings", async () => {
    await expectLines(
      `
      var fs = [];
      for (let i = 0; i < 3; i++) fs.push(function() { return i; });
      LOG("f0=" + fs[0]());
      LOG("f1=" + fs[1]());
      LOG("f2=" + fs[2]());
    `,
      ["f0=0", "f1=1", "f2=2"],
    );
  });

  it("a `var` inside a block still binds the module global", async () => {
    await expectLines(
      `
      var v = 1;
      { var v = 2; }
      LOG("v=" + v);
    `,
      ["v=2"],
    );
  });

  it("indirect eval with no shadow still folds and reads the global", async () => {
    await expectLines(
      `
      let g1 = 'g';
      LOG("r=" + (0,eval)('g1;'));
    `,
      ["r=g"],
    );
  });

  it("nested same-named for-heads keep their own bindings", async () => {
    await expectLines(
      `
      var out = '';
      for (let i = 0; i < 2; i++) { for (let i = 10; i < 12; i++) out = out + i; out = out + '|'; }
      LOG("out=" + out);
    `,
      ["out=1011|1011|"],
    );
  });
});

describe("#5271 step 3 — `with` HasBinding applies @@unscopables", () => {
  it("a true-coercing @@unscopables entry blocks the object-environment binding", async () => {
    await expectLines(
      `
      var x = 2;
      var env = { x: 1 };
      env[Symbol.unscopables] = { x: true };
      with (env) { LOG("x=" + x); }
    `,
      ["x=2"],
    );
  });

  it("a falsy @@unscopables entry does NOT block it", async () => {
    expect(
      await scriptLines(`
      var x = 2;
      var env = { x: 1 };
      env[Symbol.unscopables] = { x: false };
      with (env) { LOG("x=" + x); }
    `),
    ).toEqual(["x=1"]);
  });

  it("a throwing @@unscopables getter propagates out of the lookup", async () => {
    expect(
      await scriptLines(`
      var x = 2;
      var env = { x: 1 };
      var thrown = 'none';
      Object.defineProperty(env, Symbol.unscopables, { get: function() { throw new TypeError('boom'); } });
      try { with (env) { x; } } catch (e) { thrown = e.name; }
      LOG("thrown=" + thrown);
    `),
    ).toEqual(["thrown=TypeError"]);
  });

  it("an ordinary `with` with no @@unscopables still reads the env property", async () => {
    await expectLines(
      `
      var a = 'outer';
      var env = { a: 'inner', b: 'only-inner' };
      with (env) { LOG("a=" + a); LOG("b=" + b); }
      LOG("after=" + a);
    `,
      ["a=inner", "b=only-inner", "after=outer"],
    );
  });

  it("a name absent from the env still cascades to the outer binding", async () => {
    await expectLines(
      `
      var outerOnly = 'outer';
      var env = { other: 1 };
      with (env) { LOG("v=" + outerOnly); }
    `,
      ["v=outer"],
    );
  });

  it("a `with` write still lands on the env property", async () => {
    await expectLines(
      `
      var w = 'outer';
      var env = { w: 'inner' };
      with (env) { w = 'written'; }
      LOG("env=" + env.w);
      LOG("outer=" + w);
    `,
      ["env=written", "outer=outer"],
    );
  });
});

describe("#5271 step 4 — for-in lexical head", () => {
  it("an array-pattern head destructures the KEY STRING's code units", async () => {
    expect(
      await scriptLines(`
      var seen = 'none';
      for (var [a, b] in { ab: null }) { seen = a + '|' + b; }
      LOG("seen=" + seen);
    `),
    ).toEqual(["seen=a|b"]);
  });

  it("a duplicate name in a `var` head lets the LAST element win", async () => {
    expect(
      await scriptLines(`
      var last = 'none';
      for (var [x, x] in { ab: null }) { last = x; }
      LOG("last=" + last);
    `),
    ).toEqual(["last=b"]);
  });

  it("an element past the key's end takes its DEFAULT", async () => {
    expect(
      await scriptLines(`
      var out = 'none';
      for (let [p, q = 'dflt'] in { z: 0 }) { out = p + '|' + q; }
      LOG("out=" + out);
    `),
    ).toEqual(["out=z|dflt"]);
  });

  it("the head's bound names are in TDZ while the RECEIVER is evaluated", async () => {
    expect(
      await scriptLines(`
      var threw = 'no';
      try { (function() { let x = 1; for (let x in { x }) {} })(); } catch (e) { threw = e.name; }
      LOG("threw=" + threw);
    `),
    ).toEqual(["threw=ReferenceError"]);
  });

  it("a lexical head does not leak past the loop over a closed-shape receiver", async () => {
    expect(
      await scriptLines(`
      let x = 'outside';
      for (let x in { i: 0 }) ;
      LOG("x=" + x);
    `),
    ).toEqual(["x=outside"]);
  });

  it("a plain identifier head still enumerates every own key", async () => {
    expect(
      await scriptLines(`
      var acc = '';
      for (var k in { a: 1, b: 2 }) acc = acc + k;
      LOG("acc=" + acc);
    `),
    ).toEqual(["acc=ab"]);
  });

  it("a `let` head still binds the key per iteration and is readable in the body", async () => {
    expect(
      await scriptLines(`
      var acc = '';
      var obj = { p: 1, q: 2 };
      for (let k in obj) acc = acc + k + obj[k];
      LOG("acc=" + acc);
    `),
    ).toEqual(["acc=p1q2"]);
  });

  it("a `for…in` over an array still yields its index keys", async () => {
    expect(
      await scriptLines(`
      var acc = '';
      for (var i in ['a', 'b', 'c']) acc = acc + i;
      LOG("acc=" + acc);
    `),
    ).toEqual(["acc=012"]);
  });

  it("a nullish receiver still yields zero iterations", async () => {
    expect(
      await scriptLines(`
      var n = 0;
      for (var k in null) n = n + 1;
      for (var k2 in undefined) n = n + 1;
      LOG("n=" + n);
    `),
    ).toEqual(["n=0"]);
  });
});

describe("#5271 step 8 — Script-goal semantics", () => {
  it("a strict BLOCK function does not leak its name outside the block", async () => {
    expect(
      await scriptLines(`
      function strictOuter() {
        'use strict';
        var t = 'no';
        try { f; } catch (e) { t = e.name; }
        { function f() {} }
        return t;
      }
      LOG("t=" + strictOuter());
    `),
    ).toEqual(["t=ReferenceError"]);
  });

  it("a SLOPPY block function still leaks per Annex B B.3.3", async () => {
    expect(
      await scriptLines(`
      { function bf() { return 1; } }
      LOG("typeof=" + typeof bf);
    `),
    ).toEqual(["typeof=function"]);
  });

  it("a strict block function is still callable INSIDE its block", async () => {
    expect(
      await scriptLines(`
      'use strict';
      { function g() { return 7; } LOG("inside=" + g()); }
    `),
    ).toEqual(["inside=7"]);
  });

  it("an ordinary nested function declaration in a function body is unchanged", async () => {
    await expectLines(
      `
      function outer() { function inner() { return 3; } return inner(); }
      LOG("outer=" + outer());
    `,
      ["outer=3"],
    );
  });

  it("an ordinary top-level `let`/`const` is not a restricted global", async () => {
    await expectLines(
      `
      let notRestricted = 1;
      const alsoFine = 2;
      LOG("sum=" + (notRestricted + alsoFine));
    `,
      ["sum=3"],
    );
  });

  it("a `var undefined` (not lexical) is NOT a SyntaxError", async () => {
    await expectLines(
      `
      var undefined;
      LOG("ok=1");
    `,
      ["ok=1"],
    );
  });
});

describe("#5271 step 7 — declaration-lane residue", () => {
  it("a `const` for-head still guards its incrementor", async () => {
    await expectLines(
      `
      var t = 'no';
      try { for (const i = 0; i < 1; i++) {} } catch (e) { t = e.name; }
      LOG("t=" + t);
    `,
      ["t=TypeError"],
    );
  });

  it("an anonymous class expression's own `name` is the BINDING name", async () => {
    expect(
      await scriptLines(`
      let cls = class {};
      var gopd = function(o, k) { return Object.getOwnPropertyDescriptor(o, k); };
      var d = gopd(cls, 'name');
      LOG("value=" + d.value);
      LOG("writable=" + d.writable);
      LOG("enumerable=" + d.enumerable);
      LOG("configurable=" + d.configurable);
    `),
    ).toEqual(["value=cls", "writable=false", "enumerable=false", "configurable=true"]);
  });

  it("a NAMED class expression keeps its own name", async () => {
    expect(
      await scriptLines(`
      let xCls = class x {};
      var gopd = function(o, k) { return Object.getOwnPropertyDescriptor(o, k); };
      LOG("name=" + gopd(xCls, 'name').value);
    `),
    ).toEqual(["name=x"]);
  });

  it("a class DECLARATION keeps its declared name", async () => {
    expect(
      await scriptLines(`
      class Decl {}
      var gopd = function(o, k) { return Object.getOwnPropertyDescriptor(o, k); };
      LOG("name=" + gopd(Decl, 'name').value);
      LOG("direct=" + Decl.name);
    `),
    ).toEqual(["name=Decl", "direct=Decl"]);
  });

  it("an ordinary `let` for-head counter is unaffected by the const guard", async () => {
    await expectLines(
      `
      var total = 0;
      for (let i = 0; i < 4; i++) total = total + i;
      LOG("total=" + total);
      var j = 0, seen = 0;
      for (j = 0; j < 3; j += 1) seen = seen + 1;
      LOG("seen=" + seen);
    `,
      ["total=6", "seen=3"],
    );
  });

  it("a `const` for-head with NO incrementor still runs", async () => {
    await expectLines(
      `
      var n = 0;
      for (const c = 5; n < 1; ) { n = n + c; }
      LOG("n=" + n);
    `,
      ["n=5"],
    );
  });
});

describe("#5271 step 5 — a constant fold must not erase a TDZ throw", () => {
  it("a NUMERIC top-level const read before its declaration throws", async () => {
    await expectLines(
      `
      function f() { return x + 1; }
      var t = 'no';
      try { f(); } catch (e) { t = e.name; }
      const x = 1;
      LOG("t=" + t);
    `,
      ["t=ReferenceError"],
    );
  });

  it("a STRING top-level const read before its declaration throws", async () => {
    expect(
      await scriptLines(`
      function g() { return s + '!'; }
      var t = 'no';
      try { g(); } catch (e) { t = e.name; }
      const s = 'a';
      LOG("t=" + t);
    `),
    ).toEqual(["t=ReferenceError"]);
  });

  it("the same folds still happen AFTER the declaration", async () => {
    await expectLines(
      `
      const k = 2;
      const sk = 'a';
      function h() { return k + 1; }
      function hs() { return sk + '!'; }
      LOG("h=" + h());
      LOG("hs=" + hs());
      LOG("inline=" + (k * 3));
      LOG("sinline=" + (sk + 'z'));
    `,
      ["h=3", "hs=a!", "inline=6", "sinline=az"],
    );
  });

  it("a `let` read before its declaration is unaffected by the fold gate", async () => {
    await expectLines(
      `
      var t = 'no';
      function f2() { return y + 1; }
      try { f2(); } catch (e) { t = e.name; }
      let y = 1;
      LOG("t=" + t);
      LOG("after=" + f2());
    `,
      ["t=ReferenceError", "after=2"],
    );
  });
});

describe("#5271 F1 — a hoisted function nested inside a block reads the SAME slot the declaration writes", () => {
  it("if-nested function reading a numeric block `let`", async () => {
    await expectLines(
      `
      function f() { { let x = 5; if (true) { function g() { return x; } return g(); } } }
      LOG("f=" + f());
    `,
      ["f=5"],
    );
  });

  it("if-nested function reading a STRING block `let` (property access on the capture)", async () => {
    await expectLines(
      `
      function s() { { let v = "nine"; if (true) { function g() { return v.length; } return g(); } } }
      LOG("s=" + s());
    `,
      ["s=4"],
    );
  });

  it("inner-block function reading TWO enclosing block bindings", async () => {
    await expectLines(
      `
      function h1() { { let x = 1; { let y = 2; function g() { return x + y; } return g(); } } }
      LOG("h1=" + h1());
    `,
      ["h1=3"],
    );
  });

  it("plain inner block", async () => {
    await expectLines(
      `
      function k8() { { let x = 8; { function g() { return x; } return g(); } } }
      LOG("k8=" + k8());
    `,
      ["k8=8"],
    );
  });

  it("a `const` string read through an inner-block function", async () => {
    await expectLines(
      `
      function c4() { { const s = "four"; { function g() { return s + "!"; } return g(); } } }
      LOG("c4=" + c4());
    `,
      ["c4=four!"],
    );
  });

  it("try-nested function", async () => {
    await expectLines(
      `
      function h5() { { let x = 9; try { function g() { return x; } return g(); } catch (e) { return -1; } } }
      LOG("h5=" + h5());
    `,
      ["h5=9"],
    );
  });

  it("mutation AFTER the declaration is visible to the nested function", async () => {
    await expectLines(
      `
      function h6() { { let x = 1; x = 2; if (true) { function g() { return x; } return g(); } } }
      LOG("h6=" + h6());
    `,
      ["h6=2"],
    );
  });

  it("mutation INSIDE the nested function writes the same slot", async () => {
    await expectLines(
      `
      function c5() { { let x = 2; if (true) { function g() { x = x + 5; return x; } return g(); } } }
      LOG("c5=" + c5());
    `,
      ["c5=7"],
    );
  });

  it("a closure built BEFORE the block's `let` still captures the BLOCK binding", async () => {
    await expectLines(
      `
      function f() {
        var p;
        let x = 'outside';
        { p = function() { return x; }; let x = 'inside'; }
        return p();
      }
      LOG("f=" + f());
    `,
      ["f=inside"],
    );
  });
});

describe("#5271 F2 — the TDZ fold gate must not cost the ordinary constant fold", () => {
  const foldSource = `
      const NAME = "kern";
      function label(n) { return NAME + ":" + n; }
      LOG(label(1));
    `;

  it("a top-level const read from a function declared AFTER it still folds", async () => {
    await expectLines(foldSource, ["kern:1"]);
  });

  it("a call BEFORE the declaration still refuses the fold and throws", async () => {
    // `const/global-closure-get-before-initialization`: an expression statement
    // precedes the declaration, so nothing is provably initialized and the
    // runtime TDZ check must stay.
    await expectLines(
      `
      function f() { return x + 1; }
      var t = 'no';
      try { f(); } catch (e) { t = e.name; }
      const x = 1;
      LOG("t=" + t);
    `,
      ["t=ReferenceError"],
    );
  });
});
