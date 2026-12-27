// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10099) What a file can be called, and what a program is called. */

/** Letters that need no care in a shell or an address. */
const PATH = /^(bin|lib|home)\/[a-z\d][\w.-]*$/i;

export function checkPath(path: string): void {
  if (!PATH.test(path)) throw new Error(`${path}: a file is in bin/, lib/ or home/, as in home/list.txt`);
}

/** The name that runs a file in bin/. */
export const programName = (path: string): string => path.replace(/^bin\/|\.\w+$/g, "");
