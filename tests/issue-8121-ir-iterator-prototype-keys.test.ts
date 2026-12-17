// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8121 — %IteratorPrototype% and %GeneratorPrototype% list every own key on the Prepared path: a for-in, a key query
// or a property descriptor over a generator object or an array iterator walks them exactly, and a key whose value the
// realm does not hold (an iterator helper's call, %IteratorPrototype%'s accessors, %GeneratorPrototype%'s
// `constructor`) ends at the run-time abort instead of missing.
import { describe, it } from "vitest";

import { abortsAtRunTime, agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 180_000;
const generators = `function* g() { yield 1; }
var it = g(), GP = Object.getPrototypeOf(g.prototype), IP = Object.getPrototypeOf(GP);
`;

describe("#8121 %IteratorPrototype% and %GeneratorPrototype% own keys", () => {
  it(
    "a generator object's chain answers key queries, a descriptor and @@toStringTag",
    () =>
      agreesWithNode(
        `${generators}var out = [GP.hasOwnProperty("next"), GP.hasOwnProperty("throw"), IP.hasOwnProperty("next"),
  "return" in it, "drop" in it, "zzz" in it, IP.hasOwnProperty("map"), typeof it.map, GP[Symbol.toStringTag],
  IP.hasOwnProperty(Symbol.iterator), it[Symbol.iterator]() === it, GP.propertyIsEnumerable("next")].join();
var d = Object.getOwnPropertyDescriptor(GP, "return");
out += ";" + d.writable + d.enumerable + d.configurable;`,
      ),
    SLOW,
  );

  it(
    "a for-in over a generator object or an array iterator skips the keys their prototypes shadow",
    () =>
      agreesWithNode(
        `${generators}Object.prototype.take = 1;
Object.prototype.next = 2;
Object.prototype.extra = 3;
var out = "";
for (var k in it) out += k + ",";
out += "|";
for (var k in [1].values()) out += k + ",";
out += "|";
for (var k in GP) out += k + ",";`,
        true,
        runnerOptions(),
        freshRealmOut,
      ),
    SLOW,
  );

  it(
    "verifyProperty's walk over %ArrayIteratorPrototype%.next, and deleting either prototype's next",
    () =>
      agreesWithNode(
        `${generators}var AIP = Object.getPrototypeOf([][Symbol.iterator]());
function enumerable(o, name) {
  var seen = false;
  for (var k in o) if (k === name) seen = true;
  return seen + "" + Object.prototype.propertyIsEnumerable.call(o, name);
}
var out = [enumerable(AIP, "next"), enumerable(it, "next"), delete AIP.next, "next" in AIP, delete GP.next,
  "next" in it].join();`,
        true,
        runnerOptions(),
        freshRealmOut,
      ),
    SLOW,
  );

  it(
    "a program holding array iterators keeps a certain miss of an iterator helper's name",
    () =>
      agreesWithNode(
        `var out = "";
var o = { take: 1 };
out += ("drop" in o) + "," + ("take" in o) + "," + ("next" in o) + "," + [5].values().next().value;`,
      ),
    SLOW,
  );

  it(
    "Object.prototype.toString answers the generator and array-iterator prototypes' own tags before %IteratorPrototype%'s",
    () =>
      agreesWithNode(
        `${generators}var t = Object.prototype.toString;
var out = [t.call(it), t.call(GP), t.call(g.prototype), t.call([].values())].join();`,
      ),
    SLOW,
  );

  const GP_OWN = "an own-property operation on %GeneratorPrototype% with a key the realm's may lack";
  const IP_TAG = "Object.prototype.toString reaching %IteratorPrototype%'s @@toStringTag getter";
  it.each([
    ["%GeneratorPrototype%'s own constructor", `GP.hasOwnProperty("constructor")`, GP_OWN],
    ["any key of %GeneratorPrototype% known only at run time", "GP.hasOwnProperty(Symbol.toStringTag)", GP_OWN],
    ["the tag of %IteratorPrototype%", "Object.prototype.toString.call(IP)", IP_TAG],
    ["the tag of an heir of %IteratorPrototype%", "Object.prototype.toString.call(Object.create(IP))", IP_TAG],
    ["a generator object's constructor", "typeof it.constructor", undefined],
    ["an array iterator's constructor", "typeof [].values().constructor", undefined],
    ["a call of an iterator helper", "it.toArray()", undefined],
  ])(
    "ends at the run-time abort for %s",
    async (_, read, reason) => {
      await abortsAtRunTime(`var O = Object;\n${generators}var out = String(${read});`, runnerOptions(), reason);
    },
    SLOW,
  );
});
