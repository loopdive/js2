// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9177) Import this in a tool that measures or checks the direct path: a compile that names no path then uses it, in
 * child processes too. Set `JS2WASM_DEFAULT_PATH=ir` to run the tool on the product's default instead.
 */
process.env.JS2WASM_DEFAULT_PATH ??= "direct";
