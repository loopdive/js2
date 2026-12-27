// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The functions and variables of a C program and of the library it uses, each of which is made when it is asked for. */
import type { NumberKind } from "../../ir/core/machine-operators.js";
import type { IrFuncRef } from "../../ir/core/value-references.js";
import { PYTORCH } from "../../shared/contracts/compiled-functions.js";
import { WEBGPU_KERNEL_HOST } from "../../shared/contracts/webgpu-kernels-abi.js";
import { AddressedModule, type DataSegment, type ModuleHome } from "../addressed-module.js";
import type { ProgramInput } from "../program-input.js";
import { refuse } from "./diagnostics.js";
import { lowerFunction } from "./lower-function.js";
import type { PlacedVariable } from "./static-addresses.js";
import { StaticData } from "./static-data.js";
import type { FunctionDefinition, Node, TranslationUnit, Variable } from "./syntax.js";
import { type FunctionType, isScalar, kindOf } from "./types.js";

/** What the names of the functions begin with that come from outside of the C program, and where from. */
const HOSTS = [
  { prefix: "__wasi_", from: "wasi_snapshot_preview1" },
  { prefix: "__webgpu_", from: WEBGPU_KERNEL_HOST },
  { prefix: "__pytorch_", from: PYTORCH },
  { prefix: "__embedder_", from: "env" },
];
/** The library's function that a program begins with. */
const START = "__start";

export interface CallableFunction {
  readonly type: FunctionType;
  readonly ref: IrFuncRef;
}

interface FoundFunction {
  readonly definition: FunctionDefinition;
  readonly unit: TranslationUnit;
}

export class CModule extends AddressedModule {
  readonly data = new StaticData();
  private readonly callables = new Map<FunctionDefinition, CallableFunction>();
  private readonly variables = new Map<Variable, PlacedVariable>();

  /** The first unit is the program, whose functions replace those of the same names in the library behind it. */
  constructor(
    private readonly units: readonly TranslationUnit[],
    home: ModuleHome,
  ) {
    super(home);
  }

  /** The program of the file that `at` is in, with everything that it can reach. */
  translate(fileName: string, at: Node): ProgramInput {
    return this.startingWith(fileName, at.position, (builder) => {
      builder.emitCall(this.function(START, this.units[0]!, at).ref, [], null);
    });
  }

  get segments(): readonly DataSegment[] {
    return this.data.contents;
  }

  /** The type of a function that `unit` can call; undefined for a name that is none. */
  functionType(name: string, unit: TranslationUnit): FunctionType | undefined {
    return this.definition(name, unit)?.definition.type;
  }

  function(name: string, unit: TranslationUnit, at: Node): CallableFunction {
    const found = this.definition(name, unit);
    if (!found) refuse(`the function ${name} is not declared`, at);
    const { definition } = found;
    let callable = this.callables.get(definition);
    if (!callable) {
      const host = HOSTS.find(({ prefix }) => name.startsWith(prefix));
      const ref = host ? this.host(definition, host) : this.placed(found, at);
      callable = { type: definition.type, ref };
      this.callables.set(definition, callable);
    }
    return callable;
  }

  variable(name: string, unit: TranslationUnit): PlacedVariable | undefined {
    for (const { variables } of [unit, ...this.units]) {
      const variable = variables.get(name);
      if (variable && variable.storage !== "extern") return this.place(variable, unit);
    }
    return undefined;
  }

  /** The variable is outside of functions, or `static` in one. */
  place(variable: Variable, unit: TranslationUnit): PlacedVariable {
    let known = this.variables.get(variable);
    if (!known) {
      this.data.variable(
        variable,
        (name) => this.variable(name, unit),
        (placed) => {
          known = placed;
          this.variables.set(variable, placed);
        },
      );
    }
    return known!;
  }

  /** The function with that name that `unit` sees, with its body where one has it. */
  private definition(name: string, unit: TranslationUnit): FoundFunction | undefined {
    const seen = [unit, ...this.units].flatMap((from) => {
      const definition = from.functions.get(name);
      return definition ? [{ definition, unit: from }] : [];
    });
    return seen.find(({ definition }) => definition.body) ?? seen[0];
  }

  private placed({ definition, unit }: FoundFunction, at: Node): IrFuncRef {
    const { name, type, position, body } = definition;
    if (!body) refuse(`the function ${name} is declared, but the library does not have it`, at);
    return this.placeFunction({ name, position, result: resultOf(type) }, (builder) =>
      lowerFunction(this, unit, definition, builder),
    );
  }

  private host(definition: FunctionDefinition, { prefix, from }: (typeof HOSTS)[number]): IrFuncRef {
    const { name, type, position } = definition;
    const parameters = type.parameters.map((parameter) => {
      if (!isScalar(parameter)) refuse("a function of the host takes numbers only", definition);
      return kindOf(parameter);
    });
    return this.placeHost(
      { host: name.slice(prefix.length), name, from },
      { parameters, result: resultOf(type) },
      position,
    );
  }
}

/** One that is no number is written to an address, which is the result. */
function resultOf({ returns }: FunctionType): NumberKind | undefined {
  if (returns.kind === "void") return undefined;
  return isScalar(returns) ? kindOf(returns) : "i32";
}
