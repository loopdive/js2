// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9161) Decorators of classes and their elements on the Prepared path. No engine runs them yet, so the answers are
// those of node on TypeScript's down-level output.
import ts from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";
import { compile, type Test262CompileOptions } from "../src/test262/test262-prepared-entry.js";
import { agreesWithNode, nodeOut, preparedOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const options: Test262CompileOptions = { ...preparedOptions(), skipSemanticDiagnostics: true };
const { ES2022 } = ts.ScriptTarget;
const downLevel = (source: string) => ts.transpileModule(source, { compilerOptions: { target: ES2022 } }).outputText;
const agrees = (body: string) => agreesWithNode(body, true, options, (source) => nodeOut(downLevel(source)));

const LOG = `
var log = [];
function d(name) {
  log.push("evaluate " + name);
  return function (value, context) {
    log.push([name, typeof value, context.kind, String(context.name), context.static, context.private].join());
  };
}
function key(name) { log.push("key " + name); return name; }
function error(f) { try { f(); return "none"; } catch (e) { return e.name; } }
`;

describe("#9161 — decorators on the Prepared path", { timeout: 240_000 }, () => {
  it("evaluates and calls them in the proposal's order", () =>
    agrees(`${LOG}
      @d("outer") @d("inner") class C extends (log.push("heritage"), Object) {
        @d("field") [key("f")] = log.push("field value");
        @d("static field") static g = log.push("static field value");
        @d("method") m() {}
        @d("getter") get [key("x")]() { return 1; }
        @d("setter") static set y(v) {}
        @d("private method") #p() {}
        @d("private field") #q = 1;
        undecorated() {}
      }
      new C();
      @d("unread") class Unread {}
      (function () { var E = @d("expression") class {}; @d("nested") class N {} log.push(E.name, N.name); })();
      var out = log.join("\\n");`));

  it("puts what they answer in the place of the value", () =>
    agrees(`${LOG}
      function twice(f) { return function () { return 2 * f.call(this); }; }
      function wrap(C) { return class Wrapped extends C { extra() { return "extra"; } }; }
      var plus = (n) => () => function (v) { return v + n + (this.base || ""); };
      @wrap class C {
        base = 1;
        @(plus("a")) @(plus("b")) x = "x";
        @(plus("c")) static y;
        @(plus("d")) #z = "z";
        z() { return this.#z; }
        @twice m() { return 21; }
        @twice @twice static s() { return 4; }
        @twice get v() { return this.base; }
        @twice #p() { return 5; }
        p() { return this.#p(); }
        static self = () => C;
      }
      var c = new C();
      var out = [c.x, C.y, c.z(), c.m(), C.s(), c.v, c.p(), C.name, c.extra(), C.self() === C].join();`));

  it("calls a member with its object as \`this\`, and refuses other answers", () =>
    agrees(`${LOG}
      var ns = { tag: "ns", see() { log.push(this.tag); }, get deep() { log.push("get"); return this; } };
      class Host { static #hidden() { log.push(this === Host); } static { @Host.#hidden class D {} } }
      class C { @ns.see a() {} @ns.deep.see b() {} @(ns["see"]) c() {} }
      log.push(error(() => { @(() => 1) class A {} }), error(() => { @(() => null) class B {} }));
      log.push(error(() => { @undefined class A {} }), error(() => { class B { @(() => ({})) m() {} } }));
      log.push(error(() => { class B { @(() => "") f; } }));
      var out = log.join();`));

  it("types nothing by the checker's contract of a decorator written in place", () =>
    agrees(`${LOG}
      class C {
        @((g) => function () { return g.call(this) + 1; }) m() { return 1; }
        @(() => () => "s") n() { return 1; }
        @((value, { kind, name }) => { if (kind === "getter") return function () { return name + value.call(this); }; })
        get x() { return 2; }
        @(() => (function (v) { this.kept = v; })) set y(v) {}
        @(() => () => 7) #p() { return 1; }
        p() { return this.#p(); }
        @(() => (v) => v + "!") f = 1;
      }
      var c = new C();
      c.y = 5;
      var access = 1;
      var out = [c.m(), c.n(), c.x, c.kept, c.p(), c.f, access].join();`));

  it("runs static blocks on what the class's decorators answer", () =>
    agrees(`
      class D {}
      var seen;
      @(() => D) class C { static { seen = this === D; } }
      var out = [seen, C === D].join();`));

  // Not node's answer: no `super` of a decorator runs on the down-level output.
  it("reads `super` in an element's decorator from the code around the class", () =>
    agreesWithNode(
      `var log = [];
      class A { static d() { log.push("outer"); } }
      class Z { d() { log.push("inner"); } }
      class K extends A { static t() { class C extends Z { @(super.d) m() { return super.d; } @(super.d) f; } } }
      K.t();
      var out = log.join();`,
      true,
      options,
      () => "outer,outer",
    ));

  it.each([
    [
      "a context member it does not make",
      "function d(v, c) { c.addInitializer(() => {}); } @d class C {}",
      "addInitializer",
    ],
    ["a decorated auto-accessor", "function d() {} class C { @d accessor x; }", "auto-accessor"],
    ["a destructured context member", "function d(v, { access }) {} @d class C {}", "access"],
    ["the class's name in decorator code", "class C { @(() => () => C) static x = 1; }", "code of its decorators"],
    ["a decorated parameter", "function d() {} class C { m(@d x) {} }", "parameter"],
  ])("refuses %s by name", async (_label, source, named) => {
    const result = await compile(source, options, undefined, "refuse");
    expect(result.success).toBe(false);
    expect(result.errors.map(({ message }) => message).join()).toContain(named);
  });
});
