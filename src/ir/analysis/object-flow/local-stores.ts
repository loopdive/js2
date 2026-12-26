// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9646) Which stores a read of a name can find, and what the conditions on the way have shown of their value. A minified
 * program uses one name for a number and then for an object, and `if (x === undefined) x = 0;` leaves no undefined
 * behind. The walk follows the order of evaluation; where two ways meet, both count.
 */
import type ts from "typescript";
import { identifierWritesOf, skipOuterExpressions } from "../../../shared/binding-writes.js";
import { ts as api } from "../../../ts-api.js";
import { type NameTest, testsOf, testsOfClauses } from "./conditions.js";
import { join, keep, type Known, UNDEFINED } from "./known.js";
import type { Names } from "./names.js";
import type { ProgramFlow } from "./program-flow.js";
import { isFunction } from "./source-index.js";
import { runsApart } from "./start-up.js";

const { SyntaxKind } = api;

/** A way on which a name gets a value that it holds somewhere. */
export interface Found {
  /** The identifier that is stored in, or none for the undefined that a `var` starts with. */
  readonly store: ts.Identifier | undefined;
  /** What held for this very value on the way. */
  readonly tests: readonly NameTest[];
}

/** What names hold at one moment. For a name that is not there, nothing is known but all of its stores. */
type Moment = ReadonlyMap<ts.Symbol, readonly Found[]>;
/** Undefined where control never gets. */
type Reached = Moment | undefined;

/** How the program uses a name. */
interface NameKind {
  /** Only the function that declares it mentions it. */
  readonly isLocal?: boolean;
  readonly isVar?: boolean;
  /** The declaration, where that stores the one value that any code behind it finds, also in functions that run later. */
  readonly onlyStore?: ts.Identifier;
}

interface Jump {
  readonly to: ts.Node;
  readonly label: string | undefined;
  /** What holds behind the statement, and at the start of its next turn. */
  after: Reached;
  next: Reached;
}

export class LocalStores {
  /** By the identifier that reads. */
  readonly #found = new Map<ts.Node, readonly Found[]>();
  /** The stores in there. */
  readonly #asked = new Set<ts.Node>();
  /** The code that mentions a name, where only one function does. */
  readonly #mentionedIn = new Map<ts.Symbol, ts.Node | "several">();
  readonly #kinds = new Map<ts.Symbol, NameKind>();
  #now: Reached = new Map();
  #jumps: readonly Jump[] = [];

