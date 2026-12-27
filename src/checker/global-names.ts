// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9801) What a name means that no scope around it declares: a global of the library or of another script, found in the
 * tables that TypeScript's binder leaves at the program's files.
 */
import { ts } from "../ts-api.js";
import type { SourceProgram } from "./source-program.js";
import type { CommonJsFile } from "./private-script-names.js";

/** The binder's fields, which TypeScript's public types leave out. */
type BoundFile = ts.SourceFile &
  CommonJsFile & {
    readonly locals?: ReadonlyMap<string, ts.Symbol>;
  };

/**
 * The globals that the scripts and declaration files of `program` declare: for a name, the symbol in the first of the
 * files that declare it.
 */
export function globalNames(program: SourceProgram): (key: string) => ts.Symbol | undefined {
  const tables = program.getSourceFiles().flatMap((file: BoundFile) => {
    const isModule = ts.isExternalModule(file) || file.commonJsModuleIndicator !== undefined;
    return isModule || !file.locals ? [] : [file.locals];
  });
  return (key) => {
    for (const table of tables) {
      const symbol = table.get(key);
      if (symbol) return symbol;
    }
    return undefined;
  };
}
