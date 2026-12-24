// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8805 — `primordials.js` of Deno and Node copies each built-in method under a prefixed name in a loop over
// Reflect.ownKeys, so the source spells `ObjectFreeze` and never `freeze`. The Prepared path holds the methods that are
// spelled behind a prefix; any other copy aborts by name when it is called.
import { readFileSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import ts from "typescript";
import { listedBuiltinNames } from "../src/ir/objects/renamed-builtin-names.js";
import { abortsAtRunTime, agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 600_000;
const fixture = readFileSync(new URL("./fixtures/deno-core-0.407.0/00_primordials.js", import.meta.url), "utf8");
/** Deno's helpers, verbatim: from `const primordials = {}` to the first copy. */
const DENO = fixture.slice(
  fixture.indexOf("const primordials = {};"),
  fixture.indexOf("// Create copies of configurable value properties"),
);
/** Node's helpers where they differ: a descriptor without a prototype. */
const NODE = DENO.replaceAll(
  "ReflectDefineProperty(dest, name, desc)",
  "ReflectDefineProperty(dest, name, { __proto__: null, ...desc })",
);
const COPIES = `
copyPropsRenamed(Reflect, primordials, "Reflect");
copyPropsRenamed(Math, primordials, "Math");
copyPropsRenamed(JSON, primordials, "JSON");
copyPropsRenamed(Object, primordials, "Object");
copyPrototype(Object.prototype, primordials, "ObjectPrototype");
copyPropsRenamed(Array, primordials, "Array");
copyPrototype(Array.prototype, primordials, "ArrayPrototype");
`;
const agrees = (source: string, node?: (body: string) => string) =>
  agreesWithNode(source, false, runnerOptions(), node);

it("copies nothing of the helpers' own spelling", () => {
  expect(DENO).toContain("function copyPrototype");
  expect(NODE).not.toBe(DENO);
  expect(DENO + COPIES).not.toMatch(/\bfreeze\b|\bforEach\b/);
});

it(
  "calls a copied replace and replaceAll with a function",
  async () =>
    agrees(`const primordials = {};
const uncurry = (f) => (t, a, b) => f.call(t, a, b);
for (const key of Reflect.ownKeys(String.prototype)) {
  const { value } = Reflect.getOwnPropertyDescriptor(String.prototype, key);
  if (typeof key === "string" && typeof value === "function")
    primordials["StringPrototype" + key[0].toUpperCase() + key.slice(1)] = uncurry(value);
}
const { StringPrototypeReplace, StringPrototypeReplaceAll } = primordials;
const place = (m, i) => m + i;
var out = StringPrototypeReplace("abab", /a/, place) + StringPrototypeReplaceAll("abab", /a/g, place);`),
  SLOW,
);

it.each([
  [
    "statics, a namespace and prototype methods, destructured",
    DENO,
    `const { ObjectFreeze, ObjectIsFrozen, ObjectKeys, ReflectApply, ReflectHas, MathMax, MathMaxApply, JSONStringify,
  ArrayIsArray, ArrayPrototypeForEach, ArrayPrototypeMap, ArrayPrototypeJoin, ArrayPrototypePush,
  ArrayPrototypePushApply, ObjectPrototypeHasOwnProperty, ObjectPrototypeToString } = primordials;
const parts = [], list = [1], seen = [];
parts.push(ObjectIsFrozen(ObjectFreeze({ a: 1 })), ObjectKeys({ a: 1, b: 2 }).length);
ArrayPrototypeForEach([1, 2, 3], (x) => { seen[seen.length] = x * 2; });
ArrayPrototypePush(list, 2, 3); ArrayPrototypePushApply(list, [4, 5]);
parts.push(ArrayPrototypeJoin(seen, "-"), ArrayPrototypeJoin(list, "-"), ArrayPrototypeMap([[], 1], ArrayIsArray).join());
parts.push(MathMax(1, 9, 3), MathMaxApply([4, 7]), JSONStringify([1, { a: 2 }]), ReflectHas({ q: 1 }, "q"));
parts.push(ReflectApply(function (x) { return this.y + x; }, { y: 1 }, [2]));
parts.push(ObjectPrototypeHasOwnProperty({ a: 1 }, "a"), ObjectPrototypeToString([]));`,
  ],
  [
    "Node's descriptors, a member call, another binding, and the function itself",
    NODE,
    `const { ObjectFreeze: seal2 } = primordials, parts = [];
parts.push(seal2 === Object.freeze, primordials.ObjectFreeze.name, primordials.ObjectFreeze.length);
parts.push(primordials["ObjectCreate"]({ z: 8 }).z, primordials.ArrayPrototypeSlice([1, 2, 3], 1).length);
parts.push(primordials.ArrayPrototypeValues([7]).next().value, typeof primordials.ObjectNope);
try { primordials.ArrayPrototypeForEach(null, () => {}); parts.push("no error"); } catch (e) { parts.push(e.name); }
try { new primordials.ObjectFreeze({}); parts.push("no error"); } catch (e) { parts.push(e.name); }`,
  ],
])(
  "a renamed copy is callable: %s",
  async (_name, helpers, use) =>
    agrees(`${helpers}${COPIES}${use}
var out = parts.join("|");`),
  SLOW,
);

it(
  "copies of String, Number, Map, Date and RegExp",
  async () =>
    agrees(`${DENO}
copyPropsRenamed(String, primordials, "String"); copyPrototype(String.prototype, primordials, "StringPrototype");
copyPropsRenamed(Number, primordials, "Number"); copyPrototype(Map.prototype, primordials, "MapPrototype");
copyPropsRenamed(Date, primordials, "Date"); copyPrototype(RegExp.prototype, primordials, "RegExpPrototype");
const p = primordials, map = new Map([["a", 1]]);
var out = [p.StringFromCharCode(65, 66), p.StringPrototypeSlice("abcd", 1, 3), p.NumberIsNaN(NaN), p.DateUTC(1970, 0, 2),
  p.MapPrototypeGet(map, "a"), p.MapPrototypeHas(map, "b"), p.RegExpPrototypeTest(/b/, "abc")].join("|");`),
  SLOW,
);

it(
  "a method replaced before the copy is the program's",
  async () =>
    agrees(
      `Object.freeze = function () { return 77; };
${DENO}copyPropsRenamed(Object, primordials, "Object"); var out = String(primordials.ObjectFreeze({}));`,
      freshRealmOut,
    ),
  SLOW,
);

it(
  "the copy is the program's first statement, and the prefix is no built-in's name",
  async () =>
    agrees(`for (const k of Reflect.ownKeys(Object)) if (typeof k === "string") globals()["my" + k[0].toUpperCase() + k.slice(1)] = Object[k];
function globals() { return globals.store ??= {}; }
const { myFreeze, myIsFrozen } = globals(); var out = String(myIsFrozen(myFreeze({})));`),
  SLOW,
);

it(
  "a copy under a computed name aborts by name, and is never undefined",
  async () =>
    void (await abortsAtRunTime(
      `${DENO}${COPIES}var out = String(primordials[["Object", "Keys"].join("")]({ a: 1 }));`,
      runnerOptions(),
      "call through a value of a built-in the realm cannot call",
    )),
  SLOW,
);

it("takes the name behind a prefix, and nothing of a built-in's own name", () => {
  const names = (source: string) => [
    ...listedBuiltinNames([ts.createSourceFile("a.js", source, ts.ScriptTarget.Latest, true)], false),
  ];
  expect(
    names(
      "o.ArrayPrototypeForEach; const { myFreeze, DateUTC: utc } = o; o['ObjectIsFrozen']; ({ MathMax, MathMin: m } = o); o.StringFromCharCode;",
    ),
  ).toEqual(["forEach", "freeze", "UTC", "isFrozen", "max", "min", "fromCharCode"]);
  expect(
    names(
      `o.getPrototypeOf; o.ownKeys; o.WeakMap; o.freeze; o._toString; o.stringFromTemplate; const allKeys = 'get other.valueOf';
f({ maxKeys: 3, userFilter }); String.fromCharCode;`,
    ),
  ).toEqual([]);
});
