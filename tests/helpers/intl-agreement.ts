// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8873 — a compiled program that uses objects of `Intl`, against node.
import { agreesWithNode, runnerOptions } from "./prepared-node-agreement.js";

/** The names of `types` have the descriptors of node, and `answers`, which pushes texts to `parts`, its texts. */
export const intlAgreesWithNode = (types: readonly string[], answers: string): Promise<void> =>
  agreesWithNode(
    `
var types = [${types.map((name) => `Intl.${name}`).join(", ")}];
var parts = [typeof Intl];
function isConstructor(f) {
  try { Reflect.construct(function () {}, [], f); } catch (e) { return false; }
  return true;
}
function describe(object, key) {
  var own = Object.getOwnPropertyDescriptor(object, key), f = own.get || own.value;
  parts.push(String(key), typeof own.get, typeof own.set, own.writable, own.enumerable, own.configurable, typeof f);
  if (typeof f === "function") parts.push(f.name, f.length, isConstructor(f), Object.hasOwn(f, "prototype"));
}
for (var i = 0; i < types.length; i++) {
  var C = types[i], P = C.prototype, keys = Reflect.ownKeys(P).map(String).sort();
  describe(C, "prototype");
  describe(C, "supportedLocalesOf");
  parts.push(C.name, C.length, isConstructor(C), Object.isExtensible(C), Object.getPrototypeOf(C) === Function.prototype,
    Object.getPrototypeOf(P) === Object.prototype, P.constructor === C, Object.prototype.toString.call(P), keys);
  for (var j = 0; j < keys.length; j++) if (keys[j][0] !== "S") describe(P, keys[j]);
  try { parts.push(typeof C("en")); } catch (e) { parts.push(e.name); }
}
${answers}
var out = parts.join("|");`,
    false,
    runnerOptions(),
  );
