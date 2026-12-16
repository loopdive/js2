// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7471 — `delete` on the Prepared whole-program path (strict entry, standalone). Slice 1: `delete <recv>.<key>` is the
// realm's OrdinaryDelete for an object or a function (`js.object.delete`, the kernel's `deleteOwn`), a TypeError in
// strict code where it answers `false`, and the wrapper's answer for a primitive. Slice 2: `delete <name>` of a binding
// a function or the script declares answers `false` unevaluated; any other operand that is no reference is evaluated
// and answers `true`. Each program runs with node's answer (returns) and a wrong one (throws).
import { runInNewContext } from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  abortBodies,
  abortsAtRunTime,
  agreesWithNode,
  freshRealmOut,
  gapText,
  preparedOptions,
  refusal,
  runPrepared,
  runnerOptions,
} from "./helpers/prepared-node-agreement.js";
import { compile } from "../src/test262/test262-prepared-entry.js";

afterEach(() => vi.restoreAllMocks());

/** A sloppy script row, compiled as the test262 runner compiles one. */
const script = (body: string) => agreesWithNode(body, true, runnerOptions());

describe("#7471 slice 1 — delete of an object's or a function's member", () => {
  it.each([
    [
      "a configurable property, an absent key and an inherited key",
      "var proto = {q: 2}; var o = Object.create(proto); o.p = 1;" +
        ' var out = "" + (delete o.p) + "," + o.p + "," + (delete o.z) + "," + (delete o.q) + "," + o.q + "," + proto.q;',
    ],
    [
      "a computed key evaluated once through OrdinaryDelete",
      'var n = 0; var o = {"1": 3, "2": 4}; function key() { n++; return 1; }' +
        ' var out = "" + (delete o[key()]) + "," + n + "," + o["1"] + "," + o["2"];',
    ],
    [
      "a delete result in a Boolean short-circuit assignment",
      "function f(o, k) { var deleted = false; deleted = deleted || delete o[k]; return deleted; }" +
        ' var o = {p: 1}; var out = "" + f(o, "p") + "," + o.p;',
    ],
    [
      "computed non-configurable keys in strict and sloppy code",
      'var o = {}; Object.defineProperty(o, "p", {value: 1}); var k = "p";' +
        ' function strictDelete(key) { "use strict"; return delete o[key]; }' +
        ' var out = "" + (delete o[k]); try { strictDelete(k); } catch (e) { out += "," + (e instanceof TypeError); }' +
        ' out += "," + o.p;',
    ],
    [
      "a non-configurable property in sloppy code",
      'var o = {}; Object.defineProperty(o, "p", {value: 1}); var out = "" + (delete o.p) + "," + o.p;',
    ],
    [
      "a non-configurable property in strict code",
      '"use strict"; var o = {}; Object.defineProperty(o, "p", {value: 1}); var out = "none";' +
        ' try { delete o.p; } catch (e) { out = e.name + "," + (e instanceof TypeError); } out = out + "," + o.p;',
    ],
    [
      "an accessor, its getter not called",
      'var n = {calls: 0}; var o = {}; Object.defineProperty(o, "p", {get: function () { n.calls = n.calls + 1; return 1; },' +
        ' configurable: true}); var out = "" + (delete o.p) + "," + n.calls + "," + o.p;',
    ],
    [
      "a nested member, its receiver evaluated once",
      "var n = {calls: 0}; var a = {b: {c: 1}}; function g() { n.calls = n.calls + 1; return a; }" +
        ' var out = "" + (delete g().b.c) + "," + n.calls + "," + a.b.c + "," + (delete a.b) + "," + a.b;',
    ],
    [
      "a function's length, name and prototype",
      'function f(x) {} var out = "" + (delete f.length) + "," + f.length + "," + (delete f.name) + ",[" + f.name + "],"' +
        ' + (delete f.prototype) + "," + typeof f.prototype;',
    ],
    [
      "a function's prototype in strict code",
      '"use strict"; function f(x) {} var out = "none"; try { delete f.prototype; } catch (e) { out = e.name; }',
    ],
    [
      "a number's, a Boolean's and a string's member, and a nullish receiver",
      'function d(v) { return delete v.x; } var out = "" + d(1) + "," + d(true) + "," + d("ab");' +
        " function e(v) { try { return delete v.p; } catch (err) { return err.name; } }" +
        " out = out + String(e(undefined)) + String(e(null));",
    ],
    [
      "in a function, its value read",
      'function f(o) { return delete o.p; } var o = {p: 1}; var out = "" + f(o) + "," + o.p + "," + f(o);',
    ],
    [
      "a function-local object's member",
      'function f() { var o = {p: 1, q: 2}; delete o.p; return "" + o.p + "," + (delete o.q) + "," + o.q; }' +
        " var out = f();",
    ],
  ])("answers %s as node does", (_label, body) => script(body), 180_000);

  // The three Object rows of the o411 sample (#7354), each a statement-form delete after an `Object` static.
  it.each([
    [
      "built-ins/Object/create/15.2.3.5-4-121",
      "var descObj = new Error(); descObj.configurable = true; var newObj = Object.create({}, {prop: descObj});" +
        ' var result1 = newObj.hasOwnProperty("prop"); delete newObj.prop; var result2 = newObj.hasOwnProperty("prop");' +
        ' var out = "" + same(result1) + "," + same(result2);',
    ],
    [
      "built-ins/Object/defineProperties/15.2.3.7-5-b-59",
      'var obj = {}; Object.defineProperties(obj, {prop: {configurable: true}}); var result1 = obj.hasOwnProperty("prop");' +
        ' delete obj.prop; var result2 = obj.hasOwnProperty("prop"); var out = "" + same(result1) + "," + same(result2);',
    ],
    [
      "built-ins/Object/defineProperty/15.2.3.6-3-124",
      'var obj = {}; Object.defineProperty(obj, "property", {configurable: "false"});' +
        ' var beforeDeleted = obj.hasOwnProperty("property"); delete obj.property;' +
        ' var afterDeleted = obj.hasOwnProperty("property"); var out = "" + same(beforeDeleted) + "," + same(afterDeleted);',
    ],
  ])(
    "answers the shape of %s as node does",
    (_label, body) => script(`var same = function (v) { return v; }; ${body}`),
    180_000,
  );

  // (PRV-7471 B1) The delete follows the Prepared code strictness, the rule `dyn.member_set` follows: with
  // `inferModuleStrictArguments: false` a module-flagged source is sloppy code, so the delete answers `false`; the
  // ordinary pipeline's rule would make it strict and throw.
  it("follows the Prepared code strictness of a source with an export", async () => {
    // `export {}` makes the source a module to TypeScript; the option decides whether that makes its code strict.
    const source =
      'export {}; function f() { var o = {}; Object.defineProperty(o, "p", {value: 1}); return delete o.p; }' +
      " if (f() !== false) throw 1;";
    expect(await runPrepared(source, { ...preparedOptions(), inferModuleStrictArguments: false })).toBe("returned");
    expect(await runPrepared(source, { ...preparedOptions(), inferModuleStrictArguments: true })).toBe("threw");
  }, 180_000);

  // A string's own `length` and indices need the String exotic the realm lacks; a receiver that may also hold
  // `undefined` answers that kind, so the string's arm is the run-time abort.
  it.each([
    [
      "a string's length",
      'var s = "ab"; var x = delete s.length;',
      "member delete 'length' of a string needs its own length and index properties",
    ],
    [
      "a string's index",
      'var s = "ab"; var x = delete s["0"];',
      "member delete '0' of a string needs its own length and index properties",
    ],
    // (#7489) The same for a function's own `arguments` on a receiver that may also be an object.
    [
      "a function's own arguments",
      "function f() {} var o = {}; if (o) o = f; var x = delete o.arguments;",
      "member delete 'arguments' of a function needs a sloppy function's own arguments object",
    ],
    [
      // (#7692) A key the receiver lacks answers `true`, but for a member the realm left out of the receiver itself.
      "an unpinned computed string key",
      'var k = "map"; var x = delete Array.prototype[k];',
      "a computed string key the receiver's chain lacks: it may name a built-in member the realm did not hold",
    ],
  ])(
    "ends %s at the run-time abort (#7486: its reason)",
    // In a fresh realm: a row deletes a built-in's member.
    (_label, source, reason) => abortsAtRunTime(source, runnerOptions(), reason, (body) => runInNewContext(body, {})),
    180_000,
  );

  it.each([
    [
      "a function's own arguments",
      "function f() {} var x = delete f.arguments;",
      gapText("member delete 'arguments' of a function needs a sloppy function's own arguments object"),
    ],
  ])("refuses %s by name", async (_label, source, reason) => {
    expect(await refusal(source, runnerOptions())).toContain(reason);
  });

  // (#7609) Script-level `this` is the realm's global object, sealed: the delete of its member never answers.
  // The name is one no `var` declares: a declared `var` the script observes is now a real global-object property.
  it(
    "ends a delete of `this`'s member at the run-time abort",
    () => abortsAtRunTime("var out = delete this.y;", runnerOptions(), undefined, (body) => runInNewContext(body, {})),
    180_000,
  );

  // (#7609) A script `var` is a non-configurable property of the global object: its delete answers `false`.
  it(
    "answers a delete of `this`'s member that a script var declares as node does",
    () => agreesWithNode('var x = delete this.x; var out = "" + x;', true, runnerOptions(), freshRealmOut),
    180_000,
  );
});

