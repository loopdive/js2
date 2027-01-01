// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10891) A recursion without end is an exception that the program can catch. WebAssembly does not show its stack, so a
 * module counts a level (`src/wasm/physical/count-stack-depth.ts`): a load, a comparison and two stores for a call. A
 * native program has the stack itself and only compares:
 *
 *     level = __stack_deeper(96); …; $stack_level = level     →     if (stack pointer < @stack_limit) overflow(); …
 */
import { OP } from "../emit/opcodes.js";
import { STACK_DEEPER } from "../shared/contracts/stack-depth-abi.js";
import { CodeReader } from "./code-reader.js";
import type { NativeModule } from "./decode-module.js";
import { walk } from "./immediates.js";
import type { LlvmVariable } from "./llvm-definitions.js";
import { intrinsic, RARELY } from "./llvm-library.js";

/** Of the 8 MB that a program has on every system. The rest is for what calls it and for functions that do not ask. */
const STACK_BYTES = 4 * 1024 * 1024;
/** What the function that throws the RangeError may take behind the limit: it makes an object and asks, too. */
const OVERFLOW_BYTES = 256 * 1024;

const LIMIT: LlvmVariable = { name: "@stack_limit", kind: "global", type: "ptr", value: "null", align: 8 };
const stackPointer = (): string => intrinsic("llvm.stacksave.p0", "ptr");

/** How a module counts its depth, if it does. */
export interface StackCheck {
  /** The function that counts. */
  readonly deeper: number;
  /** The global with the level. Nothing else reads it, and a native program does not write it. */
  readonly level: number;
  /** The function that throws the RangeError. */
  readonly overflow: number;
}

export function stackCheckOf({ names, imports, functions, bytes }: NativeModule): StackCheck | undefined {
  const deeper = [...names].find(([, name]) => name === STACK_DEEPER)?.[0];
  const fn = deeper === undefined ? undefined : functions[deeper - imports.length];
  if (deeper === undefined || !fn) return undefined;
  const code = new CodeReader(bytes, fn.start);
  const levels = new Set<number>();
  const callees = new Set<number>();
  walk(code, (op) => {
    const found = op === OP.global_get || op === OP.global_set ? levels : op === OP.call ? callees : undefined;
    found?.add(code.u32());
    return found !== undefined;
  });
  const [level, ...otherGlobals] = levels;
  const [overflow, ...otherCallees] = callees;
  // A function of the program can have the same name.
  if (level === undefined || overflow === undefined || otherGlobals.length || otherCallees.length) return undefined;
  return { deeper, level, overflow };
}

/** Instead of the body that counts. The level that it answers has no use. */
export const stackCheckBody = (overflow: string): string =>
  [
    "entry:",
    `  %here = ${stackPointer()}`,
    `  %limit = load ptr, ptr ${LIMIT.name}`,
    "  %is_full = icmp ult ptr %here, %limit",
    `  br i1 %is_full, label %full, label %fine, ${RARELY}`,
    "full:",
    `  %last = getelementptr i8, ptr %limit, i64 ${-OVERFLOW_BYTES}`,
    `  store ptr %last, ptr ${LIMIT.name}`,
    `  ${overflow}`,
    `  store ptr %limit, ptr ${LIMIT.name}`,
    "  ret i32 0",
    "fine:",
    // Saves the test behind the call: no exception is on its way in code that runs.
    "  %tag = load i32, ptr @thrown",
    "  %runs = icmp eq i32 %tag, 0",
    `  ${intrinsic("llvm.assume", "void", "i1 %runs")}`,
    "  ret i32 0",
  ].join("\n");

export interface Stretch {
  readonly variables: readonly LlvmVariable[];
  readonly enter: readonly string[];
  readonly leave: readonly string[];
}

/** What stands around a call from C: the first one on a stack sets the limit, and takes it away at its end. */
export const stackOf = (check: StackCheck | undefined): Stretch =>
  check
    ? {
        variables: [LIMIT],
        enter: [
          `  %outer_limit = load ptr, ptr ${LIMIT.name}`,
          `  %stack = ${stackPointer()}`,
          `  %own_limit = getelementptr i8, ptr %stack, i64 ${-STACK_BYTES}`,
          "  %is_first = icmp eq ptr %outer_limit, null",
          "  %stack_limit = select i1 %is_first, ptr %own_limit, ptr %outer_limit",
          `  store ptr %stack_limit, ptr ${LIMIT.name}`,
        ],
        leave: [`  store ptr %outer_limit, ptr ${LIMIT.name}`],
      }
    : { variables: [], enter: [], leave: [] };