  constructor(
    sources: Iterable<ts.SourceFile>,
    private readonly symbolOf: (name: ts.Identifier) => ts.Symbol | undefined,
    private readonly names: Pick<Names, "spelledStores" | "isDynamic">,
  ) {
    if (names.isDynamic) return;
    for (const source of sources) this.#mention(source, source);
    for (const { statements } of sources) {
      this.#now = new Map();
      statements.forEach(this.#visit);
    }
    for (const { store } of [...this.#found.values()].flat()) if (store) this.#asked.add(store);
  }

  /** The value that `name` gets here. */
  store(name: ts.Identifier, value: Known, flow: ProgramFlow): void {
    if (this.#asked.has(name)) flow.cellAt(name, STORE).add(value);
  }

  /** What the read can find, or undefined where that may be any store of the name. */
  valueAt(name: ts.Identifier, flow: ProgramFlow, valueAt: (node: ts.Expression) => Known): Known | undefined {
    const symbol = this.symbolOf(name);
    const found = symbol && this.names.spelledStores(symbol) && this.#found.get(name);
    return (
      found &&
      join(
        ...found.map(({ store, tests }) =>
          keep(store ? flow.cellAt(store, STORE) : UNDEFINED, (type) =>
            tests.every(({ mayBe }) => mayBe(type, valueAt)),
          ),
        ),
      )
    );
  }

  #mention(node: ts.Node, own: ts.Node): void {
    if (api.isIdentifier(node)) {
      const symbol = this.symbolOf(node);
      const before = symbol && this.#mentionedIn.get(symbol);
      if (symbol) this.#mentionedIn.set(symbol, before === undefined || before === own ? own : "several");
    }
    const inner = runsApart(node) || api.isPropertyDeclaration(node) ? node : own;
    api.forEachChild(node, (child) => this.#mention(child, inner));
  }

  #kindOf(symbol: ts.Symbol): NameKind {
    if (!this.#kinds.has(symbol)) this.#kinds.set(symbol, this.#findKind(symbol));
    return this.#kinds.get(symbol)!;
  }

  #findKind(symbol: ts.Symbol): NameKind {
    const spelled = this.names.spelledStores(symbol);
    if (!spelled) return {};
    const { declaration, stores } = spelled;
    const owner = this.#mentionedIn.get(symbol);
    const isVariable = api.isParameter(declaration) || api.isVariableDeclarationList(declaration.parent);
    const isLocal =
      isVariable &&
      api.isIdentifier(declaration.name) &&
      typeof owner === "object" &&
      !api.isSourceFile(owner) &&
      stores.every(({ target }) => isSimpleStore(target));
    const hasOneStore = api.isIdentifier(declaration.name) && stores.every(({ target }) => target === declaration.name);
    const isVar = isVariable && !api.isParameter(declaration) && !isBlockScoped(declaration);
    // A loop gives a `var` its next value while functions that it has made still run.
    const isKept = hasOneStore && !(isVar && isInLoop(declaration));
    return { isLocal, isVar, onlyStore: isKept ? (declaration.name as ts.Identifier) : undefined };
  }

  readonly #visit = (node: ts.Node | undefined): void => {
    if (!node || api.isTypeNode(node)) return;
    if (api.isIdentifier(node)) this.#read(node);
    else if (api.isFunctionLike(node)) this.#function(node);
    else if (api.isStatement(node)) this.#statement(node);
    else if (api.isBinaryExpression(node)) this.#binary(node);
    else if (api.isPrefixUnaryExpression(node) || api.isPostfixUnaryExpression(node)) this.#update(node, node.operand);
    else if (api.isConditionalExpression(node)) this.#either(node.condition, node.whenTrue, node.whenFalse);
    else if (api.isVariableDeclaration(node)) this.#declaration(node);
    else if (api.isPropertyDeclaration(node)) {
      this.#visit(node.name);
      this.#apart(node, () => this.#visit(node.initializer));
    } else if (api.isPropertyAccessExpression(node)) this.#visit(node.expression);
    else if (api.isOptionalChain(node)) this.#perhaps(() => api.forEachChild(node, this.#visit));
    else api.forEachChild(node, this.#visit);
  };

  #read(name: ts.Identifier): void {
    const symbol = this.symbolOf(name);
    const found = symbol && this.#now?.get(symbol);
    if (found) this.#found.set(name, found);
    else this.#found.delete(name);
  }

  #set(symbol: ts.Symbol, found: readonly Found[] | undefined): void {
    if (!this.#now || this.#now.get(symbol) === found) return;
    const now = new Map(this.#now);
    if (found) now.set(symbol, found);
    else now.delete(symbol);
    this.#now = now;
  }

  #store(name: ts.Identifier): void {
    const symbol = this.symbolOf(name);
    if (symbol) this.#set(symbol, this.#kindOf(symbol).isLocal ? [{ store: name, tests: [] }] : undefined);
  }

  #declaration(node: ts.VariableDeclaration): void {
    const { name, initializer } = node;
    this.#visit(initializer);
    if (!api.isIdentifier(name)) {
      this.#visit(name);
      return;
    }
    const isLexical = isBlockScoped(node);
    const symbol = this.symbolOf(name);
    if (initializer) this.#store(name);
    else if (isLexical && symbol && this.#kindOf(symbol).isLocal) this.#set(symbol, [NOTHING]);
  }

  #binary({ left, right, operatorToken: { kind } }: ts.BinaryExpression): void {
    const target = skipOuterExpressions(left);
    if (kind === SyntaxKind.EqualsToken) {
      if (!api.isIdentifier(target)) this.#visit(target);
      this.#visit(right);
      if (api.isIdentifier(target)) this.#store(target);
    } else if (kind === SyntaxKind.AmpersandAmpersandToken || kind === SyntaxKind.BarBarToken) {
      const isAnd = kind === SyntaxKind.AmpersandAmpersandToken;
      if (isAnd) this.#either(left, right, undefined);
      else this.#either(left, undefined, right);
    } else if (kind === SyntaxKind.QuestionQuestionToken) {
      this.#visit(left);
      this.#perhaps(() => this.#visit(right));
    } else if (LOGICAL_ASSIGNMENTS.has(kind)) {
      this.#visit(target);
      this.#perhaps(() => {
        this.#visit(right);
        if (api.isIdentifier(target)) this.#store(target);
      });
    } else {
      this.#visit(left);
      this.#visit(right);
      if (isCompound(kind) && api.isIdentifier(target)) this.#store(target);
    }
  }

  #update(node: ts.PrefixUnaryExpression | ts.PostfixUnaryExpression, operand: ts.Expression): void {
    this.#visit(operand);
    for (const { target } of identifierWritesOf(node)) this.#store(target);
  }

  // ── Control ─────────────────────────────────────────────────────────────────────────────────────────────────────

  /** Runs what may not run. */
  #perhaps(run: () => void): void {
    const before = this.#now;
    run();
    this.#now = meet(before, this.#now);
  }

  #either(condition: ts.Expression, whenTrue: ts.Node | undefined, whenFalse: ts.Node | undefined): void {
    const [isTrue, isFalse] = this.#branch(condition);
    this.#now = isTrue;
    this.#visit(whenTrue);
    const after = this.#now;
    this.#now = isFalse;
    this.#visit(whenFalse);
    this.#now = meet(after, this.#now);
  }

  /** Runs a condition, and gives what holds where it is true, and where it is false. */
  #branch(condition: ts.Expression): readonly [Reached, Reached] {
    const node = skipOuterExpressions(condition);
    if (api.isPrefixUnaryExpression(node) && node.operator === SyntaxKind.ExclamationToken) {
      const [isTrue, isFalse] = this.#branch(node.operand);
      return [isFalse, isTrue];
    }
    const kind = api.isBinaryExpression(node) && node.operatorToken.kind;
    if (kind === SyntaxKind.AmpersandAmpersandToken || kind === SyntaxKind.BarBarToken) {
      const { left, right } = node as ts.BinaryExpression;
      const isAnd = kind === SyntaxKind.AmpersandAmpersandToken;
      const [isTrue, isFalse] = this.#branch(left);
      this.#now = isAnd ? isTrue : isFalse;
      const [thenTrue, thenFalse] = this.#branch(right);
      return isAnd ? [thenTrue, meet(isFalse, thenFalse)] : [meet(isTrue, thenTrue), thenFalse];
    }
    this.#visit(node);
    const now = this.#now;
    this.#suppose(testsOf(node, true));
    const isTrue = this.#now;
    this.#now = now;
    this.#suppose(testsOf(node, false));
    return [isTrue, node.kind === SyntaxKind.TrueKeyword ? undefined : this.#now];
  }

  /** From here on the tests hold for what the names hold now, if that is still what the tests have read. */
  #suppose(tests: readonly NameTest[]): void {
    const now = this.#now;
    for (const test of tests) {
      const symbol = this.symbolOf(test.subject);
      if (!symbol || now?.get(symbol) !== this.#found.get(test.subject)) continue;
      const found = this.#now?.get(symbol) ?? this.#onlyStoreOf(symbol, test);
      if (found)
        this.#set(
          symbol,
          found.map(({ store, tests: known }) => ({ store, tests: withTest(known, test) })),
        );
    }
  }

  /** What is there where the test holds for a name with one store. The test may find a `var` before that. */
  #onlyStoreOf(symbol: ts.Symbol, { refusesUndefined }: NameTest): readonly Found[] | undefined {
    const { isLocal, isVar, onlyStore } = this.#kindOf(symbol);
    return onlyStore && !isLocal && (!isVar || refusesUndefined) ? [{ store: onlyStore, tests: [] }] : undefined;
  }

  readonly #statement = (node: ts.Statement): void => {
    if (api.isIfStatement(node)) this.#either(node.expression, node.thenStatement, node.elseStatement);
    else if (api.isIterationStatement(node, false)) this.#loop(node, undefined);
    else if (api.isSwitchStatement(node)) this.#leaving(node, undefined, () => this.#switch(node));
    else if (api.isLabeledStatement(node)) this.#labeled(node);
    else if (api.isTryStatement(node)) this.#try(node);
    else if (api.isBreakOrContinueStatement(node)) this.#jump(node);
    else if (api.isReturnStatement(node) || api.isThrowStatement(node)) {
      this.#visit(node.expression);
      this.#now = undefined;
    } else api.forEachChild(node, this.#visit);
  };

  /** Runs a statement that a `break` can leave. */
  #leaving(to: ts.Node, label: string | undefined, run: (jump: Jump) => void): void {
    const outer = this.#jumps;
    const jump: Jump = { to, label, after: undefined, next: undefined };
    this.#jumps = [jump, ...outer];
    run(jump);
    this.#jumps = outer;
    this.#now = meet(this.#now, jump.after);
  }

  #jump({ kind, label }: ts.BreakOrContinueStatement): void {
    const isBreak = kind === SyntaxKind.BreakStatement;
    const jump = this.#jumps.find(({ to, label: own }) => {
      if (label) return own === label.text;
      return api.isIterationStatement(to, false) || (isBreak && api.isSwitchStatement(to));
    });
    if (jump && isBreak) jump.after = meet(jump.after, this.#now);
    else if (jump) jump.next = meet(jump.next, this.#now);
    this.#now = undefined;
  }

  #labeled({ label, statement }: ts.LabeledStatement): void {
    if (api.isIterationStatement(statement, false)) this.#loop(statement, label.text);
    else this.#leaving(statement, label.text, () => this.#visit(statement));
  }

  #loop(node: ts.IterationStatement, label: string | undefined): void {
    if (api.isForStatement(node)) this.#visit(node.initializer);
    if (api.isForInStatement(node) || api.isForOfStatement(node)) this.#visit(node.expression);
    this.#leaving(node, label, (jump) => {
      for (let start: Reached; ; ) {
        start = this.#now;
        jump.next = undefined;
        const end = this.#turn(node, jump);
        const again = meet(start, this.#now);
        this.#now = isSame(start, again) ? end : again;
        if (isSame(start, again)) return;
      }
    });
  }

  /** One turn, after which what holds at the start of the next one is there. Gives what holds where the loop ends. */
  #turn(node: ts.IterationStatement, jump: Jump): Reached {
    const isDo = api.isDoStatement(node);
    const isEach = api.isForInStatement(node) || api.isForOfStatement(node);
    const condition = isEach
      ? undefined
      : api.isForStatement(node)
        ? node.condition
        : (node as ts.WhileStatement).expression;
    if (isDo) this.#body(node, jump);
    const [again, end] = condition ? this.#branch(condition) : [this.#now, isEach ? this.#now : undefined];
    this.#now = again;
    if (isEach) this.#head(node.initializer);
    if (!isDo) this.#body(node, jump);
    if (api.isForStatement(node)) this.#visit(node.incrementor);
    return end;
  }

  #body({ statement }: ts.IterationStatement, jump: Jump): void {
    this.#visit(statement);
    this.#now = meet(this.#now, jump.next);
  }

  /** The name that `for (… of values)` stores in. */
  #head(head: ts.ForInitializer): void {
    const target = api.isVariableDeclarationList(head) ? head.declarations[0]!.name : skipOuterExpressions(head);
    if (api.isIdentifier(target)) this.#store(target);
    else this.#visit(target);
  }

  #switch(node: ts.SwitchStatement): void {
    this.#visit(node.expression);
    const { clauses } = node.caseBlock;
    const tests = testsOfClauses(node);
    const starts = clauses.map((clause): Reached => {
      if (api.isDefaultClause(clause)) return undefined;
      this.#visit(clause.expression);
      return this.#now;
    });
    const isNone = this.#now;
    const hasDefault = clauses.some(api.isDefaultClause);
    this.#now = undefined;
    clauses.forEach((clause, index) => {
      const above = this.#now;
      this.#now = api.isDefaultClause(clause) ? isNone : starts[index];
      this.#suppose(tests[index]!);
      this.#now = meet(above, this.#now);
      clause.statements.forEach(this.#visit);
    });
    if (!hasDefault) this.#now = meet(this.#now, isNone);
  }

  /** Any store of a block may be the last one before it throws. */
  #try({ tryBlock, catchClause, finallyBlock }: ts.TryStatement): void {
    const before = this.#now;
    this.#visit(tryBlock);
    const thrown = this.#withStoresOf(before, tryBlock);
    let after = this.#now;
    if (catchClause) {
      this.#now = thrown;
      this.#visit(catchClause.block);
      after = meet(after, this.#now);
    }
    this.#now = after;
    if (!finallyBlock) return;
    this.#now = catchClause ? this.#withStoresOf(thrown, catchClause.block) : thrown;
    this.#visit(finallyBlock);
    // A `break` or `continue` out of the block runs it too.
    for (const jump of this.#jumps) {
      jump.after = this.#withStoresOf(jump.after, finallyBlock);
      jump.next = this.#withStoresOf(jump.next, finallyBlock);
    }
    // What a `return` or `break` takes through it is not told apart from what goes on behind it.
    if (this.#now) this.#now = meet(this.#now, before && new Map());
  }

  #withStoresOf(before: Reached, block: ts.Block): Reached {
    const stored = new Set<ts.Symbol>();
    const visit = (node: ts.Node): void => {
      const declared = api.isVariableDeclaration(node) && api.isIdentifier(node.name) ? [node.name] : [];
      for (const name of [...declared, ...identifierWritesOf(node).map(({ target }) => target)]) {
        const symbol = this.symbolOf(name);
        if (symbol) stored.add(symbol);
      }
      if (!api.isFunctionLike(node)) api.forEachChild(node, visit);
    };
    visit(block);
    return before && new Map([...before].filter(([symbol]) => !stored.has(symbol)));
  }

  // ── Functions ───────────────────────────────────────────────────────────────────────────────────────────────────

  #function(node: ts.SignatureDeclaration): void {
    if (node.name && !api.isIdentifier(node.name)) this.#visit(node.name);
    if (!isFunction(node)) return;
    this.#apart(node, () => {
      const starts = new Map(this.#now);
      for (const name of node.body ? this.#varsOf(node.body) : []) starts.set(name, [NOTHING]);
      this.#now = starts;
      for (const { name, initializer } of node.parameters) {
        this.#perhaps(() => this.#visit(initializer));
        if (api.isIdentifier(name)) this.#store(name);
        else this.#visit(name);
      }
      this.#visit(node.body);
    });
  }

  #varsOf(body: ts.Node): readonly ts.Symbol[] {
    const found: ts.Symbol[] = [];
    const visit = (node: ts.Node): void => {
      if (api.isFunctionLike(node)) return;
      if (api.isVariableDeclaration(node) && api.isIdentifier(node.name)) {
        const symbol = !isBlockScoped(node) && api.isVariableDeclarationList(node.parent) && this.symbolOf(node.name);
        if (symbol && this.#kindOf(symbol).isLocal && !api.isParameter(symbol.valueDeclaration!)) found.push(symbol);
      }
      api.forEachChild(node, visit);
    };
    visit(body);
    return found;
  }

  /**
   * Walks code that runs later, and only after it was made: it finds what the names hold that keep one value. Code can
   * call a function declaration of its block before control comes to it, as from another `case`.
   */
  #apart(node: ts.Node, walk: () => void): void {
    const [now, jumps] = [this.#now, this.#jumps];
    const isKept = ([symbol, found]: readonly [ts.Symbol, readonly Found[]]): boolean =>
      this.#kindOf(symbol).onlyStore !== undefined && found.every(({ store }) => store !== undefined);
    this.#now = new Map(api.isFunctionDeclaration(node) ? [] : [...(now ?? [])].filter(isKept));
    this.#jumps = [];
    walk();
    [this.#now, this.#jumps] = [now, jumps];
  }
}

