// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8869) The values that the names of a file hold.
import type ts from "typescript";
import { isTopLevelClass } from "../../../shared/class-syntax.js";
import { isPrivateName } from "../../eval/written-names.js";
import { isUnheldGlobalName, realmOwnsGlobal } from "../../program/builtin-prototype-keys.js";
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
import { type indexSources, firstAssignmentAtTop, isBinding, isStoredByTopStatement } from "./source-index.js";
import { codeAround, runsApart } from "./start-up.js";
import { PriorTests, type Tested, testsOn } from "./tested-names.js";

const isVar = ({ parent }: ts.VariableDeclaration): boolean =>
  api.isVariableDeclarationList(parent) && isVarDeclarationList(parent);
const isConstant = ({ parent }: ts.VariableDeclaration): boolean =>
  api.isVariableDeclarationList(parent) && isConstantDeclarationList(parent);
const isTopLevelLexical = (node: ts.Declaration): boolean =>
  isTopLevelClass(node) || (isTopLevelStatementDeclaration(node) && !isVar(node as ts.VariableDeclaration));

/** A symbol of the checker, or a global name that has none. */
type Name = Pick<ts.Symbol, "name" | "valueDeclaration">;

/** `store`: one that start-up code does for certain. `unset`: what the name holds before it. `before`: the same, once code reads it by then. */
interface TopVariable {
  readonly store: ts.Node;
  readonly unset: Known;
  readonly before: Cell;
}

/** With these, code can change what other names of the global object mean. */
const CHANGE_GLOBALS = ["__proto__", "__defineGetter__", "__defineSetter__"];

