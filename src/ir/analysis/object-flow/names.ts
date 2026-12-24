// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8869) The values that the names of a file hold.
import { ts } from "../../../ts-api.js";
import { type Copy, copyOf } from "./copies.js";
import { join, type Known, NONE, open, UNDEFINED } from "./known.js";
import type { Cell } from "./cell.js";
import type { ProgramFlow } from "./program-flow.js";
import { type indexSource, isBinding } from "./source-index.js";
import { isAfter } from "./start-order.js";

export class Names {
  readonly #cells = new Map<ts.Symbol, Map<Copy | undefined, Cell>>();
  /** What a name holds before any code stores in it. */
  readonly #first = new Map<ts.Symbol, Known>();
  readonly #globalWrites = new Set<string>();
  /** Names whose value code can take without spelling them. */
  readonly #hidden = new Set<ts.Symbol>();
  readonly #exported = new Set<ts.Symbol>();
  /** The statement that gives a `var` its first value, which code may run before. */
  readonly #given = new Map<ts.Symbol, ts.Node>();
  readonly #atTop = new Map<string, ts.Symbol>();

  constructor(
    private readonly flow: ProgramFlow,
    private readonly checker: ts.TypeChecker,
    private readonly index: ReturnType<typeof indexSource>,
    private readonly refine: (node: ts.Node, value: Known) => Known,
  ) {
    for (const declaration of index.declarations) {
      const { name } = declaration;
      const symbol = name && ts.isIdentifier(name) ? checker.getSymbolAtLocation(name) : undefined;
      if (!symbol) continue;
      if (index.isAtTop(declaration)) this.#atTop.set(symbol.name, symbol);
      const hidden = index.hiddenName(declaration);
      if (hidden) {
        this.#hidden.add(symbol);
        this.#first.set(symbol, open(hidden, declaration));
      } else if (index.isExported(declaration)) this.#exported.add(symbol);
      else if (index.isReachedOutside(declaration)) this.#hidden.add(symbol);
      if (ts.isVariableDeclaration(declaration) && index.startsUndefined(declaration))
        this.#startUndefined(symbol, declaration);
    }
  }

  #startUndefined(symbol: ts.Symbol, declaration: ts.VariableDeclaration): void {
    const statement = declaration.parent.parent;
    const isGivenOnce =
      declaration.initializer && ts.isIdentifier(declaration.name) && ts.isSourceFile(statement.parent);
    if (isGivenOnce) this.#given.set(symbol, this.#given.get(symbol) ?? statement);
    else this.#first.set(symbol, join(this.#first.get(symbol) ?? NONE, UNDEFINED));
  }

  /** The declaration of a script, where the checker takes a class or a function for the one of the browser. */
  atTop(name: string): ts.Symbol | undefined {
    return this.#atTop.get(name);
  }

  bind(symbol: ts.Symbol | undefined, value: Known): void {
    if (!symbol) return;
    this.#cell(symbol).add(value);
    if (this.#exported.has(symbol)) this.flow.exported(value);
    else if (this.#hidden.has(symbol)) this.flow.outside.handOut(value);
  }

  read(symbol: ts.Symbol | undefined, at: ts.Identifier): Known {
    const declaration = symbol?.valueDeclaration;
    if (!symbol || !declaration) return open("global or imported name", at);
    const value = this.#cell(symbol);
    const given = this.#given.get(symbol);
    if (given && !isAfter(this.flow.now(), { node: given })) value.add(UNDEFINED);
    // The checker does not say what a name inside `with` declares.
    if (this.isDynamic) return join(value, open("name that code the file does not spell out can reach", at));
    return isBinding(declaration) ? this.refine(declaration, value) : value;
  }

  /** What the name of `declaration` holds, in any copy of the code. */
  declared(declaration: ts.NamedDeclaration): Known {
    const symbol = this.#declaredBy(declaration);
    return join(...((symbol && this.#cells.get(symbol)?.values()) ?? []), (symbol && this.#first.get(symbol)) ?? NONE);
  }

  /** The same in the copy that is walked. */
  held(declaration: ts.NamedDeclaration): Known | undefined {
    const symbol = this.#declaredBy(declaration);
    return symbol && this.#cell(symbol);
  }

  #declaredBy = ({ name }: ts.NamedDeclaration): ts.Symbol | undefined =>
    name && this.checker.getSymbolAtLocation(name);

  isWrittenOnce(symbol: ts.Symbol): boolean {
    return this.index.stores.get(symbol)?.length === 1;
  }

  /** Code can mean something else by any name. */
  get isDynamic(): boolean {
    return this.index.isDynamic;
  }

  isAliased = (fn: ts.Node): boolean => this.index.aliased.has(fn);
  /** The file stores in a global name that it does not declare. */
  writeGlobal(name: string, value: Known): void {
    this.flow.outside.handOut(value);
    this.#globalWrites.add(name);
  }

  isGlobalWritten = (name: string): boolean => this.#globalWrites.has(name);

  #cell(symbol: ts.Symbol): Cell {
    const declaration = symbol.valueDeclaration;
    const copy = declaration && copyOf(declaration, this.flow.copy);
    if (!this.#cells.has(symbol)) this.#cells.set(symbol, new Map());
    const copies = this.#cells.get(symbol)!;
    if (!copies.has(copy)) {
      copies.set(copy, this.flow.cell());
      copies.get(copy)!.add(this.#first.get(symbol) ?? NONE);
    }
    return copies.get(copy)!;
  }
}