const STORE = "local store";
/** So many ways from one store are told apart. */
const MOST_WAYS = 8;
const NOTHING: Found = { store: undefined, tests: [] };
const LOGICAL_ASSIGNMENTS: ReadonlySet<ts.SyntaxKind> = new Set([
  SyntaxKind.AmpersandAmpersandEqualsToken,
  SyntaxKind.BarBarEqualsToken,
  SyntaxKind.QuestionQuestionEqualsToken,
]);

const isCompound = (kind: ts.SyntaxKind): boolean =>
  kind >= SyntaxKind.FirstCompoundAssignment && kind <= SyntaxKind.LastCompoundAssignment;

const isBlockScoped = (declaration: ts.Declaration): boolean =>
  (api.getCombinedNodeFlags(declaration) & api.NodeFlags.BlockScoped) !== 0;

const isInLoop = (node: ts.Node): boolean =>
  api.findAncestor(node.parent, (at) => (runsApart(at) ? "quit" : api.isIterationStatement(at, false))) !== undefined;

/** The whole value goes into the name each time that the code around it runs. */
function isSimpleStore(target: ts.Identifier): boolean {
  let node: ts.Node = target;
  while (api.isParenthesizedExpression(node.parent)) node = node.parent;
  const { parent } = node;
  if (api.isVariableDeclaration(parent)) return true;
  if (api.isForInStatement(parent) || api.isForOfStatement(parent)) return parent.initializer === node;
  if (api.isBinaryExpression(parent)) return parent.left === node;
  return api.isPrefixUnaryExpression(parent) || api.isPostfixUnaryExpression(parent);
}

