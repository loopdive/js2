// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The functions and variables of a C program and of the library it uses, each of which is made when it is asked for. */
import { irModuleGlobalRef } from "../../ir/abi-bindings.js";
import type { AllocSiteRegistry } from "../../ir/analysis/alloc-registry.js";
import { IrFunctionBuilder } from "../../ir/builder.js";
import { irUnitFuncRef } from "../../ir/core/callable-bindings.js";
import type { IrFuncRef, IrGlobalRef } from "../../ir/core/value-references.js";
import type { TypedIrProgramGlobal } from "../../ir/program/input-contracts.js";
import type { IrSourceId, IrUnitId } from "../../shared/contracts/ir-identity.js";
import type { ProgramFunction } from "../program-input.js";
import { irTypeOf } from "./code.js";
import { refuse } from "./diagnostics.js";
import { lowerFunction } from "./lower-function.js";
import type { PlacedVariable } from "./static-addresses.js";
import { type DataSegment, STACK_SIZE, StaticData } from "./static-data.js";
import type { FunctionDefinition, Node, TranslationUnit, Variable } from "./syntax.js";
import { type FunctionType, isScalar, kindOf } from "./types.js";

/** What the names of the functions begin with that the host of the program provides. */
const HOST = "__wasi_";
/** The library's function that a program begins with. */
const START = "__start";
const I32 = irTypeOf("i32");

export interface ModuleHome {
  readonly sourceId: IrSourceId;
  /** The function that starts the program. */
  readonly start: ProgramFunction["id"];
  readonly allocations: AllocSiteRegistry;
  unitId(ordinal: number): IrUnitId;
}

export interface CallableFunction {
  readonly type: FunctionType;
  readonly ref: IrFuncRef;
}

export interface HostStub {
  /** The name of the function in the module, and that of the host's. */
  readonly name: string;
  readonly host: string;
}

/** Its code is there once the module is translated. */
type PlacedFunction = Omit<ProgramFunction, "code"> & { code?: ProgramFunction["code"] };

export class CModule {
  private readonly made: PlacedFunction[] = [];
  readonly globals: TypedIrProgramGlobal[] = [];
  readonly hosts: HostStub[] = [];
  readonly data = new StaticData();
  /** The address behind the frame of the function that runs. */
  readonly stackPointer: IrGlobalRef;
  private readonly placed = new Map<FunctionDefinition, CallableFunction>();
  private readonly variables = new Map<Variable, PlacedVariable>();
  private readonly waiting: (() => void)[] = [];

  /** The first unit is the program, whose functions replace those of the same names in the library behind it. */
  constructor(
    private readonly units: readonly TranslationUnit[],
    private readonly home: ModuleHome,
  ) {
    this.stackPointer = this.global("stack pointer");
  }

  /** Translates everything that the program can reach, and answers the function that starts it. */
  translate(at: Node): ProgramFunction {
    const { start, allocations } = this.home;
    const builder = new IrFunctionBuilder(start, [], false, allocations);
    builder.openBlock();
    this.begin(builder);
    const { ref } = this.function(START, this.units[0]!, at);
    builder.emitCall(ref, [], null);
    builder.terminate({ kind: "return", values: [] });
    this.finish();
    return { id: start, position: at.position, exported: false, code: builder.finish() };
  }

  /** What the program does before it calls one of the functions. */
  begin(builder: IrFunctionBuilder): void {
    builder.emitGlobalSet(this.stackPointer, builder.emitConst({ kind: "i32", value: STACK_SIZE }, I32));
  }

  /** Translates the functions that were asked for, with all that they call. */
  finish(): void {
    for (let next = this.waiting.pop(); next; next = this.waiting.pop()) next();
  }

  get functions(): readonly ProgramFunction[] {
    return this.made as readonly ProgramFunction[];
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
    let callable = this.placed.get(definition);
    if (!callable) {
      const isHost = name.startsWith(HOST);
      if (!definition.body && !isHost) refuse(`the function ${name} is declared, but the library does not have it`, at);
      const id = { unitId: this.home.unitId(this.made.length), name };
      callable = { type: definition.type, ref: irUnitFuncRef(id) };
      this.placed.set(definition, callable);
      const { position } = definition;
      const placed: PlacedFunction = { id, position, exported: false };
      this.made.push(placed);
      if (isHost) placed.code = this.hostStub(id, definition);
      else
        this.waiting.push(() => {
          placed.code = lowerFunction(this, found.unit, definition, this.builder(id, definition));
        });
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
  private definition(
    name: string,
    unit: TranslationUnit,
  ): { readonly definition: FunctionDefinition; readonly unit: TranslationUnit } | undefined {
    const seen = [unit, ...this.units].flatMap((from) => {
      const definition = from.functions.get(name);
      return definition ? [{ definition, unit: from }] : [];
    });
    return seen.find(({ definition }) => definition.body) ?? seen[0];
  }

  private builder(id: ProgramFunction["id"], { type: { returns } }: FunctionDefinition): IrFunctionBuilder {
    const results = returns.kind === "void" ? [] : [irTypeOf(isScalar(returns) ? kindOf(returns) : "i32")];
    return new IrFunctionBuilder(id, results, false, this.home.allocations);
  }

  private global(name: string): IrGlobalRef {
    const { sourceId, start } = this.home;
    const globalRef = irModuleGlobalRef(sourceId, this.globals.length, name);
    this.globals.push({
      binding: { globalRef, tdzGlobalRef: null, type: I32 },
      identity: { sourceId, storageOwnerUnitId: start.unitId },
    });
    return globalRef;
  }

  /**
   * A function that the host's takes the place of in the finished module. Its body is one that no caller learns
   * anything from: raw instructions are not looked at, and the result is read from a variable.
   */
  private hostStub(id: ProgramFunction["id"], definition: FunctionDefinition): ProgramFunction["code"] {
    this.hosts.push({ name: id.name, host: id.name.slice(HOST.length) });
    const builder = this.builder(id, definition);
    const { returns, parameters } = definition.type;
    parameters.forEach((type, index) => {
      if (!isScalar(type)) refuse("a function of the host takes numbers only", definition);
      builder.addParam(`arg${index}`, irTypeOf(kindOf(type)));
    });
    builder.openBlock();
    builder.emitRawWasm([{ op: "nop" }], 0);
    const values = returns.kind === "void" ? [] : [builder.emitGlobalGet(this.stackPointer, I32)];
    builder.terminate({ kind: "return", values });
    return builder.finish();
  }
}
