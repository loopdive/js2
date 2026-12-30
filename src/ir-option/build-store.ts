// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10100) Finished builds that are kept: the same program with the same options is answered from the store.

import type { LlvmObjects } from "../native/clang.js";
import type { CompileOptions, CompileResult } from "../index.js";
import { OPTIMIZER_WARNING, completedRetry } from "../shared/contracts/optimizer-warning.js";
import { preparedValidationEnabled } from "../shared/contracts/prepared-validation.js";
import type { OptimizeOptions, OptimizeResult } from "../optimize.js";
import type { IrPathProgram } from "./compile.js";

/** All that a build is made from, beside the compiler and the machine it runs on. */
export interface BuildRequest {
  readonly program: IrPathProgram;
  readonly options: CompileOptions;
}

/** Finished builds by request. A store may forget; it may not answer with the build of another request. */
export interface BuildStore {
  readonly llvm?: LlvmObjects;
  readonly optimize?: (
    binary: Uint8Array,
    options: OptimizeOptions,
    run: () => Promise<OptimizeResult>,
  ) => Promise<OptimizeResult>;
  read(request: BuildRequest): CompileResult | undefined;
  write(request: BuildRequest, build: CompileResult): void;
}

let store: BuildStore | undefined;

/** One store for all compiles of this process. It changes how long they take, not what they answer. */
export function useBuildStore(next: BuildStore | undefined): void {
  store = next;
}

/** A self-check must actually run clang again, even if its input is unchanged. */
export const llvmObjects = (): LlvmObjects | undefined => (preparedValidationEnabled() ? undefined : store?.llvm);

/** The program's store already identifies the compiler, optimizer and switches. */
export function keptOptimization(
  binary: Uint8Array,
  options: OptimizeOptions,
  optimize: (input: Uint8Array, options: OptimizeOptions) => Promise<OptimizeResult>,
): Promise<OptimizeResult> {
  const run = () => optimize(binary, options);
  return store?.optimize && !preparedValidationEnabled() ? store.optimize(binary, options, run) : run();
}

const isFinal = ({ success, errors, linear }: CompileResult): boolean =>
  success &&
  errors.every(({ code, message }) => code !== OPTIMIZER_WARNING || completedRetry(message)) &&
  (linear === undefined || isFinal(linear));

const sameBytes = (one: Uint8Array | undefined, other: Uint8Array | undefined): boolean =>
  one?.length === other?.length && (one ?? []).every((byte: number, at: number) => byte === other![at]);

/** The modules of a build: its own, that for linear memory, and the library beside it. */
const modulesOf = ({ binary, linear, libraryModule }: CompileResult) => [binary, linear?.binary, libraryModule?.binary];

/** The build that the store has for `request`, else what `compile` answers. With the self-checks on, both are compared. */
export async function keptBuild(request: BuildRequest, compile: () => Promise<CompileResult>): Promise<CompileResult> {
  const builds = store;
  if (!builds) return compile();
  const known = builds.read(request);
  if (known && !preparedValidationEnabled()) return known;
  const build = await compile();
  const remade = modulesOf(build);
  if (known && !modulesOf(known).every((module, at) => sameBytes(module, remade[at])))
    throw new Error(`build store: another build of ${request.program.entry} has other bytes`);
  if (isFinal(build)) builds.write(request, build);
  return build;
}
