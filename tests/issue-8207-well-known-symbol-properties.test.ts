// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, it, vi, expect } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { WELL_KNOWN_SYMBOL_IDS } from "../src/runtime/contracts/well-known-symbols.js";

afterEach(() => vi.restoreAllMocks());

it("exposes each well-known symbol through the same immutable own property in host order", async () => {
  const keys = Object.getOwnPropertyNames(Symbol).filter((key) => typeof Reflect.get(Symbol, key) === "symbol");
  expect(keys.slice().sort()).toEqual(Object.keys(WELL_KNOWN_SYMBOL_IDS).sort());
  await agreesWithNode(
    `
var names = ${JSON.stringify(keys)}, out = Object.getOwnPropertyNames(Symbol).join("|");
var values = {};
for(var i=0;i<names.length;i++){
  var k=names[i], d=Object.getOwnPropertyDescriptor(Symbol,k), s=Symbol[k];
  if (typeof s !== "symbol" || d.value !== s || d.writable || d.enumerable || d.configurable) throw 1;
  if (Symbol.keyFor(s) !== undefined || s === Symbol.for("Symbol."+k)) throw 2;
  values[s]=i;
}
out+=":"+values[Symbol.iterator]+":"+values[Symbol.species];
`,
    true,
    runnerOptions(),
    freshRealmOut,
  );
}, 180000);

it(
  "uses computed Symbol keys for the default iterator and species",
  () =>
    agreesWithNode(
      `
function read(k) { return Object.getOwnPropertyDescriptor(Symbol,k).value; }
var out = String(Array.prototype[read("iterator")] === Array.prototype.values) + "|" + (Array[read("species")] === Array);
`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180000,
);
