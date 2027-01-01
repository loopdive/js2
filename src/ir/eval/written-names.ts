// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What every name starts with that the rewrite of a literal eval makes; no program that spells it is rewritten. */
export const WRITTEN_NAME_PREFIX = "__js2wasm_inlined_";

/** Whether js2 itself made `name`, which no scope of the program gains or hides. */
export const isPrivateName = (name: string): boolean => name.startsWith("__js2wasm_");

/** The parameter of a function it makes, which hides no name of the program. */
export const WRITTEN_VALUE = `${WRITTEN_NAME_PREFIX}value`;

/** The parameter for the place of a variable in a list. */
export const WRITTEN_PLACE = `${WRITTEN_NAME_PREFIX}place`;

/** What stands around a function or class without a name to give it `name`. */
export const namedAs = (name: string): readonly [string, string] => [`({ ${name}: `, ` }).${name}`];
