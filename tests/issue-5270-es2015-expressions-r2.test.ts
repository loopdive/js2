// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#5270) ES2015 standalone expressions, r2 residual pass.
 *
 * One `describe` per implementation step. Every standalone pin asserts the
 * module emits ZERO host imports (`result.imports` empty — the same gate the
 * test262 runner applies, #2961) and reads its output back through the module's
 * own `__stdout_prepare` / `__stdout_char` exports (#3469), the only host-free
 * channel a standalone module has.
 *
 * Each pin was verified to FAIL on the pre-change tree (file-copy A/B).
 */
import { describe, it } from "vitest";
import { expectCompiledCompletes, itCompletesAsNode } from "./helpers/answers-as-node.js";

describe("#5270 step 1 — tail calls in return position", () => {
  // The specification asks for them in strict code. V8 has none, so these are compared with the specification.
  it.each([
    [
      "in a comma expression of a named function expression",
      `(function f(n) { if (n === 0) { callCount += 1; return; } return 0, f(n - 1); }(100000));`,
    ],
    [
      "through a function value in a variable",
      `var f = function (n) { if (n === 0) { callCount += 1; return; } return f(n - 1); };
       f(100000);`,
    ],
    [
      "in a conditional whose result is an object",
      `function f(n) { if (n === 0) { callCount += 1; return { done: true }; } return n > 0 ? f(n - 1) : null; }
       if (!f(100000).done) throw new Error("result");`,
    ],
  ])("100000 calls deep %s", async (_title, body) => {
    await expectCompiledCompletes(
      `"use strict"; var callCount = 0;\n${body}\nif (callCount !== 1) throw new Error("calls: " + callCount);`,
    );
  });
});

/** Each script throws when something is wrong. */
const SCRIPTS = {
  "emits the funcref trampoline forwarder as return_call": `var callCount = 0;
       (function () {
         var bump = 1;
         function f(n) { if (n === 0) { callCount += bump; return; } return f(n - 1); }
         var alias = f;
         alias(10);
       })();`,
  "keeps a NON-tail call non-tail (the addition still needs the frame)": `function LOG(s) { console.log(s); }

      function sumTo(n) { if (n === 0) return 0; return n + sumTo(n - 1); }
      LOG("sum=" + sumTo(10));`,
  "keeps ordinary (non-recursive) calls and their return values intact": `function LOG(s) { console.log(s); }

      function twice(n) { return n * 2; }
      function apply(fn, n) { return fn(n); }
      var obj = { m: function (n) { return this.base + n; }, base: 10 };
      LOG("a=" + twice(21) + " b=" + apply(twice, 5) + " c=" + obj.m(7));`,
  "still runs a try/catch around a tail-position call (#1972 stays refused)": `function LOG(s) { console.log(s); }

      function boom() { throw new Error("x"); }
      function guarded() { try { return boom(); } catch (e) { return "caught"; } }
      LOG(guarded());`,
  "answers %Object.prototype% for an ordinary literal, through a runtime read": `function LOG(s) { console.log(s); }

      var o; o = { a: 1 };
      var empty; empty = {};
      LOG("a=" + (Object.getPrototypeOf(o) === Object.prototype) +
          " b=" + (Object.getPrototypeOf(empty) === Object.prototype) +
          " c=" + (Object.getPrototypeOf(o) === Object.getPrototypeOf(empty)));`,
  "keeps an explicit null prototype null": `function LOG(s) { console.log(s); }

      var o; o = Object.create(null);
      LOG("created=" + (Object.getPrototypeOf(o) === null));`,
  "sets [[Prototype]] from a colon __proto__ and defines no own property": `function LOG(s) { console.log(s); }

      var proto = {};
      var object = { __proto__: proto };
      LOG("proto=" + (Object.getPrototypeOf(object) === proto) +
          " notObjectProto=" + (Object.getPrototypeOf(object) !== Object.prototype) +
          " desc=" + (Object.getOwnPropertyDescriptor(object, "__proto__") === undefined));`,
  "honours { __proto__: null } and ignores a non-object __proto__ value": `function LOG(s) { console.log(s); }

      var nulled = { __proto__: null };
      var num = { __proto__: 1 };
      var str = { __proto__: "s" };
      var bool = { __proto__: true };
      LOG("null=" + (Object.getPrototypeOf(nulled) === null) +
          " nullDesc=" + (Object.getOwnPropertyDescriptor(nulled, "__proto__") === undefined) +
          " num=" + (Object.getPrototypeOf(num) === Object.prototype) +
          " str=" + (Object.getPrototypeOf(str) === Object.prototype) +
          " bool=" + (Object.getPrototypeOf(bool) === Object.prototype));`,
  "keeps a COMPUTED ['__proto__'] key an ordinary own property": `function LOG(s) { console.log(s); }

      var proto = {};
      var own = {};
      var obj = { __proto__: proto, ["__proto__"]: own };
      LOG("proto=" + (Object.getPrototypeOf(obj) === proto) +
          " hasOwn=" + Object.prototype.hasOwnProperty.call(obj, "__proto__") +
          " value=" + (obj.__proto__ === own));`,
  "leaves an ordinary literal's own properties and prototype reads unchanged": `function LOG(s) { console.log(s); }

      var o = { a: 1, b: "two" };
      LOG("a=" + o.a + " b=" + o.b +
          " keys=" + Object.keys(o).join(",") +
          " hasA=" + o.hasOwnProperty("a") +
          " toString=" + (typeof o.toString));`,
  "keeps Object.setPrototypeOf(o, null) answering null": `function LOG(s) { console.log(s); }

      var o; o = { a: 1 };
      LOG("before=" + (Object.getPrototypeOf(o) === Object.prototype));
      Object.setPrototypeOf(o, null);
      LOG("nulled=" + (Object.getPrototypeOf(o) === null));`,
  "keeps the two shapes distinct": `function LOG(s) { console.log(s); }

      var obj = { a: 1 };
      var obj = { b: 2 };
      LOG("a=" + String(obj.a) + " b=" + String(obj.b));`,
  "handles a non-literal first declaration followed by a method literal": `function LOG(s) { console.log(s); }

      var obj = Object.defineProperty({}, "attr", { get: function () { return 1; } });
      var obj = { method: function () { return 7; } };
      LOG("m=" + obj.method());`,
  "leaves same-shape redeclarations and single declarations alone": `function LOG(s) { console.log(s); }

      var same = { a: 1 };
      var same = { a: 2 };
      var once = { x: 1, y: 2 };
      LOG("same=" + same.a + " once=" + once.x + "," + once.y);`,
  "passes the string 'default' to a user @@toPrimitive": `function LOG(s) { console.log(s); }

      var left = {}; var right = {}; var log = "";
      left[Symbol.toPrimitive] = function (h) { log += "L" + h; return 1; };
      right[Symbol.toPrimitive] = function (h) { log += "R" + h; return 2; };
      var r = left + right;
      LOG(log + " r=" + r);`,
  "runs ToPrimitive for a bare `+` expression statement": `function LOG(s) { console.log(s); }

      var log = ""; var left = {}; var right = {};
      left[Symbol.toPrimitive] = function () { log += "L"; };
      right[Symbol.toPrimitive] = function () { log += "R"; };
      left + right;
      LOG("log=" + log);`,
  "runs ToPrimitive for a bare `==` expression statement": `function LOG(s) { console.log(s); }

      var n = 0; var y = {};
      y[Symbol.toPrimitive] = function () { n++; };
      0 == y;
      LOG("n=" + n);`,
  "leaves ordinary arithmetic, comparison and valueOf coercion unchanged": `function LOG(s) { console.log(s); }

      var o = { valueOf: function () { return 4; } };
      LOG("a=" + (1 + 2) + " b=" + (o * 3) + " c=" + (o - 1) +
          " d=" + (o == 4) + " e=" + (o === 4) + " f=" + (2 < 3) + " g=" + ("a" + 1));`,
  'answers `"prototype" in <arrow>` false': `function LOG(s) { console.log(s); }

      const af = () => {};
      LOG("literal=" + ("prototype" in (() => {})) +
          " binding=" + ("prototype" in af) +
          " typeofArrow=" + (typeof (() => {})));`,
  "poisons caller/arguments on an arrow": `function LOG(s) { console.log(s); }

      var arrowFn = () => {};
      var threw = 0;
      try { arrowFn.caller; } catch (e) { if (e instanceof TypeError) threw++; }
      try { arrowFn.arguments; } catch (e) { if (e instanceof TypeError) threw++; }
      LOG("threw=" + threw +
          " ownCaller=" + arrowFn.hasOwnProperty("caller") +
          " ownArguments=" + arrowFn.hasOwnProperty("arguments"));`,
  "leaves ordinary functions and ordinary `in` unchanged": `function LOG(s) { console.log(s); }

      function ordinary() {}
      var o = { a: 1 };
      LOG("fnProto=" + ("prototype" in ordinary) +
          " protoIsObj=" + (typeof ordinary.prototype) +
          " inOwn=" + ("a" in o) +
          " inMissing=" + ("b" in o) +
          " inInherited=" + ("toString" in o));`,
  "member-assignment: arrow.prototype = 5": `function LOG(s) { console.log(s); }
const arrow = () => 1;
       arrow.prototype = 5;
       LOG("in=" + ("prototype" in arrow) + " value=" + arrow.prototype);`,
  'computed member-assignment: arrow["prototype"] = 9': `function LOG(s) { console.log(s); }
const a2 = () => 1;
       a2["prototype"] = 9;
       LOG("in=" + ("prototype" in a2));`,
  'Object.defineProperty(arrow, "prototype", …)': `function LOG(s) { console.log(s); }
const a1 = () => 1;
       Object.defineProperty(a1, "prototype", { value: 3, writable: true, enumerable: false, configurable: true });
       LOG("in=" + ("prototype" in a1));`,
  "Object.assign(arrow, { prototype: 4 }) — standalone": `function LOG(s) { console.log(s); }
const a3 = () => 1;
         Object.assign(a3, { prototype: 4 });
         LOG("in=" + ("prototype" in a3));`,
  "still answers false for a const arrow that is never written to": `function LOG(s) { console.log(s); }
const fresh = () => 1;
       LOG("binding=" + ("prototype" in fresh) + " literal=" + ("prototype" in (() => {})));`,
  "array-destructuring rebind: [a] = src": `function LOG(s) { console.log(s); }
let a = () => 1;
       const src = [function () { return 2; }];
       [a] = src;
       LOG("in=" + ("prototype" in a));`,
  "object-destructuring rebind: ({ a } = src)": `function LOG(s) { console.log(s); }
let a = () => 1;
       const src = { a: function () { return 2; } };
       ({ a } = src);
       LOG("in=" + ("prototype" in a));`,
  "for-of head rebind: for (a of src) {}": `function LOG(s) { console.log(s); }
let a = () => 1;
       const src = [function () { return 2; }];
       for (a of src) { }
       LOG("in=" + ("prototype" in a));`,
  "plain rebind: a = function () {}": `function LOG(s) { console.log(s); }
let a = () => 1;
       a = function () { return 2; };
       LOG("in=" + ("prototype" in a));`,
};

describe("#5270 step 1 — tail calls in return position (scripts)", () => {
  itCompletesAsNode(SCRIPTS);
});
