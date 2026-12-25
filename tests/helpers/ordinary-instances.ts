// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8948) A statement that keeps every instance of a program an ordinary object: the elements that `some` hands to a
 * built-in have no expression, so no constructor gets a struct. For the tests of records and site caches.
 */
export const ORDINARY_INSTANCES = `[].some(Array.isArray);`;
