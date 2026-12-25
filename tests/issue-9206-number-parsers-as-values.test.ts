// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9206) parseInt and parseFloat called through a value, against Node.
import { describe, it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const agrees = (body: string) => agreesWithNode(body, true, runnerOptions(), freshRealmOut);

describe("#9206 parseInt and parseFloat called through a value agree with Node", () => {
  it.each([
    [
      "each kind of text, as a callback that gets an index as its radix",
      `var values = ["12", "0x1f", " -7.5e2z", "", "x", null, undefined, true, 1e21, [3, 4], { toString: function () { return "8"; } }];
var out = values.map(parseInt).join() + "|" + values.map(parseFloat).join() + "|" + 1 / parseFloat.call(null, "-0");`,
    ],
    [
      "each kind of radix",
      `var f = parseInt;
var out = [undefined, null, 0, 2, "16", 36, 37, 1, NaN, 4294967312, -4294967280, 16.9, { valueOf: function () { return 8; } }]
  .map(function (radix) { return f("11", radix); }).join() + "|" + [f(), f("0b1"), f.name, f.length, parseFloat.length].join();`,
    ],
    [
      "ToString before ToNumber, and their errors",
      `var log = "", f = parseInt;
function name(x, radix) { try { return f(x, radix); } catch (e) { return e.name; } }
f({ toString: function () { log += "s"; return "1"; } }, { valueOf: function () { log += "r"; return 10; } });
var out = [log, name(Symbol()), name("1", Symbol()), name("1", 1n), name(12n)].join("|");`,
    ],
  ])("%s", (_name, body) => agrees(body));
});
