// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8595 — a computed string that a later step of a generator body reads, on the Prepared path. The native frame has no
// field for a native string, so it holds the string's externref view (`core/frame-forms.ts`), as it holds a captured
// cell's and a closure's (#8348).
import { describe, it } from "vitest";

import { printsAsNode } from "./helpers/prepared-print-agreement.js";

const SLOW = 240_000;
const ALL = `function all(it) { var s = []; for (var v of it) s.push(v); return s.join(); }
`;
const agrees = (what: string, program: string) => it(what, async () => printsAsNode(ALL + program), SLOW);

describe("#8595 computed strings in a generator's frame on the Prepared path", () => {
  agrees(
    "a string read by a later step, with and without a suspension in between",
    `function* here(a) { print(a.join("-") + 1); yield 1; } here([1, 2]).next();
function* across(q) { var s = String(q); yield 1; yield s; } print(all(across(2)));
function* operand(q) { yield \`\${q}-\${yield 1}\`; } var i = operand(2); i.next(); print(i.next(3).value);
function* kind(q) { yield typeof q + (yield 1); } var k = kind(2); k.next(); print(k.next(3).value);
function* loop(q) { var s = "a" + q; for (var n = 0; n < 2; n++) { s += n; yield s; } } print(all(loop(1)));`,
  );

  agrees(
    "a string that branches join: computed or literal, with a suspension in one branch, and in try and finally",
    `function* pure(c, y) { var s = c ? "a" : String(y); yield 1; yield s; } print(all(pure(0, 5))); print(all(pure(1, 5)));
function* split(c, y) { var s = c ? (yield 1, "a") : String(y); yield s; yield s + "b"; }
print(all(split(0, 5))); print(all(split(1, 5)));
function* guarded(y) {
  try { var s = String(y); yield s; throw s + "e"; } catch (e) { yield s + e; } finally { yield s + "f"; }
}
print(all(guarded(5)));`,
  );

  agrees(
    "a captured string, a default parameter's, a property key's and a compared one",
    `function outer(n) { var t = \`\${n}\`; return function* (d = \`\${n}d\`) { yield t; t += "x"; yield t + d; }; }
print(all(outer(1)()));
function* keys(n) { var o = {}; o[\`k\${n}\`] = yield 1; yield Object.keys(o).join(); delete o[\`k\${n}\`]; yield Object.keys(o).length; }
print(all(keys("n")));
function* compared(n) { var a = \`\${n}\`; yield a == (yield 1); yield a < "z" ? a : "b"; } print(all(compared(1)));`,
  );

  agrees(
    "names an array pattern binds, read after its iteration: across a yield, by a closure, in a loop, with defaults",
    `function* across(u) { const [x, y] = u; yield x; yield y; } print(all(across([1, 2])));
function* strings(s) { const u = [s, s + "k"]; const [x, y = \`\${x}y\`, ...z] = u; yield x + y + z.length; } print(all(strings("a")));
function* nested(u) { const [[a], b = a, { c: [d] }] = u; yield () => a + b + d; }
print(nested([[1], undefined, { c: [3] }]).next().value());
function* written(u) { let [x, y] = u; x += 1; yield x + y; } print(all(written([1, 2])));
function* loop(u) { for (var n = 0; n < 2; n++) { const [x] = u; yield x + n; } } print(all(loop([1])));`,
  );
});
