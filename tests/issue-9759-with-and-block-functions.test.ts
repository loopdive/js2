// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#9759) Functions and names in `with`, Annex B functions and `for` heads that test262's staging files found, compared
// with node.

import { describe, expect, it } from "vitest";
import { maskFunctionLabels } from "../src/shared/function-labels.js";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

const programs: Record<string, string> = {
  "functions declared in a with body":
    'var o = { f: function () { return this === o; }, x: 1 }, out = ""; with (o) { function g() { return f(); } x = 2;' +
    ' function* h() { yield x; } out += g() + [...h()]; } out += g() + typeof o.g; var p = { q: "own" };' +
    ' with (p) { function q() { return "fn"; } } out += p.q + q();',
  "functions and classes named by a with body's assignment":
    "var out = ''; (function () { var o = { d: null }; with (o) { d = function* () {}; out += d.name; d = async function () {};" +
    " out += d.name; d = class {}; out += d.name; d = class C { m() { return 4; } }; } out += o.d.name + new o.d().m(); })();",
  "names that Array.prototype[Symbol.unscopables] lists":
    'var values = "v", fill = 3, out = ""; with ([1, 2]) { out += values + fill + length; fill = 4; }' +
    " try { with ([]) { entries; } } catch (e) { out += e.name; } with ({ keys: 5 }) { out += keys; } out += fill;",
  "built-in constructors called in a with body":
    'var out; with ({}) { out = String(5) + Number("3") + Array(3).length + Array.isArray([]) + JSON.stringify([Boolean(1)]); }',
  "a generator or an async function of a block":
    "var out = (function () { { function* g() {} async function a() {} } return typeof g + typeof a; })();",
  "labelled functions":
    "var out = ''; { out += f(); l0: l: function f() { return 3; } } out += f(); switch (1) { case 1: out += g(); case 2: l: function g() { return 5; } }" +
    " function k() { l: function i() { return 7; } return i(); } out += k() + String(k);" +
    " function t(s) { try { eval(s); } catch (e) { out += e.name; } } t('{ h(); l: function h() {} }'); t('if (1) l: function h() {}');",
  "the texts of functions beside an eval that is written into the program":
    "a: function f() { b: function g() {} return 1; } (0, eval)('function h() { return 2; }'); var out = f.toString() + h.toString();",
  "an object literal of a with in a program with a constructor":
    "function C(m) { this.message = m; } var out = ''; with ({ y: { z: 1 }, x: 1, [Symbol.unscopables]: { x: true } })" +
    " (() => { out += y.z; try { x; } catch (e) { out += e.name; } })(); out += new C(2).message;",
  "a labelled function in the text of an eval in sloppy and in strict code":
    "var out = ''; function t(s) { eval(s); try { eval('\"use strict\";' + s); } catch (e) { out += e.name; } }" +
    ` t('eval("h(); l: function h() { out += 1; }")');`,
  "a labelled function in the text of an eval in a text, where eval may be replaced": `var out = ''; if (out) eval = 5; function t(s) { eval(s); } t('eval("h(); l: function h() { out += 1; }")');`,
  "an eval whose text is an eval": `var out = ""; function t(s) { return eval(s); } out += t('eval("h(); function h() { out += 1; } 5")');`,
  "an eval whose text is an eval and an error":
    `var out = "", r = 0; try { out += eval('eval("5") )'); } catch (e) { out += e.name; }` +
    ` try { eval('eval("r = 1") ]'); } catch (e) { out += e.name; } try { eval('eval("r = 2 )")'); } catch (e) { out += e.name; } out += r;`,
  "a closure in the head of a for that captures the head's name":
    "var save, out = ''; for (let f = (save = function () { return f; }); ; ) break; out += save() === save;" +
    " (function () { for (let x = (save = () => x, 5); x < 7; x++); out += save(); })();" +
    " try { for (let y = (() => y)(); ; ) break; } catch (e) { out += e.name; }",
};

describe("#9759 with and block functions", () => {
  it.concurrent.each(Object.entries(programs))(
    "%s",
    async (_name, program) => agreesWithNode(program, true, runnerOptions()),
    120_000,
  );

  it("keeps the labels where they are an error", () => {
    for (const source of [
      "l: { l: function f() {} }",
      "while (0) l: function f() {}",
      "function g() { 'use strict'; l: function f() {} }",
    ])
      expect(maskFunctionLabels(source, false)).toBe(source);
  });
});
