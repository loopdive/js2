// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { MultiTypedAST } from "../checker/index.js";
import { CONSOLE_LIBRARY, WHOLE_CONSOLE } from "../compiler/console-library.js";
import { mayPrintObjects } from "../compiler/console-uses.js";
import { RUNS_LATER } from "../compiler/global-libraries.js";
import type { SourceSupply } from "../compiler/realm-library-supply.js";
import { namesBuiltinsAtRunTime } from "../compiler/run-time-names.js";
import type { CompileError, CompileResult } from "../index.js";
import { isNodeLibraryFile, LIBRARY_FILE } from "../node-library/shipped-modules.js";
import type { Test262CompileOptions } from "../test262/test262-prepared-entry.js";
import { ts } from "../ts-api.js";
import { compiledLibrary, libraryStore } from "./compiled-library-store.js";

type Files = Readonly<Record<string, string>>;

interface FittingLibrary {
  /** What a message calls it. */
  readonly title: string;
  readonly supply: SourceSupply;
  /** The files that stand on it in place of the program's own of the same names. */
  readonly files: Files;
  /** Whether the program can call only what its own text spells. */
  readonly onlyReached: boolean;
}

/** `new Date(0)`: a time that the program gives itself. */
const givesTime = ({ parent }: ts.Node): boolean => ts.isNewExpression(parent) && (parent.arguments?.length ?? 0) > 0;

const asksHostAt = (node: ts.Node): boolean =>
  (ts.isIdentifier(node) && node.text === "Date" && !ts.isTypeReferenceNode(node.parent) && !givesTime(node)) ||
  (ts.forEachChild(node, asksHostAt) ?? false);

/** Whether a program's own text may ask its host for the time, or to be entered again. */
const asksHost = ({ sourceFiles }: MultiTypedAST): boolean =>
  sourceFiles
    .filter(({ fileName, isDeclarationFile }) => !isDeclarationFile && !isNodeLibraryFile(fileName))
    .some((source) => RUNS_LATER.test(source.text) || /\bperformance\b/.test(source.text) || asksHostAt(source));

/** The one library for a program: it can be on no second one, so Node's holds the console's as well. */
async function fittingLibrary({ sourceFiles, checker }: MultiTypedAST): Promise<FittingLibrary | undefined> {
  // A program that imports only types of Node's modules has their files and not this one.
  if (sourceFiles.some(({ fileName }) => fileName.endsWith(LIBRARY_FILE))) {
    const { LOAD_FROM_LIBRARY, wholeNodeLibrary } = await import("../node-library/whole-library.js");
    const files = { [LIBRARY_FILE]: LOAD_FROM_LIBRARY };
    // Node's modules pick built-ins by names they put together (`primordials.js`).
    return { title: "Node library", supply: wholeNodeLibrary(), files, onlyReached: false };
  }
  if (!mayPrintObjects(sourceFiles, checker)) return undefined;
  return {
    title: "console library",
    supply: { library: CONSOLE_LIBRARY, kind: "source", text: WHOLE_CONSOLE },
    files: {},
    // The library itself prints what it finds under a key and calls none of it, so only the program's keys count.
    onlyReached: !namesBuiltinsAtRunTime(sourceFiles, checker),
  };
}

/**
 * (#9263, #9294) The program on a compiled library, for one that may print objects or imports a module of Node, and
 * where there is a library store. A program does not always fit on the library, which can carry neither a second library
 * nor a runtime function that depends on the program. Whatever goes wrong here, the program is compiled as ever, with a
 * warning that names it. The result stays the object the compiler made: what is known about it
 * (`requiredPreparedUnsupportedCode`) hangs on that.
 */
export async function compileOnLibrary(
  ast: MultiTypedAST,
  compileWith: (options: Partial<Test262CompileOptions>, files?: Files) => Promise<CompileResult>,
): Promise<{ readonly result: CompileResult; readonly warnings: readonly CompileError[] }> {
  const warnings: CompileError[] = [];
  const store = libraryStore();
  const fitting = store && (await fittingLibrary(ast));
  if (fitting) {
    const { title, supply, files, onlyReached } = fitting;
    try {
      // A library has no imports, so the time would stand still on it (#9294).
      if (asksHost(ast)) throw new Error("it asks its host for the time or waits");
      const library = { ...(await compiledLibrary(supply.text, store)), onlyReached };
      const result = await compileWith(
        {
          realmLibraries: [{ library: supply.library, kind: "compiled", load: () => library }],
          hostServices: false,
          emitWat: false, // The library is finished Wasm, so the module has no text form.
        },
        files,
      );
      if (result.success) return { result, warnings };
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      const message = `The program does not use the compiled ${title}, so this build takes longer (${reason}).`;
      warnings.push({ message, line: 1, column: 1, severity: "warning", file: ast.entryFile.fileName });
    }
  }
  return { result: await compileWith({}), warnings };
}
