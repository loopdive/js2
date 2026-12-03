// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7686 — on the Prepared path a conditional whose arm lowers to the dynamic carrier joins on the carrier: the other
// arm boxes inside its own branch, so only the selected arm runs. Each program runs against node: its answer
// returns, a wrong one throws.
import { describe, it } from "vitest";
import { agreesWithNode } from "./helpers/prepared-node-agreement.js";

const SLOW = 240_000;

describe("#7686 — a conditional with a dynamic arm", () => {
  it.each([
    [
      "a dynamic arm against a number",
      "function f(o, c) { return c ? o.a : 1; } var o = { a: 7 }; var out = '' + f(o, true) + f(o, false);",
    ],
    [
      "a string against a dynamic arm",
      "function f(o, c) { return c ? 's' : o.a; } var o = { a: 'x' }; var out = f(o, true) + f(o, false);",
    ],
    [
      "an arm the checker types string but that lowers dynamic",
      "function h(reserved) { return (reserved ? reserved + ' ' : '') + 'strict'; } var out = h('ab') + '|' + h('');",
    ],
    [
      "only the selected arm runs",
      "var hit = 0; function g() { hit++; return 5; } function f(o, c) { return c ? o.a : g(); }" +
        " var out = '' + f({ a: 3 }, true) + ':' + hit + ':' + f({ a: 3 }, false) + ':' + hit;",
    ],
    [
      "a nested conditional of number and string arms as a key",
      "function f(o, t) { return t[o.v >= 6 ? 6 : o.m === 'module' ? '5module' : 5]; }" +
        " var t = { 6: 'six', '5module': 'mod', 5: 'five' };" +
        " var out = f({ v: 6 }, t) + f({ v: 5, m: 'module' }, t) + f({ v: 5, m: 'script' }, t);",
    ],
  ])("%s", async (_name, body) => agreesWithNode(body), SLOW);
});
