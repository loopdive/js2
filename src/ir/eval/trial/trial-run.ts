// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * A trial run of a script when it is compiled: it follows the values that texts are made of (strings, numbers, lists,
 * objects, the program's own functions) through calls and loops, and notes what reaches `eval` and the function
 * constructors. Everything else is unknown to it.
 *
 * What it finds are guesses, and it takes the liberties of one. Where a condition is not known both branches run, one
 * after the other. A `throw` ends the function it is in and nothing around that. A `catch` runs after every `try`.
 */
import { foldedEvalDeclarationNames } from "../../../shared/eval-declaration-names.js";
import { hasUseStrictPrologue } from "../../../shared/is-strict-function.js";
import { ts } from "../../../ts-api.js";
import { builtInGlobal, type Caller, iterated, membersOf } from "./built-ins.js";
import { type FunctionKeyword, sourceTextOfTexts } from "../function-kinds.js";
import { validSloppyScript } from "../literal-eval-site.js";
import { Expressions, type Run } from "./expressions.js";
import { MAX_DEPTH, MAX_ROUNDS, MAX_STEPS } from "./limits.js";
import { Scope } from "./scope.js";
import { BuiltIn, type Fn, List, truth, type Unknown, UNKNOWN, type Value } from "./values.js";

type DynamicCodeSite = ts.CallExpression | ts.NewExpression;

/**
 * What a run reports: the call `site` of the built-in `callee`, whose arguments `caller` can convert. `isInner`: it is
 * what `site` calls, a built-in, a bound function or one made of texts, that calls `callee`.
 */
export type Reach = (
  site: DynamicCodeSite,
  callee: BuiltIn,
  args: readonly Value[],
  caller: Caller,
  isInner: boolean,
) => void;

/** How a statement ended, other than by going on to the next one. */
interface Ending {
  readonly kind: "return" | "throw" | "break" | "continue";
  readonly value?: Value;
  readonly label?: string;
}

/** The run has taken all the steps it may. */
class Exhausted extends Error {}

/** Runs `file`, and by default each uncalled function. `observe` reports one more global as a built-in for this run. */
export function tryOut(file: ts.SourceFile, reach: Reach, includeUncalled = true, observe?: string): void {
  try {
    new TrialRun(reach, file, observe).runFile(includeUncalled);
  } catch (error) {
    // What was reached until then is worth as much.
    if (!(error instanceof Exhausted)) throw error;
  }
}

class TrialRun implements Run {
  private steps = 0;
  private readonly global = new Scope(undefined, true);
  private readonly expressions: Expressions;
  private readonly uncalled = new Map<ts.Node, Fn>();
  private readonly called = new Set<ts.Node>();
  private depth = 0;
  private readonly texts = new Map<string, ts.SourceFile | undefined>();
  private readonly varNames = new Map<ts.Node, ReadonlySet<string>>();

  constructor(
    readonly reach: Reach,
    private readonly file: ts.SourceFile,
    observe?: string,
  ) {
    if (observe) this.global.declare(observe, new BuiltIn(observe));
    this.expressions = new Expressions(this, file);
  }

  runFile(includeUncalled: boolean): void {
    const { file, global: scope } = this;
    this.declareVars(file, scope);
    this.hoist(file.statements, scope);
    // The run goes on after a statement of the script that ends it.
    for (const statement of file.statements) this.apart(() => this.statement(statement, scope));
    if (!includeUncalled) return;
    // A Map takes what is added while it is walked: the functions that these make.
    for (const fn of this.uncalled.values()) this.apart(() => this.runFunction(fn, [], UNKNOWN));
  }

  /** What nests too deep for the stack ends `run` alone. */
  private apart(run: () => unknown): void {
    try {
      run();
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      this.depth = 0;
      this.expressions.joining.clear();
    }
  }

  step(count = 1): void {
    this.steps += count;
    if (this.steps > MAX_STEPS) throw new Exhausted();
  }

  /** Undefined for a text that throws a SyntaxError. */
  private parsed(text: string): ts.SourceFile | undefined {
    if (!this.texts.has(text)) {
      this.step(text.length);
      this.texts.set(text, validSloppyScript(text));
    }
    return this.texts.get(text);
  }

  functionOfTexts(keyword: FunctionKeyword, texts: readonly string[]): Value {
    const made = this.parsed(sourceTextOfTexts(texts, keyword))?.statements[0];
    return made && ts.isFunctionDeclaration(made) ? this.expressions.functionValue(made, this.global) : UNKNOWN;
  }

  runText(text: string, scope = this.global): Value {
    const file = this.parsed(text);
    if (!file || this.depth >= MAX_DEPTH) return UNKNOWN;
    this.depth++;
    const isStrict = scope.isStrict || hasUseStrictPrologue(file.statements);
    const inner = new Scope(scope, isStrict, isStrict);
    this.declareVars(file, inner.varScope());
    this.hoist(file.statements, inner);
    let value: Value;
    for (const statement of file.statements) {
      if (ts.isExpressionStatement(statement)) value = this.expressions.value(statement.expression, inner);
      else if (this.statement(statement, inner)) break;
    }
    this.depth--;
    return value;
  }

