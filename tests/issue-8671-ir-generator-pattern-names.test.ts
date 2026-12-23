// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8671 — the names an array pattern binds in a generator body, read after the pattern. The pattern binds them inside
// the `try` that closes its iterator, and the body's state graph also joins the ways out that never bound them.
import { describe, it } from "vitest";

import { printsAsNode } from "./helpers/prepared-print-agreement.js";

const SLOW = 240_000;
const ALL = `function all(it) { var s = []; for (var v of it) s.push(v); return s.join(); }
`;
const agrees = (what: string, program: string) => it(what, async () => printsAsNode(ALL + program), SLOW);

describe("#8671 names an array pattern binds in a generator body on the Prepared path", () => {
  agrees(
    "read in the same step, across a yield, by a closure, in a loop, written later",
    `function* same(u) { const [x, y] = u; yield x + y; } print(all(same([1, 2])));
function* across(u) { const [x, y] = u; yield x; yield y; } print(all(across([1, 2])));
function* closed(u) { let [x, y] = u; const f = () => x; yield f() + y; } print(all(closed([1, 2])));
function* written(u) { let [x, y] = u; x += 1; yield x + y; } print(all(written([1, 2])));
function* loop(u) { for (var n = 0; n < 2; n++) { const [x] = u; yield x + n; } } print(all(loop([1])));`,
  );

  agrees(
    "with defaults that read an earlier name, nested patterns and a rest element",
    `function* defaults(u) { const [x, y = x + 1] = u; yield x + y; } print(all(defaults([1])));
function* nested(u) { const [[a], b = a, { c: [d] }] = u; yield () => a + b + d; }
print(nested([[1], undefined, { c: [3] }]).next().value());
function* rest(u) { const [x, ...z] = u; yield x + z.length; } print(all(rest([1, 2, 3])));`,
  );

  agrees(
    "captured by a closure in a default of the same pattern, of an array and of an object pattern",
    `function* array(o) { const [x, f = () => x] = o; yield f(); yield x; } print(all(array([1])));
function* object(o) { const { x, f = () => x } = o; yield f(); yield x; } print(all(object({ x: 1 })));
function* head(o) { for (const [a, f = () => a] of o) yield f(); } print(all(head([[1], [2]])));
function* inner(o) { const { p: [a, { q: [b] }], r = b, h = () => a } = o; yield h(); yield b + r; }
print(all(inner({ p: [1, { q: [2] }] })));
function* accessor(o) { const [x] = o; const held = { get x() { return x; } }; yield held.x; } print(all(accessor([4])));`,
  );

  agrees(
    "whose binding throws: the iterator closes and the generator is done",
    `var log = [];
var source = { [Symbol.iterator]() { return { next() { return { value: undefined, done: false }; }, return() { log.push("closed"); return {}; } }; } };
function* g() { const [x = (() => { throw "d"; })()] = source; yield x; }
var i = g();
try { i.next(); } catch (e) { log.push(e); }
print(log.join());
print(i.next().done);`,
  );
});