const withTest = (tests: readonly NameTest[], test: NameTest): readonly NameTest[] =>
  tests.includes(test) ? tests : [...tests, test];

/** What holds where control comes from either side. */
function meet(one: Reached, other: Reached): Reached {
  if (!one || !other || one === other) return one ?? other;
  const met = new Map<ts.Symbol, readonly Found[]>();
  for (const [symbol, found] of one) {
    const others = other.get(symbol);
    if (others) met.set(symbol, found === others ? found : meetFound(found, others));
  }
  return met;
}

/** One store can come on several ways, each with its own tests. A way whose tests hold on another one adds nothing. */
function meetFound(one: readonly Found[], other: readonly Found[]): readonly Found[] {
  const met = [...one];
  for (const found of other) {
    if (met.some((known) => covers(known, found))) continue;
    const others = met.filter((known) => !covers(found, known));
    met.splice(0, met.length, ...others, found);
  }
  const ways = (of: ts.Identifier | undefined): readonly Found[] => met.filter(({ store }) => store === of);
  const isTooMany = met.length > MOST_WAYS && met.some(({ store }) => ways(store).length > MOST_WAYS);
  return isTooMany ? [...new Set(met.map(({ store }) => store))].map((store) => commonOf(ways(store))) : met;
}

const covers = (one: Found, other: Found): boolean =>
  one === other || (one.store === other.store && one.tests.every((test) => other.tests.includes(test)));

const commonOf = ([first, ...others]: readonly Found[]): Found => ({
  store: first!.store,
  tests: first!.tests.filter((test) => others.every(({ tests }) => tests.includes(test))),
});

function isSame(one: Reached, other: Reached): boolean {
  if (!one || !other || one === other) return one === other;
  const isEqual = (found: readonly Found[], others: readonly Found[] | undefined): boolean =>
    found === others ||
    (found.length === others?.length &&
      found.every((each) => others.some((known) => covers(known, each) && covers(each, known))));
  return one.size === other.size && [...one].every(([symbol, found]) => isEqual(found, other.get(symbol)));
}
