// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { it } from "vitest";
import { abortsAtRunTime, agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

it(
  "allows computed access on ordinary objects when the realm holds String.prototype",
  () =>
    agreesWithNode(
      `
function change(object, key) {
  var read = object[key];
  object[key] = 2;
  var written = object[key];
  return read + ":" + written + ":" + delete object[key];
}
var object = { field: 1 };
var out = " x ".trim() + ":" + change(object, "field") + ":" + object.field;
`,
      true,
      runnerOptions(),
    ),
  300_000,
);

it(
  "retains the guard on virtual String wrapper indices",
  () =>
    abortsAtRunTime(
      `function remove(object, key) { delete object[key]; } remove(new String("abc"), "0");`,
      runnerOptions(),
      "member delete with a computed key of an object that may be a String object: needs its index properties",
    ),
  300_000,
);

it(
  "allows constant index reads, writes and deletes without virtual String indices",
  () =>
    agreesWithNode(
      `function change(object) {
  var read = object[1];
  object[1] = 7;
  var written = object[1];
  return read + ":" + written + ":" + delete object[1] + ":" + typeof object[1];
}
var array = [0, 3];
var object = { 1: 4 };
var empty = new String("");
var out = change(array) + "|" + change(object) + "|" + change(empty);`,
      true,
      runnerOptions(),
    ),
  300_000,
);

it(
  "reads virtual UTF-16 indices before continuing up the prototype chain",
  () =>
    agreesWithNode(
      `function read(receiver, key) { return receiver[key]; }
var wrapped = new String("a😀");
var inherited = Object.create(wrapped);
String.prototype[5] = "parent";
var out = (wrapped[1] === "\\uD83D") + "|" + (read(wrapped, 2) === "\\uDE00") + "|" +
  inherited[0] + "|" + wrapped[5] + "|" + typeof read(wrapped, -1) + "|" + typeof wrapped[6];`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  300_000,
);

it(
  "reads primitive String indices and length before inherited properties",
  () =>
    agreesWithNode(
      `function read(receiver, key) { return receiver[key]; }
var text = String("a😀");
String.prototype[0] = "shadowed";
String.prototype[5] = "parent";
String.prototype["01"] = "named";
var out = text[0] + "|" + (read(text, 1) === "\\uD83D") + "|" + (text[2] === "\\uDE00") + "|" +
  read(text, "length") + "|" + read(text, 5) + "|" + read(text, "01") + "|" +
  typeof read(text, -1) + "|" + typeof text[6] + "|" + typeof read(text, 4294967295);`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  300_000,
);

it.each([
  ["write", "object[1] = 7;"],
  ["delete", "delete object[1];"],
])(
  "retains the String wrapper guard for a constant index %s",
  async (operation, statement) => {
    await abortsAtRunTime(
      `function access(object) { ${statement} } access(new String("abc"));`,
      runnerOptions(),
      `member ${operation} '1' of an object that may be a String object: needs its index properties`,
    );
  },
  300_000,
);
