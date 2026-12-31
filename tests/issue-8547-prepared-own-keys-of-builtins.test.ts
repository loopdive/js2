// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8547 — on the Prepared path Reflect.ownKeys of a built-in lists every own key of the specification, each with its
// descriptor, as Deno's and Node's primordials read them. Members the engine beside the test may lack are left out on
// both sides (`NEWER`); the catalog check compares the rows themselves.
import { afterEach, expect, it, vi } from "vitest";
import { NATIVE_REALM_CATALOG, completeRow } from "../src/runtime/contracts/native-realm-catalog.js";
import { COMPLETE_ROW_IDS } from "../src/runtime/contracts/realm-unlisted-members.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { runInNewContext } from "node:vm";

afterEach(() => vi.restoreAllMocks());

const SLOW = 600_000;
/** Members of ECMA-262 2026 (and `toTemporalInstant` of Temporal, `allKeyed` of await-dictionary) that a supported Node may not have. */
const IMMUTABLE = ["immutable", "transferToImmutable", "sliceToImmutable"];
const NEWER = [
  // #9725 checks the immutable buffer operations on engines that lack them.
  ...IMMUTABLE,
  // (#9039) %IteratorPrototype%'s, of the proposals on searching, joining and chunking an iterator.
  ...["chunks", "includes", "join", "windows"],
  ...["escape", "f16round", "fromBase64", "fromHex", "getFloat16", "getOrInsert", "getOrInsertComputed", "setFloat16"],
  ...[
    "setFromBase64",
    "setFromHex",
    "sumPrecise",
    "toBase64",
    "toHex",
    "toTemporalInstant",
    "try",
    "isRawJSON",
    "rawJSON",
    "isError",
    "Symbol.dispose",
    "dispose",
    "Symbol.asyncDispose",
    "asyncDispose",
    "allKeyed",
    "allSettledKeyed",
    "pause",
  ],
];

/** The intrinsic `id` of a fresh realm: the host adds keys to its own (Node's `Error.prepareStackTrace`). */
const intrinsicOf = (id: string): object | undefined =>
  runInNewContext(`
const { getPrototypeOf } = Reflect;
const [TypedArray, GeneratorFunction] = [getPrototypeOf(Uint8Array), getPrototypeOf(function* () {}).constructor];
const GeneratorPrototype = GeneratorFunction.prototype.prototype;
const [ArrayIteratorPrototype, MapIteratorPrototype, SetIteratorPrototype, StringIteratorPrototype] =
  [[], new Map(), new Set(), ""].map((iterable) => getPrototypeOf(iterable[Symbol.iterator]()));
const IteratorPrototype = getPrototypeOf(GeneratorPrototype);
const AsyncFunction = getPrototypeOf(async () => {}).constructor;
const AsyncGeneratorFunction = getPrototypeOf(async function* () {}).constructor;
const AsyncGeneratorPrototype = AsyncGeneratorFunction.prototype.prototype;
const AsyncIteratorPrototype = getPrototypeOf(AsyncGeneratorPrototype);
const RegExpStringIteratorPrototype = getPrototypeOf("".matchAll(/x/g));
const IteratorHelperPrototype = getPrototypeOf([].values().map(String));
const WrapForValidIteratorPrototype = getPrototypeOf(Iterator.from({ next() {} }));
${id.slice(1, -1)};`);

it("the complete rows list the own keys of the engine, and beyond them only newer members", () => {
  const bufferKeys = completeRow("%ArrayBuffer.prototype%")!.properties.map(({ key }) => key.value);
  expect(bufferKeys).toEqual(expect.arrayContaining(IMMUTABLE));
  const differences = [...COMPLETE_ROW_IDS].flatMap((id) => {
    const row = completeRow(id);
    if (!row) return [`${id}: no row`];
    const keys = row.properties.map(({ key }) => key.value);
    const listed = new Set(keys);
    const own = Reflect.ownKeys(intrinsicOf(id)!).map((key) => (typeof key === "symbol" ? key.description! : key));
    return [
      ...keys.filter((key, index) => keys.indexOf(key) !== index).map((key) => `${id} lists ${key} twice`),
      ...own.filter((key) => !listed.has(key)).map((key) => `${id} lacks ${key}`),
      ...[...listed].filter((key) => !own.includes(key) && !NEWER.includes(key)).map((key) => `${id} adds ${key}`),
    ];
  });
  expect(differences).toEqual([]);
});

