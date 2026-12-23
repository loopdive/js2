// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8577) The computed key of a member reference on the Prepared path. §6.2.5.5 GetValue, step 3: a. "Let baseObj be ?
// ToObject(V.[[Base]])" throws for `undefined` and `null`; c. only then an unconverted key becomes "? ToPropertyKey",
// stored in V.[[ReferencedName]], so the PutValue of `o[k] += v` or `o[k]++` converts nothing. node 25 converts the key a
// second time for the write, so the rows that count a conversion state their lines.
import { afterEach, describe, it, vi } from "vitest";
import { prints, printsAsNode } from "./helpers/prepared-print-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 120_000;

describe("#8577 — a member reference with a computed key", () => {
  it.each([
    [
      "converts an object key once for the read and the write, after the base and before the right side",
      `var log = []; var o = { get x() { log.push("get"); return 1; }, set x(v) { log.push("set" + v); } };
       function base() { log.push("base"); return o; } function v() { log.push("rhs"); return 1; }
       function key() { log.push("key"); return { toString() { log.push("convert"); return "x"; } }; }
       base()[key()] += v(); print(log.join()); log = []; base()[key()]++; print(log.join()); log = [];
       print(base()[key()] &&= v()); print(log.join());`,
      ["base,key,convert,get,rhs,set2", "base,key,convert,get,set2", "1", "base,key,convert,get,rhs,set1"],
    ],
    [
      "converts a function key and the key of an array and of a proxy once",
      `var n = 0; var o = {}; function k() {} k.toString = function () { n++; return "1"; }; o[k] = 5; n = 0;
       o[k] -= 3; print(o[1] + ":" + n); var a = [1, 2]; n = 0; a[k] *= 4; print(a.join() + ":" + n); var log = [];
       var p = new Proxy({ 1: 1 }, { get(t, name) { log.push("get" + name); return t[name]; },
         set(t, name, v) { log.push("set" + name); t[name] = v; return true; } });
       n = 0; p[k] += 1; print(log.join() + ":" + n);`,
      ["2:1", "1,8:1", "get1,set1:1"],
    ],
  ])("%s", async (_shape, program, lines) => prints(program, lines), SLOW);

  it.each([
    [
      "of a primitive or a Symbol answers as before",
      `var a = [1, 2, 3]; for (var i = 0; i < 3; i++) a[i] += i; print(a.join()); var o = {}; o[1] ??= 4; o[true] ||= 5;
       var s = Symbol("q"); o[s] = 1; o[s] += 2; print(o[1] + o.true + o[s]); a[Symbol.isConcatSpreadable] ??= false;
       print([2].concat(a).length); function f(o, k) { o[k] += 1; return o[k]; } print(f([1, 2], 1) + f({ a: 3 }, "a"));`,
    ],
    [
      "throws a catchable TypeError for a nullish base before the key's conversion and before the right side of a compound",
      `var log = []; var none = null; var absent; var k = { toString() { log.push("convert"); return "x"; } };
       function v() { log.push("rhs"); return 1; }
       [function () { none[k]; }, function () { none[k] = v(); }, function () { absent[k] += v(); }, function () { none[k]++; },
        function () { absent[k] ??= v(); }, function () { none[function () {}] = 1; }, function () { delete none[k]; }
       ].forEach(function (run) { try { run(); } catch (e) { print((e instanceof TypeError) + log.join()); } log = []; });`,
    ],
    [
      "keeps the message for a string and a Symbol key",
      `var none = null; try { none["x"] += 1; } catch (e) { print(e.message); }
       try { none[Symbol("s")] = 1; } catch (e) { print(e.message); } try { none[7]; } catch (e) { print(e.message); }`,
    ],
  ])("%s", async (_shape, program) => printsAsNode(program), SLOW);

  it(
    "leaves an object key out of the message, which node renders its own way",
    async () =>
      prints(
        `var none = null; var absent; try { none[{}]; } catch (e) { print(e.message); }
         try { absent[function () {}] = 1; } catch (e) { print(e.message); }`,
        ["Cannot read properties of null", "Cannot set properties of undefined"],
      ),
    SLOW,
  );
});
