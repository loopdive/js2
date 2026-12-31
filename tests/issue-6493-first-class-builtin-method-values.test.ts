// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#6493) A builtin prototype method read as a VALUE and then CALLED, under
 * `--target standalone`.
 *
 * `src/codegen/builtin-value-read.ts`'s last arm, and `makeGlue`'s
 * `emitProtoMemberBodyRefusal`, degrade an unwired first-class builtin method to
 * a catchable `TypeError: <key> is not yet implemented in --target standalone`.
 * That refusal is a SAFETY NET and stays; what this file pins is that
 * `Function.prototype.call`, `Function.prototype.apply` and the
 * `Object.prototype.toString` [[ErrorData]] receiver no longer reach it.
 *
 * Four of the seven `it`s were verified RED on the branch base — the three
 * `Function.prototype.<m>` ones with `… is not yet implemented in --target
 * standalone`, and the `Object.prototype.toString` one on its `err` line. The
 * other three are GUARDS, green on base too: they assert that the properties
 * this change could plausibly have broken (the catchable-TypeError refusal, the
 * `.length`/`.name` metadata, and the still-unwired generic arm) did not move.
 *
 * Output is read back host-free through the module's own `__stdout_prepare` /
 * `__stdout_char` exports (#3469), the channel the test262 runner uses — a
 * standalone module cannot hand a string to the host any other way. Every probe
 * value is untyped, exactly as a plain-JavaScript test262 program writes it:
 * the whole defect class lives on the dynamic path, and a statically-typed
 * probe takes a different lowering and hides it.
 */
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import { itCompletesAsNode } from "./helpers/answers-as-node.js";

/**
 * Compile `body` as a standalone module and return the lines it printed.
 * `LOG(s)` is `console.log`.
 */
async function runLines(body: string): Promise<string[]> {
  const source = `function LOG(s) { console.log(s); }\n${body}\n`;
  const result = await compile(source, {
    allowJs: true,
    fileName: "issue-6493-first-class-builtin-method-values.js",
    skipSemanticDiagnostics: true,
    target: "standalone",
    nativeStrings: true,
    deferTopLevelInit: true,
  });
  expect(result.success, result.errors.map((e) => `L${e.line}: ${e.message}`).join("\n")).toBe(true);
  // A leaked host import would make every assertion below meaningless.
  expect(result.imports.map((i) => `${i.module}::${i.name}`)).toEqual([]);
  const { instance } = await WebAssembly.instantiate(result.binary, {});
  const exports = instance.exports as Record<string, (...args: number[]) => number>;
  let threw = false;
  try {
    exports.__module_init!();
  } catch {
    threw = true;
  }
  const length = exports.__stdout_prepare!() | 0;
  let sink = "";
  for (let i = 0; i < length; i++) sink += String.fromCharCode(exports.__stdout_char!(i) & 0xffff);
  const lines = sink.split("\n").filter((l) => l.length > 0);
  if (threw) lines.push("THREW");
  return lines;
}

describe("#6493 first-class builtin method values (standalone)", () => {
  it("Error.prototype.stack step 1 throws for EVERY non-Object receiver", async () => {
    // RED on base only in the sense that base never got here: the
    // `Function.prototype.call` refusal fired first and was itself a TypeError,
    // which is why `built-ins/Error/prototype/stack/{getter,setter}-this-not-
    // object.js` passed by accident. With `call` working, the accessor's own
    // §1 has to hold, and it now does for all seven bad receivers.
    //
    // The last three lines are the CONTROL that the widening did not overshoot:
    // a genuine Error still answers a string, and an ordinary object and a
    // String WRAPPER object (which is an Object, not a primitive) both still
    // ANSWER rather than throw.
    const lines = await runLines(`
      var get = Object.getOwnPropertyDescriptor(Error.prototype, "stack").get;
      function t(label, v) {
        try { LOG(label + "=" + (typeof get.call(v))); } catch (e) { LOG(label + "!throws"); }
      }
      t("undef", undefined);
      t("null", null);
      t("bool", true);
      t("num", 1);
      t("str", "");
      t("bigint", BigInt(0));
      t("sym", Symbol("s"));
      t("err", new Error("x"));
      t("obj", {});
      t("strwrapper", new String("x"));
    `);
    expect(lines).toEqual([
      "undef!throws",
      "null!throws",
      "bool!throws",
      "num!throws",
      "str!throws",
      "bigint!throws",
      "sym!throws",
      "err=string",
      "obj=undefined",
      "strwrapper=undefined",
    ]);
  });

  it("§CreateDataPropertyOrThrow / §Set step 4 — a Proxy trap that returns false throws TypeError", async () => {
    // (#6493 S4) The two halves of
    // `built-ins/Error/prototype/stack/setter-proxy-trap-rejects.js`, the one
    // row rounds 1-2 lost. RED on base twice over: base refused
    // `Function.prototype.call` outright, and after S1 landed BOTH halves
    // completed silently.
    //
    // WHY THE RECEIVER IS SPELLED THIS WAY. A `$Proxy` stored in a `var` whose
    // inferred type is the TARGET'S OBJECT SHAPE (lib.d.ts types
    // `new Proxy<T>(t, h)` as `T`) is nulled on the way into the struct-typed
    // local, so it reaches the setter as a null externref and dies at §1
    // instead. That is a PRE-EXISTING defect unrelated to this arm — measured
    // identically for a plain user function (`c.call(probe, p)` where `p` is
    // such a var binds `this` to globalThis) — and it is why the second half is
    // written over a `JSON.parse` (`any`-typed) target here: with a shape-typed
    // var it would "pass" off the §1 TypeError without ever reaching §Set.
    // See the issue file's S4 section.
    //
    // Lines 3-4 are the ORDER-PRESERVATION control: a trap that THROWS must
    // propagate its own completion unchanged, never be converted into this
    // arm's TypeError. Lines 5-6 pin that the trap runs EXACTLY ONCE — a
    // success bit inferred by re-reading the property would show n=2 and add an
    // observable `getOwnPropertyDescriptor` trap call.
    const lines = await runLines(`
      var set = Object.getOwnPropertyDescriptor(Error.prototype, "stack").set;
      function verdict(label, recv) {
        try { set.call(recv, "v"); LOG(label + "=no-throw"); }
        catch (e) { LOG(label + "=" + (e instanceof TypeError ? "TypeError" : e.constructor.name + ":" + e.message)); }
      }
      verdict("defineFalse", new Proxy({}, { defineProperty: function () { return false; } }));
      verdict("setFalse", new Proxy(JSON.parse('{"stack":"old"}'), { set: function () { return false; } }));
      verdict("defineThrows", new Proxy({}, { defineProperty: function () { throw new RangeError("boom"); } }));
      verdict("setThrows", new Proxy(JSON.parse('{"stack":"old"}'), { set: function () { throw new RangeError("boom"); } }));
      var dn = 0;
      var dt = JSON.parse('{}');
      set.call(new Proxy(dt, { defineProperty: function (t, k, d) { dn++; t[k] = d.value; return true; } }), "v");
      LOG("defineTrue=n" + dn + ":" + dt.stack);
      var sn = 0;
      var st = JSON.parse('{"stack":"old"}');
      set.call(new Proxy(st, { set: function (t, k, v) { sn++; t[k] = v; return true; } }), "v");
      LOG("setTrue=n" + sn + ":" + st.stack);
    `);
    expect(lines).toEqual([
      "defineFalse=TypeError",
      "setFalse=TypeError",
      "defineThrows=RangeError:boom",
      "setThrows=RangeError:boom",
      "defineTrue=n1:v",
      "setTrue=n1:v",
    ]);
  });

  it("the Proxy arm does NOT fire for an ordinary receiver", async () => {
    // (#6493 S4) The control that the new `ref.test $Proxy` split left the
    // ordinary path alone. Every line below is GREEN on this branch before the
    // S4 arm as well — that is the point: they are the "did not move" half of
    // the claim, and the trap-ABSENT proxy lines are the ones that would break
    // first if the arm believed `__proxy_set_dispatch`'s trap-absent
    // `ref.null.extern` placeholder (which reads as ToBoolean false).
    const lines = await runLines(`
      var set = Object.getOwnPropertyDescriptor(Error.prototype, "stack").set;
      var o = {}; set.call(o, "v"); LOG("create=" + o.stack);
      var o2 = { stack: "old" }; set.call(o2, "w"); LOG("assign=" + o2.stack);
      var e1 = new Error("x"); set.call(e1, "z");
      LOG("error=" + Object.getOwnPropertyDescriptor(e1, "stack").value);
      try { set.call(Error.prototype, "v"); LOG("home=no-throw"); } catch (e) { LOG("home=" + e.constructor.name); }
      var ct = JSON.parse('{}');
      set.call(new Proxy(ct, {}), "v"); LOG("proxy-no-trap-create=" + ct.stack);
      var at = JSON.parse('{"stack":"old"}');
      set.call(new Proxy(at, {}), "v"); LOG("proxy-no-trap-assign=" + at.stack);
    `);
    expect(lines).toEqual([
      "create=v",
      "assign=w",
      "error=z",
      "home=TypeError",
      "proxy-no-trap-create=v",
      "proxy-no-trap-assign=v",
    ]);
  });
});

/** Each script throws when something is wrong. */
const SCRIPTS = {
  "Function.prototype.call invoked through a value forwards receiver and arguments": `function LOG(s) { console.log(s); }

      var c = Function.prototype.call;
      function f(a, b) { return this.tag + "/" + a + "/" + b; }
      function g() { return "g:" + this.tag; }
      try { LOG("two=" + c.call(f, { tag: "T" }, 1, 2)); } catch (e) { LOG("two!" + e.message); }
      try { LOG("zero=" + c.call(g, { tag: "U" })); } catch (e) { LOG("zero!" + e.message); }
      try { LOG("again=" + c.call(f, { tag: "V" }, 8, 9)); } catch (e) { LOG("again!" + e.message); }`,
  "Function.prototype.call.bind(fn) — the propertyHelper uncurry shape, on a USER function": `function LOG(s) { console.log(s); }

      var f = function (a) { return "f(" + this.tag + "," + a + ")"; };
      var b = Function.prototype.call.bind(f);
      try { LOG("b=" + b({ tag: "T" }, 9)); } catch (e) { LOG("b!" + e.message); }
      try { LOG("b2=" + b({ tag: "U" }, 8)); } catch (e) { LOG("b2!" + e.message); }`,
  "Function.prototype.apply invoked through a value spreads the array-like": `function LOG(s) { console.log(s); }

      var ap = Function.prototype.apply;
      function f(a, b) { return this.tag + "/" + a + "/" + b; }
      function g() { return "g:" + this.tag; }
      try { LOG("two=" + ap.call(f, { tag: "T" }, [1, 2])); } catch (e) { LOG("two!" + e.message); }
      try { LOG("none=" + ap.call(g, { tag: "U" })); } catch (e) { LOG("none!" + e.message); }
      try { LOG("nullish=" + ap.call(g, { tag: "W" }, null)); } catch (e) { LOG("nullish!" + e.message); }`,
  "§20.2.3.1 step 3 — a PRIMITIVE argArray is a TypeError, Symbol included": `function LOG(s) { console.log(s); }

      var ap = Function.prototype.apply;
      function f(a, b) { return "" + a + b; }
      function t(label, v) {
        try { LOG(label + "=" + ap.call(f, null, v)); } catch (e) { LOG(label + "!" + e.message); }
      }
      t("sym", Symbol("s"));
      t("bigint", BigInt(3));
      t("num", 5);
      t("str", "ab");
      t("bool", true);
      t("arr", [7, 8]);
      var o = {}; o.length = 2; o[0] = 1; o[1] = 2;
      t("arraylike", o);`,
  "a non-callable receiver is a catchable TypeError, never a trap": `function LOG(s) { console.log(s); }

      var c = Function.prototype.call;
      var ap = Function.prototype.apply;
      var verdict = "no-throw";
      try { c.call({}); } catch (e) { verdict = e instanceof TypeError ? "TypeError" : "other"; }
      LOG("call=" + verdict);
      verdict = "no-throw";
      try { ap.call({}, {}, []); } catch (e) { verdict = e instanceof TypeError ? "TypeError" : "other"; }
      LOG("apply=" + verdict);
      function FACTORY() {}
      FACTORY.prototype = Function.prototype;
      var obj = new FACTORY();
      verdict = "no-throw";
      try { obj.call(); } catch (e) { verdict = e instanceof TypeError ? "TypeError" : "other"; }
      LOG("inherited=" + verdict);`,
  "§20.2.3 arity and name metadata on the reflective values": `function LOG(s) { console.log(s); }

      LOG("call.len=" + Function.prototype.call.length);
      LOG("apply.len=" + Function.prototype.apply.length);
      LOG("call.name=" + Function.prototype.call.name);
      LOG("apply.name=" + Function.prototype.apply.name);
      var d = Object.getOwnPropertyDescriptor(Function.prototype, "apply");
      LOG("gopd.len=" + d.value.length);
      var a = Function.prototype.apply;
      LOG("residual.var-apply.len=" + a.length);`,
  "Object.prototype.toString through a value answers for null, undefined and an Error": `function LOG(s) { console.log(s); }

      var t = Object.prototype.toString;
      function tag(label, v) {
        try { LOG(label + "=" + t.call(v)); } catch (e) { LOG(label + "!" + e.message); }
      }
      tag("undef", undefined);
      tag("null", null);
      tag("err", new Error("x"));
      tag("obj", {});
      tag("arr", [1, 2]);
      tag("err2", new TypeError("y"));`,
  "the generic refusal is still there for a builtin method with no body": `function LOG(s) { console.log(s); }

      var d = WeakRef.prototype.deref;
      var verdict = "no-throw";
      try { d.call({}); } catch (e) { verdict = e instanceof TypeError ? "TypeError" : "other"; }
      LOG("refusal=" + verdict);`,
};

describe("#6493 first-class builtin method values (standalone) (scripts)", () => {
  itCompletesAsNode(SCRIPTS);
});
