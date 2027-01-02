// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The program that is left: what could not be done at compile time, in the typed Python that this frontend translates. */
import type { PythonPosition } from "../diagnostics.js";
import type { Annotation, Expression, ExpressionOf, Node, Statement } from "../syntax.js";
import type { Dynamic, LaterList, Scalar, ScalarType } from "./values.js";

/** The module that the kernels are in for the residual program. */
export const KERNELS = "_kernels";

type Unplaced<T> = T extends Node ? Omit<T, "position"> : never;

type Keywords = ExpressionOf<"call">["keywords"];

/** The variables of a block, and those of the blocks around it. */
interface Names {
  readonly own: Map<string, Dynamic | LaterList>;
  readonly outside?: Names;
}

export class Residual {
  /** Where the evaluated program is. */
  position: PythonPosition = { line: 1, column: 1 };
  /** The variables with the address of memory that was free before. */
  readonly allocated = new Set<string>();
  /** The variables of loops that count from 0 upwards, with what they stay below. */
  readonly counting = new Map<string, number>();
  /** The items that are surely there. */
  readonly found = new WeakSet<object>();
  /** Specific calls proved free of Python exceptions by their emitter. Arguments are still checked. */
  readonly checkedCalls = new WeakSet<Expression>();
  /** A mutable value is still fresh only immediately after its assignment
   * in this block. A subsequent call could mutate it through an alias. */
  justAssigned(arg: Expression | undefined): Expression | undefined {
    const last = this.block.at(-1);
    return arg?.kind === "name" &&
      last?.kind === "assign" &&
      last.target.kind === "name" &&
      last.target.name === arg.name
      ? last.value
      : undefined;
  }

  /** The functions that it imports, by their modules: the name of each there and here. */
  private readonly imports = new Map<string, Map<string, string>>();
  /** The modules that it imports whole. */
  private readonly modules = new Set<string>();
  private block: Statement[] = [];
  /** The variables that already hold the value of an expression, in this block and those around it. */
  private known: Names = { own: new Map() };
  private readonly tables = new Map<string, { readonly name: string; readonly value: Expression }>();
  private count = 0;

  emit(statement: Unplaced<Statement>): void {
    this.block.push({ ...statement, position: this.position } as Statement);
  }

  make(expression: Unplaced<Expression>): Expression {
    return { ...expression, position: this.position } as Expression;
  }

  name(name: string): Expression {
    return this.make({ kind: "name", name });
  }

  of(value: Scalar | LaterList): Expression {
    if (value.kind === "dynamic" || value.kind === "later list") return this.name(value.name);
    if (value.kind === "bool") return this.make({ kind: "bool", value: value.value });
    if (value.kind === "str") return this.make({ kind: "str", value: value.value });
    const { kind, value: number } = value;
    const isNegative = number < 0 || Object.is(number, -0);
    const size = this.make({ kind, value: isNegative ? -number : number });
    return isNegative ? this.make({ kind: "negate", operand: size }) : size;
  }

  /** A call of a function that stands in another module, by the name `local`. */
  callIn(module: string, name: string, args: readonly Expression[], local = name): Expression {
    const names = this.imports.get(module) ?? new Map<string, string>();
    this.imports.set(module, names.set(name, local));
    return this.call(local, args);
  }

  /** A call of `module.name`, for a module of Python that the typed frontend has itself. */
  callOf(module: string, name: string, args: readonly Expression[], keywords: Keywords = []): Expression {
    this.modules.add(module);
    return this.callMethod(this.name(module), name, args, keywords);
  }

  callMethod(object: Expression, name: string, args: readonly Expression[], keywords: Keywords = []): Expression {
    return this.make({ kind: "call", callee: this.make({ kind: "attribute", object, name }), args, keywords });
  }

  /** C entry points reached by the program, before addresses are assigned. */
  get kernelNames(): string[] {
    return [...(this.imports.get(KERNELS)?.keys() ?? [])];
  }

  call(name: string, args: readonly Expression[]): Expression {
    return this.make({ kind: "call", callee: this.name(name), args, keywords: [] });
  }

  fresh(type: ScalarType): Dynamic {
    return { kind: "dynamic", type, name: this.freshName() };
  }

