// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * What Python code asks of the TypeScript it imports: an *exit* is a function of the facade that Python calls. It is the
 * counterpart of an entry.
 */
import type { FunctionSignature } from "../module.js";
import type { Foreign } from "../syntax.js";
import type { ResultType, ValueType } from "../types.js";

export interface Exit extends Foreign {
  readonly name: string;
  readonly parameters: readonly ValueType[];
  readonly returns: ResultType;
}

export class Exits {
  private readonly made: Exit[] = [];

  get all(): readonly Exit[] {
    return this.made;
  }

  /** The exit for a function that is no Python; `__init__` makes the instance too. */
  add({ definition, parameters, returns, receiver }: FunctionSignature): Exit {
    const makes = definition.name === "__init__";
    const exit = {
      ...(definition.foreign as Foreign),
      name: `$x${this.made.length}`,
      parameters: makes ? parameters.slice(1) : parameters,
      returns: makes ? receiver! : returns,
    };
    this.made.push(exit);
    return exit;
  }
}
