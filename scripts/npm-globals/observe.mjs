// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9067) node observe.mjs <file>: what importing the file leaves changed in the objects of the language and in the
// global object, as JSON lines. What the file puts back before it ends is not seen.
import { pathToFileURL } from "node:url";

const OF_THE_LANGUAGE =
  "Object Function Array String Number Boolean Symbol BigInt Math JSON Reflect Date RegExp Error EvalError RangeError ReferenceError SyntaxError TypeError URIError AggregateError Promise Proxy Map Set WeakMap WeakSet WeakRef FinalizationRegistry ArrayBuffer SharedArrayBuffer DataView Atomics Int8Array Uint8Array Uint8ClampedArray Int16Array Uint16Array Int32Array Uint32Array Float32Array Float64Array BigInt64Array BigUint64Array Intl Iterator parseInt parseFloat isNaN isFinite encodeURI encodeURIComponent decodeURI decodeURIComponent escape unescape eval".split(
    " ",
  );

const isObject = (value) => (typeof value === "object" && value !== null) || typeof value === "function";

/** Those that no name leads to. */
const unnamed = [
  function* () {},
  async function () {},
  async function* () {},
  [][Symbol.iterator](),
  new Map().entries(),
  new Set().values(),
  ""[Symbol.iterator](),
  "".matchAll(/x/g),
].map(Object.getPrototypeOf);

/** Every such object by its path, with its prototype and its properties as they are now. */
function snapshot(roots) {
  const found = new Map();
  const visit = (object, path) => {
    if (!isObject(object) || found.has(object)) return;
    const properties = Reflect.ownKeys(object).map((key) => [key, Reflect.getOwnPropertyDescriptor(object, key)]);
    const above = Reflect.getPrototypeOf(object);
    found.set(object, { path, above, isOpen: Reflect.isExtensible(object), properties: new Map(properties) });
    visit(above, `${path}.__proto__`);
    for (const [key, { value, get, set }] of properties)
      for (const each of [value, get, set]) visit(each, `${path}.${String(key)}`);
  };
  for (const [name, root] of roots) visit(root, name);
  return found;
}

const isSame = (a, b) =>
  a &&
  b &&
  ["value", "get", "set", "writable", "enumerable", "configurable"].every((each) => Object.is(a[each], b[each]));

const roots = [
  ...OF_THE_LANGUAGE.filter((name) => name in globalThis).map((name) => [name, globalThis[name]]),
  ...unnamed.map((object, index) => [`unnamed ${index}`, object]),
];
// Node makes some of its global objects when they are first used.
for (const key of Reflect.ownKeys(globalThis)) void globalThis[key];
const before = snapshot(roots);
const globals = new Map(
  Reflect.ownKeys(globalThis).map((key) => [key, Reflect.getOwnPropertyDescriptor(globalThis, key)]),
);

const changes = [];
const compare = (path, old, now) => {
  for (const key of new Set([...old.keys(), ...now.keys()]))
    if (!isSame(old.get(key), now.get(key))) changes.push(`${path}.${String(key)}`);
};
const results = await import(pathToFileURL(process.argv[2]).href);
for (const [object, { path, above, isOpen, properties }] of before) {
  if (Reflect.getPrototypeOf(object) !== above) changes.push(`${path}.__proto__`);
  if (Reflect.isExtensible(object) !== isOpen) changes.push(`${path} (extensible)`);
  compare(
    path,
    properties,
    new Map(Reflect.ownKeys(object).map((key) => [key, Reflect.getOwnPropertyDescriptor(object, key)])),
  );
}
compare(
  "globalThis",
  globals,
  new Map(Reflect.ownKeys(globalThis).map((key) => [key, Reflect.getOwnPropertyDescriptor(globalThis, key)])),
);
console.log(JSON.stringify({ ran: results.ran, failed: results.failed, changes }));
