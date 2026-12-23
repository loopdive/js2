// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, it } from "vitest";
import { abortsAtRunTime, agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 180_000;
/** Appends to `out` what setting the length of a three-element array to `value` does. */
const TRY = `
  var out = "";
  function setLength(value) {
    var list = [1, 2, 3], answer = "set";
    try { list.length = value; } catch (e) { answer = e instanceof RangeError ? "Range" : e instanceof TypeError ? "Type" : e; }
    out += answer + list.length + "|";
  }
`;

describe("#8758 an array's length set to an object", () => {
  it.each([
    ["a plain object", "setLength({});"],
    ["an array", "setLength([2]);"],
    ["a child of an array", "setLength({ __proto__: [2] });"],
    ["a valueOf that answers an object", "setLength({ valueOf: function () { return {}; } });"],
    ["a deleted root toString", "delete Object.getPrototypeOf({}).toString; setLength({});"],
    ["a define", 'try { Object.defineProperty([1], "length", { value: {} }); } catch (e) { out += e.name; }'],
  ])(
    "aborts where the realm does not hold the toString it needs: %s",
    (_name, body) => abortsAtRunTime(TRY + body, runnerOptions(), undefined, freshRealmOut),
    SLOW,
  );

  // These agreed with node before, too: the abort must not take them.
  it(
    "keeps the answers it can give",
    () =>
      agreesWithNode(
        `${TRY}
  setLength({ toString: function () { return "2"; } });
  setLength({ toString: 1 });
  setLength({ toString: undefined });
  setLength(Object.create(null));
  setLength(Object.create(Object.create(null)));
  setLength(new Number(1));
`,
        true,
        runnerOptions(),
        freshRealmOut,
      ),
    SLOW,
  );
});
