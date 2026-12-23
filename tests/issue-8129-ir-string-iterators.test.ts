// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8129 — String iterators on the Prepared path: String.prototype[@@iterator] creates one over ToString of its `this`,
// %StringIteratorPrototype%.next steps it by code points (a surrogate pair is one value, a lone surrogate its own),
// and a for-of (any head, over a static or a dynamic string or a String object), Array.from, an array pattern and a
// keyed collection's constructor iterate a string through it. The family is held only where the checker types an
// iterated value as a string.
import { describe, expect, it } from "vitest";

import { analyzeMultiSource } from "../src/checker/index.js";
import { foldsBuiltinMember, pristineBuiltinGlobal } from "../src/ir/realm/builtin-global-binding.js";
import { stringTypedOf } from "../src/ir/dynamic/source-dynamic-contracts.js";
import { programObjects } from "../src/ir/objects/source-plain-objects.js";
import { abortsAtRunTime, agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 180_000;

describe("#8129 String iterators", () => {
  it(
    "next steps by code points: pairs, lone surrogates, exhaustion",
    () =>
      agreesWithNode(
        `var out = "";
var lo = "\\uD834", hi = "\\uDF06";
var it = ("a" + lo + hi + "b" + hi + lo + "c" + lo)[Symbol.iterator]();
for (var i = 0; i < 8; i++) { var r = it.next(); out += (r.done ? "|" : r.value.length) + ","; }
out += it.next().value + "" + it.next().done;
var e = ""[Symbol.iterator]().next();
out += "," + Object.keys(e).join("") + e.done;`,
      ),
    SLOW,
  );

  it(
    "for-of over a static string, a String object and with var, let, const and assignment heads",
    () =>
      agreesWithNode(
        `var out = "";
for (var a of "x\\uD83D\\uDE00y") out += a.length;
for (let b of new String("pq")) out += b;
for (const c of "abc") { if (c === "b") break; out += c; }
var d;
for (d of "mn") out += d;
var s = "\\uDC00\\uD800";
for (var [e] of s) out += e.length;
var fs = [];
for (let f of "uv") fs.push(function () { return f; });
out += "," + fs[0]() + fs[1]();`,
        true,
        runnerOptions(),
      ),
    SLOW,
  );

  it(
    "Array.from, an array pattern and a collection constructor iterate a string",
    () =>
      agreesWithNode(
        `var out = "";
var s = "r\\uD83D\\uDE00t";
out += Array.from(s).length + Array.from("xyz", function (c, i) { return c + i; }).join("");
var [p, q, ...rest] = "ijkl";
out += p + q + rest.join("");
out += "," + new Set("aab").size + new Map([["k", 1]]).size;`,
      ),
    SLOW,
  );

  it(
    "String.prototype[@@iterator] and %StringIteratorPrototype%: coercion, internal slots and shape",
    () =>
      agreesWithNode(
        `var out = "";
var method = String.prototype[Symbol.iterator];
var it = "s"[Symbol.iterator]();
var proto = Object.getPrototypeOf(it);
out += method.name + method.length + proto.next.name + proto.next.length + proto[Symbol.toStringTag];
try { method.call(undefined); } catch (err) { out += err instanceof TypeError; }
try { method.call(null); } catch (err) { out += err instanceof TypeError; }
try { proto.next.call({}); } catch (err) { out += err instanceof TypeError; }
try { proto.next.call([].values()); } catch (err) { out += err instanceof TypeError; }
out += "," + method.call({ toString: function () { return "ok"; } }).next().value + method.call(12).next().value;
out += "," + (Object.getPrototypeOf(proto) === Object.getPrototypeOf(Object.getPrototypeOf([].values())));
out += (it[Symbol.iterator]() === it) + ("next" in it) + ("zz" in it);`,
      ),
    SLOW,
  );

  it(
    "a for-of over a value the checker does not type as a string stays the named abort",
    async () => {
      await abortsAtRunTime(
        `function f(v) { var r = ""; for (var c of v) r += c; return r; }
f("ab");`,
        runnerOptions(),
        "for-of over a string",
      );
    },
    SLOW,
  );

  it("holds String iterators only where the checker types an iterated value as a string", () => {
    const holds = (source: string) => {
      const ast = analyzeMultiSource({ "./entry.ts": source }, "./entry.ts");
      return programObjects(
        ast.sourceFiles,
        false,
        {
          isPristineGlobal: pristineBuiltinGlobal(ast.checker, ast.sourceFiles),
          foldsBuiltinMember: foldsBuiltinMember(ast.checker, ast.sourceFiles),
        },
        undefined,
        undefined,
        undefined,
        { stringTyped: stringTypedOf(ast.checker) },
      ).realmFamilies.has("stringIterator");
    };
    const arrays = "var a = [1, 2]; var t = 0; for (var x of a) t += x; var [p] = a;";
    expect(holds(`${arrays} var l = String(t) + "s";`)).toBe(false);
    expect(holds(`${arrays} function f(v) { for (var c of v) t++; }`)).toBe(false);
    expect(holds(`var n = 0; for (var c of "ab") n++;`)).toBe(true);
    expect(holds(`var s = "ab"; var [p] = s;`)).toBe(true);
    expect(holds(`var b = Array.from(new String("ab"));`)).toBe(true);
    expect(holds(`var m = String.prototype[Symbol.iterator];`)).toBe(true);
    expect(holds(`var c = new Set("ab");`)).toBe(true);
    expect(holds(`var x = { from: function (v) { return v; } }; var y = x.from("ab");`)).toBe(false);
  });
});