describe("#7471 slice 2 — delete of a name", () => {
  it.each([
    ["a script var", 'var v = 1; var out = "" + (delete v) + "," + v;'],
    ["a script var, parenthesised", 'var v = 1; var out = "" + (delete (v)) + "," + v;'],
    ["a local", 'function f() { var w = 2; return "" + (delete w) + "," + w; } var out = f();'],
    ["a parameter", 'function f(p) { return "" + (delete p) + "," + p; } var out = f(3);'],
    ["a function's name", 'function g() { return 1; } var out = "" + (delete g) + "," + g();'],
    ["a named function expression's own name", 'var h = function k() { return delete k; }; var out = "" + h();'],
    ["a comma expression, evaluated", 'var x = 1; var out = "" + (delete (0, x)) + "," + x;'],
    ["the statement form", 'var v = 1; delete v; var out = "" + v;'],
    // (#7840) A class is a value on the Prepared path, so its name is a binding the lowering resolves: no refusal.
    ["a class name", 'class C {} var out = "" + (delete C);'],
  ])("answers %s as node does", (_label, body) => script(body), 180_000);

  // (PRV-7471 point 8) An early SyntaxError, before any lowering; the checker reports it too (code 1102).
  it("rejects a delete of a name in strict code early", async () => {
    const source = '"use strict"; var v; delete v;';
    expect(await refusal(source, runnerOptions())).toBe("Delete of an unqualified identifier in strict mode");
    const result = await compile(source, preparedOptions(), undefined, "refuse");
    expect(result.success).toBe(false);
    expect(result.errors.map((error) => error.code)).toContain(1102);
  });

  // `arguments` in a non-arrow function is its own binding, so the delete answers `false`; the Prepared path lowers only
  // `arguments.length` of it (#7562), so the function is that run-time abort, not the delete's.
  it("answers a function's arguments, the function aborting at its arguments object", async () => {
    expect(new Function("function f(a) { return delete arguments; } return f(1);")()).toBe(false);
    expect(
      await abortBodies('function f(a) { return delete arguments; } var g = f; var out = "" + g(1);', runnerOptions()),
    ).toEqual(["f: ir/from-ast: arguments object beyond arguments.length (f)"]);
  });

  it.each([
    [
      "an undeclared name",
      "var x = delete y;",
      'ir/from-ast: delete of "y", which names no binding this lowering resolves',
    ],
    ["NaN", "var x = delete NaN;", 'ir/from-ast: delete of "NaN", which names no binding this lowering resolves'],
    [
      "arguments at script level",
      "var x = delete arguments;",
      'delete of "arguments", which names no binding this lowering resolves',
    ],
  ])("refuses %s by name", async (_label, source, reason) => {
    expect(await refusal(source, runnerOptions())).toContain(reason);
  });

  // (PRV-7471 B2) A `with` binding is an object environment's, whose [[Delete]] can answer `true` (node: `true`). The
  // Prepared path lowers no `with` today, so the function is the run-time abort before the delete arm is asked.
  it("ends a delete of a with-scope binding at its function's abort", async () => {
    expect(new Function("with ({x: 1}) { return delete x; }")()).toBe(true);
    expect(
      await abortBodies("function f() { with ({x: 1}) { return delete x; } } var out = f();", runnerOptions()),
    ).toEqual(["f: ir/from-ast: unsupported tail statement WithStatement in f"]);
  });
});
