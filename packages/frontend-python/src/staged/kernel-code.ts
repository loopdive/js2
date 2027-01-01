// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What Python code needs of the kernels it calls. Who compiles the program brings the compiler for their texts, which are C. */
import type { IrFunctionBuilder } from "@loopdive/js2-core/ir/builder.js";
import type { TypedIrProgramGlobal } from "@loopdive/js2-core/ir/program/input-contracts.js";
import type { PlacedFunctions } from "@loopdive/js2-core/link/compiled-functions.js";
import type { HostStub } from "@loopdive/js2-core/shared/contracts/host-stub.js";
import type { DataSegment, ModuleHome } from "@loopdive/js2-core/frontend/addressed-module.js";
import type { ProgramFunction } from "@loopdive/js2-core/frontend/program-input.js";
import type { ForeignCode } from "../code.js";

export interface KernelOptions {
  /** The host calculates `HOST_KERNELS`, with the program's memory in place. */
  readonly hostKernels?: boolean;
}

/** What the finished module needs for the kernels beside their functions. */
export interface KernelImage {
  /** The functions of the host that they call. */
  readonly hosts: readonly HostStub[];
  /** The functions that are compiled already, and what stands for them. */
  readonly compiled: readonly { functions: PlacedFunctions; stubs: readonly HostStub[] }[];
  /** What the memory holds at the start, and how many bytes the kernels take of it before they ask for more. */
  readonly segments: readonly DataSegment[];
  readonly memorySize: number;
}

/** The functions that the texts define, for one place in a program. Each is translated when it is asked for. */
export interface Kernels extends ForeignCode {
  readonly module: {
    readonly functions: readonly ProgramFunction[];
    readonly globals: readonly TypedIrProgramGlobal[];
  };
  begin(builder: IrFunctionBuilder): void;
  /** Translates all that was asked for. */
  finish(options?: KernelOptions): KernelImage;
}

export type CompileKernels = (home: ModuleHome, texts: Iterable<string>) => Kernels;
