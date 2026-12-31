// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10633) A native command may have more LLVM text than fits in a JavaScript string.
// Keep each definition intact and let the existing object and link steps handle the files.
import { constants } from "node:buffer";
import { NativeBuildError } from "./clang.js";
import { declareFunction, declareVariable, defineFunction, defineVariable } from "./llvm-definitions.js";
import { type TranslatedModule, wholeModule } from "./module-to-llvm.js";

const lengthOf = (lines: readonly string[]) => lines.reduce((n, line) => n + line.length + 1, 0);

/** Leave room for the frame, LLVM helpers and a single large definition. */
export function commandModules(
  program: TranslatedModule,
  budget = constants.MAX_STRING_LENGTH / 2,
  layout: "whole" | "incremental" = "whole",
): string[] {
  const { start, variables, functions, frame } = program;
  // Include linkage, attributes, alignment and punctuation without building a second copy of ordinary programs.
  const data = variables.reduce((n, v) => n + v.name.length + v.type.length + v.value.length + 64, lengthOf(start));
  // Only defer to the incremental layout when its data and code can each fit in one string.
  if (functions.reduce((n, f) => n + f.head.length + f.body.length + 40, data) <= budget)
    return layout === "incremental" ? [] : [wholeModule(program)];

  const declarations = [...variables.map(declareVariable), ...functions.map(declareFunction)];
  const definitions = [
    ...variables.map((v) => defineVariable(v, "hidden")),
    ...functions.map((f) => defineFunction(f, "hidden")),
  ];
  const reserved = lengthOf(declarations) + frame([]).length;
  // A large declaration list must still leave space for definitions in each file.
  const target = reserved + Math.min(budget, (constants.MAX_STRING_LENGTH - reserved) / 2);
  const parts: string[] = [];
  let first = 0;
  let size = reserved + lengthOf(start);
  function finish(end: number) {
    if (size >= constants.MAX_STRING_LENGTH)
      throw new NativeBuildError("a single LLVM definition and its declarations exceed the host string limit");
    const lines = declarations.slice();
    for (let i = first; i < end; i++) lines[i] = definitions[i]!;
    parts.push(renderPart(frame, first === 0 ? lines.concat(start) : lines));
    first = end;
    size = reserved;
  }
  // The first variable (@thrown) must stay with its C alias in start. Each later definition replaces its declaration.
  for (const [i, text] of definitions.entries()) {
    const extra = text.length - declarations[i]!.length;
    if (i > first && size + extra > target) finish(i);
    size += extra;
  }
  finish(definitions.length);
  return parts;
}

export function renderPart(frame: TranslatedModule["frame"], lines: readonly string[]): string {
  try {
    return frame(lines);
  } catch (error) {
    // The frame also adds helpers selected by the instructions in this part.
    if (!(error instanceof RangeError) || error.message !== "Invalid string length") throw error;
    throw new NativeBuildError("an LLVM part with its required helpers exceeds the host string limit");
  }
}
