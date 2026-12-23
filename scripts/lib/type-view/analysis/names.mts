// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8869) The values that the names of a file hold.
import type ts from "typescript";
import { ts as api } from "../../../../src/ts-api.ts";
import { join, type Known, open, UNDEFINED } from "./known.mts";
import type { Cell } from "./objects.mts";
import type { ProgramFlow } from "./program-flow.mts";
import { type indexSource, isBinding } from "./source-index.mts";

export class Names {
  readonly #cells = new Map<ts.Symbol, Cell>();
  readonly #globalWrites = new Set<string>();
  /** Names whose value code can take without spelling them. */
  readonly #hidden = new Set<ts.Symbol>();
  readonly #atTop = new Map<string, ts.Symbol>();

  constructor(
    private readonly flow: ProgramFlow,
    private readonly checker: ts.TypeChecker,
    private readonly index: ReturnType<typeof indexSource>,
    private readonly refine: (node: ts.Node, value: Known) => Known,
  ) {
    for (const declaration of index.declarations) {
      const { name } = declaration;
      const symbol = name && api.isIdentifier(name) ? checker.getSymbolAtLocation(name) : undefined;
      if (!symbol) continue;
      if (index.isAtTop(declaration)) this.#atTop.set(symbol.name, symbol);
      const hidden = index.hiddenName(declaration);
      if (hidden) {
        this.#hidden.add(symbol);
        this.#cell(symbol).add(open(hidden, declaration));
      } else if (index.isReachedOutside(declaration)) this.#hidden.add(symbol);
      if (api.isVariableDeclaration(declaration) && index.startsUndefined(declaration)) this.bind(symbol, UNDEFINED);
    }
  }

  /** The declaration of a script, where the checker takes a class or a function for the one of the browser. */
  atTop(name: string): ts.Symbol | undefined {
    return this.#atTop.get(name);
  }

  bind(symbol: ts.Symbol | undefined, value: Known): void {
    if (!symbol) return;
    this.#cell(symbol).add(value);
    if (this.#hidden.has(symbol)) this.flow.outside.handOut(value);
  }

  read(symbol: ts.Symbol | undefined, at: ts.Identifier): Known {
    const declaration = symbol?.valueDeclaration;
    if (!symbol || !declaration) return open("global or imported name", at);
    const value = this.#cell(symbol);
    // The checker does not say what a name inside `with` declares.
    if (this.isDynamic) return join(value, open("name that code the file does not spell out can reach", at));
    return isBinding(declaration) ? this.refine(declaration, value) : value;
  }

  /** What `declaration` declares holds. */
  declared(declaration: ts.NamedDeclaration): Known | undefined {
    const symbol = declaration.name && this.checker.getSymbolAtLocation(declaration.name);
    return symbol && this.#cells.get(symbol);
  }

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
    if (!this.#cells.has(symbol)) this.#cells.set(symbol, this.flow.cell());
    return this.#cells.get(symbol)!;
  }
}
