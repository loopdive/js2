// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Functions that another compiler has translated to WebAssembly beforehand, for programs that have a memory. */
export interface CompiledFunctions {
  readonly functions: Readonly<Record<string, CompiledFunction>>;
  readonly data: readonly CompiledData[];
}

/** The kernels of PyTorch, as programs in C name where they come from. */
export const PYTORCH = "pytorch";

export type CompiledNumber = "i32" | "i64" | "f32" | "f64";

export interface CompiledFunction {
  readonly params: readonly CompiledNumber[];
  readonly results: readonly CompiledNumber[];
  /** The locals and the instructions, in base64. */
  readonly code: string;
  readonly links: readonly CodeLink[];
}

/**
 * A number of five bytes in the code that is only known in the program: the index of the function `name`, an address,
 * which is a segment of `data` and the distance from its start, or else the index of the stack pointer.
 */
export type CodeLink =
  | readonly [at: number, name: string]
  | readonly [at: number, segment: number, distance: number]
  | readonly [at: number];

export interface CompiledData {
  readonly size: number;
  readonly alignment: number;
  /** In base64, without the zeros at the end. */
  readonly bytes: string;
}

/** Those that a host can calculate on the program's memory instead, with the same parameters and results. */
export const HOST_KERNELS: ReadonlySet<string> = new Set(["multiply", "softmax", "gelu", "gelu_tanh", "layer_norm"]);
