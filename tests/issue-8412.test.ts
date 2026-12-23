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

agrees(
  "a function made inside or after the pattern captures its names, before and after a suspension",
  `function* g(z, xs) {
  var [k, h = function () { return k; }, c = h()] = z; print(k + c);
  xs.forEach(function (x) { print(x + k); }); yield k; xs.forEach(function (x) { print(x + k + h()); });
  for (const [n, v] of new Map([["a", [1]], ["b", [2]]])) { v.forEach(function (x) { print(n + x); }); yield n; }
  try { throw z; } catch ([m]) { xs.forEach(function (x) { print(x + m); }); yield m; }
}
for (var q of g([4], [5, 6])) print(q);
(async function (z) { const [a, ...r] = z; await 0; [1].forEach(function (x) { print(x + a + r.length); }); })([7, 8]);`,
);

agrees(
  "each iteration of a loop has names of its own",
  `function* g(z) {
  var fs = [];
  for (const v of z) { let [a] = v; fs.push(function () { return a; }); yield a; }
  for (const v of z) { let [a] = [v]; fs.push(function () { return a.length; }); yield v.length; }
  print(fs.map(function (f) { return f(); }).join());
}
for (var q of g([[1], [2]])) print(q);`,
);

// A pattern over a literal binds its values without an iterator, so nothing carries its names.
agrees(
  "a literal initializer: strings, defaults, nested patterns and captured names",
  `function* g(xs) {
  var [s, t] = ["x", "y"]; print(s + t); yield 1; const [u, v] = ["m", "n"]; yield u; print(v);
  var [a = "d", b = 2] = [undefined]; yield a + b; var [c, { d }] = [1, { d: "q" }]; yield c; print(d);
  var { e: [f] } = { e: ["w"] }; yield f; var [i, j] = [xs.length, xs.length + 1]; xs.forEach(function (x) { print(x + i + j + c); });
}
for (var q of g([5])) print(q);
(async function () { const [s, t] = ["x", "y"]; await 0; print(s + t); })();`,
);

// A nested pattern closes its own iterator, so the rest of the pattern around it runs behind a `try` too.
agrees(
  "a name of a nested pattern read later in the pattern around it",
  `function* g(z, o) {
  var [[a], b = a, f = function () { return a; }] = z; yield b; print(a + f());
  var { q: [r], s = r, [r]: t } = o; yield s; print(r + t);
  for (const [[k], [m = k], n = k + m] of [[[1], []], [[2], [3]]]) { yield n; print(k + m); }
  try { throw z; } catch ([[c], d = c]) { yield d; print(c); }
}
for (var q of g([[4]], { q: ["k"], k: "v" })) print(q);
(async function (z) { const [[a, ...c], b = a + c.length] = z; await 0; print(a + b); })([[4, 5]]);`,
);

// (#8608) The name of a pattern read in a `finally` around a `yield` made the frame refuse its own entry state.
agrees(
  "a pattern's name read in a `finally` around a `yield`",
  `function* g(o) { const [a] = o; print(a); try { yield 1; } finally { print(a); } }
for (const v of g([1])) print(v);
function* h(o) { for (const [a] of o) { try { yield 1; } finally { print(a); } } }
for (const v of h([[1], [2]])) print(v);`,
);
