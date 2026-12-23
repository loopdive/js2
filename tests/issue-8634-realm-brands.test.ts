// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8634) The brands of the realm's objects share one word with each other and with the object's own flags. Two that
 * coincide are a wrong answer no other test need notice, so the table is compared here.
 */
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { OBJ_FLAG_CALLABLE, OBJ_FLAG_CONSTRUCTOR } from "../src/codegen/builtin-callable-brand.js";
import { OBJ_FLAG_RAWJSON } from "../src/codegen/object-runtime.js";
import { NOT_CONSTRUCTOR } from "../src/runtime/wasmgc/values/builtin-function-bodies.js";
import {
  BUILTIN_FIXED_FLAG,
  BUILTIN_GUARDED_FLAG,
  BUILTIN_IDENTITY_ONLY_FLAG,
} from "../src/runtime/wasmgc/values/builtin-function-layouts.js";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING } from "../src/runtime/wasmgc/values/ordinary-object-descriptor-common.js";
import {
  BRAND_NUMBER_BITS,
  REALM_BRAND,
  bit,
  isNumberedBrand,
  numbered,
  type RealmBrand,
} from "../src/shared/contracts/realm-brands.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 90_000;
const brands = Object.entries(REALM_BRAND) as [name: string, brand: RealmBrand][];
const numbers = brands.filter(([, brand]) => isNumberedBrand(brand));
const bits = brands.filter(([, brand]) => !isNumberedBrand(brand));

describe("#8634 the table of realm brands", () => {
  it("gives every brand a value of its own", () => {
    expect(new Set(brands.map(([, brand]) => brand)).size).toBe(brands.length);
  });

  it("gives a bit brand one bit, that no other brand, number or object flag has", () => {
    const { nonExtensible, sealed, frozen, nullPrototype } = ORDINARY_OBJECT_DESCRIPTOR_ENCODING;
    const objectFlags = [
      nonExtensible,
      sealed,
      frozen,
      nullPrototype,
      NOT_CONSTRUCTOR,
      OBJ_FLAG_CALLABLE,
      OBJ_FLAG_CONSTRUCTOR,
      OBJ_FLAG_RAWJSON,
    ];
    const builtinFlags = [BUILTIN_IDENTITY_ONLY_FLAG, BUILTIN_FIXED_FLAG, BUILTIN_GUARDED_FLAG];
    let taken = [...objectFlags, ...builtinFlags].reduce((all, flag) => all | flag, BRAND_NUMBER_BITS);
    for (const [name, brand] of bits) {
      expect([name, brand & (brand - 1)]).toEqual([name, 0]);
      expect([name, brand & taken]).toEqual([name, 0]);
      taken |= brand;
    }
  });

  it("keeps a numbered brand within the bits of the number", () => {
    for (const [name, brand] of numbers) expect([name, brand & ~BRAND_NUMBER_BITS]).toEqual([name, 0]);
  });

  it("refuses a bit among the number's and a number that does not fit", () => {
    for (const index of [10, 25, 28, 31]) expect(() => bit(index)).toThrow(RangeError);
    for (const number of [0, 128]) expect(() => numbered(number)).toThrow(RangeError);
  });

  // Vitest strips the types, so the compiler is asked.
  it("takes only bits together, and no union for a brand", () => {
    const root = fileURLToPath(new URL("../src/", import.meta.url));
    const probe = `${root}realm-brands-probe.ts`;
    const text = `import { REALM_BRAND as B, anyBrand, type RealmBrand } from "./shared/contracts/realm-brands.js";
import { nativeObjectHeader } from "./runtime/wasmgc/values/ordinary-object-storage-bodies.js";
import { markBrand, testBrand } from "./runtime/wasmgc/values/ordinary-object-descriptor-common.js";
export const fine: RealmBrand[] = [B.Map, anyBrand(B.dataView, B.typedArray)];
nativeObjectHeader({ objectTypeIdx: 0, mapTypeIdx: 0, firstSlot: 0 }, [], B.Map);
anyBrand(B.Map, B.Set);
nativeObjectHeader({ objectTypeIdx: 0, mapTypeIdx: 0, firstSlot: 0 }, [], B.Map | B.Set);
markBrand(0, [], B.Map | B.Set);
testBrand([], B.Map | B.Set);
testBrand([], 0x20000000);
`;
    const options: ts.CompilerOptions = {
      strict: true,
      noEmit: true,
      skipLibCheck: true,
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.NodeNext,
      moduleResolution: ts.ModuleResolutionKind.NodeNext,
      types: [],
    };
    const host = ts.createCompilerHost(options);
    const { getSourceFile, fileExists } = host;
    host.fileExists = (name) => name === probe || fileExists(name);
    host.getSourceFile = (name, version, ...rest) =>
      name === probe ? ts.createSourceFile(name, text, version) : getSourceFile(name, version, ...rest);
    const program = ts.createProgram([probe], options, host);
    const file = program.getSourceFile(probe)!;
    const lines = program
      .getSemanticDiagnostics(file)
      .map(({ start }) => text.split("\n")[file.getLineAndCharacterOfPosition(start!).line]);
    expect(lines).toEqual(text.trimEnd().split("\n").slice(5));
  });

  // A numbered brand asked of an object that has another number, a bit or neither, and a bit asked of a number.
  it.each([
    [
      "iterators",
      `var objects = [[1], (function* () { yield 1; })(), [1].values(), new Map().keys(), new Set().values(), new Map(), {}];
function test(k, o) {
  if (k === 5) { if (Array.isArray(o)) return; throw new TypeError(); }
  objects[k].next.call(o);
}`,
      [1, 2, 3, 4, 5],
    ],
    [
      "collections",
      `var objects = [new Map(), new Set(), new WeakMap(), new WeakSet(), new Map().keys(), [1], {}];
function test(k, o) {
  if (k === 0) Map.prototype.has.call(o, o);
  if (k === 1) Set.prototype.has.call(o, o);
  if (k === 2) WeakMap.prototype.has.call(o, o);
  if (k === 3) WeakSet.prototype.has.call(o, o);
  if (k === 4) mapSize.call(o);
}
var mapSize = Object.getOwnPropertyDescriptor(Map.prototype, "size").get;`,
      [0, 1, 2, 3, 4],
    ],
  ])(
    "tells the %s from each other and from the rest",
    async (_name, test, asked) => {
      const source = `${test}
var asked = [${asked}], out = "";
for (var i = 0; i < asked.length; i++) {
  for (var j = 0; j < objects.length; j++) {
    var held = "1";
    try { test(asked[i], objects[j]); } catch (e) { held = e instanceof TypeError ? "0" : "?"; }
    out += held;
  }
  out += ";";
}`;
      await agreesWithNode(source, true, runnerOptions(), freshRealmOut);
    },
    SLOW,
  );
});