export class Names {
  readonly #cells = new Map<object, Cell>();
  /** What a name holds before anything is stored in it. */
  readonly #first = new Map<Name, Known>();
  readonly #globalWrites = new Set<string>();
  /** Names whose value code can take without spelling them, and since when. */
  readonly #hidden = new Map<Name, number>();
  /** What start-up code stores first in the names that it gives a value for certain. */
  readonly #vars = new Map<ts.Symbol, TopVariable>();
  /** The `let`, `const` and classes at the top of the file. */
  readonly #lexical = new Map<ts.Symbol, ts.Declaration>();
  /** For each place that reads one of them, whether it can run before the declaration has, which throws. */
  readonly #lexicalReads = new Map<ts.Identifier, boolean>();
  /** For each place that reads a name, the tests that say something of it. */
  readonly prior = new PriorTests();
  readonly #tests = new Map<ts.Identifier, readonly Tested[]>();
  readonly #atTop = new Map<string, ts.Symbol>();
  readonly #declared = new Set<string>();
  /** Those of them that are properties of the global object. */
  readonly #properties = new Map<string, Name>();
  /** (#10165) The same for names that a program creates by a store alone, as `result = 1` does. */
  readonly #created = new Map<string, Name>();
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
          object.store(symbol.name, open(Reason.writtenGlobal, declaration));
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
      const unset = this.#unset(symbol, declaration);
      const startsUndefined = index.startsUndefined(variable);
      if (!startsUndefined && !(isStoredByTopStatement(variable) && isVar(variable))) continue;
      const store = startsUndefined ? firstAssignmentAtTop(index.stores.get(symbol)) : variable;
      if (!store) this.#start(symbol, unset);
      else if (!this.#vars.has(symbol)) this.#vars.set(symbol, { store, unset, before: flow.cell() });
    }
    if (!isCompiled || index.isDynamic || CHANGE_GLOBALS.some((name) => index.isMentioned(name))) return;
    const isThere = (name: string): boolean => suppliedGlobals.has(name) || flow.builtIns.global(name) !== undefined;
    for (const name of index.undeclared) if (!isThere(name)) this.#created.set(name, { name });
  }

  /** (#10695) A `var` of a script keeps what the global object has under its name, as `var performance` does. */
  #unset({ name }: ts.Symbol, declaration: ts.NamedDeclaration): Known {
    const isHeld =
      this.index.isGlobalProperty(declaration) && (realmOwnsGlobal(name) || this.suppliedGlobals.has(name));
    return isHeld ? open(Reason.writtenGlobal, declaration) : UNDEFINED;
  }

  /** (#10165) `node` declares a variable that no code reads, or not by its name. */
  isNeverRead(node: ts.Node): boolean {
    if (!api.isVariableDeclaration(node) || !api.isIdentifier(node.name)) return false;
    return !this.isDynamic && !this.index.isExported(node) && this.index.isMentionedOnce(node.name);
  }

  /** The declaration of a file without imports and exports, where the checker takes a class or a function for the one of the browser. */
  atTop(name: string): ts.Symbol | undefined {
    return this.#atTop.get(name);
  }

  /** Whether the name may mean something else than what the language has, somewhere. */
  isDeclaredSomewhere(name: string): boolean {
    return this.#declared.has(name);
  }

  /** `at`: the identifier that the store is made through, if it is one of a variable. */
  bind(symbol: Name | undefined, value: Known, at?: ts.Identifier): void {
    if (!symbol) return;
    this.#cell(symbol, at).add(value);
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
    const isBefore = first !== undefined && this.flow.clock.isBefore(first.store, at);
    const lexical = this.#lexical.get(symbol);
    if (isBefore) first.before.add(first.unset);
    if (lexical) this.#lexicalReads.set(at, this.#lexicalReads.get(at) || this.flow.clock.isBefore(lexical, at));
    const cell = this.#cell(symbol, at);
    const value = isBefore ? join(cell, first.unset) : cell;
    // The checker does not say what a name inside `with` declares.
    if (this.isDynamic) return join(value, open("name that code the file does not spell out can reach", at));
    return isBinding(declaration) ? this.refine(declaration, value) : value;
  }

  /** The tests before `at` that have come out as they must for `at` to run, and say something of the name. */
  testsOn(symbol: ts.Symbol, at: ts.Identifier): readonly Tested[] {
    this.#hiding.read();
    if (this.isDynamic || this.#hidden.has(symbol)) return [];
    if (!this.#tests.has(at)) this.#tests.set(at, this.#testsOn(symbol, at));
    return this.#tests.get(at)!;
  }

  #testsOn(symbol: ts.Symbol, at: ts.Identifier): readonly Tested[] {
    const { valueDeclaration: declaration } = symbol;
    if (!declaration || !isBinding(declaration)) return [];
    const root = api.isBindingElement(declaration) ? api.walkUpBindingElementsAndPatterns(declaration) : declaration;
    // The checker takes `var e` in `catch (e)` for another variable, but it stores in this one.
    if (this.isAliased(root.parent) || api.isCatchClause(root.parent)) return [];
    const stores = this.index.stores.get(symbol) ?? [];
    return testsOn(
      this.prior,
      at,
      declaration,
      stores.map(({ target }) => target),
    );
  }

  /** What `declaration` declares holds. */
  declared(declaration: ts.NamedDeclaration): Known | undefined {
    const symbol = declaration.name && this.checker.getSymbolAtLocation(declaration.name);
    const cells = symbol ? this.#partsOf(symbol).map((part) => this.#cells.get(this.#key(symbol, part))) : [];
    const bound = cells.filter((cell) => cell !== undefined);
    if (bound.length < cells.length) this.#bound.read();
    const value = bound.length > 0 ? join(...bound) : undefined;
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

  /**
   * The parameter or variable of a function that `name` means, where its declaration alone gives it a value. Other than
   * for `hasOneValue`, a call can find another value than the call before it.
   */
  onlyDeclarationOf(symbol: ts.Symbol | undefined, name: ts.Identifier): ts.Declaration | undefined {
    const [declaration, ...others] = symbol?.declarations ?? [];
    if (!declaration || others.length > 0) return undefined;
    if (!isBinding(declaration) || !api.isIdentifier(declaration.name)) return undefined;
    const code = codeAround(declaration);
    if (!code || !this.index.isPrivate(declaration)) return undefined;
    if (!api.isParameter(declaration)) {
      // An inner function can wait while a generator around it declares the variable again.
      if (!declaration.initializer || codeAround(name) !== code) return undefined;
    }
    const isStored = (this.index.stores.get(symbol!) ?? []).some(({ target }) => target !== declaration.name);
    return isStored ? undefined : declaration;
  }

  /** (#10771) What stores in the parameter besides the calls; undefined where code can that does not spell its name. */
  storesInParameter(symbol: ts.Symbol): readonly ts.Identifier[] | undefined {
    const [declaration, ...others] = symbol.declarations ?? [];
    if (!declaration || others.length > 0 || !api.isParameter(declaration) || declaration.initializer) return undefined;
    if (!api.isIdentifier(declaration.name) || !this.index.isPrivate(declaration)) return undefined;
    return (this.index.stores.get(symbol) ?? []).map(({ target }) => target);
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
    const all = [this.#properties, this.#created];
    const reached = all.flatMap((each) => (name === undefined ? [...each.values()] : [each.get(name)]));
    for (const symbol of reached) {
      if (!symbol || this.#hidden.get(symbol) === BEFORE_THE_FILE) continue;
      this.#hidden.set(symbol, BEFORE_THE_FILE);
      this.#start(symbol, open("property of the global object", at));
      this.#hiding.changed();
    }
  }

  /** The file stores in a global name that it does not declare. */
  writeGlobal(name: string, value: Known): void {
    this.#changeGlobal(name);
    const { builtIns, at } = this.flow;
    const created = this.#created.get(name);
    // A setter in `Object.prototype` can run instead.
    if (created && !objectsOf(builtIns.prototype("Object")).some((object) => object.runsCode(name))) {
      this.bind(created, value);
      return;
    }
    this.bind(created, open(Reason.writtenGlobal, at));
    this.flow.store(builtIns.globalObject, name, value);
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

  /**
   * No declaration, or only one in the types of a host, which the import of a `node:` module brings. Names of js2 itself,
   * such as the entry that makes a realm, have the value that it supplies.
   */
  isMissing(symbol: ts.Symbol | undefined, name: string): boolean {
    return (symbol === undefined && !isPrivateName(name)) || isUnheldGlobalName(name);
  }

  /**
   * (#9115) A name that neither the file, the language nor its environment declares: where the file is the whole program
   * and nothing creates such a global either, a read throws, unless the global object inherits it from `Object.prototype`.
   */
  undeclared(symbol: ts.Symbol | undefined, at: ts.Identifier): Known {
    const { outside, builtIns, audit } = this.flow;
    if (this.isCompiled && this.isMissing(symbol, at.text) && !this.suppliedGlobals.has(at.text))
      return this.inherited(at, audit?.tracksObjects ? join(outside.anyObject, builtIns.globalObject) : undefined);
    return open(Reason.name, at, at.text === "require" ? From.loader : From.host);
  }

  /**
   * (#10165) What a name holds that only a store creates; `typeof` finds undefined before that. Code that has the global
   * object finds the name by `reachAsProperty`, as it finds those that the file declares.
   */
  created(at: ts.Identifier): Known | undefined {
    const created = this.#created.get(at.text);
    return created && join(this.inherited(at, NONE), this.#cell(created), UNDEFINED);
  }

  /** What the global object gives for a name that it does not have itself; `unknown` can be above it, too. */
  inherited(at: ts.Identifier, unknown = this.flow.outside.anyObject): Known {
    const self = this.flow.builtIns.globalObject;
    const above = objectsOf(self).map(({ prototypes }) => prototypes);
    return this.flow.stored(join(unknown, ...above), at.text, at, self);
  }

  isGlobalWritten(name: string): boolean {
    this.#writing.read();
    return this.#globalWrites.has(name) || this.flow.outside.mayChangeGlobal(name);
  }

  /** What `at` reads or stores in. Without it, or where the uses have no parts, what `symbol` holds at first. */
  #cell(symbol: Name, at?: ts.Identifier): Cell {
    const [first] = this.#partsOf(symbol);
    const part = (at && this.index.parts.of.get(at)) ?? first;
    const key = this.#key(symbol, part);
    if (!this.#cells.has(key)) {
      this.#cells.set(key, this.flow.cell());
      this.#bound.changed();
      if (part === first) this.#cells.get(key)!.add(this.#first.get(symbol) ?? NONE);
    }
    return this.#cells.get(key)!;
  }

  #partsOf(symbol: Name): readonly [object, ...object[]] {
    return this.index.parts.all.get(symbol) ?? [symbol];
  }

  #key({ valueDeclaration }: Name, part: object): object {
    return valueDeclaration ? this.flow.contexts.copyOfVariable(part, valueDeclaration) : part;
  }

  #start(symbol: Name, value: Known): void {
    this.#first.set(symbol, join(this.#first.get(symbol) ?? NONE, value));
    this.#cell(symbol).add(value);
  }
}