/** `list(o)`: every own key with its attributes and the kind of its value, sorted; strings must precede Symbols. */
const LIST = `var newer = ${JSON.stringify(NEWER)};
function list(o) {
  var rows = [], symbols = 0;
  for (const key of Reflect.ownKeys(o)) {
    if (typeof key === "symbol") symbols++; else if (symbols) rows.push("a string after a symbol");
    if (newer.indexOf(key) >= 0) continue;
    const d = Reflect.getOwnPropertyDescriptor(o, key);
    const value = "get" in d ? typeof d.get + "/" + typeof d.set : d.writable + "/" + typeof d.value;
    rows.push(key.toString() + ":" + d.enumerable + "/" + d.configurable + "/" + value);
  }
  return rows.sort().join();
}
`;
const listed = (values: readonly string[]) => `${LIST}var out = [${values.map((v) => `list(${v})`)}].join("|");`;

it.each([
  ["the first statement of a program", `var n = Reflect.ownKeys(Map).length; var out = String(n);`],
  ["collections", listed(["Map", "Map.prototype", "WeakSet", "WeakSet.prototype"])],
  ["arrays and buffers", listed(["Array", "Array.prototype", "ArrayBuffer.prototype", "DataView.prototype"])],
  ["wrappers", listed(["Number", "String", "String.prototype", "Boolean", "BigInt", "Symbol", "Symbol.prototype"])],
  ["namespaces", listed(["Math", "JSON", "Reflect"])],
  [
    "weak references",
    listed(["WeakRef", "WeakRef.prototype", "FinalizationRegistry", "FinalizationRegistry.prototype"]),
  ],
  ["the roots", listed(["Object", "Object.prototype", "Function", "Function.prototype"])],
  ["Date, RegExp and Promise", listed(["Date", "Date.prototype", "RegExp.prototype", "Promise.prototype"])],
])("own keys and descriptors: %s", async (_name, source) => agreesWithNode(source, false, runnerOptions()), SLOW);

it(
  "a listed built-in keeps working, and its list follows a write and a delete",
  async () =>
    agreesWithNode(
      `var parts = [];
function count(o) { return Reflect.ownKeys(o).length; }
count(RegExp.prototype); count(Array.prototype);
parts.push("abc".match(/b/).index, "abc".replace(/b/, "x"), [1, 2].map(function (x) { return x * 2; }).concat(3).join());
var before = count(Set);
(function (o, k) { o[k] = 1; })(Set, "added");
parts.push(count(Set) - before);
(function (o, k) { delete o[k]; })(Set, "added");
parts.push(count(Set) - before);
var uncurryThis = Function.prototype.bind.bind(Function.prototype.call);
var size = uncurryThis(Reflect.getOwnPropertyDescriptor(Map.prototype, "size").get);
parts.push(size(new Map([[1, 2]])), Object.getOwnPropertyNames(Map).indexOf("groupBy") >= 0);
var out = parts.join("|");`,
      true,
      runnerOptions(),
    ),
  SLOW,
);

const HELD = "function held(v) { return v; } held(1); ";
it.each([
  ["freeze", "Object.getOwnPropertyNames(Object); Object.freeze(Object); var out = String(Object.isFrozen(Object));"],
  [
    "a new member",
    `Object.getOwnPropertyNames(Object); Object.defineProperty(Object, "foo", { value: 3, enumerable: true });
var out = Object.keys(Object).join();`,
  ],
  [
    "a replaced static, where the program lists another object",
    `Reflect.ownKeys(held({ a: 1 }));
Object.defineProperty(Object, "keys", { value: function () { return [1, 2, 3]; } }); var out = String(Object.keys({}).length);`,
  ],
])(
  "Object stays changeable beside an own-key query: %s",
  async (_name, source) => agreesWithNode(HELD + source, false, runnerOptions(), freshRealmOut),
  SLOW,
);

it(
  "(#9201) a static found in the list of keys runs when called",
  async () =>
    agreesWithNode(
      `var d; for (const k of Reflect.ownKeys(Map)) if (k === "groupBy") d = Reflect.getOwnPropertyDescriptor(Map, k);
var group = d.value, m = group([1, 2, 3], function (v) { return v % 2; });
var out = m.size + m.get(1).join();`,
      false,
      runnerOptions(),
      freshRealmOut,
    ),
  SLOW,
);

it("(#8571) no id stands twice in the catalog: a member with an algorithm leaves the unlisted ones", () => {
  const ids = NATIVE_REALM_CATALOG.intrinsics.map(({ id }) => id);
  expect(ids.filter((id, index) => ids.indexOf(id) !== index)).toEqual([]);
});
