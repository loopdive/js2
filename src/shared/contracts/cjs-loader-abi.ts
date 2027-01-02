// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What every module that `require` reaches exports: a function that answers its `module.exports`. */
export const LOADER_EXPORT = "__cjs_load";
/** The function that the compiler puts around the code of a CommonJS module that runs when it is first required. */
export const COMMONJS_BODY = "__cjs_body";
/**
 * (#11028) The directive of a module that holds the code of a CommonJS file without `"use strict"`: a module in all but
 * its code, which is sloppy.
 */
export const SLOPPY_MODULE = "__cjs_sloppy";
export const SLOPPY_DIRECTIVE = `"${SLOPPY_MODULE}";`;
