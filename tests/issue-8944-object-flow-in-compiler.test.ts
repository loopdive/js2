// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8944) The list of what the built-in objects have, against the engine that runs the test, and which constructors have
// fixed fields. `issue-8869-object-flow.test.ts` runs the same programs and compares the fields with the real objects.
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { analyzeMultiSource } from "../src/checker/index.js";
import {
  engineIterator,
  engineProperties,
  engineProperty,
  isEngineFunction,
} from "../src/ir/analysis/object-flow/engine-properties.js";
import { knownTypes } from "../src/ir/analysis/object-flow/known-types.js";
import { type FieldType, sealedLayouts } from "../src/ir/analysis/object-flow/sealed-layouts.js";
import { NATIVE_REALM_CATALOG } from "../src/runtime/contracts/native-realm-catalog.js";
import { ts } from "../src/ts-api.js";
import { programsIn } from "./helpers/type-view-programs.js";

const ENGINE = runInNewContext("globalThis") as object;

const kindOf = ({ get, value }: PropertyDescriptor): string =>
  get ? "get" : typeof value === "function" ? "object" : typeof value;

/** Compares `object` with the list, down to the objects it holds, and gives the paths that differ. */
function differences(path: string, object: object, seen = new Set<object>()): string[] {
  if (seen.has(object)) return [];
  seen.add(object);
  const found = isEngineFunction(path) === (typeof object === "function") ? [] : [`${path} is a function or not`];
  for (const [name, property] of Object.entries(Object.getOwnPropertyDescriptors(object))) {
    if (name === "constructor") continue;
    const at = path ? `${path}.${name}` : name;
    const listed = engineProperty(path, name);
    // Nothing is claimed of a global name that the list lacks.
    if (listed === undefined) found.push(...(path ? [`${at} is missing`] : []));
    else if (listed !== kindOf(property)) found.push(`${at} is ${kindOf(property)}, not ${listed}`);
    else if (listed === "object" && name !== "globalThis") found.push(...differences(at, property.value, seen));
  }
  const iterate = (object as { [Symbol.iterator]?: unknown })[Symbol.iterator];
  const iterator = engineIterator(path);
  if (iterator && (object as Record<string, unknown>)[iterator] !== iterate) found.push(`${path} iterates otherwise`);
  return found;
}

/** The names that js2 has itself and the list lacks, of the objects that it lists. */
function unlisted(): string[] {
  const found: string[] = [];
  for (const { id, properties } of NATIVE_REALM_CATALOG.intrinsics) {
    const path = id
      .slice(1, -1)
      .replace(/^(\w+)Prototype$/, "$1.prototype")
      .replace(/^TypedArray/, "%TypedArray%");
    if (engineProperties(path).length === 0) continue;
    for (const { key } of properties)
      if (key.kind === "string" && key.value !== "constructor" && !engineProperty(path, key.value))
        found.push(`${path}.${key.value}`);
  }
  return found;
}

const NULLABLE: Record<FieldType["nullable"], string> = { never: "", null: "?null", undefined: "?", both: "??" };

const nameOf = (type: FieldType): string =>
  (type.kind === "instance" ? type.layouts.map(({ name }) => name).join("|") : type.kind) + NULLABLE[type.nullable];

/** One line for each constructor; `^` marks a field that starts with the value of the prototype. */
function layoutsOf(source: string, file = "./source.js"): string[] {
  const { entryFile, checker } = analyzeMultiSource({ [file]: source }, file, undefined, {
    allowJs: true,
  });
  return sealedLayouts(knownTypes(entryFile, checker)).all.map((layout) => {
    if ("refused" in layout) return `${layout.name}: ${layout.refused}`;
    const fields = layout.fields.map(
      ({ name, type, isInherited }) => `${name}${isInherited ? "^" : ""} ${nameOf(type)}`,
    );
    return `${layout.name} { ${fields.join(", ")} }`;
  });
}

