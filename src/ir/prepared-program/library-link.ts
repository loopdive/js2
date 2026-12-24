// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { PhysicalModulePrefix } from "../../wasm/physical/module-prefix.js";
import type { LibraryRole } from "../program/prepared-contracts.js";

/** (#8710) What an emission is for: a library, or a program on top of the one given. */
export type LibraryLink = "library" | PhysicalModulePrefix;

export const libraryRole = (link: LibraryLink | undefined): LibraryRole | undefined =>
  link && (link === "library" ? link : "on-library");
