// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const agrees = (source: string) => agreesWithNode(source, true, runnerOptions(), freshRealmOut);

it("lists own enumerable string keys in own key order", async () => {
  await agrees(`var object = Object.create({ inherited: true });
object.b = 1;
object[7] = 2;
Object.defineProperty(object, "hidden", { value: 3, enumerable: false });
object.a = 4;
object[2] = 5;
delete object.b;
object.b = 6;
function read() {
  var keys = Object.keys(object);
  return String(Array.isArray(keys)) + ":" + keys.length + ":" +
    keys[0] + ":" + keys[1] + ":" + keys[2] + ":" + keys[3];
}
var out = read();`);
}, 180_000);

it("serves a null-prototype object, an empty object and a held Object.keys", async () => {
  await agrees(`var exports = Object.create(null);
exports["a"] = 1;
exports["z"] = 2;
var keysOf = Object.keys;
function read() {
  var direct = Object.keys(exports), held = keysOf(exports), none = Object.keys({});
  return direct.length + ":" + direct[0] + ":" + direct[1] + ":" + held[0] + ":" + held[1] + ":" + none.length;
}
var out = read();`);
}, 180_000);

it("throws for null and answers an empty array for a number", async () => {
  await agrees(`function read() {
  var numberKeys = Object.keys(5);
  try { Object.keys(null); } catch (error) {
    return String(Array.isArray(numberKeys)) + ":" + numberKeys.length + ":" + error.name;
  }
  return "unexpected";
}
var out = read();`);
}, 180_000);
