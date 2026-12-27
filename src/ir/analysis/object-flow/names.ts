// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8869) The values that the names of a file hold.
import type ts from "typescript";
import { isTopLevelClass } from "../../../shared/class-syntax.js";
import { isUnheldGlobalName } from "../../program/builtin-prototype-keys.js";
import {
  isConstantDeclarationList,
  isTopLevelStatementDeclaration,
  isVarDeclarationList,
} from "../../../shared/var-declaration-lists.js";
import { ts as api } from "../../../ts-api.js";
import { isInside } from "../loop-shape.js";
import { AFTER_THE_FILE, BEFORE_THE_FILE } from "./clock.js";
import { Fact } from "./facts.js";
import { From, join, type Known, NONE, objectsOf, open, UNDEFINED, Reason } from "./known.js";
import type { Cell } from "./objects.js";
import type { ProgramFlow } from "./program-flow.js";
import { type indexSources, isBinding, isStoredByTopStatement } from "./source-index.js";
import { runsApart } from "./start-up.js";
import { type Tested, testsOn } from "./tested-names.js";

const isVar = ({ parent }: ts.VariableDeclaration): boolean =>
  api.isVariableDeclarationList(parent) && isVarDeclarationList(parent);
const isConstant = ({ parent }: ts.VariableDeclaration): boolean =>
  api.isVariableDeclarationList(parent) && isConstantDeclarationList(parent);
const isTopLevelLexical = (node: ts.Declaration): boolean =>
  isTopLevelClass(node) || (isTopLevelStatementDeclaration(node) && !isVar(node as ts.VariableDeclaration));

export class Names {
  readonly #cells = new Map<object, Cell>();
  /** What a name holds before anything is stored in it. */
  readonly #first = new Map<ts.Symbol, Known>();
  readonly #globalWrites = new Set<string>();
  /** Names whose value code can take without spelling them, and since when. */
  readonly #hidden = new Map<ts.Symbol, number>();
  /** The first `var` at the top of the file that stores in the name, and undefined once code reads it before. */
  readonly #vars = new Map<ts.Symbol, { readonly declaration: ts.VariableDeclaration; readonly before: Cell }>();
  /** The `let`, `const` and classes at the top of the file. */
  readonly #lexical = new Map<ts.Symbol, ts.Declaration>();
  /** For each place that reads one of them, whether it can run before the declaration has, which throws. */
  readonly #lexicalReads = new Map<ts.Identifier, boolean>();
  /** For each place that reads a name, the tests that say something of it. */
  readonly #tests = new Map<ts.Identifier, readonly Tested[]>();
  readonly #atTop = new Map<string, ts.Symbol>();
  readonly #declared = new Set<string>();
  /** Those of them that are properties of the global object. */
  readonly #properties = new Map<string, ts.Symbol>();
  /** That `#hidden` has changed, `#globalWrites`, or which names have a cell. */
  readonly #hiding: Fact;
  readonly #writing: Fact;
  readonly #bound: Fact;

  constructor(
    private readonly flow: ProgramFlow,
    private readonly checker: ts.TypeChecker,
    private readonly index: ReturnType<typeof indexSources>,
    private readonly refine: (node: ts.Node, value: Known) => Known,
    private readonly isCompiled: boolean,
    private readonly suppliedGlobals: ReadonlySet<string>,
  ) {
    this.#hiding = new Fact(flow.growth);
    this.#writing = new Fact(flow.growth);
    this.#bound = new Fact(flow.growth);
    for (const declaration of index.declarations) {
      const { name } = declaration;
      const symbol = name && api.isIdentifier(name) ? checker.getSymbolAtLocation(name) : undefined;
      if (!symbol) continue;
      this.#declared.add(symbol.name);
      if (index.isAtTop(declaration) && !api.isExternalModule(declaration.getSourceFile()))
        this.#atTop.set(symbol.name, symbol);
      if (index.isGlobalProperty(declaration)) {
        this.#properties.set(symbol.name, symbol);
        // It can take the place of a property that the language gives, as `function parseInt() {}` does.
        for (const object of objectsOf(flow.builtIns.globalObject))
          object.store(symbol.name, open(Reason.writtenGlobal, declaration), () => NONE);
      }
      const hidden = index.hiddenName(declaration);
      if (hidden) {
        this.#hidden.set(symbol, BEFORE_THE_FILE);
        this.#start(symbol, open(hidden, declaration));
      } else if (index.isExported(declaration)) {
        this.#hidden.set(symbol, index.exportedSince(declaration));
        this.#startExported(symbol, declaration);
      }
      const variable = api.isBindingElement(declaration)
        ? api.walkUpBindingElementsAndPatterns(declaration)
        : declaration;
      if (isTopLevelLexical(variable)) this.#lexical.set(symbol, variable);
      if (!api.isVariableDeclaration(variable)) continue;
      if (index.startsUndefined(variable)) this.#start(symbol, UNDEFINED);
      else if (isStoredByTopStatement(variable) && !this.#vars.has(symbol) && isVar(variable))
        this.#vars.set(symbol, { declaration: variable, before: flow.cell() });
    }
  }

  /** The declaration of a file without imports and exports, where the checker takes a class or a function for the one of the browser. */
  atTop(name: string): ts.Symbol | undefined {
    return this.#atTop.get(name);
  }

  /** In sloppy code the checker finds no declaration where a name means the function of a block from outside it. */
  isDeclaredSomewhere(name: string): boolean {
    return this.#declared.has(name);
  }

  bind(symbol: ts.Symbol | undefined, value: Known): void {
    if (!symbol) return;
    this.#cell(symbol).add(value);
    this.#hiding.read();
    const since = this.#hidden.get(symbol);
    if (since !== undefined) this.#give(value, since);
  }

  /** `export { local }`: other code gets what the name holds. */
  export(symbol: ts.Symbol | undefined, local: ts.Identifier): void {
    this.#startExported(symbol, local);
    this.#give(this.read(symbol, local), this.index.exportedSince(local));
  }

  #give(value: Known, since: number): void {
    const { clock, outside } = this.flow;
    const isExport = this.isCompiled && since === AFTER_THE_FILE;
    clock.at(since, () => (isExport ? outside.export(value) : outside.handOut(value)));
  }

