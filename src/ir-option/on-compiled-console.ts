// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { MultiTypedAST } from "../checker/index.js";
import { CONSOLE_LIBRARY, WHOLE_CONSOLE } from "../compiler/console-library.js";
import { mayPrintObjects } from "../compiler/console-uses.js";
import { TIMER_LIBRARY } from "../compiler/timer-library.js";
import type { CompileResult } from "../index.js";
import { namesLibrary } from "../ir/realm-library/demand.js";
import { PreparedIrProgramInvariantError } from "../shared/contracts/prepared-ir-program-errors.js";
import type { Test262CompileOptions } from "../test262/test262-prepared-entry.js";
import { compiledLibrary } from "./compiled-library-store.js";

/**
 * (#9263) The program on the compiled console library, for a program that may print objects; undefined where there is no
 * library store and where the program does not fit on the library, which can carry neither a second library nor a
 * runtime function that depends on the program. Then the caller compiles it as ever.
 */
export async function compileOnConsole(
  { sourceFiles, checker }: MultiTypedAST,
  compileWith: (options: Partial<Test262CompileOptions>) => Promise<CompileResult>,
): Promise<CompileResult | undefined> {
  const startsTimers = sourceFiles.some((source) => namesLibrary(checker, source, [], false, TIMER_LIBRARY.library));
  if (startsTimers || !mayPrintObjects(sourceFiles, checker)) return undefined;
  const compiled = await compiledLibrary(WHOLE_CONSOLE);
  if (!compiled) return undefined;
  try {
    const result = await compileWith({
      realmLibraries: [{ library: CONSOLE_LIBRARY, kind: "compiled", load: () => compiled }],
      emitWat: false, // The library is finished Wasm, so the module has no text form.
    });
    return result.success ? result : undefined;
  } catch (error) {
    if (error instanceof PreparedIrProgramInvariantError) return undefined;
    throw error;
  }
}
