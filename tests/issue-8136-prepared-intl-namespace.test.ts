// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8136 — on the Prepared path `Intl` is a realm global (ECMA-402 §8): an ordinary object holding Collator,
// NumberFormat and DateTimeFormat, each a constructor of `length` 0 with its prototype, `supportedLocalesOf`,
// `resolvedOptions` and the getter of its bound `compare` / `format`, with the descriptors node gives them. The rows
// are gated with `Intl`: a program that does not name it still answers a miss of `format` for certain. Constructing a
// service is not modelled yet: it is the realm's named run-time abort. Each compile takes seconds, so the sub-checks
// are batched.
import { afterEach, expect, it, vi } from "vitest";
import { abortsAtRunTime, agreesWithNode, runPrepared, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { INTL_ID } from "../src/shared/contracts/intl-services.js";
import {
  MATH_OWN_PROPERTIES_SELECTOR,
  MUTABLE_OBJECT_SELECTOR,
  NATIVE_INTRINSIC_SELECTORS,
  realmIntrinsicSelector,
} from "../src/runtime/contracts/native-realm-catalog.js";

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

it(
  "each service prototype's own @@toStringTag answers Object.prototype.toString",
  async () =>
    agreesWithNode(
      `var tag = Object.prototype.toString;
var out = [tag.call(Intl), tag.call(Intl.Collator.prototype), tag.call(Intl.NumberFormat.prototype),
  tag.call(Intl.DateTimeFormat.prototype), Intl.foo, "compare" in Intl.Collator.prototype].join();`,
      true,
      runnerOptions(),
    ),
  SLOW,
);

it(
  "a key of a later ECMA-402 edition is absent, and the own keys are complete (#9297)",
  async () => {
    const ran = await runPrepared(
      `var names = Object.getOwnPropertyNames(Intl).sort().join();
var proto = Object.getOwnPropertyNames(Intl.NumberFormat.prototype).sort().join();
var out = [typeof Intl.PluralRules, typeof Intl.getCanonicalLocales, Intl.Segmenter === undefined,
  "formatToParts" in Intl.NumberFormat.prototype, names, proto].join("|");
if (out !== "undefined|undefined|true|false|Collator,DateTimeFormat,NumberFormat|constructor,format,resolvedOptions")
  throw 1;`,
      runnerOptions(),
    );
    expect(ran).toBe("returned");
  },
  SLOW,
);

it("the namespace has the services the realm models and no key for another one (#9264)", async () => {
  // Node has the later services.
  const source = `var error; try { new Intl.PluralRules(); } catch (e) { error = e.name; }
var out = [typeof Intl.PluralRules, "Segmenter" in Intl, error].join();
if (out !== "undefined,false,TypeError") throw out;`;
  expect(await runPrepared(source, runnerOptions())).toBe("returned");
});

it(
  "calling a service without new stops at the realm's named abort",
  async () => {
    await abortsAtRunTime(
      "var c = Intl.Collator();",
      runnerOptions(),
      "call through a value of a built-in the realm cannot call",
    );
  },
  SLOW,
);

it("Intl's rows take selectors after the two that generated code fixes", () => {
  const fixed = Math.max(MATH_OWN_PROPERTIES_SELECTOR, MUTABLE_OBJECT_SELECTOR);
  const rows = NATIVE_INTRINSIC_SELECTORS.filter((id) => id.includes("Intl"));
  expect(rows).toContain(INTL_ID);
  for (const id of rows) expect(realmIntrinsicSelector(id)).toBeGreaterThan(fixed);
});
