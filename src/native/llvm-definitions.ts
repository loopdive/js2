// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10145) What an LLVM module defines, apart from where: a program is one module, or two whose functions and variables
// name each other.

import { imageAlignment, isMemoryImage } from "./memory-image.js";
import { escapedBytes } from "./llvm-constants.js";

export interface LlvmFunction {
  /** How it is called: convention, result, name and parameters. */
  readonly head: string;
  readonly body: string;
}

export interface LlvmVariable {
  readonly name: string;
  readonly kind: "global" | "thread_local global" | "constant";
  readonly type: string;
  readonly value: string;
  readonly align?: number;
}

/**
 * Who can name it: `internal` this module only, `hidden` all modules of the program. A `weak hidden` function gives way
 * to one that another module defines. LLVM may drop a `linkonce_odr hidden` one that nothing calls any more, but
 * keeps its signature, and does not inline it only because it has a single call.
 */
type Linkage = "internal" | "hidden" | "weak hidden" | "linkonce_odr hidden";

/** Each function and variable that a text names. The `$` is from `stable-names.ts`. */
export const SYMBOLS = /@[\w.$-]+/g;

export const symbolOf = ({ head }: LlvmFunction): string => head.match(SYMBOLS)![0];

/**
 * Even a musttail call can be inlined, putting the slow path's frame back on every hit. The version of a function for all
 * that its guess does not fit (`function-versions.ts`) has one caller, its entry, and in there it would keep the entry from
 * being inlined itself.
 */
const OUTLINED = /@fn__module_cold_chunk_|@fn_\w*\$general\.\d/;

export const outlined = (head: string) => OUTLINED.test(head);

export const canImportBody = ({ head, body }: LlvmFunction, limit: number) => body.length <= limit && !outlined(head);

export const defineFunction = (
  { head, body }: LlvmFunction,
  linkage: Linkage | "available_externally hidden",
  attributes = outlined(head) ? "noinline nounwind" : "nounwind",
): string => `define ${linkage} ${head} ${attributes} {\n${body}\n}`;

export const declareFunction = ({ head }: LlvmFunction): string => `declare hidden ${head} nounwind`;

const alignment = (align?: number) => (align ? `, align ${align}` : "");

export const defineVariable = (
  { name, kind, type, value, align }: LlvmVariable,
  linkage: Extract<Linkage, "internal" | "hidden">,
): string => `${name} = ${linkage} ${kind} ${type} ${value}${alignment(align)}`;

export const declareVariable = ({ name, kind, type, align }: LlvmVariable): string =>
  `${name} = external hidden ${kind} ${type}${alignment(align)}`;

/** The only LLVM definition whose text depends on a data segment's payload. */
export const dataConstant = (bytes: Uint8Array, i: number, system = ""): LlvmVariable => ({
  name: `@data${i}`,
  kind: "constant",
  type: `[${bytes.length} x i8]`,
  value: `c"${escapedBytes(bytes)}"`,
  ...(isMemoryImage(bytes.length) && { align: imageAlignment(system) }),
});
