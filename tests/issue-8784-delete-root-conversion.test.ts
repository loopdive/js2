// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 180_000;
/** Appends to `out` what a conversion answers, or the name of its error. */
const TRY = `
  var out = "", root = Object.getPrototypeOf({});
  function run(convert) {
    try { out += convert(); } catch (e) { out += e.name; }
    out += "|";
  }
  function conversions() {
    run(function () { return Number({}); });
    run(function () { return "" + {}; });
  }
`;

describe("#8784 a deleted conversion method of a root the program never names", () => {
  it.each([
    ["by name", "delete root.toString; conversions();"],
    ["by a literal key", 'delete root["toString"]; conversions();'],
    ["in parentheses", "delete (root.toString); conversions();"],
    ["on a parameter", "(function (o) { delete o.toString; })(root); conversions();"],
    [
      "after the program replaced it",
      'root.toString = function () { return "7"; }; delete root.toString; conversions();',
    ],
    ["the presence before and after", 'out += delete root.toString; out += "toString" in root;'],
    ["valueOf, which leaves toString", "delete root.valueOf; conversions();"],
    [
      "on another object, which leaves the root's",
      "var o = { toString: 1 }; delete o.toString; run(function () { return '' + o; });",
    ],
  ])("%s", (_name, body) => agreesWithNode(TRY + body, true, runnerOptions(), freshRealmOut), SLOW);
});
