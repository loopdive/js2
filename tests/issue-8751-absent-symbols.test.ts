// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8751) A well-known Symbol that a partly held built-in object does not own is a known miss: the read goes on to the
 * object's prototype. The rows run against node; the last test compares the derived list with node's objects.
 */
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { absentSymbolIds } from "../src/runtime/contracts/absent-symbols.js";
import { initialObjectStringKeys, NATIVE_REALM_CATALOG } from "../src/runtime/contracts/native-realm-catalog.js";
import { WELL_KNOWN_SYMBOL_IDS } from "../src/runtime/contracts/well-known-symbols.js";
import { abortsAtRunTime, agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 90_000;

/** The Symbol keys of ES2026, which node 22 lacks. */
const ES2026: Readonly<Record<string, string>> = {
  "%AsyncIteratorPrototype%": "asyncDispose",
  "%IteratorPrototype%": "dispose",
};

describe("#8751 a Symbol key a built-in object lacks", () => {
  it.each([
    [
      "Array.from and %TypedArray%.from of an object without an iterator",
      `var buffer = new ArrayBuffer(7);
buffer.length = 2; buffer[0] = 5; buffer[1] = 6;
var sources = [new ArrayBuffer(7), new DataView(new ArrayBuffer(7)), new Date(0), /x/, Math, buffer];
var out = "";
for (var i = 0; i < sources.length; i++)
  out += Array.from(sources[i]).join() + "|" + Uint8Array.from(sources[i]).length + ";";`,
    ],
    [
      "for-of over an ArrayBuffer is a TypeError",
      `var out;
try { for (var x of new ArrayBuffer(7)) out = "ran"; } catch (e) { out = "" + (e instanceof TypeError); }`,
    ],
    [
      "an iterator the program puts on ArrayBuffer.prototype is run, and gone after its deletion",
      `ArrayBuffer.prototype[Symbol.iterator] = function () {
  var n = 0;
  return { next: function () { return { value: n, done: ++n > 2 }; } };
};
var out = Array.from(new ArrayBuffer(7)).join();
delete ArrayBuffer.prototype[Symbol.iterator];
out += "|" + Array.from(new ArrayBuffer(7)).length;`,
    ],
    [
      "an iterator of Object.prototype is reached through ArrayBuffer.prototype",
      `Object.prototype[Symbol.iterator] = function () { return [8, 9][Symbol.iterator](); };
var out = Array.from(new ArrayBuffer(7)).join();
delete Object.prototype[Symbol.iterator];`,
    ],
    [
      "the Symbol key an object does own",
      `var out = Object.prototype.toString.call(new ArrayBuffer(1)) + new ArrayBuffer(1)[Symbol.toStringTag]
  + (Math[Symbol.iterator] === undefined);`,
    ],
    [
      "the realm's own read of @@toPrimitive, in a program without a Symbol",
      `function write(object, key, value) { object[key] = value; }
var list = [1, 2, 3], length = new Uint8Array(4), out = "";
write(length, "valueOf", function () { return 2; });
write(list, "length", length);
out += list.length;`,
    ],
    [
      "Symbols of the program, whose numbers go past those of the well-known ones",
      `var out = "", buffer = new ArrayBuffer(1);
for (var i = 0; i < 40; i++) out += buffer[Symbol()] === undefined && !(Symbol.for("k" + i) in Math);`,
    ],
  ])("%s", async (_, program) => agreesWithNode(program), SLOW);

  // (#8565, #8386) A key of ES2026 that the realm leaves out is no known miss.
  it.each([
    ["%IteratorPrototype%", "dispose", "function* g() { yield 1; }"],
    ["%AsyncIteratorPrototype%", "asyncDispose", "async function* g() { yield 1; }"],
  ])(
    "ends at a named abort where a generator's object is asked for the disposer of %s",
    async (id, key, generator) => {
      const options = { ...runnerOptions(), deferTopLevelInit: true };
      const reason = `the realm does not hold ${id}[Symbol.${key}]`;
      await abortsAtRunTime(`${generator} var out = typeof g()[Symbol.${key}];`, options, reason);
    },
    SLOW,
  );

  it.each([["Date.prototype", "toPrimitive"]])(
    "a Symbol key the realm leaves out ends at the abort: %s[Symbol.%s]",
    async (owner, symbol) =>
      abortsAtRunTime(
        `var out = typeof ${owner}[Symbol.${symbol}];`,
        runnerOptions(),
        `a Symbol.${symbol} key reaches an unmodelled builtin object`,
      ),
    SLOW,
  );

  it("no Symbol counts as absent that node's object owns", () => {
    const iteratorPrototype = (iterable: Iterable<unknown>): object =>
      Object.getPrototypeOf(iterable[Symbol.iterator]());
    const asyncGeneratorFunctionPrototype = Object.getPrototypeOf(async function* () {});
    const objects: Record<string, object> = {
      "%ArrayBuffer.prototype%": ArrayBuffer.prototype,
      "%ArrayIteratorPrototype%": iteratorPrototype([]),
      "%AsyncFunction.prototype%": Object.getPrototypeOf(async () => {}),
      "%AsyncGeneratorFunction.prototype%": asyncGeneratorFunctionPrototype,
      "%AsyncGeneratorPrototype%": asyncGeneratorFunctionPrototype.prototype,
      "%AsyncIteratorPrototype%": Object.getPrototypeOf(asyncGeneratorFunctionPrototype.prototype),
      "%DataView.prototype%": DataView.prototype,
      "%Date.prototype%": Date.prototype,
      "%GeneratorFunction.prototype%": Object.getPrototypeOf(function* () {}),
      "%GeneratorPrototype%": Object.getPrototypeOf(function* () {}).prototype,
      "%GlobalObject%": runInNewContext("this"),
      "%Intl%": Intl,
      "%Intl.DateTimeFormat.prototype%": Intl.DateTimeFormat.prototype,
      "%Intl.NumberFormat.prototype%": Intl.NumberFormat.prototype,
      "%IteratorHelperPrototype%": Object.getPrototypeOf([].values().map(String)),
      "%IteratorPrototype%": Object.getPrototypeOf(iteratorPrototype([])),
      "%MapIteratorPrototype%": iteratorPrototype(new Map()),
      "%Math%": Math,
      "%RegExp.prototype%": RegExp.prototype,
      "%RegExpStringIteratorPrototype%": iteratorPrototype("".matchAll(/x/g)),
      "%SetIteratorPrototype%": iteratorPrototype(new Set()),
      "%SharedArrayBuffer.prototype%": SharedArrayBuffer.prototype,
      "%StringIteratorPrototype%": iteratorPrototype(""),
      "%TypedArray.prototype%": Object.getPrototypeOf(Uint8Array.prototype),
      "%WrapForValidIteratorPrototype%": Object.getPrototypeOf(Iterator.from({ next() {} })),
    };
    // The rows a realm can hold in part (`partialShape`): those with known string keys, and the global object.
    const owns = (id: string, name: string) =>
      Object.hasOwn(objects[id]!, Symbol[name as "iterator"]) || ES2026[id] === name;
    const partial = NATIVE_REALM_CATALOG.intrinsics.filter(
      ({ id, callable }) => !callable && (initialObjectStringKeys(id) || id === "%GlobalObject%"),
    );
    expect(partial.map(({ id }) => id).sort()).toEqual(Object.keys(objects).sort());
    for (const { id } of partial) {
      const absent = new Set(absentSymbolIds(id));
      const owned = Object.entries(WELL_KNOWN_SYMBOL_IDS).filter(
        ([name, symbolId]) => absent.has(symbolId) && owns(id, name),
      );
      expect([id, owned]).toEqual([id, []]);
    }
  });
});
