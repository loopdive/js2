// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const agrees = (source: string) => agreesWithNode(source, true, runnerOptions(), freshRealmOut);

it("findLast and findLastIndex visit every index from the last one down to the first match", async () => {
  await agrees(`
    var out = [];
    function run(receiver, test, self) {
      var seen = [];
      function predicate(value, index, object) {
        seen.push(String(value) + "@" + index + (Object(receiver) === receiver ? object === receiver : typeof object));
        return test.call(this, value, index);
      }
      var element = Array.prototype.findLast.call(receiver, predicate, self);
      seen.push("|");
      out.push(String(element), Array.prototype.findLastIndex.call(receiver, predicate, self), seen.join(","));
    }
    run([1, 2, 3, 4], function (v) { return v % 2; });
    run([1, 2, 3, 4], function (v) { return v === 1; });
    run([1, 2, 3, 4], function () { return 0; });
    run([], function () { return true; });
    run([1, , 3, , ], function (v) { return v === undefined; });
    run([5, 6, 7], function (v, i) { return i === this.at; }, { at: 1 });
    run({ length: 3, 0: "a", 2: "c", 3: "d" }, function () { return ""; });
    run({ length: "2.9", 0: "a", 1: "b", 2: "c" }, function () { return "yes"; });
    run({ length: -1, 0: "a" }, function () { return true; });
    run(true, function () { return true; });
    var method = "findLast", a = [NaN, -0, 1];
    out.push(a[method](function (v) { return v !== v; }), 1 / a.findLast(function (v) { return v === 0; }));
    out = out.join(" ");
  `);
}, 600_000);

it("the length is read once, the elements live, and a callback that is no function is a TypeError", async () => {
  await agrees(`
    var out = [];
    var grown = [1, 2, 3], seen = [];
    grown.findLast(function (v, i) { if (i === 2) { grown.push(9); grown[1] = "new"; } seen.push(v); });
    var shrunk = [1, 2, 3];
    shrunk.findLastIndex(function (v, i) { if (i === 2) shrunk.length = 1; seen.push(v); });
    out.push(seen.join());
    var log = [];
    var logged = {
      get length() { log.push("length"); return { valueOf: function () { log.push("valueOf"); return 2; } }; },
      get 0() { log.push("0"); return "a"; },
      get 1() { log.push("1"); return "b"; },
    };
    out.push(Array.prototype.findLast.call(logged, function () { log.push("call"); return false; }));
    function failure(f) { try { return String(f()); } catch (e) { return e.name || String(e); } }
    out.push(
      failure(function () { return Array.prototype.findLastIndex.call(logged, {}); }),
      log.join(),
      failure(function () { return [].findLast(); }),
      failure(function () { return [1].findLastIndex(null); }),
      failure(function () { return Array.prototype.findLast.call(null, function () {}); }),
      failure(function () { return Array.prototype.findLastIndex.call(undefined, function () {}); }),
      failure(function () { return [1, 2].findLast(function (v) { throw "thrown at " + v; }); }),
      [].findLast.length + [].findLast.name + [].findLastIndex.length + [].findLastIndex.name
    );
    out = out.join(" ");
  `);
}, 600_000);

it("a TypedArray's findLast and findLastIndex visit its own elements", async () => {
  await agrees(`
    var out = [], t = new Uint8Array([3, 4, 5, 6]);
    out.push(t.findLast(function (v) { return v % 2; }), t.findLastIndex(function (v) { return v < 5; }));
    out.push(t.findLast(function (v) { return v > 6; }), t.findLastIndex(function () { return false; }));
    try { Object.getPrototypeOf(Uint8Array.prototype).findLast.call([1], function () { return true; }); }
    catch (e) { out.push(e.name); }
    out = out.join(" ");
  `);
}, 600_000);
