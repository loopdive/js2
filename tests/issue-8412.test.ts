// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8412 — the names an array pattern binds in the body of a generator or an async function outlive the `try` that closes
// the pattern's iterator, in whatever state of the frame the code after it runs. Each program prints as node does.
import { afterEach, it, vi } from "vitest";
import { printsAsNode } from "./helpers/prepared-print-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 600_000;
const agrees = (what: string, program: string) => it(what, async () => printsAsNode(program), SLOW);

agrees(
  "a sync generator: a parameter's value, a `yield`'s, nested patterns with defaults, a `catch` and a loop's rest",
  `function* g(z) {
  var [x, { y: [w = 7] }] = z; yield x; print(w);
  const [c] = yield 2; print(c);
  try { throw [1, 2]; } catch ([p, q]) { yield p; print(q); }
  for (let [k, ...r] of [[5, 6, 7], [8]]) { yield k; print(r.length); }
}
var i = g([1, { y: [] }]);
print(i.next().value); print(i.next().value); print(i.next([9]).value); print(i.next().value); print(i.next().value); i.next();`,
);

agrees(
  "an async function and an async generator: names read after an `await`, and a sent value",
  `var f = async function (z) { var [a, b = 3] = z; await null; print(a + b); };
async function* g() { var [c] = yield 1; print(c); var [d] = yield 2; print(d); }
f([4]); var i = g(); i.next(); i.next([5]); i.next([6]);`,
);

agrees(
  "the iterator is closed once, before the names are read, and a throw of it leaves the frame",
  `var it = {}, n = 0;
it[Symbol.iterator] = function () { return { next: function () { return { value: ++n, done: false }; },
  return: function () { print("closed"); if (n > 2) throw "bad close"; return {}; } }; };
function* g() { var [a] = it; print("a" + a); yield a; var [b, c] = it; print("no"); }
var i = g(); print(i.next().value); try { i.next(); } catch (e) { print(e); }`,
);
