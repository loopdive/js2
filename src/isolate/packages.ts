// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { packageDirectory } from "../shared/package-directory.js";

/** Everything outside node_modules. */
export const APP = "app";

/**
 * The folder of the npm package that a file belongs to, or `app`. As the box of a file, it puts each package in a box.
 *
 * Every other name starts with a path to node_modules, so no package can be named into the box of the app.
 */
export function packageOf(file: string): string {
  if (!/(^|\/)node_modules\//.test(file)) return APP;
  return packageDirectory(file).slice(0, -1) || file;
}