/** By the name of the program in `fixtures/type-view/programs/layouts.js`. */
const LAYOUTS: Record<string, string[]> = {
  "layout-accessor": ["Watched: `a` can change in the prototype"],
  "layout-branches": ["Either { a int32, b string, late boolean? }"],
  "layout-callback": [],
  "layout-class": [
    "Item { count number, next Item|Special??, #secret string }",
    "Special { count number, extra number, #secret string, next Item|Special?? }",
  ],
  "layout-class-prototype": ["Fixed {  }"],
  "layout-conditional-store": [],
  "layout-converts": ["Money { n int32 }"],
  "layout-converts-unseen": ["Count: use by the built-in Array.prototype.slice"],
  "layout-default": ["Tree { root^ Record<string, any>|Record<string, any>??, size^ number? }"],
  "layout-default-changes": ["Late: `v` can change in the prototype"],
  "layout-early-pattern": [],
  "layout-eval": ["Hidden: code outside the file gets it"],
  "layout-field-counter": ["Jumps { x int32 }"],
  "layout-frozen": [],
  "layout-generator": [],
  "layout-helper": ["Base { name string, state int32 }", "Derived { own number, name string, state int32 }"],
  "layout-in": ["Maybe: `in`"],
  "layout-later-store": [],
  "layout-listed": ["Bag: for-in"],
  "layout-loop-store": [],
  "layout-loose-this": ["Task { a int32 }"],
  "layout-namespace": [
    "Record<string, any> { x number }",
    "Record<string, any> { from Record<string, any>, to Record<string, any> }",
  ],
  "layout-nested-list": ["Listed: use of all its properties"],
  "layout-never-converts": ["Shown { n int32 }"],
  "layout-new-target": [
    "Made: code outside the file gets it",
    "Record<string, any>: code outside the file gets it",
    "Other: code outside the file gets it",
    "Record<string, any>: code outside the file gets it",
  ],
  "layout-no-prototype": ["Bare {  }", "Five: use by the built-in Object.prototype.hasOwnProperty"],
  "layout-optional-calls": [
    "Hooked { a int32? }",
    "Given { h dynamic?, a int32? }",
    "Called { y int32, z int32? }",
    "Passed { a int32?, y int32 }",
  ],
  "layout-plain": ["Point { x number, y number }"],
  "layout-read-early": ["Early { copy int32?, v int32?, both dynamic, first int32?, w int32? }"],
  "layout-reflect-set": ["Target: code outside the file gets it"],
  "layout-refused-store": ["ReadOnly: `a` can change in the prototype", "Frozen: `a` can change in the prototype"],
  "layout-replaced": ["Shape {  }"],
  "layout-replacer": ["Walked: code outside the file gets it", "Record<string, any>: code outside the file gets it"],
  "layout-returned-by-parent": ["Puts { v string }", "Stamps { #x int32 }"],
  "layout-spreadable": [],
  "layout-stored-again": [],
  "layout-super": [
    "Leaf { last int32?, kind dynamic, first int32? }",
    "Bare { last int32?, kind dynamic, more dynamic, first int32? }",
  ],
};

describe("#8944 — object flow in the compiler", () => {
  it("lists what the engine has", () => {
    const { Int8Array: kind } = ENGINE as typeof globalThis;
    const found = [...differences("", ENGINE), ...differences("%TypedArray%", Object.getPrototypeOf(kind))];
    expect(found).toEqual([]);
  });

  it("lists what js2 has beyond the engine", () => {
    expect(unlisted()).toEqual([]);
    expect(["zip", "zipKeyed"].filter((name) => !engineProperty("Iterator", name))).toEqual([]);
  });

  it("gives each constructor fixed fields or the reason why not", () => {
    const programs = programsIn("layouts").map(([name, source]) => [name, layoutsOf(source)]);
    expect(Object.fromEntries(programs)).toEqual(LAYOUTS);
  });

  it("knows the one function of a call through a namespace in parts", () => {
    const [, source] = programsIn("layouts").find(([name]) => name === "layout-namespace")!;
    const { entryFile, checker } = analyzeMultiSource({ "./source.js": source }, "./source.js", undefined, {
      allowJs: true,
    });
    const { target } = sealedLayouts(knownTypes(entryFile, checker));
    const calls = new Map<string, boolean>();
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node)) calls.set(node.getText(), target(node) !== undefined);
      ts.forEachChild(node, visit);
    };
    visit(entryFile);
    expect(Object.fromEntries(calls)).toEqual({ "from.next()": true, "line.from.next()": true });
  });

  it("takes a parameter of a TypeScript constructor for a field", () => {
    const source = "class P { constructor(public x: number, readonly y = 's') {} } new P(1).x; export {};";
    expect(layoutsOf(source, "./source.ts")).toEqual(["P { x int32, y string }"]);
  });

  it("claims nothing of a class with a decorator", () => {
    const source = "function d(v: any) { return v; } class A { a = 1; @d m() {} } new A().a; export {};";
    expect(layoutsOf(source, "./source.ts")).toContain("A: code outside the file gets it");
  });
});
