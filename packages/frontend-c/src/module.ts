// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The functions and variables of a C program and of the library it uses, each of which is made when it is asked for. */
import type { NumberKind } from "@loopdive/js2-core/ir/core/machine-operators.js";
import type { IrFuncRef } from "@loopdive/js2-core/ir/core/value-references.js";
import { PYTORCH } from "@loopdive/js2-core/shared/contracts/compiled-functions.js";
import { WEBGPU_KERNEL_HOST } from "@loopdive/js2-core/shared/contracts/webgpu-kernels-abi.js";
import { AddressedModule, type DataSegment, type ModuleHome } from "@loopdive/js2-core/frontend/addressed-module.js";
import type { ProgramInput } from "@loopdive/js2-core/frontend/program-input.js";
import { refuse } from "./diagnostics.js";
import { addParameters, lowerFunction } from "./lower-function.js";
import type { PlacedVariable } from "./static-addresses.js";
import { I32, irTypeOf } from "@loopdive/js2-core/frontend/machine-code.js";
import { Code } from "./code.js";
import { StaticData } from "./static-data.js";
import type { FunctionDefinition, Node, TranslationUnit, Variable } from "./syntax.js";
import { type FunctionType, isScalar, kindOf } from "./types.js";

/** What the names of the functions begin with that come from outside of the C program, and where from. */
export const HOSTS = [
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
  private readonly addresses = new Map<IrFuncRef, number>();
  private readonly targets: CallableFunction[] = [];
  private readonly dispatchers = new Map<string, IrFuncRef>();
  private readonly exported = new Set<FunctionDefinition>();
  private readonly variables = new Map<Variable, PlacedVariable>();

  /** The first unit is the program, whose functions replace those of the same names in the library behind it. */
  constructor(
    private readonly units: readonly TranslationUnit[],
    home: ModuleHome,
    private readonly services: readonly (typeof HOSTS)[number][] = HOSTS,
  ) {
    super(home);
  }

  /** The program of the file that `at` is in, with everything that it can reach. */
  translate(fileName: string, at: Node, exports?: readonly string[]): ProgramInput {
    return this.startingWith(fileName, at.position, (builder) => {
      if (!exports) builder.emitCall(this.function(START, this.units[0]!, at).ref, [], null);
      else
        for (const name of exports) {
          if (name === "memory" || name === "_start") refuse(`reserved export ${name}`, at);
          const found = this.definition(name, this.units[0]!);
          if (!found?.definition.body) refuse(`cannot export undefined function ${name}`, at);
          if (this.exported.has(found.definition)) refuse(`duplicate export ${name}`, at);
          this.exported.add(found.definition);
          this.function(name, found.unit, at);
        }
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
      const host = this.services.find(({ prefix }) => name.startsWith(prefix));
      const ref = host ? this.host(definition, host) : this.placed(found, at);
      callable = { type: definition.type, ref };
      this.callables.set(definition, callable);
    }
    return callable;
  }

  /** Function pointers are nonzero indices, shared by every translation unit. */
  functionAddress(name: string, unit: TranslationUnit, at: Node): PlacedVariable | undefined {
    if (!this.functionType(name, unit)) return undefined;
    const target = this.function(name, unit, at);
    let address = this.addresses.get(target.ref);
    if (address === undefined) {
      address = this.targets.push(target);
      this.addresses.set(target.ref, address);
    }
    return { type: target.type, address };
  }

  /** Delay building the typed dispatch until all reachable functions and
   * global initializers have registered their address-taken functions. */
  dispatcher(type: FunctionType, at: Node): IrFuncRef {
    const key = signature(type);
    const known = this.dispatchers.get(key);
    if (known) return known;
    const result = resultOf(type);
    const ref = this.placeFunction(
      { name: "<indirect " + key + ">", position: at.position, result, deferred: true },
      (builder) => {
        const code = new Code(builder);
        const pointer = builder.addParam("target", I32);
        const { destination, given: args, rest } = addParameters(builder, type);
        if (destination !== undefined) args.unshift(destination);
        if (rest !== undefined) args.push(rest);
        builder.openBlock();
        this.targets.forEach((target, i) => {
          if (signature(target.type) !== key) return;
          const cond = code.words("i32.eq", pointer, code.word(i + 1));
          const then = code.inside(() => {
            if (result) builder.emitEarlyReturn(builder.emitCall(target.ref, args, irTypeOf(result)));
            else {
              builder.emitCall(target.ref, args, null);
              builder.emitEarlyReturn(null);
            }
          });
          builder.emitIfStmt({ cond, then, else: [] });
        });
        builder.terminate({ kind: "unreachable" });
      },
    );
    this.dispatchers.set(key, ref);
    return ref;
  }

  variable(name: string, unit: TranslationUnit): PlacedVariable | undefined {
    for (const from of [unit, ...this.units]) {
      if (from !== unit && from.internal.has(name)) continue;
      const variable = from.variables.get(name);
      if (variable && variable.storage !== "extern") return this.place(variable, from);
    }
    return undefined;
  }

  /** The variable is outside of functions, or `static` in one. */
  place(variable: Variable, unit: TranslationUnit): PlacedVariable {
    let known = this.variables.get(variable);
    if (!known) {
      this.data.variable(
        variable,
        (name) => this.variable(name, unit) ?? this.functionAddress(name, unit, variable),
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
      if (from !== unit && (unit.internal.has(name) || from.internal.has(name))) return [];
      const definition = from.functions.get(name);
      return definition ? [{ definition, unit: from }] : [];
    });
    return seen.find(({ definition }) => definition.body) ?? seen[0];
  }

  private placed({ definition, unit }: FoundFunction, at: Node): IrFuncRef {
    const { name, type, position, body } = definition;
    if (!body) refuse(`the function ${name} is declared, but the library does not have it`, at);
    return this.placeFunction(
      { name, position, result: resultOf(type), exported: this.exported.has(definition) },
      (builder) => lowerFunction(this, unit, definition, builder),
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

/** Struct results are written to the hidden first argument. */
function resultOf({ returns }: FunctionType): NumberKind | undefined {
  return isScalar(returns) ? kindOf(returns) : undefined;
}

function signature({ parameters, returns, variadic }: FunctionType): string {
  const part = (type: FunctionType["returns"]) =>
    isScalar(type) ? kindOf(type) : type.kind === "struct" ? "record" + type.size : type.kind;
  return part(returns) + "(" + parameters.map(part).join(",") + (variadic ? "..." : "") + ")";
}
