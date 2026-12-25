// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The names of a function or a module while it runs at compile time. */
import type { Cells, FunctionObject, Value } from "./values.js";

export class Scope {
  /** What `global` statements of the function name. */
  readonly globals = new Set<string>();
  constructor(
    readonly cells: Cells,
    /** Around a function: where its definition stands. */
    readonly outer: Scope | undefined,
    /** The module's own scope; its own for a module. */
    readonly file: FileScope | undefined,
    /** The function that it belongs to; `class`: the code of a class, whose names its methods do not see. */
    readonly running?: "class" | { readonly callee: FunctionObject; readonly self: Value | undefined },
  ) {}

  get module(): FileScope {
    return this.file ?? (this as unknown as FileScope);
  }

  find(name: string): Value | undefined {
    if (this.globals.has(name)) return this.module.cells.get(name);
    for (let scope: Scope | undefined = this; scope; scope = scope.outer) {
      const value = scope.cells.get(name);
      if (value) return value;
    }
    return undefined;
  }

  /** Where an assignment to `name` goes. */
  target(name: string): Cells {
    return this.globals.has(name) ? this.module.cells : this.cells;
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
  ) {
    super(cells, undefined, undefined);
  }
}
