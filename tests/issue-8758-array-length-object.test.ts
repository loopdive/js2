// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 180_000;
const agrees = (source: string) => agreesWithNode(source, true, runnerOptions(), freshRealmOut);
/** Appends to `out` what setting the length of a three-element array to `value` does. */
const TRY = `
  var out = "";
  function setLength(value) {
    var list = [1, 2, 3], answer = "set";
    try { list.length = value; } catch (e) { answer = e instanceof RangeError ? "Range" : e instanceof TypeError ? "Type" : e; }
    out += answer + list.length + "|";
  }
`;

it(
  "an object without conversion methods of its own is no length",
  () =>
    agrees(`${TRY}
  class Plain {}
  setLength({});
  setLength(new Plain());
  setLength((function () { return arguments; })(1));
  setLength({ valueOf: function () { out += "v"; return {}; } });
  setLength({ toString: function () { return "2"; } });
`),
  SLOW,
);

it(
  "an own toString that is not callable, or a chain without the root, is a TypeError",
  () =>
    agrees(`${TRY}
  setLength({ toString: 1 });
  setLength({ toString: undefined });
  setLength(Object.create(null));
  setLength(Object.create(Object.create(null)));
  setLength({});
`),
  SLOW,
);

it(
  "the root's toString reads the tag once per conversion, and what the read throws ends the write",
  () =>
    agrees(`${TRY}
  var reads = 0, tagged = {}, throwing = {};
  Object.defineProperty(tagged, Symbol.toStringTag, { get: function () { reads++; return "1"; } });
  Object.defineProperty(throwing, Symbol.toStringTag, { get: function () { throw "thrown"; } });
  setLength(tagged);
  setLength(throwing);
  out += reads;
`),
  SLOW,
);

it(
  "a method the program puts on Object.prototype converts",
  () =>
    agrees(`${TRY}
  var original = Object.prototype.valueOf;
  Object.prototype.valueOf = function () { return 2; };
  setLength({});
  Object.prototype.valueOf = original;
`),
  SLOW,
);
