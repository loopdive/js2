// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { MultiTypedAST } from "../checker/index.js";
import { CONSOLE_LIBRARY, WHOLE_CONSOLE } from "../compiler/console-library.js";
import { mayPrintObjects } from "../compiler/console-uses.js";
import { namesBuiltinsAtRunTime } from "../compiler/run-time-names.js";
import type { CompileError, CompileResult } from "../index.js";
import type { Test262CompileOptions } from "../test262/test262-prepared-entry.js";
import { compiledLibrary } from "./compiled-library-store.js";

/**
 * (#9263) The program on the compiled console library, for a program that may print objects and where there is a library
 * store. A program does not always fit on the library, which can carry neither a second library nor a runtime function
 * that depends on the program. Whatever goes wrong here, the program is compiled as ever, with a warning that names it. The
 * result stays the object the compiler made: what is known about it (`requiredPreparedUnsupportedCode`) hangs on that.
 */
export async function compileOnConsole(
  { sourceFiles, checker, entryFile }: MultiTypedAST,
  compileWith: (options: Partial<Test262CompileOptions>) => Promise<CompileResult>,
): Promise<{ readonly result: CompileResult; readonly warnings: readonly CompileError[] }> {
  const warnings: CompileError[] = [];
  try {
    const compiled = mayPrintObjects(sourceFiles, checker) && (await compiledLibrary(WHOLE_CONSOLE));
    if (compiled) {
      // The library itself prints what it finds under a key and calls none of it, so only the program's keys count.
      const onlyReached = !namesBuiltinsAtRunTime(sourceFiles, checker);
      const library = { ...compiled, onlyReached, keepsNoTime: true };
      const result = await compileWith({
        realmLibraries: [{ library: CONSOLE_LIBRARY, kind: "compiled", load: () => library }],
        emitWat: false, // The library is finished Wasm, so the module has no text form.
      });
      if (result.success) return { result, warnings };
      throw new Error(result.errors[0]?.message);
    }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    const message = `The program does not use the compiled console library, so this build takes longer (${reason}).`;
    warnings.push({ message, line: 1, column: 1, severity: "warning", file: entryFile.fileName });
  }
  return { result: await compileWith({}), warnings };
}
