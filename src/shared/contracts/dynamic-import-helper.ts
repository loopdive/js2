// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8844) The front end's `import()` on the Prepared lane (`dynamic-import-lowering.ts`), expanded by the Prepared
 * legalization (`dynamic-import.ts`): `IR_DYN_IMPORT(loader, specifier, options?)` answers a new promise and enqueues the
 * job that calls `loader` with the specifier's text; the loader answers the module's namespace object.
 */
export const IR_DYN_IMPORT = "__ir_dyn_import";

/** `IR_DYN_IMPORTED_PATH(specifier, directory)`: the path a computed specifier names (`imported-path.ts`). */
export const IR_DYN_IMPORTED_PATH = "__ir_dyn_imported_path";
