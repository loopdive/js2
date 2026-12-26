// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8375 — the linked library as the test262 runner supplies it, and the linker's parts for the other libraries (#8843).
export {
  SHARED_MODULES,
  TEMPORAL_MODULES,
  linkedModule,
  linkedTemporalLibrary,
  moduleFile,
  temporalGlobalLibrary,
} from "../../scripts/lib/temporal-library.mjs";
