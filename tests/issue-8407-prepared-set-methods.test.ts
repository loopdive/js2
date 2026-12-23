// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #8407: the Set methods that take another set on the Prepared path. Each source runs on verified IR and must answer
 * what node answers.
 */
import { describe, it } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SETUP = `
var log = [];
function note(x) { log.push(String(x)); }
function show(s) { return s.size + ":" + Array.from(s).join(); }
function thrown(f) {
  try { return String(f()); } catch (e) {
    return e instanceof TypeError ? "TypeError" : e instanceof RangeError ? "RangeError" : String(e);
  }
}
var A = new Set([1, 2, 3]);
var B = new Set([3, 4, -0]);
`;

describe("#8407 Set methods", () => {
  it("the four that answer a new Set, in key order", async () => {
    await agreesWithNode(
      `${SETUP}note(show(A.union(B)));
note(show(A.intersection(B)));
note(show(A.difference(B)));
note(show(A.symmetricDifference(B)));
var out = log.join(" ");`,
      true,
      runnerOptions(),
    );
  }, 180_000);
  it("the three predicates", async () => {
    await agreesWithNode(
      `${SETUP}note(A.isSubsetOf(B));
note(new Set([1]).isSubsetOf(A));
note(A.isSupersetOf(new Set([1, 2])));
note(A.isSupersetOf(B));
note(A.isDisjointFrom(B));
note(A.isDisjointFrom(new Set([9])));
note(A.isDisjointFrom(new Set([9, 8, 7, 6])));
note(A.isSubsetOf(A));
note(A.isSupersetOf(A));
var out = log.join(" ");`,
      true,
      runnerOptions(),
    );
  }, 180_000);
  it("a Map is a set too, and the smaller side is walked", async () => {
    await agreesWithNode(
      `${SETUP}note(show(A.union(new Map([[7, 1], [1, 2]]))));
note(show(new Set([3, 2, 1, 5, 4]).intersection(new Map([[1, 1], [3, 2]]))));
note(show(new Set([1, 2, 3, 4]).difference(new Set([4]))));
var out = log.join(" ");`,
      true,
      runnerOptions(),
    );
  }, 180_000);
  it("a set-like object: the order of its reads, and a deciding key closes its iterator", async () => {
    await agreesWithNode(
      `${SETUP}function like(size, vals) { return { get size() { log.push("size");
return size;
}, get has() { log.push("has");
return function (x) { log.push("h" + x);
return vals.indexOf(x) >= 0;
};
}, get keys() { log.push("keys");
return function () { var i = 0;
return { get next() { log.push("next");
return function () { return { done: i >= vals.length, value: vals[i++] };
};
}, return: function () { log.push("ret");
return {};
} };
};
} };
} note(show(A.intersection(like(9, [3, 1]))));
note(show(A.intersection(like(2, [3, 1, 3]))));
note(A.isSupersetOf(like(1, [9, 1])));
note(A.isDisjointFrom(like("2", [1, 5])));
note(show(A.symmetricDifference(like(Infinity, [3, 3, -0, 0]))));
var out = log.join(" ");`,
      true,
      runnerOptions(),
    );
  }, 180_000);
  it("an argument that is no set record, and a receiver that is no Set", async () => {
    await agreesWithNode(
      `${SETUP}[undefined, 1, [], { size: NaN }, { size: undefined }, { size: -1 }, { size: 1, has: 1 }, { size: 1, has: function () {}, keys: undefined }, { size: 5, has: function () {}, keys: function () { return 1;
} }].forEach(function (o) { note(thrown(function () { return A.union(o);
}));
});
note(thrown(function () { return Set.prototype.union.call({}, A);
}));
note(thrown(function () { return Set.prototype.union.call(new Map(), A);
}));
var out = log.join(" ");`,
      true,
      runnerOptions(),
    );
  }, 180_000);
  it("a `has` that changes the receiver: `difference` asks for a copy's entries, the others for the live ones", async () => {
    await agreesWithNode(
      `${SETUP}[
  function (own, x) { own.delete(x + 1); if (x === 1) own.add(5); return x === 3; },
  function (own, x) { own.clear(); return x === 2; },
  function (own, x, call) { if (call === 1) { own.delete(1); own.add(1); } return call >= 4; },
].forEach(function (has) {
  ["difference", "intersection", "isSubsetOf", "isDisjointFrom"].forEach(function (name) {
    var own = new Set([1, 2, 3]), calls = [];
    var answer = own[name]({ size: 9, keys: function () {}, has: function (x) {
      calls.push(x);
      return has(own, x, calls.length);
    } });
    note(name + " " + (typeof answer === "boolean" ? answer : show(answer)) + " " + calls.join() + " " + show(own));
  });
});
var out = log.join(" ");`,
      true,
      runnerOptions(),
    );
  }, 180_000);
});