  made(fn: Fn): Fn {
    if (!this.called.has(fn.node)) this.uncalled.set(fn.node, fn);
    return fn;
  }

  runFunction(fn: Fn, args: readonly Value[], receiver: Value): Value {
    const { node } = fn;
    this.step();
    this.called.add(node);
    this.uncalled.delete(node);
    if (this.depth >= MAX_DEPTH || !node.body) return UNKNOWN;
    this.depth++;
    const isStrict = fn.scope.isStrict || (ts.isBlock(node.body) && hasUseStrictPrologue(node.body.statements));
    const scope = new Scope(fn.scope, true, isStrict);
    if (ts.isFunctionExpression(node) && node.name) scope.declare(node.name.text, fn);
    if (!ts.isArrowFunction(node)) {
      scope.declare("this", receiver);
      scope.declare("arguments", new List([...args]));
    }
    node.parameters.forEach(({ name, initializer, dotDotDotToken }, index) => {
      const passed = dotDotDotToken ? new List(args.slice(index)) : index < args.length ? args[index] : UNKNOWN;
      // A call that does not say what it passes may pass nothing.
      const byDefault = initializer && (passed === undefined || index >= args.length);
      this.bind(name, byDefault ? this.expressions.value(initializer, scope) : passed, scope, false);
    });
    this.declareVars(node.body, scope);
    const value = ts.isBlock(node.body)
      ? this.answer(this.block(node.body.statements, scope))
      : this.expressions.value(node.body, scope);
    this.depth--;
    // What an async function or a generator answers holds the value.
    return node.asteriskToken ? UNKNOWN : value;
  }

  private answer(ending: Ending | undefined): Value {
    return ending && ending.kind !== "return" ? UNKNOWN : ending?.value;
  }

  /** The `var`s of `body` hold nothing before their statements run, or what they held already. */
  private declareVars(body: ts.SourceFile | ts.ConciseBody, scope: Scope): void {
    if (!("statements" in body)) return;
    let names = this.varNames.get(body);
    if (!names)
      this.varNames.set(body, (names = foldedEvalDeclarationNames(body.getSourceFile(), body.statements).varNames));
    for (const name of names)
      if (scope.binder(name) !== scope && (scope.outer || builtInGlobal(name) === UNKNOWN))
        scope.declare(name, undefined);
  }

  /** Functions are there before the statements around them run. */
  private hoist(statements: readonly ts.Statement[], scope: Scope): void {
    for (const statement of statements)
      if (ts.isFunctionDeclaration(statement) && statement.name)
        scope.declareVar(statement.name.text, this.expressions.functionValue(statement, scope));
  }

  private block(statements: readonly ts.Statement[], scope: Scope): Ending | undefined {
    this.hoist(statements, scope);
    for (const statement of statements) {
      const ending = this.statement(statement, scope);
      if (ending) return ending;
    }
    return undefined;
  }

  /** `labels`: those that `node` has. */
  private statement(node: ts.Statement, scope: Scope, labels: readonly string[] = []): Ending | undefined {
    this.step();
    if (ts.isExpressionStatement(node)) return void this.expressions.value(node.expression, scope);
    if (ts.isVariableStatement(node)) return this.declarations(node.declarationList, scope);
    if (ts.isBlock(node)) return this.block(node.statements, new Scope(scope));
    if (ts.isIfStatement(node)) return this.branches(node, scope);
    if (ts.isReturnStatement(node))
      return {
        kind: "return",
        value: node.expression && this.expressions.value(node.expression, scope),
      };
    if (ts.isThrowStatement(node)) {
      this.expressions.value(node.expression, scope);
      return { kind: "throw" };
    }
    if (ts.isBreakStatement(node)) return { kind: "break", label: node.label?.text };
    if (ts.isContinueStatement(node)) return { kind: "continue", label: node.label?.text };
    if (ts.isLabeledStatement(node)) {
      const ending = this.statement(node.statement, scope, [...labels, node.label.text]);
      return ending?.label === node.label.text ? undefined : ending;
    }
    if (ts.isTryStatement(node)) return this.tried(node, scope);
    if (ts.isSwitchStatement(node)) return this.switched(node, scope);
    if (ts.isIterationStatement(node, false)) return this.loop(node, new Scope(scope), labels);
    if (ts.isWithStatement(node)) {
      this.expressions.value(node.expression, scope);
      return this.statement(node.statement, scope);
    }
    if (ts.isClassDeclaration(node) && node.name)
      scope.declare(node.name.text, this.expressions.classValue(node, scope));
    return undefined;
  }

  private declarations({ declarations, flags }: ts.VariableDeclarationList, scope: Scope): undefined {
    const isVar = !(flags & ts.NodeFlags.BlockScoped);
    for (const { name, initializer } of declarations)
      if (initializer || !isVar)
        this.bind(name, initializer && this.expressions.value(initializer, scope), scope, isVar);
  }

