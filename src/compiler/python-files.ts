// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { ProjectModuleResolutions } from "../checker/multi-file-paths.js";

export interface ProgramFiles {
  readonly files: Readonly<Record<string, string>>;
  readonly resolutions?: ProjectModuleResolutions;
}

export const isPythonFile = (name: string): boolean => name.endsWith(".py");
