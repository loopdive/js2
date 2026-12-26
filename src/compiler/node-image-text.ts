// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { libraryText, wholeModules } from "../node-library/library-text.js";
import { SHIPPED_LIBRARY } from "../node-library/shipped-library.js";
import { SHIPPED_MODULES, shippedModule } from "../node-library/shipped-modules.js";
import { WEB_IMAGE } from "./library-image.js";
import { LOAD_GLOBAL } from "./node-image.js";

/**
 * (#9294) The Module that `NODE_IMAGE` is compiled from, with every module that a program without a system can import. A
 * test takes fewer `modules`: all take minutes.
 */
export function nodeImageText(
  modules = [...SHIPPED_MODULES].filter((id) => shippedModule(`node:${id}`, false)),
): string {
  const load = libraryText(SHIPPED_LIBRARY, wholeModules(modules), () => true);
  return `${WEB_IMAGE.text}Object.defineProperty(globalThis, "${LOAD_GLOBAL}", { value: (${load})([], "/"), configurable: true });\n`;
}
