// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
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
  // Written without `setLength`, whose text would make the realm hold `Array.prototype.toString`.
  it.each([
    ["a plain object", "list.length = {};"],
    ["an array", "list.length = [2];"],
    ["a child of an array", "list.length = Object.create([2]);"],
    ["a valueOf that answers an object", "list.length = { valueOf: function () { return {}; } };"],
    ["a define", 'Object.defineProperty(list, "length", { value: {} });'],
  ])(
    "aborts where the realm does not hold the toString it needs: %s",
    async (_name, write) => {
      const program = `var out = "", list = [1, 2, 3]; try { ${write} } catch (e) { out = e.name; }`;
      expect(await abortsAtRunTime(program, runnerOptions(), undefined, freshRealmOut)).toContain("array-define");
    },
    SLOW,
  );

  // These agreed with node before, too: the abort must not take them.
  it(
    "keeps the answers it can give",
    () =>
      agreesWithNode(
        `${TRY}
  setLength({
    valueOf: function () { out += "v"; return {}; },
    toString: function () { out += "s"; return "2"; }
  });
  setLength({ toString: function () { return "2"; } });
  setLength({ toString: function () { return {}; } });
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

  // Such a delete makes the realm hold the root's methods, whose valueOf the length's own conversion then calls.
  it(
    "answers as node where the root's toString is deleted",
    () =>
      agreesWithNode(
        `${TRY}
  delete Object.getPrototypeOf({}).toString;
  setLength({ toString: function () { return "2"; } });
  setLength({});
`,
        true,
        runnerOptions(),
        freshRealmOut,
      ),
    SLOW,
  );
});
