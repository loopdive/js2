// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8468) `&&=`, `||=` and `??=` on the Prepared path. §13.15.2: 1. evaluate the left side to lRef; 2. "Let lVal be ?
// GetValue(lRef)"; 3. where lVal decides the result, return it; then the right side (NamedEvaluation for an anonymous
// function on an identifier), "Perform ? PutValue(lRef, rVal)", return rVal.
import { afterEach, describe, it, vi } from "vitest";
import { prints, printsAsNode } from "./helpers/prepared-print-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 240_000;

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
      "names an anonymous function after an identifier, not after a member",
      `var a; a ??= function () {}; var b; b ||= () => 1; var c = 1; c &&= function () {}; var o = {}; o.m ??= function () {};
       print(a.name); print(b.name); print(c.name); print("[" + o.m.name + "]"); var d; d ??= function own() {}; print(d.name);`,
    ],
    // §8.4.5 NamedEvaluation follows IsFunctionDefinition and IsIdentifierRef of the left side, which is no
    // IdentifierRef in parentheses.
    [
      "does not name a function after a target in parentheses",
      `var a; (a) = function () {}; var b; (b) ??= function () {}; function f(p) { (p) &&= function () {}; return p.name; }
       print("[" + a.name + "]"); print("[" + b.name + "]"); print("[" + f(1) + "]");`,
    ],
    [
      "writes a local, a parameter and a member in parentheses, as a plain and a compound assignment do",
      `function uncalled(p) { (p) += 1; (p) ??= 1; ((p)) = 1; return p; } function f(p) { (p) ??= 1; (p) += 2; return p; }
       print(f(null) + ":" + f(0)); function g() { let x = 1; (x) = 1.5; let y = 1; ((y)) += 0.25; (x) &&= x + y; return x; }
       print(g()); let s = 1; (s) = 5; (s) += 2; print(s); print((s) = 8); var o = { x: 1 }; (o.x) = 2; (o["x"])++; (o.y) ||= o.x;
       print(o.x + o.y); function chain() { let a, b; (a) = (b) = 4; return a + b; } print(chain());`,
    ],
    [
      "in parentheses steps a loop's counter and changes its bound, its array and a string that grows in it",
      `function f() { var s = 0; for (let i = 0; i < 5; (i) += 1) s += i; for (let i = 0; i < 9; i++) { s += i; (i) += 1; }
       for (let i = 0; i < 5; (i) = i + 1) s += i; return s; } print(f());
       function g() { var a = [1, 2, 3]; var s = 0; for (var i = 0; i < a.length; i++) { if (i === 1) (a) = [9]; s += a[i] === undefined ? 100 : a[i]; }
       var b = [1, 2, 3]; for (var j = 0; j < b.length; j++) { if (j === 0) (b.length) = 2; s += b[j]; } return s; } print(g());
       function h() { let s = ""; for (let i = 0; i < 4; i++) (s) += "ab"; (s) = s + "c"; return s + s.length; } print(h());`,
    ],
    [
      "in parentheses is the target of a for-of head and of a pattern",
      `function f(p) { for ((p) of [1, "b", 3]); return p; } print(f(0)); function g() { let x = 1; x = 2; for ((x) of [1.5]); return x; } print(g());
       function h(p) { [(p)] = ["s"]; return p; } print(h(1)); function k(p) { ({ a: (p) } = { a: "t" }); return p; } print(k(1));
       function m(p) { for ([(p)] of [[1], ["u"]]); return p; } print(m(0)); var s; for ((s) of ["v"]); print(s);`,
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
    // §13.15.2: PutValue runs only where the right side is taken; §9.1.1.1.5 step 5.b: a write of a const throws a TypeError.
    [
      "of a const throws only where it writes, after the right side ran, and not for a function's own name in sloppy code",
      `const k = 0; try { k ||= 1; } catch (e) { print(e.name); } try { print(k &&= 1); } catch (e) { print("no"); } print(k);
       function rhs() { print("rhs"); return 1; } const o = { a: 1 }; print((o ??= rhs()).a); try { (o) &&= rhs(); } catch (e) { print(e.name); }
       function f() { const c = null; try { c ??= rhs(); } catch (e) { print(e.name); } return c; } print(f());
       for (const x of [0, 1]) { try { x ||= 5; print(x); } catch (e) { print(e.name); } }
       var g = function own() { own &&= 4; return own === g; }; print(g());
       var s = function own() { "use strict"; try { own &&= 4; } catch (e) { return e.name; } }; print(s());`,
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
});
