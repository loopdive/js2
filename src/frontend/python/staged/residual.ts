// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The program that is left: what could not be done at compile time, in the typed Python that this frontend translates. */
import type { PythonPosition } from "../diagnostics.js";
import type { Annotation, Expression, Node, Statement } from "../syntax.js";
import type { Dynamic, Scalar } from "./values.js";

type Unplaced<T> = T extends Node ? Omit<T, "position"> : never;

/** The variables of a block, and those of the blocks around it. */
interface Names {
  readonly own: Map<string, Dynamic>;
  readonly outside?: Names;
}

export class Residual {
  /** Where the evaluated program is. */
  position: PythonPosition = { line: 1, column: 1 };
  /** The kernels that may be called. */
  readonly kernels = new Set<string>();
  /** The variables with the address of memory that was free before. */
  readonly allocated = new Set<string>();
  /** The variables of loops that count from 0 upwards, with what they stay below. */
  readonly counting = new Map<string, number>();
  /** The items that are surely there. */
  readonly found = new WeakSet<object>();
  /** What each module that is no Python has to give: the names of its functions in the program that is left. */
  private readonly foreign = new Map<string, Map<string, string>>();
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

  of(value: Scalar | Dynamic): Expression {
    if (value.kind === "dynamic") return this.name(value.name);
    if (value.kind === "bool") return this.make({ kind: "bool", value: value.value });
    if (value.kind === "str") return this.make({ kind: "str", value: value.value });
    const { kind, value: number } = value;
    const isNegative = number < 0 || Object.is(number, -0);
    const size = this.make({ kind, value: isNegative ? -number : number });
    return isNegative ? this.make({ kind: "negate", operand: size }) : size;
  }

  call(name: string, args: readonly Expression[]): Expression {
    return this.make({ kind: "call", callee: this.name(name), args, keywords: [] });
  }

  fresh<T extends Dynamic["type"]>(type: T): Dynamic & { readonly type: T } {
    return { kind: "dynamic", type, name: `t${++this.count}` };
  }

  /** The number of the newest variable. */
  get newest(): number {
    return this.count;
  }

  isNewer({ name }: Dynamic, than: number | Dynamic): boolean {
    return Number(name.slice(1)) > (typeof than === "number" ? than : Number(than.name.slice(1)));
  }

  assign({ name }: Dynamic, value: Expression): void {
    this.emit({ kind: "assign", target: this.name(name), annotation: undefined, value });
  }

  /** A new variable with the value of `expression`. */
  hold<T extends Dynamic["type"]>(type: T, expression: Expression, as?: Annotation): Dynamic & { readonly type: T } {
    const variable = this.fresh(type);
    const { position } = this;
    const element = /^list\[(\w+)\]$/.exec(type)?.[1];
    // An empty list does not say what it is a list of.
    const annotation: Annotation | undefined =
      as ?? (element ? { kind: "list", element: { kind: "name", name: element, position }, position } : undefined);
    this.emit({ kind: "assign", target: this.of(variable), annotation, value: expression });
    return variable;
  }

  /** The variable for `key`, which names an expression whose value never changes. */
  once(key: string, make: () => Dynamic): Dynamic {
    for (let names: Names | undefined = this.known; names; names = names.outside) {
      const found = names.own.get(key);
      if (found) return found;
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

  /** The function `name` of a module that is no Python. */
  foreignName(module: string, name: string): string {
    const names = this.foreign.get(module) ?? new Map<string, string>();
    this.foreign.set(module, names);
    const local = `${module.replaceAll(".", "_")}_${name}`;
    names.set(name, local);
    return local;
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
    const kernels = new Map([...this.kernels].map((name) => [name, name]));
    const imported = [...(kernels.size > 0 ? [["_kernels", kernels] as const] : []), ...this.foreign];
    return [
      ...imported.map(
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
