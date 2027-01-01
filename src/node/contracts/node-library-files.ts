// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The files that the compiler adds to a program for its imports of Node's modules (`src/node/library`). */

/** Names in the graph that no file system path has. */
export const LIBRARY_FILE = "<node-library>.js";
export const moduleFile = (id: string): string => `<node-module ${id.replaceAll("/", "-")}>.js`;

/** (#10762) By this id a program takes the `vm` that js2 writes for its scripts, instead of Node's own. */
export const SCRIPTS_VM = "vm/scripts";
export const VM_FILE = moduleFile(SCRIPTS_VM);
export const OBJECT_URL_FILE = moduleFile("object-urls");

/** Whether the compiler added the file `name` to the program for its imports of Node's modules. */
export const isNodeLibraryFile = (name: string): boolean => /^<node-(library|module [\w-]+)>\.js$/.test(name);

/** The files that have the program's own code: a declaration has none. */
export const filesOfProgram = <File extends { readonly fileName: string; readonly isDeclarationFile: boolean }>(
  files: readonly File[],
): File[] => files.filter(({ fileName, isDeclarationFile }) => !isDeclarationFile && !isNodeLibraryFile(fileName));
