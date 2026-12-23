// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8804 — on the Prepared path the own keys of the Error constructors, of the iterator prototypes and of the generator
// function's prototypes are listed whole. The copy functions are those of Deno's primordials, from the fixture. Node
// runs each program in a fresh realm: the host adds keys to its own (`Error.prepareStackTrace`).
import { readFileSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import {
  abortsAtRunTime,
  agreesWithNode,
  freshRealmOut,
  runnerOptions,
  scriptRealmOut,
} from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 600_000;
const agrees = (source: string) => agreesWithNode(source, false, runnerOptions(), freshRealmOut);

const fixture = readFileSync(new URL("./fixtures/deno-core-0.407.0/00_primordials.js", import.meta.url), "utf8");
const COPY_FUNCTIONS = fixture.slice(
  fixture.indexOf("  const varargsMethods"),
  fixture.indexOf("  // Create copies of configurable value properties"),
);
/** `show()`: every copy with its attributes and the kind of its value, but `newer`, which a supported Node may lack. */
const PRIMORDIALS = `var primordials = {}, newer = ["ErrorIsError"];
const { defineProperty: ReflectDefineProperty, getOwnPropertyDescriptor: ReflectGetOwnPropertyDescriptor,
  ownKeys: ReflectOwnKeys } = Reflect;
const { apply, bind, call } = Function.prototype;
const uncurryThis = bind.bind(call);
const applyBind = bind.bind(apply);
${COPY_FUNCTIONS}
function show() {
  var rows = [];
  for (const key of Reflect.ownKeys(primordials)) {
    const { value, enumerable, writable, configurable } = Reflect.getOwnPropertyDescriptor(primordials, key);
    if (newer.indexOf(key) < 0) rows.push([key, typeof value, enumerable, writable, configurable].join("/"));
  }
  return rows.sort().join();
}
`;
const ERRORS = "Error AggregateError EvalError RangeError ReferenceError SyntaxError TypeError URIError".split(" ");

it(
  "Deno's loop over the intrinsic constructors copies the Error family",
  async () => {
    const source = `${PRIMORDIALS}[${ERRORS.map((name) => `["${name}", ${name}]`)}].forEach(([name, original]) => {
  primordials[name] = original;
  copyPropsRenamed(original, primordials, name);
  copyPrototype(original.prototype, primordials, \`\${name}Prototype\`);
});
var out = show();`;
    expect(freshRealmOut(source)).toContain("ErrorCaptureStackTrace/function/false/true/true");
    await agrees(source);
  },
  SLOW,
);

const PROTOTYPE_OF = {
  ArrayIterator: "Array.prototype[Symbol.iterator]()",
  SetIterator: "new Set()[Symbol.iterator]()",
  MapIterator: "new Map()[Symbol.iterator]()",
  StringIterator: "String.prototype[Symbol.iterator]()",
};
it(
  "Deno's loop over the abstract intrinsics copies the iterator prototypes and the generator's",
  async () => {
    const originals = [
      ...Object.entries(PROTOTYPE_OF).map(([name, object]) => [
        name,
        `{ prototype: Reflect.getPrototypeOf(${object}) }`,
      ]),
      ["Generator", "Reflect.getPrototypeOf(function* () {})"],
    ].map(([name, original]) => `{ name: "${name}", original: ${original} }`);
    await agrees(`${PRIMORDIALS}[${originals}].forEach(({ name, original }) => {
  primordials[name] = original;
  copyPrototype(original, primordials, name);
  copyPrototype(original.prototype, primordials, \`\${name}Prototype\`);
});
var out = show();`);
  },
  SLOW,
);

const ITERATOR_PROTOTYPE = "Reflect.getPrototypeOf(Reflect.getPrototypeOf([][Symbol.iterator]()))";
it.each([
  [
    "in order, as the first statement of a program",
    `var out = String(Reflect.ownKeys(Reflect.getPrototypeOf([][Symbol.iterator]())).map(String));`,
  ],
  [
    "in order, of a generator function's prototypes",
    `var p = Reflect.getPrototypeOf(function* () {});
var out = [p, p.prototype, p.constructor].map((o) => Reflect.ownKeys(o).map(String).join()).join("|");`,
  ],
  [
    "of %IteratorPrototype%, whose @@dispose Node 22 lacks",
    `var names = Reflect.ownKeys(${ITERATOR_PROTOTYPE}).map(String).sort();
var out = names.filter((name) => name !== "Symbol(Symbol.dispose)").join();`,
  ],
  [
    "of a spelled constructor, as names",
    `var out = String(Object.getOwnPropertyNames(Error).filter((name) => name !== "isError"));`,
  ],
])("own keys %s", async (_name, source) => agrees(source), SLOW);

it(
  "listed objects keep working, and their lists follow a write and a delete",
  async () =>
    agrees(`var parts = [], prototype = Reflect.getPrototypeOf([][Symbol.iterator]());
function count() { return Reflect.ownKeys(prototype).length + "/" + Reflect.ownKeys(TypeError).length; }
parts.push(count());
prototype.added = 1; TypeError.added = 1;
parts.push(count());
delete prototype.added; delete TypeError.added;
parts.push(count());
function* numbers() { yield 1; try { yield 2; } finally { parts.push("closed"); } }
for (const n of numbers()) { parts.push(n); if (n === 2) break; }
for (const n of [3, 4]) parts.push(n);
for (const [key, value] of new Map([[5, 6]])) parts.push(key, value);
for (const unit of "ab") parts.push(unit);
parts.push(prototype.next.call([7][Symbol.iterator]()).value);
class Failure extends Error { constructor() { super("message"); this.name = "Failure"; } }
parts.push(String(new Failure()), String(new RangeError("range")), Object.prototype.toString.call(new TypeError()));
var out = parts.join("|");`),
  SLOW,
);

const READS = `var count = Reflect.ownKeys(Error).length, capture = "capture" + "StackTrace", limit = "stackTrace" + "Limit";
function get(object, key) { return object[key]; }`;
it.each([
  [
    "a copy loop",
    `var isError = Error.isError, o = {};
for (const k of Reflect.ownKeys(Error)) o[k] = Error[k];
var out = [o.name, o.length, o.prototype === Error.prototype, typeof o["capture" + "StackTrace"]].join();`,
  ],
  [
    "a copy loop through a parameter, and a spread",
    `function copy(from) { var o = {}; for (const k of Reflect.ownKeys(from)) o[k] = from[k]; return o; }
var out = [copy(Error).name, copy(TypeError).name, Object.keys({ ...Error })].join();`,
  ],
  [
    "a computed read: inherited by a subclass, absent elsewhere",
    `${READS}
var out = [Error, TypeError, new Error(), {}, [], function () {}]
  .map((o) => typeof get(o, capture) + get(o, limit)).join();`,
  ],
  [
    "a write, an inherited write and a delete",
    `${READS}
Error[limit] = 3; TypeError[limit] = 4;
var parts = [Error[limit], TypeError[limit], RangeError[limit], Object.hasOwn(TypeError, limit)];
delete Error[limit];
var out = parts.concat(limit in Error, get(Error, limit), limit in TypeError).join();`,
  ],
  [
    "`instanceof` beside the list",
    `${READS}
class Failure extends Error {}
var out = [new Failure() instanceof Failure, new Failure() instanceof Error, new Error() instanceof TypeError].join();`,
  ],
])("the listed keys of Error answer %s", async (_name, source) => agrees(source), SLOW);

const CALL_LISTED = (object: string, key: string, call: string) => `var f;
for (const key of Reflect.ownKeys(${object})) if (key === "${key}") f = Reflect.getOwnPropertyDescriptor(${object}, key).value;
${call} var out = "called";`;
it.each([
  [
    "Error.captureStackTrace",
    CALL_LISTED("Error", "captureStackTrace", "f({});"),
    "call through a value of a built-in the realm cannot call",
  ],
  [
    "an iterator helper",
    CALL_LISTED(ITERATOR_PROTOTYPE, "map", "f.call([1].values(), function (x) { return x; });"),
    "call through a value of a built-in the realm cannot call",
  ],
  [
    "a computed read of the key that Node's start-up adds",
    `${READS} var out = typeof get(Error, "prepareStack" + "Trace");`,
    "a computed string key the receiver's chain lacks: it may name a built-in member the realm did not hold",
  ],
])(
  "still aborts by name: %s",
  async (_name, source, reason) => abortsAtRunTime(source, runnerOptions(), reason, scriptRealmOut),
  SLOW,
);
