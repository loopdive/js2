// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8588 — on the Prepared standalone path, the Annex B String.prototype HTML methods (§B.2.2.2.1 CreateHTML:
// RequireObjectCoercible, ToString(this), ToString of the attribute value with `"` → `&quot;`) and
// Number.prototype.toExponential with a fraction count (§21.1.3.2). Each program is checked against node
// (tests/helpers/prepared-node-agreement.ts).
import { describe, expect, it } from "vitest";
import { analyzeMultiSource } from "../src/checker/index.js";
import { foldsBuiltinMember, pristineBuiltinGlobal } from "../src/ir/realm/builtin-global-binding.js";
import { declaresMemberOf } from "../src/ir/dynamic/source-dynamic-contracts.js";
import { programObjects } from "../src/ir/objects/source-plain-objects.js";
import { abortsAtRunTime, agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 300_000;
const agrees = (body: string) => agreesWithNode(body, true, runnerOptions(), freshRealmOut);

describe("#8588 — String.prototype HTML methods and toExponential agree with node", () => {
  it.each([
    [
      "every tag, direct and through a value, with a non-string receiver",
      `var s = "x<y";
var out = s.anchor("n") + s.big() + s.blink() + s.bold() + s.fixed() + s.fontcolor("red") + s.fontsize(7)
  + s.italics() + s.link("u") + s.small() + s.strike() + s.sub() + s.sup()
  + String.prototype.big.call(42) + String.prototype.bold.call(true) + "".sup();`,
    ],
    [
      "the attribute value converts after the receiver, and each quote is escaped",
      `var log = "";
var r = { toString: function () { log += "r"; return "R"; } };
var v = { toString: function () { log += "v"; return 'a"b""'; } };
var out = String.prototype.link.call(r, v) + log + "x".anchor() + "x".fontsize(undefined) + "x".anchor('"');`,
    ],
    [
      "an uncoercible receiver and an abrupt ToString throw",
      `function te(g) { try { g(); return "none"; } catch (e) { return e instanceof TypeError ? "TE" : e === 1 ? "one" : "other"; } }
var bad = { toString: function () { throw 1; } };
var out = te(function () { String.prototype.big.call(undefined); })
  + te(function () { String.prototype.anchor.call(null, "a"); })
  + te(function () { String.prototype.big.call(bad); })
  + te(function () { "x".anchor(bad); })
  + te(function () { String.prototype.small.call(Symbol("s")); });`,
    ],
    [
      "toExponential: digits, rounding, zero, negatives, non-finite values",
      `function ex(x, f) { return x.toExponential(f) + "|"; }
var out = ex(123.456, 2) + ex(123.456, 0) + ex(0, 0) + ex(0, 3) + ex(-0, 2) + ex(-1.5e-7, 4) + ex(1e21, 3)
  + ex(25, 0) + ex(1.25, 1) + ex(5e-324, 2) + ex(Number.MAX_VALUE, 100) + ex(0.000001, 1) + ex(NaN, 2)
  + ex(Infinity, 1000) + ex(-Infinity, -1) + ex(1, 2.9) + ex(1, "3") + ex(1, NaN);`,
    ],
    [
      "toExponential: the RangeError after the finiteness test, a TypeError for a non-Number this or a Symbol",
      `function re(g) { try { return g(); } catch (e) { return e instanceof RangeError ? "RE" : e instanceof TypeError ? "TE" : "other"; } }
var te = Number.prototype.toExponential;
var out = re(function () { return (1).toExponential(-1); }) + re(function () { return (1).toExponential(101); })
  + re(function () { return NaN.toExponential(Infinity); }) + re(function () { return te.call({}, 1); })
  + re(function () { return te.call("1", 1); }) + re(function () { return NaN.toExponential(Symbol("1")); })
  + te.call(new Number(12.5), 1);`,
    ],
    [
      "an ordinary object's own methods of the same names stay its own",
      `var o = { sub: function (a) { return "s" + a; }, link: 3, toExponential: function () { return "e"; } };
var d = { big: function () { return "B"; } };
var out = o.sub(1) + o.link + o.toExponential(2) + d.big() + ("big" in d) + ("anchor" in String.prototype);`,
    ],
  ])("%s", (_label, body) => agrees(body), SLOW);

  it(
    "toExponential of a finite number without fractionDigits is the named run-time abort",
    async () => {
      await abortsAtRunTime(
        "var out = (1.5).toExponential();",
        { ...runnerOptions(), deferTopLevelInit: true },
        "Number.prototype.toExponential without fractionDigits",
      );
    },
    SLOW,
  );

  it("holds the String or Number wrapper for these names only where the read may reach a primitive's method", () => {
    const wrappers = (source: string) => {
      const ast = analyzeMultiSource({ "./entry.ts": source }, "./entry.ts");
      const { wrappers } = programObjects(
        ast.sourceFiles,
        false,
        {
          isPristineGlobal: pristineBuiltinGlobal(ast.checker, ast.sourceFiles),
          foldsBuiltinMember: foldsBuiltinMember(ast.checker, ast.sourceFiles),
        },
        undefined,
        undefined,
        undefined,
        { declaresMember: declaresMemberOf(ast.checker) },
      );
      return [...wrappers].sort().join(",");
    };
    expect(wrappers(`var o = { sub: function () { return 1; } }; var r = o.sub();`)).toBe("");
    expect(wrappers(`var o = { link: "", small: 1 }; o.link = "u"; var r = o.link + o["small"];`)).toBe("");
    expect(wrappers(`var o = { toExponential: 1 }; var r = o.toExponential;`)).toBe("");
    expect(wrappers(`class A { big() { return 2; } } var r = new A().big();`)).toBe("");
    expect(wrappers(`function f(x: any) { return x.sub(); }`)).toBe("String");
    expect(wrappers(`var s: string | { big(): string } = "x"; var r = s.big();`)).toBe("String");
    expect(wrappers(`var r = "x".big();`)).toBe("String");
    expect(wrappers(`var n = 5; var r = n.toExponential(1);`)).toBe("Number");
  });
});
