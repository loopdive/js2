// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8371 — the lazy helpers of %IteratorPrototype% (§27.1.4: map, filter, take, drop, flatMap), %IteratorHelperPrototype%
// and Iterator.from agree with node on the Prepared path.
import { describe, expect, it } from "vitest";

import {
  abortsAtRunTime,
  agreesWithNode,
  preparedOptions,
  runnerOptions,
  runPrepared,
} from "./helpers/prepared-node-agreement.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";

const SLOW = 600_000;
const setup = `var I = Object.getPrototypeOf(Object.getPrototypeOf([][Symbol.iterator]())).constructor;
var IP = I.prototype;
var log = [];
function note(x) { log.push(String(x)); }
function thrown(f) {
  try { f(); return "none"; } catch (e) {
    return e instanceof TypeError ? "TypeError" : e instanceof RangeError ? "RangeError" : String(e);
  }
}
function it(n, tag) {
  var i = 0;
  var o = Object.create(IP);
  o.next = function () { log.push(tag + "n"); i = i + 1; return { value: i, done: i > n }; };
  o.return = function () { log.push(tag + "r"); return {}; };
  return o;
}
function* g() { try { yield 1; yield 2; } finally { log.push("fin"); } }
`;

describe("#8371 the lazy iterator helpers and Iterator.from", () => {
  it.each([
    [
      "map, filter and their chains pull one value at a time and close once",
      `var m = it(3, "a").map(function (x, i) { return x * 10 + i; });
note(m.next().value); note(m.next().value); note(m.return().done); note(m.next().done); note(Object.prototype.toString.call(m));
note(it(6, "b").filter(function (x) { return x % 2 === 0; }).toArray().join());
note(it(9, "j").map(function (x) { return x + 1; }).filter(function (x) { return x % 2; }).take(2).toArray().join());`,
    ],
    [
      "take and drop count, close at the limit and check it first",
      `var t = it(5, "c").take(2); note(t.next().value); note(t.next().value); note(t.next().done); note(t.next().done);
note(it(4, "d").drop(2).toArray().join());
try { it(3, "f").take(-1); } catch (e) { note(e instanceof RangeError); }
try { it(3, "g").take(NaN); } catch (e) { note(e instanceof RangeError); }
var L = it(9, "z").take(Infinity); note(L.next().value); note(it(3, "y").drop(Infinity).next().done);`,
    ],
    [
      "flatMap flattens iterables, rejects primitives and closes the inner iterator before the outer",
      `note(it(2, "e").flatMap(function (x) { return [x, x + 100]; }).toArray().join());
try { it(3, "h").flatMap(function (x) { return 1; }).next(); } catch (e) { note(e instanceof TypeError); }
var u = it(2, "k").map(function (x) { return x; }); u.return(); u.return(); note(u.next().done);
var f2 = it(2, "l").flatMap(function (x) { return it(3, "m"); }); f2.next(); f2.return();
var flat = { [Symbol.iterator]: function () { log.push("iter"); return { next: function () { log.push("n"); return { done: true }; } }; } };
note(it(1, "s").flatMap(function () { return new String("xy"); }).toArray().join());
note(IP.flatMap.call({ i: 0, next: function () { this.i++; return { done: this.i > 2, value: flat }; } }, function (v) { return v; }).next().done);`,
    ],
    [
      "a helper cannot be resumed while it runs",
      `var cell = {}; cell.me = it(2, "i").map(function () { return cell.me.next(); });
try { cell.me.next(); } catch (e) { note(e instanceof TypeError); }`,
    ],
    [
      "over generators: for-of closes them, and each helper is reusable as a detached method",
      `for (var v of g().map(function (x) { return x * 2; })) { note(v); break; }
note(g().take(1).toArray().join()); note(g().take(0).next().done); note(g().drop(1).map(function (x, i) { return x + ":" + i; }).toArray().join());
var h = g().filter(function () { return true; }); h.next(); note(h.next().value); note(h.next().done); note(h.next().done);
note(thrown(function () { IP.flatMap.call(0, function () {}); })); note(thrown(function () { IP.take.call(null, 1); }));`,
    ],
    [
      "what the callback, the limit or the close throws",
      `var source = { next: function () { return { value: 1, done: false }; }, return: function () { log.push("ret"); return 1; } };
note(thrown(function () { IP.take.call(source, { valueOf: function () { log.push("vo"); throw 3; } }); })); note(thrown(function () { IP.map.call(source, 1); }));
note(thrown(function () { var x = IP.map.call(source, function (v) { return v; }); x.next(); x.return(); }));`,
    ],
    [
      "Iterator.from wraps a foreign iterator and keeps an %Iterator%",
      `var w = I.from({ next: function () { return { value: 7, done: false }; } });
note(w.next().value); note(w.return().done); note(w instanceof I); note(Object.prototype.toString.call(w));
note(I.from([4, 5]).toArray().join()); note(I.from("ab").toArray().join());
try { I.from(5); } catch (e) { note(e instanceof TypeError); }`,
    ],
    [
      "the two prototypes and their methods' receivers",
      `var h = Object.getPrototypeOf(it(1, "q").map(function () {})); note(Object.getOwnPropertyNames(h).join()); note(h.next.length + h.return.name);
note(thrown(function () { var p = Object.getPrototypeOf(g().map(function () {})); p.next.call({}); }));
var w = I.from({ next: function () { return 5; }, return: function () { return 7; } }); note(w.next()); note(w.return());
var W = Object.getPrototypeOf(w); note(thrown(function () { W.next.call({}); })); note(I.from(g()) instanceof I);`,
    ],
  ])("%s", (_, body) => agreesWithNode(`${setup}${body}\nvar out = log.join(" ");`), SLOW);

  // Node 22 has no Iterator.concat, so the program asserts the log the specification's steps give.
  it(
    "Iterator.concat and the helpers run over each other",
    async () => {
      const source = `${setup}
note(I.concat([1, 2], it(1, "a")).map(function (x) { return x * 2; }).toArray().join());
note(I.concat(it(2, "b").take(1), it(1, "c").flatMap(function (x) { return [x, x]; })).toArray().join());
var c = I.concat(it(3, "d").map(function (x) { return x; })); c.next(); c.return(); note(c.next().done);
if (log.join(" ") !== "an an 2,4,2 bn br cn cn 1,1,1 dn dr true") throw new Error(log.join(" "));`;
      expect(await runPrepared(source)).toBe("returned");
    },
    SLOW,
  );

  // ES2025 refuses a finite limit over 2^53 - 1 (tc39/ecma262 step 7 of drop and take); node 25 does not yet.
  it(
    "take and drop refuse a finite limit that is no safe integer",
    async () => {
      const source = `${setup}
[IP.take, IP.drop].forEach(function (helper) {
  [Math.pow(2, 53), 1e300, -1, NaN].forEach(function (limit) {
    try { helper.call(it(2, "p"), limit); note("made"); } catch (e) { note(e instanceof RangeError); }
  });
  [Math.pow(2, 53) - 1, Infinity, -0.5].forEach(function (limit) { helper.call(it(2, "q"), limit); });
});
if (log.join() !== "pr,true,pr,true,pr,true,pr,true,pr,true,pr,true,pr,true,pr,true") throw log.join();`;
      expect(await runPrepared(source)).toBe("returned");
    },
    SLOW,
  );

  // §27.1.2.1.2 step 6 calls GeneratorResumeAbrupt, whose step 1 is GeneratorValidate (§27.5.3.2), where "If state is
  // executing, throw a TypeError exception." A `return` that closes its iterators executes; node 25 answers a re-entry
  // `{ value: undefined, done: true }`.
  it.each(["next", "return"])(
    "a helper whose return runs refuses its own %s",
    async (reentry) => {
      const source = `${setup}
[function (s) { return s.map(function (x) { return x; }); }, function (s) { return s.filter(function () { return true; }); },
 function (s) { return s.take(5); }, function (s) { return s.drop(0); }].forEach(function (make) { closes(make, false); });
closes(function (s, inner) { return s.flatMap(function () { return inner; }); }, true);
function closes(make, flat) {
  var helper;
  var again = true;
  function reenter() {
    note("return");
    if (again) { again = false; note(thrown(function () { helper.${reentry}(); })); }
    return {};
  }
  var source = it(9, "o");
  var inner = it(9, "i");
  if (flat) inner.return = reenter; else source.return = reenter;
  helper = make(source, inner);
  helper.next();
  helper.return();
  note(helper.next().done);
}
var one = "on,return,TypeError,true";
if (log.join() !== [one, one, one, one, "on,in,return,TypeError,or,true"].join()) throw new Error(log.join());`;
      expect(await runPrepared(source)).toBe("returned");
    },
    SLOW,
  );

  it.each([
    ["an Array's map", "[1, 2].map(function (v) { return v; });", "[1, 2].some(function (v) { return v; });", 1_000],
    ["Array.from", "Array.from([1]);", "Array.of([1]);", 16_000],
    ["the program's own property", "var o = { from: 3 }; o.from;", "var o = { form: 3 }; o.form;", 2_000],
    // Of unknown type it may be the iterator's `take`; that alone holds no Array.
    ["an untyped take", "(function (o) { o.take; })({ take: 1 });", "(function (o) { o.took; })({ took: 1 });", 20_000],
  ])(
    "%s grows a program that iterates a generator by little",
    async (_, uses, without, most) => {
      const loop = "function* g() { yield 1; } for (var x of g()) x;";
      const size = async (body: string) => (await compileAfterRpc(`${loop}\n${body}`, preparedOptions())).binary.length;
      expect((await size(uses)) - (await size(without))).toBeLessThan(most);
    },
    SLOW,
  );

  it(
    "a helper read off a binding typed as an array aborts where the binding holds an iterator",
    () =>
      abortsAtRunTime(
        `function* g() { yield 1; }
var a = [1];
a = g();
a.map(function (v) { return v; });`,
        runnerOptions(),
      ),
    SLOW,
  );
});
