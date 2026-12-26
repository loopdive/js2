// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9622) What code outside does with an export of which no declaration tells anything: it calls only what the library
// never calls, with arguments that can be anything, and stores nothing in the objects.
import type ts from "typescript";
import type { KnownTypes } from "../ir/analysis/object-flow/known-types.js";
import { objectsOf } from "../ir/analysis/object-flow/known.js";
import { type AbstractObject, SYMBOL } from "../ir/analysis/object-flow/objects.js";
import { isBinding, isFunction } from "../ir/analysis/object-flow/source-index.js";
import { ts as api } from "../ts-api.js";
import { isPlain } from "./declared-values.js";
import { type ExportUse, GIVEN, UNKNOWN } from "./declared-uses.js";

function valuesOf(declaration: ts.Declaration, { flow, declared, expression }: KnownTypes): readonly AbstractObject[] {
  if (api.isExportAssignment(declaration)) return objectsOf(expression(declaration.expression));
  if (isBinding(declaration)) return objectsOf(declared(declaration));
  const made = flow.madeAt(declaration, "function");
  return made ? [made] : [];
}

export class UndeclaredUses {
  /** What the library calls as a property, by name: it can be a method of an object that the analysis does not know. */
  readonly #byName: ReadonlyMap<string, readonly ts.Node[]>;

  constructor(private readonly known: KnownTypes) {
    this.#byName = methodCalls(known.sources);
  }

  /** Of the export with this declaration, which code outside has as `name`. */
  of(name: string, declaration: ts.Declaration): ExportUse {
    const objects = valuesOf(declaration, this.known);
    return {
      results: objects.flatMap((object) => this.#callsOf(name, object)),
      calls: objects.flatMap((object) => this.#callsOfMethods(object)),
    };
  }

  /** Of `object` and of the functions in its properties. */
  #callsOf(name: string, object: AbstractObject): string[] {
    const own = object.isBuiltIn ? [] : this.#properties(object, name);
    if (!object.code || !this.#isUnused(object)) return own;
    return [...own, `${this.#isConstructor(object) ? "new " : ""}${name}(${argumentsOf(object)})`];
  }

  /** Of the methods that `object` gives what it constructs. */
  #callsOfMethods(object: AbstractObject): string[] {
    const prototype = this.known.flow.madeWith(object, "prototype");
    return prototype ? this.#properties(prototype, GIVEN) : [];
  }

  #properties(holder: AbstractObject, path: string): string[] {
    return [...holder.entries()].flatMap(([key, value]) => {
      if (typeof key !== "string" || key === SYMBOL || key === "constructor") return [];
      const access = `${path}${isPlain(key) ? `.${key}` : `[${JSON.stringify(key)}]`}`;
      const functions = objectsOf(value).filter((each) => this.#isUnused(each, key) && !this.#isConstructor(each));
      return functions.map((each) => `${access}(${argumentsOf(each)})`);
    });
  }

  #isConstructor(object: AbstractObject): boolean {
    const { flow } = this.known;
    const methods = [...(flow.madeWith(object, "prototype")?.entries() ?? [])].filter(
      ([key]) => typeof key === "string",
    );
    // One is `constructor`.
    return object.code?.isClass === true || methods.length > 1 || flow.functions.isConstructed(object);
  }

  /** `key`: the property that holds the function. */
  #isUnused({ code, origin: { at } }: AbstractObject, key = ""): boolean {
    if (!code || typeof at === "string") return false;
    const calls = [...this.known.flow.functions.callersOf(at), ...(this.#byName.get(key) ?? [])];
    return !calls.some((call) => isInside(call, at));
  }
}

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

/** Without those that a rest parameter collects. */
function argumentsOf({ origin: { at } }: AbstractObject): string {
  if (typeof at === "string") return "";
  const fn = api.isClassLike(at) ? at.members.find(api.isConstructorDeclaration) : at;
  return fn && isFunction(fn)
    ? fn.parameters
        .filter(({ dotDotDotToken }) => !dotDotDotToken)
        .map(() => UNKNOWN)
        .join(", ")
    : "";
}
