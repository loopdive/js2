// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8468) `&&=`, `||=` and `??=` on the Prepared path. §13.15.2: 1. evaluate the left side to lRef; 2. "Let lVal be ?
// GetValue(lRef)"; 3. where lVal decides the result, return it; then the right side (NamedEvaluation for an anonymous
// function on an identifier), "Perform ? PutValue(lRef, rVal)", return rVal.
import { afterEach, describe, expect, it, vi } from "vitest";
import { refusal } from "./helpers/prepared-node-agreement.js";
import { prints, printsAsNode } from "./helpers/prepared-print-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 120_000;

describe("#8468 — a logical assignment", () => {
  it.each([
    [
      "writes a parameter, a captured variable and a script variable only when its left side does not decide",
      `function f(a, b, c) { a ??= 1; b ||= a; c &&= "c"; return a + ":" + b + ":" + c; }
       print(f()); print(f(0, 0, 0)); print(f(null, "x", true));
       function counter() { var n; var bump = function () { n ??= 5; return (n &&= n + 1); }; bump(); return bump(); }
       print(counter()); var s; print((s ??= "s") + s); print((s &&= "") + "|" + (s ||= "t") + s);`,
    ],
    [
      "nests and reads as an operand",
      `function f(a, b) { a ??= b ??= 7; return a + b; } print(f()); print(f(1)); print(f(undefined, 2));
       var u; (u) ??= 3; print(u); if (u &&= 0) print("no"); else print("else" + u);`,
    ],
    // §10.1.9.2 OrdinarySetWithOwnDescriptor, step 2.a: a write of a non-writable property fails, and strict code throws.
    [
      "never writes where the left side decides, so a frozen object throws only for a write",
      `"use strict"; function f() { "use strict"; var o = Object.freeze({ a: 1, z: 0 });
       print(o.a ??= 2); print(o.a ||= 2); print(o.z &&= 2);
       try { o.z ||= 2; } catch (e) { print(e instanceof TypeError); } try { o.n ??= 2; } catch (e) { print(e instanceof TypeError); }
       print(o.z + String(o.n)); } f();`,
    ],
    // §6.2.5.5 GetValue, step 3.a: an unresolvable reference throws a ReferenceError, in sloppy code too.
    [
      "of an undeclared name throws at the read",
      `var ran = 0; function f() { undeclared ??= ran++; } function g() { "use strict"; undeclared ||= ran++; }
       try { f(); } catch (e) { print(e.name); } try { g(); } catch (e) { print(e.name); } print(ran);`,
    ],
    [
      "names an anonymous function after an identifier, not after a member or through parentheses on the left",
      `var a; a ??= function () {}; var b; b ||= () => 1; var c = 1; c &&= function () {}; var o = {}; o.m ??= function () {};
       print(a.name); print(b.name); print(c.name); print("[" + o.m.name + "]"); var d; d ??= function own() {}; print(d.name);`,
    ],
    [
      "stores a function in a literal's property, which is called afterwards",
      `var o = { f: null, g: null, h: function () { return 0; } }; o.f ??= function () { return 1; }; o.g ||= () => 2;
       o.h &&= function (x) { return x; }; print(o.f() + o.g()); print(o.h(5)); var p = { f: null }; p.f ||= () => 2; print(p.f());`,
    ],
    [
      "reaches the record of a with statement and the arguments object",
      `var w = { a: 0 }; var b; with (w) { a ||= 3; b ??= 4; } print(w.a + ":" + b);
       function f(x) { x ||= 9; return arguments[0]; } print(f(0)); print(f(2));`,
    ],
  ])("%s", async (_shape, program) => printsAsNode(program), SLOW);

  // §6.2.5.5 GetValue, step 3.c stores ToPropertyKey in the reference, whose PutValue reads it (#8577); node converts
  // the key again for the write.
  it(
    "evaluates its reference once, converts the key once, and reads once",
    () =>
      prints(
        `var log = []; var o = { get x() { log.push("get"); return this.v; }, set x(v) { log.push("set"); this.v = v; } };
         function r() { log.push("base"); return o; }
         function k() { log.push("key"); return { toString() { log.push("toString"); return "x"; } }; }
         function v(x) { log.push("rhs"); return x; }
         print(r()[k()] ??= v(1)); print(log.join()); log = [];
         print(r()[k()] ??= v(2)); print(log.join()); log = [];
         print(r()[k()] &&= v(0)); print(r().x ||= v(4)); print(log.join());`,
        [
          "1",
          "base,key,toString,get,rhs,set",
          "1",
          "base,key,toString,get",
          "0",
          "4",
          "base,key,toString,get,rhs,set,base,get,rhs,set",
        ],
      ),
    SLOW,
  );

  // The assignment to a `const` is a TypeError only on the writing path; until #8466 any write of one refuses.
  it(
    "of a const refuses by name",
    async () => expect(await refusal("const k = 0; k ||= 1;")).toContain('assignment to "k"'),
    SLOW,
  );
});
