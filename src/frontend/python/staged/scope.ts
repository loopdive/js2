// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The names of a function or a module while it runs at compile time. */
import { directives } from "../declarations.js";
import type { Node, Statement } from "../syntax.js";
import { raise } from "./errors.js";
import type { Heap } from "./heap.js";
import {
  DictObject,
  Cells,
  type CodeObject,
  type ClosureCell,
  type FunctionObject,
  type ModuleObject,
  type Value,
} from "./values.js";

const unboundLocal = (name: string, at: Node): never =>
  raise("UnboundLocalError", `cannot access local variable '${name}' where it is not associated with a value`, at);

const unboundFree = (name: string, at: Node): never =>
  raise(
    "NameError",
    `cannot access free variable '${name}' where it is not associated with a value in enclosing scope`,
    at,
  );

export class Scope {
  /** The current statement of this frame while it is on the Python stack. */
  statement?: Node;
  code?: CodeObject;
  /** What `global` and `nonlocal` statements of the function name. */
  readonly globals = new Set<string>();
  readonly nonlocals = new Set<string>();
  constructor(
    readonly cells: Cells,
    /** Around a function: where its definition stands. */
    readonly outer: Scope | undefined,
    /** The module's own scope; its own for a module. */
    readonly file: FileScope | undefined,
    /** The function that it belongs to; `class`: the code of a class, whose names its methods do not see. */
    readonly running?:
      | "class"
      | { readonly callee: FunctionObject; readonly self: Value | undefined; readonly discard?: boolean },
    private readonly className = "",
    private readonly aliases?: ReadonlyMap<string, ClosureCell>,
  ) {}

  declare(body: readonly Statement[]): void {
    const declarations = directives(body);
    if (declarations)
      for (const [name, stmt] of declarations) (stmt.kind === "global" ? this.globals : this.nonlocals).add(name);
  }

  private dictionary?: DictObject;
  get locals(): Value {
    return this.namespace;
  }

  get namespace(): DictObject {
    return (this.dictionary ??= new DictObject("dict", this.cells));
  }

  get module(): FileScope {
    return this.file ?? (this as unknown as FileScope);
  }

  find(name: string, at: Node): Value | undefined {
    for (let scope: Scope | undefined = this; scope; scope = scope.outer) {
      if (scope.globals.has(name)) return this.module.cells.get(name);
      const alias = scope.aliases?.get(name);
      if (alias) return alias.bindings.get(alias.key) ?? unboundFree(name, at);
      const value = scope.cells.get(name);
      if (value) return value;
      if (scope.isLocal(name)) return scope === this ? unboundLocal(name, at) : unboundFree(name, at);
    }
    return undefined;
  }

  protected isLocal(name: string): boolean {
    return typeof this.running === "object" && this.running.callee.facts.locals.has(name);
  }

  /** The name of a function or class that is defined here, as Python reports it. */
  qualified(name: string): string {
    if (this.globals.has(name)) return name;
    if (this.running === "class") return `${this.className}.${name}`;
    return this.running ? `${this.running.callee.qualifiedName}.<locals>.${name}` : name;
  }

  private classBinding?: Scope;
  bindClass(type: Value): void {
    this.classBinding?.cells.set("__class__", type);
  }
  /** What functions and comprehensions in it see: not the names of a class. */
  get inside(): Scope {
    return this.running === "class"
      ? (this.classBinding ??= new ClassBinding(new Cells(), this.outer!.inside, this.module))
      : this;
  }

  private captured?: Map<string, ClosureCell>;
  /** A lexical binding survives deletion. All readers of the same slot share its identity. */
  capture(key: string): ClosureCell | undefined {
    if (!this.outer || this.globals.has(key)) return undefined;
    const alias = this.aliases?.get(key);
    if (alias) return alias;
    const existing = this.captured?.get(key);
    if (existing) return existing;
    if (!this.isLocal(key) && (this.running || !this.cells.has(key))) return this.outer.capture(key);
    const cell: ClosureCell = { kind: "cell", bindings: this.cells, key };
    (this.captured ??= new Map()).set(key, cell);
    return cell;
  }

  assign(heap: Heap, name: string, value: Value): void {
    const cell = this.nonlocals.has(name) ? this.outer!.capture(name) : undefined;
    if (cell) heap.set(cell.bindings, cell.key, value);
    else heap.set(this.globals.has(name) ? this.module.cells : this.cells, name, value);
  }

  remove(heap: Heap, name: string): boolean {
    const cell = this.nonlocals.has(name) ? this.outer!.capture(name) : undefined;
    const bindings = cell?.bindings ?? (this.globals.has(name) ? this.module.cells : this.cells);
    const key = cell?.key ?? name;
    if (!bindings.peek(key)) return false;
    heap.delete(bindings, key);
    return true;
  }

  /** The function, class or module whose code this is, also inside of a comprehension. */
  get function(): Scope {
    return this.running || !this.file ? this : this.outer!.function;
  }

  /** The function that runs, also from inside of a comprehension or a lambda in it. */
  get method(): Exclude<Scope["running"], "class"> {
    return typeof this.running === "object" && this.running.callee.owner ? this.running : this.outer?.method;
  }
}

/** A class body does not enclose methods, but all methods share one implicit binding. */
class ClassBinding extends Scope {
  protected override isLocal(name: string): boolean {
    return name === "__class__";
  }
}

export class FileScope extends Scope {
  /** Code compiled in the same globals can have different language features. */
  futureFlags = 0;
  withFlags(flags: number): FileScope {
    if (this.futureFlags === flags) return this;
    const frame = new FileScope(
      this.cells,
      this.fileName,
      this.isLibrary,
      this.packageName,
      this.namespace,
      this.builtinDict,
    );
    frame.futureFlags = flags;
    return frame;
  }
  constructor(
    cells: Cells,
    readonly fileName: string,
    /** It belongs to the compiler: a message names the program's line that called it. */
    readonly isLibrary: boolean,
    /** Where `from .` looks for a module. */
    readonly packageName: string,
    private readonly source?: ModuleObject | DictObject,
    readonly builtinDict?: DictObject,
  ) {
    super(cells, undefined, undefined);
  }
  override get namespace(): DictObject {
    return this.source?.kind === "module" ? this.source.dict : (this.source ?? super.namespace);
  }
}
