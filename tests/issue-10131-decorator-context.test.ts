// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10131) The rest of the standard decorators: decorated auto-accessors, and the context's `addInitializer`, `access` and
// `metadata`. No engine runs decorators yet, so the answers are those of node on TypeScript's down-level output.
import ts from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Test262CompileOptions } from "../src/test262/test262-prepared-entry.js";
import { agreesWithNode, nodeOut, preparedOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const options: Test262CompileOptions = { ...preparedOptions(), skipSemanticDiagnostics: true };
const { ES2022 } = ts.ScriptTarget;
const downLevel = (source: string) => ts.transpileModule(source, { compilerOptions: { target: ES2022 } }).outputText;
const agrees = (body: string) => agreesWithNode(body, true, options, (source) => nodeOut(downLevel(source)));

const LOG = `
var log = [];
function error(f) { try { f(); return "none"; } catch (e) { return e.name; } }
`;

describe("#10131 — the context of decorators", { timeout: 240_000 }, () => {
  it("runs added initializers in the proposal's order", () =>
    agrees(`${LOG}
      function add(name) {
        return function (value, context) {
          context.addInitializer(function () { log.push(name + "1", typeof this); });
          context.addInitializer(function () { log.push(name + "2", arguments.length); });
        };
      }
      @add("class") class C {
        @add("field") a = log.push("a");
        b = log.push("b");
        @add("static field") static s = log.push("s");
        @add("method") m() {}
        @add("static method") static t() {}
        @add("getter") get g() { return 1; }
        @add("private") #p() {}
        @add("private field") #q = log.push("q");
        static { log.push("block"); }
        constructor() { log.push("constructor"); }
      }
      log.push("made");
      new C();
      var out = log.join();`));

  it("runs them in a class without fields, and in derived classes", () =>
    agrees(`${LOG}
      function bound(value, { name, addInitializer }) { addInitializer(function () { this[name] = this[name].bind(this); }); }
      class A { @bound whoami() { return this instanceof A; } }
      class B extends A { @bound other() { return this instanceof B; } }
      class E extends A {
        constructor() { log.push("before"); super(); log.push(typeof this.whoami); }
        @bound last() { return this instanceof E; }
      }
      function nested() { class F extends A { @bound f() { return this instanceof F; } } return new F(); }
      var { whoami, other } = new B(), { last } = new E(), { f } = nested();
      var out = [whoami(), other(), last(), f(), Object.keys(new B()), log].join();`));

  it("gives the static private elements to the class that a decorator answers", () =>
    agrees(`${LOG}
      var made, contexts = [];
      function keep(value, context) { contexts.push(context.access); }
      function replace(value) { return (made = class extends value {}); }
      @replace class C {
        @keep static accessor #a = 4;
        @keep static #m() { return "m"; }
        static #f = 5;
        static { log.push(this === made, #a in this, this.#a, this.#m(), this.#f); }
        static read(object) { return [object.#a, object.#m(), object.#f]; }
        static has(object) { return [#a in object, #m in object, #f in object]; }
        static above() { return super.toString === Function.prototype.toString; }
      }
      var original = Object.getPrototypeOf(C);
      var out = [log, C.read(C), C.has(C), C.has(original), error(() => C.read(original)), C.above(),
        contexts.map(({ has }) => [has(C), has(original)]), contexts.some(({ get }) => get(C) === 4)].join();`));

  it("registers a class once it is complete", () =>
    agrees(`${LOG}
      var registry = new Map();
      var tag = (name) => (value, context) => {
        context.addInitializer(function () { log.push(this === value, this.ready); registry.set(name, this); });
      };
      @tag("x-one") class One { static ready = "yes"; }
      var Two = @tag("x-two") class { static ready = "also"; };
      var out = [registry.get("x-one") === One, registry.get("x-two") === Two, log].join();`));

  it("refuses an initializer that is late or no function", () =>
    agrees(`${LOG}
      var kept;
      function keep(value, context) { kept = context.addInitializer; log.push(kept.length, error(() => kept(1)), error(() => kept())); }
      class C { @keep m() {} }
      log.push(error(() => kept(() => {})));
      var out = log.join();`));

  it("reads, writes and finds the element by \`access\`", () =>
    agrees(`${LOG}
      var held = {};
      function keep(value, { name, kind, access }) { held[kind + " " + String(name)] = access; log.push(Object.keys(access).join("/")); }
      var key = "computed", symbol = Symbol("s");
      class C {
        @keep f = 1;
        @keep #f = 2;
        @keep m() { return "m"; }
        @keep #m() { return "#m"; }
        @keep get g() { return this.f + 10; }
        @keep set w(v) { this.f = v; }
        @keep static s = 3;
        @keep [key] = 4;
        @keep [symbol] = 5;
        @keep accessor a = 6;
        @keep accessor #a = 7;
      }
      var c = new C();
      for (var name of Object.keys(held)) {
        var target = name === "field s" ? C : c, access = held[name];
        log.push(name, access.has(target), access.has({}));
        if (access.get) { var value = access.get(target); log.push(typeof value === "function" ? value() : value); }
        if (access.set) { access.set(target, 40); log.push(access.get ? access.get(target) : c.f); }
      }
      log.push(error(() => held["field #f"].get({})), error(() => held["field #f"].set({}, 1)), error(() => held["field f"].has(1)));
      var out = log.join();`));

  it("decorates auto-accessors", () =>
    agrees(`${LOG}
      function seen(value, context) {
        log.push(Object.keys(value).join(), typeof value.get, value.set.length, context.kind, String(context.name), context.static, context.private);
      }
      function doubled({ get, set }) {
        return {
          get() { return get.call(this) * 2; },
          set(v) { log.push("set " + v); set.call(this, v + 1); },
          init(v) { log.push("init " + v, typeof this); return v * 10; },
        };
      }
      var plus = (n) => () => ({ init: (v) => v + n });
      class C {
        @seen accessor x = 1;
        @doubled accessor y = 2;
        @doubled static accessor z = 3;
        @plus("a") @plus("b") accessor w = "w";
        @(() => ({})) accessor v = 4;
        @seen accessor #p = 5;
        @seen static accessor q;
        p() { return this.#p; }
      }
      var c = new C();
      c.y = 7; C.z = 8;
      log.push(c.x, c.y, C.z, c.w, c.v, c.p(), C.q);
      log.push(error(() => { class D { @(() => 1) accessor x; } }), error(() => { class D { @(() => null) accessor x; } }));
      log.push(error(() => { class D { @(() => ({ get: 1 })) accessor x; } }));
      log.push(error(() => { class D { @(() => ({ init: 1 })) accessor x; } }));
      var out = log.join();`));

  it("orders decorated auto-accessors with methods, and runs what they add after their own field", () =>
    agrees(`${LOG}
      var d = (name) => (value, context) => {
        log.push(name);
        context.addInitializer(function () { log.push("added by " + name); });
      };
      class C {
        @d("field") f = log.push("f");
        @d("accessor") accessor a = log.push("a");
        @d("method") m() {}
        @d("static accessor") static accessor s = log.push("s");
      }
      new C();
      var out = log.join();`));

  it("has no metadata without \`Symbol.metadata\`", () =>
    agrees(`${LOG}
      function see(value, context) { log.push("metadata" in context, context.metadata, Object.keys(context).join("/")); }
      @see class C { @see m() {} }
      var out = log.join();`));

  it("shares and inherits metadata with \`Symbol.metadata\`", () =>
    agrees(`${LOG}
      Symbol.metadata ??= Symbol("Symbol.metadata");
      var note = (value) => (_, { name, metadata }) => { metadata[name] = value; };
      class A { @note(1) a; @note(2) b() {} }
      @note("class") class B extends A { @note(3) b() {} @note(4) accessor c; }
      class N extends Object { @note(5) n; }
      class Plain extends A {}
      var metadata = B[Symbol.metadata], { value, ...flags } = Object.getOwnPropertyDescriptor(B, Symbol.metadata);
      var out = [
        Object.keys(metadata), metadata.a, metadata.b, metadata.B, Object.getPrototypeOf(metadata) === A[Symbol.metadata],
        Object.getPrototypeOf(A[Symbol.metadata]), N[Symbol.metadata].n, Object.hasOwn(Plain, Symbol.metadata),
        JSON.stringify(flags), value === metadata,
      ].join();`));

  it("answers for the functions it makes as for built-in ones", async () => {
    const source = `
      var names;
      function see(value, { access, addInitializer }) {
        names = [addInitializer.name, access.get.name, access.set.length, "prototype" in access.get, String(access.has)];
        try { new access.get({}); } catch (e) { names.push(e.name); }
      }
      class C { @see f; }
      var out = names.join();`;
    const native = "function has() { [native code] }";
    await agreesWithNode(source, true, options, () => `,get,2,false,${native},TypeError`);
    expect.assertions(expect.getState().assertionCalls);
  });
});