  /** Gives the names of `target` what `value` holds for them. */
  private bind(target: ts.BindingName, value: Value, scope: Scope, isVar: boolean): void {
    if (ts.isIdentifier(target)) {
      if (isVar) scope.declareVar(target.text, value);
      else scope.declare(target.text, value);
      return;
    }
    target.elements.forEach((element, index) => {
      if (ts.isOmittedExpression(element)) return;
      const { name, propertyName, initializer, dotDotDotToken } = element;
      const key = ts.isObjectBindingPattern(target)
        ? this.expressions.key(propertyName ?? (name as ts.Identifier), scope)
        : String(index);
      let part = dotDotDotToken ? this.rest(value, index) : this.expressions.memberAt(value, key, scope);
      if (part === undefined && initializer) part = this.expressions.value(initializer, scope);
      this.bind(name, part, scope, isVar);
    });
  }

  private rest(value: Value, from: number): Value {
    return value instanceof List ? new List(value.elements.slice(from)) : UNKNOWN;
  }

  private branches({ expression, thenStatement, elseStatement }: ts.IfStatement, scope: Scope): Ending | undefined {
    const holds = truth(this.expressions.value(expression, scope));
    const first = holds === false ? undefined : this.statement(thenStatement, scope);
    if (holds === true) return first;
    const second = elseStatement && this.statement(elseStatement, scope);
    return holds === false ? second : first && second && first;
  }

  private tried({ tryBlock, catchClause, finallyBlock }: ts.TryStatement, scope: Scope): Ending | undefined {
    const ending = this.block(tryBlock.statements, new Scope(scope));
    let caught: Ending | undefined;
    if (catchClause) {
      const inner = new Scope(scope);
      if (catchClause.variableDeclaration) this.bind(catchClause.variableDeclaration.name, UNKNOWN, inner, false);
      caught = this.block(catchClause.block.statements, inner);
    }
    const last = finallyBlock && this.block(finallyBlock.statements, new Scope(scope));
    if (last || !catchClause) return last ?? ending;
    if (ending?.kind === "throw") return caught;
    // Any call of the block may throw, and then the other answer counts.
    return ending?.kind === "return" && ending.value !== caught?.value ? { kind: "return", value: UNKNOWN } : ending;
  }

  private switched({ expression, caseBlock }: ts.SwitchStatement, scope: Scope): Ending | undefined {
    this.expressions.value(expression, scope);
    const inner = new Scope(scope);
    for (const { statements } of caseBlock.clauses) this.block(statements, inner);
    return undefined;
  }

  private loop(node: ts.IterationStatement, scope: Scope, labels: readonly string[]): Ending | undefined {
    if (ts.isForOfStatement(node) || ts.isForInStatement(node)) return this.loopOverValues(node, scope, labels);
    const { value } = this.expressions;
    const evaluate = (expression: ts.Expression) => value.call(this.expressions, expression, scope);
    if (ts.isForStatement(node) && node.initializer) {
      if (ts.isVariableDeclarationList(node.initializer)) this.declarations(node.initializer, scope);
      else evaluate(node.initializer);
    }
    const condition = ts.isForStatement(node)
      ? node.condition
      : (node as ts.WhileStatement | ts.DoStatement).expression;
    for (let round = 0; round < MAX_ROUNDS; round++) {
      const holds = !condition || (ts.isDoStatement(node) && round === 0) ? true : truth(evaluate(condition));
      if (holds === false) return undefined;
      const ending = this.statement(node.statement, scope);
      if (leavesLoop(ending, labels)) return ending.kind === "break" && !ending.label ? undefined : ending;
      if (holds === undefined) return undefined;
      if (ts.isForStatement(node) && node.incrementor) evaluate(node.incrementor);
    }
    return undefined;
  }

  private loopOverValues(
    node: ts.ForOfStatement | ts.ForInStatement,
    scope: Scope,
    labels: readonly string[],
  ): Ending | undefined {
    const value = this.expressions.value(node.expression, scope);
    const over = ts.isForOfStatement(node) ? value : membersOf(value, (key) => key);
    const values = iterated(over, this.expressions);
    const elements: Iterable<Value> = values === UNKNOWN ? [UNKNOWN] : values;
    let round = 0;
    for (const element of elements) {
      if (++round > MAX_ROUNDS) break;
      const inner = new Scope(scope);
      const { initializer } = node;
      if (ts.isVariableDeclarationList(initializer))
        // `for (let in o)` declares nothing; it is an early error in strict code.
        for (const { name } of initializer.declarations)
          this.bind(name, element, inner, !(initializer.flags & ts.NodeFlags.BlockScoped));
      else this.expressions.store(initializer, element, inner);
      const ending = this.statement(node.statement, inner);
      if (leavesLoop(ending, labels)) return ending.kind === "break" && !ending.label ? undefined : ending;
    }
    return undefined;
  }
}

const leavesLoop = (ending: Ending | undefined, labels: readonly string[]): ending is Ending =>
  ending !== undefined &&
  (ending.kind !== "continue" || (ending.label !== undefined && !labels.includes(ending.label)));
