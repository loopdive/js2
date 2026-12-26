// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9622) A library is used by code that nobody sees, so what its exports get is unknown. This module writes a program
// that uses them as the library itself does: it calls only what the library never calls, and stores nothing in the
// objects. What the analysis finds with it is a guess: right for as long as other code keeps to that.
import type ts from "typescript";
import type { KnownTypes } from "../ir/analysis/object-flow/known-types.js";
import { objectsOf } from "../ir/analysis/object-flow/known.js";
import { type AbstractObject, SYMBOL } from "../ir/analysis/object-flow/objects.js";
import { isBinding, isFunction } from "../ir/analysis/object-flow/source-index.js";
import { isResolvedBinding, type ModuleExports } from "../ir/modules/module-export-resolution.js";
import { ts as api } from "../ts-api.js";
import type { SourceProgram } from "./program-files.js";

export interface Library {
  readonly entry: ts.SourceFile;
  readonly known: KnownTypes;
  readonly exports: ModuleExports;
}

/** No file of a program has this name. */
const OUTSIDE = "./js2 outside.mjs";
const UNKNOWN = "unknown";
const GIVEN = "given";

/** `program` behind an entry that uses what it exports; undefined where it exports nothing. */
export function usedFromOutside(program: SourceProgram, { entry, known, exports }: Library): SourceProgram | undefined {
  const names = exports.exportedNames(entry);
  if (names.length === 0) return undefined;
  const values = names.flatMap((name, index) => {
    const declaration = exports.resolve(entry, name);
    if (!isResolvedBinding(declaration)) return [];
    return valuesOf(declaration, known).map((object) => ({
      local: `export${index}`,
      object,
    }));
  });
  const imports = names.map((name, index) => `${isPlain(name) ? name : JSON.stringify(name)} as export${index}`);
  const calls = new Calls(known);
  const text = [
    `import { ${imports.join(", ")} } from ${JSON.stringify(program.entry)};`,
    `const ${UNKNOWN} = JSON.parse("0");`,
    // Methods are called on the objects that code outside gets.
    `for (const ${GIVEN} of [${values.flatMap(({ local, object }) => calls.of(local, object)).join(", ")}]) {`,
    ...values.flatMap(({ object }) => calls.ofMethods(object)),
    "}",
  ].join("\n");
  return {
    ...program,
    files: { ...program.files, [OUTSIDE]: text },
    entry: OUTSIDE,
  };
}

/** Whether the name can stand without quotes. */
const isPlain = (name: string): boolean => /^[A-Za-z_$][\w$]*$/.test(name);

function valuesOf(declaration: ts.Declaration, { flow, declared, expression }: KnownTypes): readonly AbstractObject[] {
  if (api.isExportAssignment(declaration)) return objectsOf(expression(declaration.expression));
  if (isBinding(declaration)) return objectsOf(declared(declaration));
  const made = flow.madeAt(declaration, "function");
  return made ? [made] : [];
}

/** The calls that the library never makes. */
class Calls {
  /** What the library calls as a property, by name: it can be a method of an object that the analysis does not know. */
  readonly #byName: ReadonlyMap<string, readonly ts.Node[]>;

  constructor(private readonly known: KnownTypes) {
    this.#byName = methodCalls(known.sources);
  }

  /** Of `object`, which code outside has as `name`, and of the functions in its properties. */
  of(name: string, object: AbstractObject): string[] {
    const own = object.isBuiltIn ? [] : this.#properties(object, name);
    if (!object.code || !this.#isUnused(object)) return own;
    return [...own, `${this.#isConstructor(object) ? "new " : ""}${name}(${argumentsOf(object)})`];
  }

  /** Of the methods that `object` gives what it constructs. */
  ofMethods(object: AbstractObject): string[] {
    const prototype = this.known.flow.madeWith(object, "prototype");
    return prototype ? this.#properties(prototype, GIVEN).map((call) => `${call};`) : [];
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
