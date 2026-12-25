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
import { irVal } from "../ir/core/types.js";
import type { IrFuncRef, IrGlobalRef } from "../ir/core/value-references.js";
import { createIrSourceId } from "../shared/contracts/identity-values.js";
import type { IrSourceId } from "../shared/contracts/ir-identity.js";
import { type ProgramFunction, type ProgramInput, programInput, sourceUnitId } from "./program-input.js";

/** The stack lies below the data and grows down, so that one that is too deep leaves the memory. */
export const STACK_SIZE = 8 << 20;

export interface DataSegment {
  readonly offset: number;
  readonly bytes: Uint8Array;
}

export interface Signature {
  readonly parameters: readonly NumberKind[];
  readonly result: NumberKind | undefined;
}

export interface HostStub {
  /** The name of the function in the module, and that of the host's. */
  readonly name: string;
  readonly host: string;
  /** Where the host has it, if not in WASI. */
  readonly module?: string;
}

interface NewFunction {
  readonly name: string;
  readonly position: ProgramFunction["position"];
  readonly result: NumberKind | undefined;
  readonly exported?: boolean;
}

/** Its code is there once the module is translated. */
type PlacedFunction = Omit<ProgramFunction, "code"> & { code?: ProgramFunction["code"] };

export const irTypeOf = (kind: NumberKind) => irVal({ kind });
const I32 = irTypeOf("i32");
const START = "<start>";

export abstract class AddressedModule {
  readonly hosts: HostStub[] = [];
  /** The address behind the frame of the function that runs. */
  readonly stackPointer: IrGlobalRef;
  private readonly sourceId: IrSourceId;
  private readonly allocations = new AllocSiteRegistry();
  private readonly made: PlacedFunction[] = [];
  private readonly waiting: (() => void)[] = [];

  constructor(private readonly fileName: string) {
    this.sourceId = createIrSourceId({ kind: "entry", order: 0, sourceKey: fileName });
    this.stackPointer = irModuleGlobalRef(this.sourceId, 0, "stack pointer");
  }

  /** The program that does what `write` writes, with everything that this can reach. */
  protected startingWith(
    position: ProgramFunction["position"],
    write: (builder: IrFunctionBuilder) => void,
  ): ProgramInput {
    const { sourceId, fileName, allocations, stackPointer } = this;
    const id = { unitId: sourceUnitId(sourceId, "module-init", 0), name: START };
    const builder = new IrFunctionBuilder(id, [], false, allocations);
    builder.openBlock();
    builder.emitGlobalSet(stackPointer, builder.emitConst({ kind: "i32", value: STACK_SIZE }, I32));
    write(builder);
    builder.terminate({ kind: "return", values: [] });
    for (let next = this.waiting.pop(); next; next = this.waiting.pop()) next();
    return programInput({
      sourceId,
      fileName,
      start: { id, position, exported: false, code: builder.finish() },
      functions: this.made as readonly ProgramFunction[],
      globals: [
        {
          binding: { globalRef: stackPointer, tdzGlobalRef: null, type: I32 },
          identity: { sourceId, storageOwnerUnitId: id.unitId },
        },
      ],
      allocations,
    });
  }

  /** A function that can be called at once. `write` writes it later, so that functions can call each other. */
  protected placeFunction(
    { name, position, result, exported = false }: NewFunction,
    write: (builder: IrFunctionBuilder) => void,
  ): IrFuncRef {
    const id = { unitId: sourceUnitId(this.sourceId, "top-level-function", this.made.length), name };
    const placed: PlacedFunction = { id, position, exported };
    this.made.push(placed);
    this.waiting.push(() => {
      const builder = new IrFunctionBuilder(id, result ? [irTypeOf(result)] : [], false, this.allocations);
      write(builder);
      placed.code = builder.finish();
    });
    return irUnitFuncRef(id);
  }

  /**
   * A function that the host's takes the place of in the finished module. Its body is one that no caller learns
   * anything from: raw instructions are not looked at, and the result is read from a variable.
   */
  protected placeHost(
    host: string,
    name: string,
    { parameters, result }: Signature,
    position: ProgramFunction["position"],
    module?: string,
  ): IrFuncRef {
    this.hosts.push({ name, host, ...(module && { module }) });
    return this.placeFunction({ name, position, result }, (builder) => {
      parameters.forEach((kind, index) => builder.addParam(`arg${index}`, irTypeOf(kind)));
      builder.openBlock();
      builder.emitRawWasm([{ op: "nop" }], 0);
      const values = result ? [builder.emitGlobalGet(this.stackPointer, I32)] : [];
      builder.terminate({ kind: "return", values });
    });
  }
}
