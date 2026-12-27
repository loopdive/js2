// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/** §20.2.3.5 step 3's implementation-defined NativeFunction text: what a function without a source text answers. */
export const NATIVE_FUNCTION_SOURCE = "function () { [native code] }";

/** (#9741) The texts around the name of a built-in function in its NativeFunction text, as V8 writes it. */
export const NATIVE_FUNCTION_SOURCE_AROUND_NAME = ["function ", "() { [native code] }"] as const;
