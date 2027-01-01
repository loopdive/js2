// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10049) Which stores of a local each read of it can find. The walk follows the order of evaluation and the jumps, one
 * local at a time. `catch` and `finally` can start after any store of the `try`.
 *
 * A function in the code runs at some later time: a read there is said to find what is there when the function is made,
 * or (#10771) when the first one of the code can run.
 */
import type ts from "typescript";
import { isAssignmentOperator, skipOuterExpressions } from "../../../shared/binding-writes.js";
import { isStaticElement } from "../../../shared/class-syntax.js";
import { SHORT_CIRCUIT } from "../../../shared/short-circuit-operators.js";
import { ts as api } from "../../../ts-api.js";
import { isAssignmentPattern, isAssignmentPatternPart, isPlainAssignment } from "../../bindings/assignment-patterns.js";
import { isInside } from "../loop-shape.js";
import { type Phases, phasesOf } from "./first-calls.js";
import type { Local } from "./locals.js";
import { runsApart } from "./start-up.js";

/** The identifier that the store is made through, or the start: what is there before any other. */
export type Store = ts.Identifier | typeof START;
export const START = "start";

/** None where control does not get to. */
export type Stores = ReadonlySet<Store>;

/**
 * What each use in the function `code` finds. A name that `=`, a declaration with a value or a loop's head stores in reads
 * nothing, and is only in `replaced`. A store that also reads, as by `+=`, is in `found`, and so is a name in a pattern
 * that assigns: what it found stays. The name of a parameter, or in a declaration without a value, finds the start; such
 * a `let` stores undefined.
 */
export function storesFound(code: ts.FunctionLikeDeclaration, local: Pick<Local, "uses" | "stores">): StoresFound {
  const walk = new Walk(local);
  walk.code(code);
  return walk;
}

export interface StoresFound {
  readonly found: ReadonlyMap<ts.Identifier, Stores>;
  /** (#10808) For a use that only stores: those that it takes the place of. */
  readonly replaced: ReadonlyMap<ts.Identifier, Stores>;
}

const AT_FIRST: Stores = new Set([START]);
const NOWHERE: Stores = new Set();

const union = (...each: readonly Stores[]): Stores => new Set(each.flatMap((stores) => [...stores]));

type Jump = ts.BreakOrContinueStatement | ts.ReturnStatement | ts.ThrowStatement;

const isJump = (node: ts.Node): node is Jump =>
  api.isBreakOrContinueStatement(node) || api.isReturnStatement(node) || api.isThrowStatement(node);

const jumpsOf = new WeakMap<ts.Node, readonly Jump[]>();

/** The jumps of `code`, without those of the functions in it. */
function jumpsIn(code: ts.Node): readonly Jump[] {
  const known = jumpsOf.get(code);
  if (known) return known;
  const jumps: Jump[] = [];
  const visit = (node: ts.Node): void => {
    if (isJump(node)) jumps.push(node);
    if (!runsApart(node)) api.forEachChild(node, visit);
  };
  api.forEachChild(code, visit);
  jumpsOf.set(code, jumps);
  return jumps;
}

/** A statement that `break` or `continue` can name, and the stores that such jumps bring to its end and to its next turn. */
interface Target {
  readonly statement: ts.Statement;
  ends: Stores;
  turns: Stores;
}

/** What one turn of a loop leaves to the code after the loop and to the next turn. */
interface Turn {
  readonly end: Stores;
  readonly next: Stores;
}

type ForEach = ts.ForInStatement | ts.ForOfStatement;
type Loop = ForEach | ts.ForStatement | ts.WhileStatement | ts.DoStatement;

class Walk implements StoresFound {
  readonly found = new Map<ts.Identifier, Stores>();
  readonly replaced = new Map<ts.Identifier, Stores>();
  /** The uses, the jumps and the code around each. The walk leaves out the rest, so that many locals cost little. */
  readonly #holds = new Set<ts.Node>();
  readonly #targets: Target[] = [];
  /** (#10771) The code that nothing can call yet, while there is such code. */
  #kept: Run[] | undefined;
  /** What the next turn of a loop has been found to start with. */
  readonly #turns = new Map<Loop, Stores>();

  constructor(private readonly local: Pick<Local, "uses" | "stores">) {
    for (const use of local.uses) this.#hold(use);
  }

  #hold(held: ts.Node): void {
    for (let node = held; node && !this.#holds.has(node); node = node.parent) {
      this.#holds.add(node);
      if (runsApart(node)) for (const jump of jumpsIn(node)) this.#hold(jump);
    }
  }

  #isUse(node: ts.Node): node is ts.Identifier {
    return this.local.uses.has(node as ts.Identifier);
  }

  /** The stores that a read right after `node` can find, where `before` are those right before it. */
  #after(node: ts.Node | undefined, before: Stores): Stores {
    if (!node || !this.#holds.has(node)) return before;
    if (this.#isUse(node)) return this.#read(node, before);
    if (runsLater(node)) return this.#later(node, before);
    if (mayNotRun(node)) return union(before, this.#inOrder(node, before));
    if (api.isVariableDeclaration(node)) return this.#declared(node, before);
    if (api.isBindingElement(node)) return this.#element(node, before);
    if (api.isClassDeclaration(node) && node.name && this.#isUse(node.name)) return this.#classDeclared(node, before);
    if (api.isShorthandPropertyAssignment(node) && node.objectAssignmentInitializer)
      return this.#orDefault(node.name, node.objectAssignmentInitializer, before);
    if (isPlainAssignment(node)) return this.#assigned(node, before);
    if (api.isBinaryExpression(node)) return this.#operator(node, before);
    if (api.isIfStatement(node)) return this.#either(node.expression, node.thenStatement, node.elseStatement, before);
    if (api.isConditionalExpression(node)) return this.#either(node.condition, node.whenTrue, node.whenFalse, before);
    if (api.isIterationStatement(node, false)) return this.#loop(node as Loop, before);
    if (api.isSwitchStatement(node)) return this.#switch(node, before);
    if (api.isLabeledStatement(node)) return this.#within(node, () => this.#after(node.statement, before));
    if (api.isTryStatement(node)) return this.#try(node, before);
    if (isJump(node)) return this.#jump(node, before);
    return this.#inOrder(node, before);
  }

  #read(use: ts.Identifier, before: Stores): Stores {
    this.found.set(use, before);
    return before;
  }

  #inOrder(node: ts.Node, before: Stores): Stores {
    let now = before;
    api.forEachChild(node, (child) => {
      now = this.#after(child, now);
    });
    return now;
  }

  #each(nodes: readonly ts.Node[], before: Stores): Stores {
    return nodes.reduce((now, node) => this.#after(node, now), before);
  }

  /** What the function does that has the local. */
  code({ parameters, body }: ts.FunctionLikeDeclaration): void {
    const start = this.#parameters(parameters, AT_FIRST);
    if (!body || !api.isBlock(body)) this.#after(body, start);
    else this.#statements(phasesOf(body), start);
  }

  #statements({ functions, quiet, others }: Phases, start: Stores): void {
    const kept: Run[] = [];
    this.#kept = kept;
    this.#each(functions, AT_FIRST);
    const now = this.#each(quiet, start);
    this.#kept = undefined;
    this.#each(others, union(now, ...kept.map((run) => run(now))));
  }

  /** The code that `node` creates, where it stands. A function declaration can be called before the statements above it. */
  #later(node: LaterCode, before: Stores): Stores {
    const now = this.#after(node.name, before);
    const run = this.#runOf(node);
    if (!this.#kept) return union(now, run(api.isFunctionDeclaration(node) ? union(now, AT_FIRST) : now));
    this.#kept.push(run);
    return now;
  }

  #runOf(node: LaterCode): Run {
    if (api.isPropertyDeclaration(node)) return (before) => this.#after(node.initializer, before);
    return (before) => this.#after(node.body, this.#parameters(node.parameters, before));
  }

  /** They get their values one after the other, and defaults read those before. */
  #parameters(parameters: readonly ts.ParameterDeclaration[], before: Stores): Stores {
    let now = before;
    for (const { name, initializer } of parameters) {
      now = union(now, this.#after(initializer, now));
      now = this.#isUse(name) ? this.#read(name, AT_FIRST) : this.#after(name, now);
    }
    return now;
  }

  #declared({ name, initializer, parent }: ts.VariableDeclaration, before: Stores): Stores {
    const given = this.#after(initializer, before);
    if (!this.#isUse(name)) return this.#after(name, given);
    if (initializer) return this.#store(name, given);
    this.#read(name, AT_FIRST);
    // `var r;` keeps what `r` holds.
    return parent.flags & api.NodeFlags.BlockScoped ? new Set([name]) : given;
  }

  #element({ propertyName, name, initializer }: ts.BindingElement, before: Stores): Stores {
    const given = this.#after(propertyName, before);
    const taken = union(given, this.#after(initializer, given));
    return this.#isUse(name) ? this.#store(name, taken) : this.#after(name, taken);
  }

  #classDeclared(node: ts.ClassDeclaration, before: Stores): Stores {
    return this.#store(node.name!, this.#inOrder(node, before));
  }

  #store(target: ts.Identifier, before: Stores): Stores {
    this.replaced.set(target, before);
    return new Set([target]);
  }

  #assigned(node: ts.BinaryExpression, before: Stores): Stores {
    const { left, right } = node;
    if (isAssignmentPatternPart(node)) return this.#orDefault(left, right, before);
    const target = skipOuterExpressions(left);
    if (isAssignmentPattern(target)) return this.#after(target, this.#after(right, before));
    if (!this.#isUse(target)) return this.#after(right, this.#after(left, before));
    return this.#store(target, this.#after(right, before));
  }

  /** `[left = right]` or `{ left = right }` in a pattern: the default may not run, and a pattern gets it as its value. */
  #orDefault(left: ts.Expression, right: ts.Expression, before: Stores): Stores {
    const target = skipOuterExpressions(left);
    if (isAssignmentPattern(target)) return this.#after(target, union(before, this.#after(right, before)));
    const given = this.#isUse(target) ? before : this.#after(target, before);
    const after = union(given, this.#after(right, given));
    return this.#isUse(target) ? this.#store(target, after) : after;
  }

  #operator({ left, operatorToken: { kind }, right }: ts.BinaryExpression, before: Stores): Stores {
    const afterLeft = this.#after(left, before);
    const afterRight = this.#after(right, afterLeft);
    const target = skipOuterExpressions(left);
    const end = isAssignmentOperator(kind) && this.#isUse(target) ? new Set([target]) : afterRight;
    return SHORT_CIRCUIT.has(kind) ? union(afterLeft, end) : end;
  }

  #either(condition: ts.Node, first: ts.Node, second: ts.Node | undefined, before: Stores): Stores {
    const chosen = this.#after(condition, before);
    return union(this.#after(first, chosen), this.#after(second, chosen));
  }

  /** What follows `statement`: its own end, which `run` finds, and the jumps there. */
  #within(statement: ts.Statement, run: (target: Target) => Stores): Stores {
    const target: Target = { statement, ends: NOWHERE, turns: NOWHERE };
    this.#targets.push(target);
    const end = run(target);
    this.#targets.pop();
    return union(end, target.ends);
  }

  #loop(node: Loop, before: Stores): Stores {
    const first = this.#beforeTurns(node, before);
    return this.#within(node, (target) => {
      for (;;) {
        const known = this.#turns.get(node) ?? NOWHERE;
        const { end, next } = this.#turn(node, union(first, known), target);
        if ([...next].every((store) => known.has(store))) return end;
        this.#turns.set(node, union(known, next));
      }
    });
  }

  #beforeTurns(node: Loop, before: Stores): Stores {
    if (api.isForStatement(node)) return this.#after(node.initializer, before);
    if (!isForEach(node)) return before;
    // (Annex B) `for (var key = 1 in object)` stores in `key` first.
    const [declaration] = api.isVariableDeclarationList(node.initializer) ? node.initializer.declarations : [];
    return this.#after(node.expression, declaration?.initializer ? this.#declared(declaration, before) : before);
  }

  #turn(node: Loop, start: Stores, target: Target): Turn {
    const run = (from: Stores): Stores => union(this.#after(node.statement, from), target.turns);
    if (isForEach(node)) return { end: start, next: run(this.#eachIn(node.initializer, start)) };
    if (api.isDoStatement(node)) {
      const end = this.#after(node.expression, run(start));
      return { end, next: end };
    }
    if (api.isWhileStatement(node)) {
      const end = this.#after(node.expression, start);
      return { end, next: run(end) };
    }
    const end = this.#after(node.condition, start);
    return { end: node.condition ? end : NOWHERE, next: this.#after(node.incrementor, run(end)) };
  }

  /** The head of `for … in` or `for … of` stores in each turn. */
  #eachIn(head: ts.ForInitializer, before: Stores): Stores {
    const name = api.isVariableDeclarationList(head) ? head.declarations[0]!.name : head;
    return this.#isUse(name) ? this.#store(name, before) : this.#after(name, before);
  }

  #switch(node: ts.SwitchStatement, before: Stores): Stores {
    const { clauses } = node.caseBlock;
    let chosen = this.#after(node.expression, before);
    for (const clause of clauses)
      if (api.isCaseClause(clause)) chosen = union(chosen, this.#after(clause.expression, chosen));
    return this.#within(node, () => {
      let now = NOWHERE;
      for (const { statements } of clauses) {
        now = union(now, chosen);
        for (const statement of statements) now = this.#after(statement, now);
      }
      return clauses.some(api.isDefaultClause) ? now : union(now, chosen);
    });
  }

  #try({ tryBlock, catchClause, finallyBlock }: ts.TryStatement, before: Stores): Stores {
    const anywhere = this.#withStoresIn(tryBlock, before);
    const end = union(this.#after(tryBlock, before), this.#after(catchClause, anywhere));
    if (!finallyBlock) return end;
    // Every jump out of the statement runs it as well.
    for (const target of this.#targets) {
      target.ends = this.#withStoresIn(finallyBlock, target.ends);
      target.turns = this.#withStoresIn(finallyBlock, target.turns);
    }
    return this.#after(finallyBlock, catchClause ? this.#withStoresIn(catchClause, anywhere) : anywhere);
  }

  #withStoresIn(node: ts.Node, before: Stores): Stores {
    return union(before, new Set([...this.local.stores].filter((store) => isInside(store, node))));
  }

  #jump(node: Jump, before: Stores): Stores {
    if (!api.isBreakOrContinueStatement(node)) {
      this.#inOrder(node, before);
      return NOWHERE;
    }
    const isBreak = api.isBreakStatement(node);
    const isMeant = ({ statement }: Target): boolean => {
      if (node.label) return labelsOf(statement).includes(node.label.text);
      return api.isIterationStatement(statement, false) || (isBreak && api.isSwitchStatement(statement));
    };
    const target = this.#targets.filter(isMeant).at(-1);
    if (target && isBreak) target.ends = union(target.ends, before);
    else if (target) target.turns = union(target.turns, before);
    return NOWHERE;
  }
}

/** Code that a function or a class creates, which runs at some later time. */
type LaterCode = ts.FunctionLikeDeclaration | ts.PropertyDeclaration;
type Run = (before: Stores) => Stores;

const runsLater = (node: ts.Node): node is LaterCode =>
  api.isFunctionLike(node) || (api.isPropertyDeclaration(node) && !isStaticElement(node));

const isForEach = (node: Loop): node is ForEach => api.isForInStatement(node) || api.isForOfStatement(node);

/** What runs in part or at another time: the rest of an optional chain, the static blocks and fields of a class. */
const mayNotRun = (node: ts.Node): boolean => runsApart(node) || api.isOptionalChain(node);

/** The labels of `statement` itself: those of a loop stand right around it. */
function labelsOf(statement: ts.Node): readonly string[] {
  if (api.isLabeledStatement(statement)) return [statement.label.text];
  const labels: string[] = [];
  for (let { parent } = statement; api.isLabeledStatement(parent); parent = parent.parent)
    labels.push(parent.label.text);
  return labels;
}
