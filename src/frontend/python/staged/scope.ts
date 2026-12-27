// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The names of a function or a module while it runs at compile time. */
import type { Node } from "../syntax.js";
import { raise } from "./errors.js";
import type { Cells, FunctionObject, Value } from "./values.js";

const unboundLocal = (name: string, at: Node): never =>
  raise("UnboundLocalError", `cannot access local variable '${name}' where it is not associated with a value`, at);

const unboundFree = (name: string, at: Node): never =>
  raise(
    "NameError",
    `cannot access free variable '${name}' where it is not associated with a value in enclosing scope`,
    at,
  );

export class Scope {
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
    readonly running?: "class" | { readonly callee: FunctionObject; readonly self: Value | undefined },
    private readonly className = "",
  ) {}

  get module(): FileScope {
    return this.file ?? (this as unknown as FileScope);
  }

  find(name: string, at: Node): Value | undefined {
    for (let scope: Scope | undefined = this; scope; scope = scope.outer) {
      if (scope.globals.has(name)) return this.module.cells.get(name);
      const value = scope.cells.get(name);
      if (value) return value;
      if (scope.isLocal(name)) return scope === this ? unboundLocal(name, at) : unboundFree(name, at);
    }
    return undefined;
  }

  private isLocal(name: string): boolean {
    return typeof this.running === "object" && this.running.callee.facts.locals.has(name);
  }

  /** The name of a function or class that is defined here, as Python reports it. */
  qualified(name: string): string {
    if (this.running === "class") return `${this.className}.${name}`;
    return this.running ? `${this.running.callee.qualifiedName}.<locals>.${name}` : name;
  }

  /** What functions and comprehensions in it see: not the names of a class. */
  get inside(): Scope {
    return this.running === "class" ? this.outer! : this;
  }

  /** Where an assignment to `name` goes. */
  target(name: string): Cells {
    if (this.globals.has(name)) return this.module.cells;
    return this.nonlocals.has(name) ? this.outer!.around(name)!.target(name) : this.cells;
  }

  /** The innermost function from here on that has a variable `name`. */
  around(name: string): Scope | undefined {
    const isHere = this.isLocal(name) || (this.function === this && this.cells.has(name));
    return isHere ? this : this.outer?.around(name);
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

export class FileScope extends Scope {
  constructor(
    cells: Cells,
    readonly fileName: string,
    /** It belongs to the compiler: a message names the program's line that called it. */
    readonly isLibrary: boolean,
    /** Where `from .` looks for a module. */
    readonly packageName: string,
  ) {
    super(cells, undefined, undefined);
  }
}
