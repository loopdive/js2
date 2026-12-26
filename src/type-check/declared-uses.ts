// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9622) Declarations as code for the analysis: a module that gives what they declare, in the place of code that is not
// there, and the calls that they allow other code to make.
import type ts from "typescript";
import { ts as api } from "../ts-api.js";
import type { Declarations } from "./declarations.js";
import {
  DeclaredValues,
  isHidden,
  isPlain,
  isStatic,
  keyOf,
  type Member,
  UNKNOWN,
  UNKNOWN_VALUE,
} from "./declared-values.js";

export { UNKNOWN, UNKNOWN_VALUE };

/** The variable that holds one of the objects that code outside gets. */
export const GIVEN = "given";

/** What code outside does with an export. */
export interface ExportUse {
  /** Expressions whose values it then has. */
  readonly results: readonly string[];
  /** Calls of the methods of `GIVEN`. */
  readonly calls: readonly string[];
}

const EXPORT_EQUALS = "export=";
const DEFAULT = "default";

/** A module that exports what is declared under these names, for a program with these words. */
export function declaredModule(
  { checker, module }: Declarations,
  names: ReadonlySet<string>,
  words: ReadonlySet<string>,
): string {
  const values = new DeclaredValues(checker, words);
  const all = exportsOf(checker, module);
  const exported = [...names].filter(isPlain);
  // A CommonJS module as a whole is what a default import gives.
  const wholeOf = (): ts.Symbol => module.exports?.get(EXPORT_EQUALS as ts.__String) ?? module;
  const texts = exported.map(
    (name, index) =>
      `const value${index} = ${values.ofSymbol(all.get(name) ?? (name === DEFAULT ? wholeOf() : undefined))};`,
  );
  const list = exported.map((name, index) => `value${index} as ${name}`);
  return [UNKNOWN_VALUE, ...values.makers, ...texts, `export { ${list.join(", ")} };`].join("\n");
}

const exportsOf = (checker: ts.TypeChecker, module: ts.Symbol): ReadonlyMap<string, ts.Symbol> =>
  new Map(checker.getExportsOfModule(module).map((symbol) => [symbol.name, symbol]));

/** What code outside can do with the exports of the entry. */
export class DeclaredUses {
  readonly #exports: ReadonlyMap<string, ts.Symbol>;
  readonly #values: DeclaredValues;

  /** `locals`: the names that code outside has the exports under, by what they are exported as. */
  constructor({ checker, module }: Declarations, locals: ReadonlyMap<string, string>, words: ReadonlySet<string>) {
    this.#exports = exportsOf(checker, module);
    const constructors = new Map<ts.Symbol, string>();
    this.#values = new DeclaredValues(checker, words, constructors);
    for (const [name, local] of locals) {
      const symbol = this.#exports.get(name);
      if (symbol) constructors.set(this.#values.resolved(symbol), local);
    }
  }

  get makers(): readonly string[] {
    return this.#values.makers;
  }

  /** Undefined for an export that is not declared. */
  of(name: string, local: string): ExportUse | undefined {
    const exported = this.#exports.get(name);
    if (!exported) return undefined;
    const symbol = this.#values.resolved(exported);
    const declarations = symbol.declarations ?? [];
    const functions = declarations.filter(api.isFunctionDeclaration);
    const type = declarations.find(api.isVariableDeclaration)?.type;
    const isClass = declarations.some(api.isClassDeclaration);
    const members = isClass ? this.#values.membersOfSymbol(symbol).filter((each) => !isHidden(each)) : [];
    const constructors = members.filter(api.isConstructorDeclaration);
    const made = constructors.map((each) => `new ${local}(${this.#values.argumentsOf(each)})`);
    return {
      results: [
        ...functions.map((each) => `${local}(${this.#values.argumentsOf(each)})`),
        ...(isClass && made.length === 0 ? [`new ${local}()`] : made),
        ...this.#callsOf(members.filter(isStatic), local),
        ...this.#callsOf(this.#values.membersOf(type), local),
      ],
      calls: [
        ...this.#callsOf(
          members.filter((each) => !isStatic(each)),
          GIVEN,
        ),
        ...functions.flatMap((each) => this.#callsOf(this.#values.membersOf(each.type), GIVEN)),
      ],
    };
  }

  #callsOf(members: readonly Member[], object: string): string[] {
    return members.flatMap((each) => {
      if (api.isCallSignatureDeclaration(each)) return [`${object}(${this.#values.argumentsOf(each)})`];
      const key = keyOf(each);
      // The language calls a method with a symbol for its name.
      if (key === undefined || (each.name && api.isComputedPropertyName(each.name))) return [];
      if (api.isMethodSignature(each) || api.isMethodDeclaration(each))
        return [`${object}${key}(${this.#values.argumentsOf(each)})`];
      if (!api.isPropertySignature(each) && !api.isPropertyDeclaration(each)) return [];
      return this.#values.signaturesOf(each.type).map((call) => `${object}${key}(${this.#values.argumentsOf(call)})`);
    });
  }
}
