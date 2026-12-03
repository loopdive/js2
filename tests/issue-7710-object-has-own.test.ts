// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const agrees = (source: string) => agreesWithNode(source, true, runnerOptions(), freshRealmOut);

it("answers own keys true, inherited and missing ones false", async () => {
  await agrees(`var object = Object.create({ inherited: true });
object.a = 1;
object[3] = 2;
Object.defineProperty(object, "hidden", { value: 3, enumerable: false });
object.gone = 4;
delete object.gone;
var key = { toString: function () { return "a"; } };
function read() {
  return [
    Object.hasOwn(object, "a"),
    Object.hasOwn(object, "inherited"),
    Object.hasOwn(object, "missing"),
    Object.hasOwn(object, "hidden"),
    Object.hasOwn(object, "gone"),
    Object.hasOwn(object, 3),
    Object.hasOwn(object, key),
  ].join(":");
}
var out = read();`);
}, 180_000);

it("throws ToObject's TypeError before converting the key, and answers false for a number", async () => {
  await agrees(`var converted = false;
var key = { toString: function () { converted = true; return "x"; } };
function read() {
  var number = Object.hasOwn(5, "x");
  try { Object.hasOwn(null, key); } catch (error) {
    return String(number) + ":" + error.name + ":" + converted;
  }
  return "unexpected";
}
var out = read();`);
}, 180_000);

it("serves acorn's fallback shape and a held Object.hasOwn", async () => {
  await agrees(`function fallback(obj, p) { return Object.prototype.hasOwnProperty.call(obj, p); }
var hasOwn = Object.hasOwn || fallback;
if (!hasOwn({ a: 1 }, "a")) throw new Error("bad");
var h = Object.hasOwn;
function read() {
  var o = { a: 1 };
  return String(hasOwn(o, "b")) + ":" + h(o, "a") + ":" + h(o, "toString");
}
var out = read();`);
}, 180_000);
