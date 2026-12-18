// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8136 — on the Prepared path `Intl` is a realm global (ECMA-402 §8): an ordinary object holding Collator,
// NumberFormat and DateTimeFormat, each a constructor of `length` 0 with its prototype, `supportedLocalesOf`,
// `resolvedOptions` and the getter of its bound `compare` / `format`, with the descriptors node gives them. The rows
// are gated with `Intl`: a program that does not name it still answers a miss of `format` for certain. Constructing a
// service is not modelled yet: it is the realm's named run-time abort. Each compile takes seconds, so the sub-checks
// are batched.
import { afterEach, it, vi } from "vitest";
import { abortsAtRunTime, agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 600_000;
const IS_CONSTRUCTOR = `function isConstructor(f) {
  try { Reflect.construct(function () {}, [], f); } catch (e) { return false; }
  return true;
}`;

it(
  "Intl's services: constructors, prototypes, statics, methods and getters with their identities and descriptors",
  async () =>
    agreesWithNode(
      `${IS_CONSTRUCTOR}
var services = [["Collator", "compare"], ["NumberFormat", "format"], ["DateTimeFormat", "format"]];
var parts = [typeof Intl, Object.getPrototypeOf(Intl) === Object.prototype, Object.isExtensible(Intl)];
for (var i = 0; i < services.length; i++) {
  var name = services[i][0], C = Intl[name], P = C.prototype;
  var own = Object.getOwnPropertyDescriptor(Intl, name);
  var proto = Object.getOwnPropertyDescriptor(C, "prototype");
  var getter = Object.getOwnPropertyDescriptor(P, services[i][1]);
  parts.push(
    Object.prototype.toString.call(C), C.name, C.length, isConstructor(C),
    Object.getPrototypeOf(C) === Function.prototype, Object.isExtensible(C),
    own.writable, own.enumerable, own.configurable,
    proto.writable, proto.enumerable, proto.configurable,
    P.constructor === C, Object.getPrototypeOf(P) === Object.prototype, Object.isExtensible(P),
    typeof getter.get, getter.set, getter.enumerable, getter.configurable, getter.get.name,
    getter.get.hasOwnProperty("prototype"), isConstructor(getter.get),
    P.resolvedOptions.name, P.resolvedOptions.length, isConstructor(P.resolvedOptions),
    C.supportedLocalesOf.name, C.supportedLocalesOf.length, C.supportedLocalesOf.hasOwnProperty("prototype"),
    Object.getOwnPropertyDescriptor(C, "supportedLocalesOf").enumerable
  );
}
var out = parts.join("|");`,
      true,
      runnerOptions(),
    ),
  SLOW,
);

it(
  "a program that does not name Intl misses its members' keys for certain",
  async () =>
    agreesWithNode(
      `var o = {};
var out = ["format" in o, "compare" in o, "resolvedOptions" in o, "supportedLocalesOf" in o, typeof o.format].join();`,
      true,
      runnerOptions(),
    ),
  SLOW,
);

it(
  "constructing a service stops at the realm's named abort",
  async () => {
    await abortsAtRunTime(
      "var c = new Intl.Collator();",
      runnerOptions(),
      "call through a value of a built-in the realm cannot call",
    );
  },
  SLOW,
);
