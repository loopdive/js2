// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The functions of a program that addresses its memory itself, for the frontends of languages with pointers: a stack
 * for what needs an address, functions that are translated when something calls them, and those of the host.
 */
import { irModuleGlobalRef } from "../ir/abi-bindings.js";
import { AllocSiteRegistry } from "../ir/analysis/alloc-registry.js";
import { IrFunctionBuilder } from "../ir/builder.js";
import { irUnitFuncRef } from "../ir/core/callable-bindings.js";
import type { NumberKind } from "../ir/core/machine-operators.js";
import type { IrValueId } from "../ir/core/nodes.js";
import type { IrFuncRef, IrGlobalRef } from "../ir/core/value-references.js";
import type { TypedIrProgramGlobal } from "../ir/program/input-contracts.js";
import type { HostStub } from "../shared/contracts/host-stub.js";
import { createIrSourceId } from "../shared/contracts/identity-values.js";
import type { IrSourceId, IrUnitId } from "../shared/contracts/ir-identity.js";
import { I32, irTypeOf, isFloat, MachineCode } from "./machine-code.js";
import { type ProgramFunction, type ProgramInput, programInput, sourceUnitId } from "./program-input.js";

/** The stack lies below the data and grows down, so that one that is too deep leaves the memory. */
export const STACK_SIZE = 8 << 20;
/** The stack pointer is a multiple of it. */
export const STACK_ALIGNMENT = 16;
/** The variable that holds it. A program without a frame in the memory has none. */
export const STACK_POINTER = "stack pointer";

/** The access that reads a number of the kind as it is. */

export interface DataSegment {
  readonly offset: number;
  readonly bytes: Uint8Array;
}

export interface Signature {
  readonly parameters: readonly NumberKind[];
  readonly result: NumberKind | undefined;
}

interface NewFunction {
  readonly name: string;
  readonly position: ProgramFunction["position"];
  readonly result: NumberKind | undefined;
  readonly exported?: boolean;
  /** A dispatch function depends on the addresses taken during ordinary lowering. */
  readonly deferred?: boolean;
}

/** Its code is there once the module is translated. */
type PlacedFunction = Omit<ProgramFunction, "code"> & { code?: ProgramFunction["code"] };

/** The program that a module is in, which can have functions of another language beside it. */
export interface ModuleHome {
  readonly sourceId: IrSourceId;
  /** The function that starts the program. */
  readonly start: ProgramFunction["id"];
  readonly allocations: AllocSiteRegistry;
  /** The unit of the inventory that owns the module's variables, and the first ordinal that is free for one. */
  readonly storageOwner: IrUnitId;
  readonly firstGlobal: number;
  /** The identity of the module's function with that place in its list. */
  unitId(ordinal: number): IrUnitId;
}

/** That of a module that is the whole program. */
export function wholeProgramHome(fileName: string): ModuleHome {
  const sourceId = createIrSourceId({ kind: "entry", order: 0, sourceKey: fileName });
  const start = { unitId: sourceUnitId(sourceId, "module-init", 0), name: "<start>" };
  return {
    sourceId,
    start,
    storageOwner: start.unitId,
    firstGlobal: 0,
    allocations: new AllocSiteRegistry(),
    unitId: (ordinal) => sourceUnitId(sourceId, "top-level-function", ordinal),
  };
}

export abstract class AddressedModule {
  readonly hosts: HostStub[] = [];
  /** The address behind the frame of the function that runs. */
  readonly stackPointer: IrGlobalRef;
  readonly globals: readonly TypedIrProgramGlobal[];
  private readonly made: PlacedFunction[] = [];
  private readonly waiting: (() => void)[] = [];

  constructor(private readonly home: ModuleHome) {
    const { sourceId, storageOwner, firstGlobal } = home;
    this.stackPointer = irModuleGlobalRef(sourceId, firstGlobal, STACK_POINTER);
    this.globals = [
      {
        binding: { globalRef: this.stackPointer, tdzGlobalRef: null, type: I32 },
        identity: { sourceId, storageOwnerUnitId: storageOwner },
      },
    ];
  }

  /** What the program does before it calls one of the functions. */
  begin(builder: IrFunctionBuilder): void {
    builder.emitGlobalSet(this.stackPointer, builder.emitConst({ kind: "i32", value: STACK_SIZE }, I32));
  }

  /** Translates the functions that were asked for, with all that they call. */
  finish(): void {
    for (let next = this.waiting.pop(); next; next = this.waiting.pop()) next();
  }

  /** They have their code once `finish` has run. */
  get functions(): readonly ProgramFunction[] {
    return this.made as readonly ProgramFunction[];
  }

  /** The program that does what `write` writes, with everything that this can reach. */
  protected startingWith(
    fileName: string,
    position: ProgramFunction["position"],
    write: (builder: IrFunctionBuilder) => void,
  ): ProgramInput {
    const { sourceId, start, allocations } = this.home;
    const builder = new IrFunctionBuilder(start, [], false, allocations);
    builder.openBlock();
    this.begin(builder);
    write(builder);
    builder.terminate({ kind: "return", values: [] });
    this.finish();
    return programInput({
      sourceId,
      fileName,
      start: { id: start, position, exported: false, code: builder.finish() },
      functions: this.functions,
      globals: this.globals,
      allocations,
    });
  }

  /** A function that can be called at once. `write` writes it later, so that functions can call each other. */
  protected placeFunction(
    { name, position, result, exported = false, deferred = false }: NewFunction,
    write: (builder: IrFunctionBuilder) => void,
  ): IrFuncRef {
    const id = { unitId: this.home.unitId(this.made.length), name };
    const placed: PlacedFunction = { id, position, exported };
    this.made.push(placed);
    const lower = () => {
      const builder = new IrFunctionBuilder(id, result ? [irTypeOf(result)] : [], false, this.home.allocations);
      write(builder);
      placed.code = builder.finish();
    };
    if (deferred) this.waiting.unshift(lower);
    else this.waiting.push(lower);
    return irUnitFuncRef(id);
  }

  /**
   * A function that the host's takes the place of in the finished module. Its body is one that no caller learns
   * anything from: raw instructions are not looked at, and the result is read from the memory.
   */
  protected placeHost(
    { host, name, from }: HostStub,
    { parameters, result }: Signature,
    position: ProgramFunction["position"],
  ): IrFuncRef {
    this.hosts.push({ name, host, from });
    return this.placeFunction({ name, position, result }, (builder) => {
      parameters.forEach((kind, index) => builder.addParam(`arg${index}`, irTypeOf(kind)));
      builder.openBlock();
      builder.emitRawWasm([{ op: "nop" }], 0);
      const values = result
        ? [anyNumber(new MachineCode(builder), builder.emitGlobalGet(this.stackPointer, I32), result)]
        : [];
      builder.terminate({ kind: "return", values });
    });
  }
}

/** The bits of `word` as a number of that kind: about a float converted from it, one could learn that it is whole. */
function anyNumber(code: MachineCode, word: IrValueId, kind: NumberKind): IrValueId {
  if (!isFloat(kind)) return code.changedKind(word, "i32", kind, true);
  const bits = code.changedKind(word, "i32", "i64", true);
  return code.changedKind(code.unary("f64.reinterpret_i64", bits, "f64"), "f64", kind, true);
}
