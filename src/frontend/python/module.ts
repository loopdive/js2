// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The names a module defines: its functions and its variables. */
import type { IrFuncRef, IrGlobalRef } from "../../ir/core/value-references.js";
import { refuse } from "./diagnostics.js";
import type { Expression, FunctionDefinition, Statement } from "./syntax.js";
import { annotatedResult, annotatedType, type ResultType, type ValueType } from "./types.js";

export interface PythonFunction {
  readonly definition: FunctionDefinition;
  readonly ref: IrFuncRef;
  readonly parameters: readonly ValueType[];
  readonly returns: ResultType;
  /** The names of the module that the body needs: they have to be bound whenever the function is called. */
  readonly needs: Set<string>;
}

export interface ModuleVariable {
  readonly type: ValueType;
  readonly ref: IrGlobalRef;
}

/** Who gives functions and variables their place in the program. */
export interface ModuleStorage {
  functionRef(
    module: PythonModule,
    definition: FunctionDefinition,
    parameters: readonly ValueType[],
    returns: ResultType,
  ): IrFuncRef;
  variableRef(module: PythonModule, name: string, type: ValueType): IrGlobalRef;
}

export class PythonModule {
  /** The library modules it imports, by name. */
  readonly imports: ReadonlySet<string>;
  private readonly definitions = new Map<string, FunctionDefinition>();
  private readonly functions = new Map<string, PythonFunction>();
  private readonly variables = new Map<string, ModuleVariable>();

  constructor(
    statements: readonly Statement[],
    private readonly storage: ModuleStorage,
    /** The support code of the frontend itself, which may use the operations of the runtime (`runtime-calls.ts`). */
    readonly isPrelude: boolean,
  ) {
    this.imports = new Set(statements.flatMap((statement) => (statement.kind === "import" ? statement.module : [])));
    for (const statement of statements)
      if (statement.kind === "function") {
        if (this.definitions.has(statement.name)) refuse(`'${statement.name}' is defined twice`, statement);
        this.definitions.set(statement.name, statement);
      }
  }

  get functionNames(): Iterable<string> {
    return this.definitions.keys();
  }

  /** The function `name`, which becomes a part of the program when it is first asked for. */
  function(name: string): PythonFunction | undefined {
    const definition = this.definitions.get(name);
    if (!definition) return undefined;
    let found = this.functions.get(name);
    if (!found) {
      const parameters = definition.parameters.map(({ annotation }) => annotatedType(annotation));
      const returns = definition.returns ? annotatedResult(definition.returns) : "None";
      const ref = this.storage.functionRef(this, definition, parameters, returns);
      found = { definition, ref, parameters, returns, needs: new Set() };
      this.functions.set(name, found);
    }
    return found;
  }

  variable(name: string): ModuleVariable | undefined {
    return this.variables.get(name);
  }

  defineVariable(name: string, type: ValueType, at: Pick<Expression, "position">): ModuleVariable {
    if (this.definitions.has(name)) refuse(`'${name}' is a function and a variable`, at);
    const variable = { type, ref: this.storage.variableRef(this, name, type) };
    this.variables.set(name, variable);
    return variable;
  }

  /** The first name that calling `name` needs, by itself or through what it calls, and that `bound` lacks. */
  unboundFor(name: string, bound: ReadonlySet<string>): string | undefined {
    const seen = new Set([name]);
    for (const needed of seen) {
      if (!bound.has(needed)) return needed;
      for (const next of this.functions.get(needed)?.needs ?? []) seen.add(next);
    }
    return undefined;
  }
}
