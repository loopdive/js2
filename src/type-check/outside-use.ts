// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9622) What code outside does with an export of which no declaration tells anything: it calls only what the library
// never calls, with arguments that the code there can use, and stores nothing in the objects.
import type ts from "typescript";
import type { KnownTypes } from "../ir/analysis/object-flow/known-types.js";
import { objectsOf } from "../ir/analysis/object-flow/known.js";
import { type AbstractObject, SYMBOL } from "../ir/analysis/object-flow/objects.js";
import { isBinding, isFunction } from "../ir/analysis/object-flow/source-index.js";
import { ts as api } from "../ts-api.js";
import { isPlain } from "./declared-values.js";
import { type ExportUse, GIVEN } from "./declared-uses.js";
import type { UsableValues } from "./usable-values.js";
import { givenTo } from "../ir/analysis/value-uses/use-graph.js";

function valuesOf(declaration: ts.Declaration, { flow, declared, expression }: KnownTypes): readonly AbstractObject[] {
  if (api.isExportAssignment(declaration)) return objectsOf(expression(declaration.expression));
  if (isBinding(declaration)) return objectsOf(declared(declaration));
  const made = flow.madeAt(declaration, "function");
  return made ? [made] : [];
}

/** So many properties and calls deep: `made().of.those()`. */
const MAX_DEPTH = 4;

export class UndeclaredUses {
  /** What the library calls as a property, by name: it can be a method of an object that the analysis does not know. */
  readonly #byName: ReadonlyMap<string, readonly ts.Node[]>;
  /** Variables that hold what the calls give. */
  readonly #results: string[] = [];
  readonly #seen = new Set<AbstractObject | ts.Node>();

  constructor(
    private readonly known: KnownTypes,
    private readonly values: UsableValues,
  ) {
    this.#byName = methodCalls(known.sources);
  }

  /** The declarations of the variables. */
  get results(): readonly string[] {
    return this.#results;
  }

  /** Of the export with this declaration, which code outside has as `name`. */
  of(name: string, declaration: ts.Declaration): ExportUse {
    const { length } = this.#results;
    const calls = valuesOf(declaration, this.known).flatMap((object) => this.#usesOf(name, object));
    return { results: this.#results.slice(length).map((_, index) => resultAt(length + index)), calls };
  }

  /** Calls of the methods of `GIVEN` that no export has led to. */
  others(): string[] {
    return [...this.values.graph.methods].flatMap(([name, functions]) =>
      functions
        .filter((fn) => !this.#seen.has(fn) && !this.#isCalled(fn, name))
        .map((fn) => `${GIVEN}${propertyAccess(name)}(${this.#argumentsOf(fn)})`),
    );
  }

  /** Calls `object`, which code outside has as `path`, and what is in it and what it gives. */
  #usesOf(path: string, object: AbstractObject, key = "", depth = 0): string[] {
    if (object.isBuiltIn || this.#seen.has(object) || depth > MAX_DEPTH) return [];
    this.#seen.add(object);
    const uses = this.#propertiesOf(path, object, depth);
    const { at } = object.origin;
    if (!object.code || typeof at === "string" || this.#isCalled(at, key)) return uses;
    this.#seen.add(at);
    const prototype = this.known.flow.madeWith(object, "prototype");
    const isConstructor = this.#isConstructor(object);
    const result = resultAt(this.#results.length);
    this.#results.push(`const ${result} = ${isConstructor ? "new " : ""}${path}(${this.#argumentsOf(at)});`);
    if (isConstructor) return prototype ? [...uses, ...this.#propertiesOf(result, prototype, depth + 1)] : uses;
    const given = isFunction(at) ? objectsOf(this.known.declared(at)) : [];
    return [...uses, ...given.flatMap((each) => this.#usesOf(result, each, "", depth + 1))];
  }

  #propertiesOf(path: string, holder: AbstractObject, depth: number): string[] {
    return [...holder.entries()].flatMap(([key, value]) => {
      if (typeof key !== "string" || key === SYMBOL || key === "constructor") return [];
      return objectsOf(value).flatMap((each) => this.#usesOf(path + propertyAccess(key), each, key, depth + 1));
    });
  }

  /** Without those that a rest parameter collects. */
  #argumentsOf(at: ts.Node): string {
    const fn = api.isClassLike(at) ? at.members.find(api.isConstructorDeclaration) : at;
    return (fn && isFunction(fn) ? givenTo(fn) : []).map((each) => this.values.ofBinding(each)).join(", ");
  }

  #isConstructor(object: AbstractObject): boolean {
    const { flow } = this.known;
    const methods = [...(flow.madeWith(object, "prototype")?.entries() ?? [])].filter(
      ([key]) => typeof key === "string",
    );
    // One is `constructor`.
    return object.code?.isClass === true || methods.length > 1 || flow.functions.isConstructed(object);
  }

  /** By other code of the library than `at` itself. `key`: the property that holds the function. */
  #isCalled(at: ts.Node, key: string): boolean {
    const calls = [...this.known.flow.functions.callersOf(at), ...(this.#byName.get(key) ?? [])];
    return calls.some((call) => isInside(call, at));
  }
}

const resultAt = (index: number): string => `result${index}`;

const propertyAccess = (name: string): string => (isPlain(name) ? `.${name}` : `[${JSON.stringify(name)}]`);

function methodCalls(sources: Iterable<ts.SourceFile>): ReadonlyMap<string, readonly ts.Node[]> {
  const calls = new Map<string, ts.Node[]>();
  const visit = (node: ts.Node): void => {
    if (api.isPropertyAccessExpression(node) && isCallee(node)) {
      const { text } = node.name;
      calls.set(text, [...(calls.get(text) ?? []), node]);
    }
    api.forEachChild(node, visit);
  };
  for (const source of sources) visit(source);
  return calls;
}

/** `f` of `f()`, `f.call()` and `f.apply()`. */
const isCallee = ({ parent }: ts.PropertyAccessExpression): boolean =>
  api.isCallExpression(parent) || (api.isPropertyAccessExpression(parent) && /^(call|apply)$/.test(parent.name.text));

/** Whether other code of the library than `fn` itself makes the call. */
const isInside = (call: ts.Node, fn: ts.Node): boolean =>
  !api.isSourceFile(call) && api.findAncestor(call, (around) => around === fn) === undefined;
