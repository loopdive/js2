// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

it("uses own key order for direct and saved Object.getOwnPropertyNames calls", async () => {
  await agreesWithNode(
    `var namesOf = Object.getOwnPropertyNames;
var object = Object.create({ inherited: true });
object.b = 1;
object[7] = 2;
Object.defineProperty(object, "hidden", { value: 3 });
object[2] = 4;
delete object.b;
object.b = 5;
var direct = Object.getOwnPropertyNames(object), saved = namesOf(object);
function read() {
  return String(Array.isArray(direct)) + ":" + direct.length + ":" +
    direct[0] + ":" + direct[1] + ":" + direct[2] + ":" + direct[3] + ":" +
    saved[0] + ":" + saved[1] + ":" + saved[2] + ":" + saved[3] + ":" + String(direct === saved);
}
var out = read();`,
    true,
    runnerOptions(),
    freshRealmOut,
  );
}, 180_000);

it("materializes the resulting array and throws for a missing object", async () => {
  await agreesWithNode(
    `function read() {
  var names = Object.getOwnPropertyNames({});
  try { Object.getOwnPropertyNames(null); } catch (error) {
    return String(Array.isArray(names)) + ":" + names.length + ":" + error.name;
  }
  return "unexpected";
}
var out = read();`,
    true,
    runnerOptions(),
    freshRealmOut,
  );
}, 180_000);

// Sorted: the specification gives no order among a built-in's keys.
it("lists every own name of the Array prototype", async () => {
  await agreesWithNode(
    `function read() { return Object.getOwnPropertyNames(Array.prototype).sort().join(); }
var out = read();`,
    true,
    runnerOptions(),
    freshRealmOut,
  );
}, 180_000);

it("preserves own-name result arrays across the small index cache boundary", async () => {
  await agreesWithNode(
    `var first = {}, second = {};
for (var index = 0; index < 19; index++) {
  first["key" + index] = index;
  second["other" + index] = index;
}
var a = Object.getOwnPropertyNames(first);
var b = Object.getOwnPropertyNames(second);
Object.defineProperty(b, "15", { get: function() { return "getter"; } });
var out = a.length + ":" + a[14] + ":" + a[15] + ":" + a[16] + ":" + a[18] +
  ":" + b[14] + ":" + b[15] + ":" + b[16] + ":" + a[15];`,
    true,
    runnerOptions(),
    freshRealmOut,
  );
}, 180_000);
