// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** How files name each other where one of them is a Python file. */
export const isPythonFile = (name: string): boolean => name.endsWith(".py");

/** `from helpers import f`: the module's name with its dots, at the start of a line. */
const IMPORT = /^from[ \t]+(\.*)[ \t]*([\w.]*)[ \t]+import\b/gm;
/** (#9520) The specifier for a Python module beside the file: `.a.b` or `a.b` is `./a/b`, `..a` is `../a`. */
export const specifierOf = (dots: string, name: string): string =>
  `${dots.length > 1 ? "../".repeat(dots.length - 1) : "./"}${name.replaceAll(".", "/")}`;
/** What a Python file may import from the program, by the text alone. */
export const pythonSpecifiers = (text: string): readonly string[] =>
  [...text.matchAll(IMPORT)].map(([, dots, name]) => specifierOf(dots!, name!));