  read(symbol: ts.Symbol | undefined, at: ts.Identifier): Known {
    const declaration = symbol?.valueDeclaration;
    // The checker takes a name that holds what `require` gives for an import.
    if (!symbol || !declaration) return join(symbol ? this.#cell(symbol) : NONE, open(Reason.name, at, From.host));
    const first = this.#vars.get(symbol);
    const isBefore = first !== undefined && this.flow.clock.isBefore(first.declaration, at);
    const lexical = this.#lexical.get(symbol);
    if (isBefore) first.before.add(UNDEFINED);
    if (lexical) this.#lexicalReads.set(at, this.#lexicalReads.get(at) || this.flow.clock.isBefore(lexical, at));
    const value = isBefore ? join(this.#cell(symbol), UNDEFINED) : this.#cell(symbol);
    // The checker does not say what a name inside `with` declares.
    if (this.isDynamic) return join(value, open("name that code the file does not spell out can reach", at));
    return isBinding(declaration) ? this.refine(declaration, value) : value;
  }

  /** What the name holds where the tests before `at` have come out as they must for `at` to run. */
  tested(symbol: ts.Symbol, at: ts.Identifier): Known {
    const value = this.read(symbol, at);
    this.#hiding.read();
    if (this.isDynamic || this.#hidden.has(symbol)) return value;
    if (!this.#tests.has(at)) this.#tests.set(at, this.#testsOn(symbol, at));
    return this.#tests.get(at)!.reduce((known, { within }) => within(at.text, known), value);
  }

  #testsOn(symbol: ts.Symbol, at: ts.Identifier): readonly Tested[] {
    const { valueDeclaration: declaration } = symbol;
    if (!declaration || !isBinding(declaration)) return [];
    const root = api.isBindingElement(declaration) ? api.walkUpBindingElementsAndPatterns(declaration) : declaration;
    // The checker takes `var e` in `catch (e)` for another variable, but it stores in this one.
    if (this.isAliased(root.parent) || api.isCatchClause(root.parent)) return [];
    const stores = this.index.stores.get(symbol) ?? [];
    return testsOn(
      at,
      declaration,
      stores.map(({ target }) => target),
    );
  }

  /** What `declaration` declares holds. */
  declared(declaration: ts.NamedDeclaration): Known | undefined {
    const symbol = declaration.name && this.checker.getSymbolAtLocation(declaration.name);
    const value = symbol && this.#cells.get(this.#key(symbol));
    if (!value) this.#bound.read();
    const { before } = (symbol && this.#vars.get(symbol)) ?? {};
    return value && before ? join(value, before) : value;
  }

  /** What stores in the name, where one place does. The initializer of a `let` or `const` is no store. */
  onlyTarget(symbol: ts.Symbol): ts.Node | undefined {
    const stores = this.index.stores.get(symbol);
    return stores?.length === 1 ? stores[0]!.target : undefined;
  }

  /**
   * (#9178) `name` reads a `let`, `const` or class at the top of the file once its declaration has run. False where it
   * only stores, and in code that nothing is known to run.
   */
  isInitialized(name: ts.Identifier): boolean {
    return this.#lexicalReads.get(name) === false && !this.isDynamic;
  }

  /** The declaration of `symbol` gives it the only value that `name`, which reads it, finds. */
  hasOneValue(symbol: ts.Symbol, name: ts.Identifier): boolean {
    const { valueDeclaration: declaration } = symbol;
    if (!declaration || !api.isVariableDeclaration(declaration)) return false;
    return isVar(declaration)
      ? this.onlyTarget(symbol) === declaration.name
      : this.isInitialized(name) && !this.index.stores.has(symbol);
  }

  /** (#9165) Every read of the name that does not throw finds one value. */
  isFixed(symbol: ts.Symbol): boolean {
    const { valueDeclaration: declaration } = symbol;
    if (!declaration || this.isDynamic) return false;
    if (api.isVariableDeclaration(declaration)) return isConstant(declaration);
    const isCode = api.isClassDeclaration(declaration) || api.isFunctionDeclaration(declaration);
    return isCode && !this.#hidden.has(symbol) && !this.index.stores.has(symbol);
  }

  /** Nothing in the loop around `step`, or in another function, stores in the name. */
  isWrittenOnlyBy(symbol: ts.Symbol, step: ts.Expression): boolean {
    const { parent: loop } = step;
    const own = api.findAncestor(loop, runsApart);
    const isElsewhere = ({ target }: { readonly target: ts.Node }): boolean =>
      api.findAncestor(target, runsApart) !== own ||
      isInside(target, (loop as ts.ForStatement).statement) ||
      isInside(target, (loop as ts.ForStatement).condition!);
    this.#hiding.read();
    return !this.#hidden.has(symbol) && !(this.index.stores.get(symbol) ?? []).some(isElsewhere);
  }

  /** Code can mean something else by any name. */
  get isDynamic(): boolean {
    return this.index.isDynamic;
  }

  /** Its body can store in a parameter through `arguments`. */
  isAliased(fn: ts.Node): boolean {
    return this.index.aliased.has(fn);
  }

  /** (#9045) A compiled program exports a variable as a global, in which the host can store. */
  #startExported(symbol: ts.Symbol | undefined, at: ts.Node): void {
    const declaration = symbol?.valueDeclaration;
    if (this.isCompiled && declaration && isBinding(declaration)) this.#start(symbol, open("exported variable", at));
  }

  /**
   * (#9045) Code at `at` can read and store the global object's property `name`, or each one where that is undefined.
   * What the names hold from then on goes to that code in the next round.
   */
  reachAsProperty(name: string | undefined, at: ts.Node): void {
    const reached = name === undefined ? [...this.#properties.values()] : [this.#properties.get(name)];
    for (const symbol of reached) {
      if (!symbol || this.#hidden.get(symbol) === BEFORE_THE_FILE) continue;
      this.#hidden.set(symbol, BEFORE_THE_FILE);
      this.#start(symbol, open("property of the global object", at));
      this.#hiding.changed();
    }
  }

  /** The file stores in a global name that it does not declare. */
  writeGlobal(name: string, value: Known): void {
    this.flow.store(this.flow.builtIns.globalObject, name, value);
    this.#changeGlobal(name);
  }

  deleteGlobal(name: string): void {
    this.flow.remove(this.flow.builtIns.globalObject, name);
    this.#changeGlobal(name);
  }

  /** The file stores in the global `name`, or deletes it. */
  #changeGlobal(name: string): void {
    if (this.#globalWrites.has(name)) return;
    this.#globalWrites.add(name);
    this.#writing.changed();
  }

  /** No declaration, or only one in the types of a host, which the import of a `node:` module brings. */
  isMissing(symbol: ts.Symbol | undefined, name: string): boolean {
    return symbol === undefined || isUnheldGlobalName(name);
  }

  /**
   * (#9115) A name that neither the file, the language nor its environment declares: where the file is the whole program
   * and nothing creates such a global either, a read throws, unless the global object inherits it from `Object.prototype`.
   */
  undeclared(symbol: ts.Symbol | undefined, at: ts.Identifier): Known {
    if (this.isCompiled && this.isMissing(symbol, at.text) && !this.suppliedGlobals.has(at.text))
      return this.inherited(at);
    return open(Reason.name, at, at.text === "require" ? From.loader : From.host);
  }

  /** What the global object gives for a name that it does not have itself. */
  inherited(at: ts.Identifier): Known {
    const { outside, builtIns } = this.flow;
    const self = builtIns.globalObject;
    const above = objectsOf(self).map(({ prototypes }) => prototypes);
    return this.flow.stored(join(outside.anyObject, ...above), at.text, at, self);
  }

  isGlobalWritten(name: string): boolean {
    this.#writing.read();
    return this.#globalWrites.has(name) || this.flow.outside.mayChangeGlobal(name);
  }

  #cell(symbol: ts.Symbol): Cell {
    const key = this.#key(symbol);
    if (!this.#cells.has(key)) {
      this.#cells.set(key, this.flow.cell());
      this.#bound.changed();
      this.#cells.get(key)!.add(this.#first.get(symbol) ?? NONE);
    }
    return this.#cells.get(key)!;
  }

  #key(symbol: ts.Symbol): object {
    return symbol.valueDeclaration ? this.flow.contexts.copyOfVariable(symbol, symbol.valueDeclaration) : symbol;
  }

  #start(symbol: ts.Symbol, value: Known): void {
    this.#first.set(symbol, join(this.#first.get(symbol) ?? NONE, value));
    this.#cell(symbol).add(value);
  }
}
