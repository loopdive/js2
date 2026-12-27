// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The libraries that evaluated programs can import. */
import { NUMPY } from "./numpy/library.js";
import { NUMPY_RANDOM } from "./numpy/random/library.js";
import { FORMATTING } from "./standard/formats.js";
import { STANDARD } from "./standard/library.js";
import { TORCH } from "./torch/library.js";

export interface StagedLibrary {
  /** The text of each module, in Python. */
  readonly modules: ReadonlyMap<string, string>;
  /** What its modules ask of `_kernels` besides the memory: files in the C that `src/frontend/c` translates. */
  readonly kernels?: readonly string[];
  /** The same for `_webgpu`, which a program can use that is compiled for it. */
  readonly webgpuKernels?: string;
}

const LIBRARIES: readonly StagedLibrary[] = [STANDARD, FORMATTING, NUMPY, NUMPY_RANDOM, TORCH];

/** The library that has the module `name`. */
export const libraryWith = (name: string): StagedLibrary | undefined =>
  LIBRARIES.find(({ modules }) => modules.has(name));
