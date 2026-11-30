// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { it } from "vitest";
import { abortsAtRunTime, agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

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
