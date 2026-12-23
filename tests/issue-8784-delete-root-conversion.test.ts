// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, it } from "vitest";
import { ts } from "../src/ts-api.js";
import { agreesWithNode, freshRealmOut, preparedOptions, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 180_000;
/** Node's answer to a TypeScript program: it runs the source without its types. */
const typedOut: typeof freshRealmOut = (source) =>
  freshRealmOut(ts.transpile(source, { target: ts.ScriptTarget.ESNext }));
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
    ["by a concatenated key", 'delete root["to" + "String"]; conversions();'],
    ["replaced by assignment", 'root.toString = function () { return "7"; }; conversions();'],
    [
      "replaced by a definition",
      'Object.defineProperty(root, "toString", { value: function () { return "7"; } }); conversions();',
    ],
    ["deleted by Reflect", 'Reflect.deleteProperty(root, "toString"); conversions();'],
    ["deleted by a key known at run time", '(function (key) { delete root[key]; })("toString"); conversions();'],
  ])("%s", (_name, body) => agreesWithNode(TRY + body, true, runnerOptions(), freshRealmOut), SLOW);

  // No `getPrototypeOf`, which makes the realm hold the root's methods without a delete (#8523).
  it.each([
    ["Number.prototype", "delete Number.prototype.toString; out += new Number(1).toString();"],
    ["Boolean.prototype", "delete Boolean.prototype.toString; out += new Boolean(true).toString();"],
    ["String.prototype", "delete String.prototype.toString; out += new String('a').toString();"],
    [
      "the root, through a constructor property",
      "delete ({}).constructor.prototype.toString; try { out += Number({}); } catch (e) { out += e.name; }",
    ],
  ])(
    "deleted from %s",
    (_name, body) => agreesWithNode(`var out = ""; ${body}`, true, runnerOptions(), freshRealmOut),
    SLOW,
  );

  it.each([
    ["a type assertion", "delete (root.toString as any);"],
    ["a non-null assertion", "delete root.toString!;"],
  ])(
    "through %s",
    (_name, body) =>
      agreesWithNode(`${TRY} ${body} conversions();`, true, { ...preparedOptions(), fileName: "test.ts" }, typedOut),
    SLOW,
  );

  // Such a delete makes the realm hold the root's valueOf, which the length's own conversion then calls first.
  it(
    "an array length from an object with a toString of its own",
    () =>
      agreesWithNode(
        `${TRY} var o = { toString: 1 }; delete o.toString;
       [{ toString: function () { return "2"; } }, { toString: 1 }, { toString: function () { return {}; } }].forEach(
         function (value) {
           var list = [1, 2, 3];
           run(function () { list.length = value; return "set"; });
           out += list.length;
         });`,
        true,
        runnerOptions(),
        freshRealmOut,
      ),
    SLOW,
  );

  it(
    "an array length from an object, after the root lost its toString",
    () =>
      agreesWithNode(
        `${TRY} delete root.toString; run(function () { var list = [1]; list.length = {}; });`,
        true,
        runnerOptions(),
        freshRealmOut,
      ),
    SLOW,
  );
});