  freshList(element: ScalarType): LaterList {
    return { kind: "later list", element, name: this.freshName() };
  }

  private freshName(): string {
    return `t${++this.count}`;
  }

  /** The number of the newest variable. */
  get newest(): number {
    return this.count;
  }

  isNewer({ name }: Dynamic, than: number | Dynamic): boolean {
    return Number(name.slice(1)) > (typeof than === "number" ? than : Number(than.name.slice(1)));
  }

  assign(variable: Dynamic | LaterList, value: Expression): void {
    const { position } = this;
    // An empty list does not say what it is a list of.
    const annotation: Annotation | undefined =
      variable.kind === "later list"
        ? { kind: "list", element: { kind: "name", name: variable.element, position }, position }
        : undefined;
    this.emit({ kind: "assign", target: this.of(variable), annotation, value });
  }

  // Track only immutable clock temporaries. Dividing a finite clock by
  // a positive integer cannot introduce NaN or infinity before int().
  private readonly finiteClocks = new Set<string>();

  isFiniteClock(expression: Expression | undefined): boolean {
    return expression?.kind === "name" && this.finiteClocks.has(expression.name);
  }

  /** A new variable with the value of `expression`. */
  hold(type: ScalarType, expression: Expression): Dynamic {
    const variable = this.fresh(type);
    this.assign(variable, expression);
    if (
      type === "float" &&
      ((expression.kind === "call" &&
        expression.callee.kind === "name" &&
        ["kernel_time", "kernel_perf_counter"].includes(expression.callee.name)) ||
        (expression.kind === "arithmetic" &&
          ["/", "//", "%"].includes(expression.operator) &&
          expression.right.kind === "int" &&
          expression.right.value > 0 &&
          this.isFiniteClock(expression.left)))
    )
      this.finiteClocks.add(variable.name);
    return variable;
  }

  /** The same for a list that nothing else holds. */
  holdList(element: ScalarType, expression: Expression): LaterList {
    const variable = this.freshList(element);
    this.assign(variable, expression);
    return variable;
  }

  /** A new variable for a value that only the program that is left uses. */
  holdAs(annotation: Annotation, value: Expression): Expression {
    const target = this.name(this.freshName());
    this.emit({ kind: "assign", target, annotation, value });
    return target;
  }

  /** The variable for `key`, which names an expression whose value never changes. */
  once<T extends Dynamic | LaterList>(key: string, make: () => T): T {
    for (let names: Names | undefined = this.known; names; names = names.outside) {
      const found = names.own.get(key);
      if (found) return found as T;
    }
    const made = make();
    this.known.own.set(key, made);
    return made;
  }

  /** A constant list that is made once, when the program starts. */
  table(key: string, elements: () => readonly Expression[]): Expression {
    let found = this.tables.get(key);
    if (!found) {
      found = { name: `table${this.tables.size}`, value: this.make({ kind: "list", elements: elements() }) };
      this.tables.set(key, found);
    }
    return this.name(found.name);
  }

  /** The code that `make` emits, as a block of its own. */
  inside(make: () => void): Statement[] {
    const { block, known } = this;
    this.block = [];
    this.known = { own: new Map(), outside: known };
    try {
      make();
      return this.block;
    } finally {
      this.block = block;
      this.known = known;
    }
  }

  append(statements: readonly Statement[]): void {
    for (const statement of statements) this.block.push(statement);
  }

  /** All of the code, in a function of its own, so that its variables are local ones. */
  program(): readonly Statement[] {
    const main = "_main_program";
    const { block, position } = this;
    const returns = { kind: "none", position } as const;
    return [
      ...[...this.modules].map((module): Statement => ({ kind: "import", module, position })),
      ...[...this.imports].map(
        ([module, names]): Statement => ({
          kind: "from",
          module,
          names: [...names].map(([name, local]) => ({ name, local, position })),
          position,
        }),
      ),
      ...[...this.tables.values()].map(
        ({ name, value }): Statement => ({
          kind: "assign",
          target: this.name(name),
          annotation: undefined,
          value,
          position,
        }),
      ),
      { kind: "function", name: main, parameters: [], returns, body: block, position },
      { kind: "expression", value: this.call(main, []), position },
    ];
  }
}
