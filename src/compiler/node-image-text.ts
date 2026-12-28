// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { libraryText, wholeModules } from "../node-library/library-text.js";
import { commandProcess } from "../node-library/command-process.js";
import { PROCESS } from "../node-library/module-names.js";
import type { ModuleUses } from "../node-library/outline.js";
import { SHIPPED_LIBRARY, WASI_LIBRARY } from "../node-library/shipped-library.js";
import { SHIPPED_MODULES, shippedModule } from "../node-library/shipped-modules.js";
import { WEB_IMAGE } from "./library-image.js";
import { LOAD_GLOBAL, SET_UP_PROCESS } from "./node-image.js";

/**
 * (#9294) The Module that `NODE_IMAGE` is compiled from, with every module that a program without a system can import. A
 * test takes fewer `modules`: all take minutes.
 */
export function nodeImageText(
  modules = [...SHIPPED_MODULES].filter((id) => shippedModule(`node:${id}`, false, false, true)),
): string {
  const load = libraryText(SHIPPED_LIBRARY, wholeModules(modules), () => true);
  return imageText(`(${load})([], "/")`);
}

/**
 * (#10012) The same for commands, whose programs can import every module, and set up `process` where they use it. A test
 * has other `uses`, with `process` among them.
 */
export function nodeCommandImageText(
  uses: ModuleUses = wholeModules(
    [...SHIPPED_MODULES, PROCESS].filter((id) => id === PROCESS || shippedModule(`node:${id}`, true)),
  ),
): string {
  const process = commandProcess(uses)!;
  const load = libraryText(WASI_LIBRARY, new Map([...process.modules, ...uses]), () => true, process.parts);
  return `const load = (${load})([], "/");
load.library.${SET_UP_PROCESS} = () => {
${process.setUp(WASI_LIBRARY, "load")}};
${imageText("load")}`;
}

const imageText = (loader: string): string =>
  `${WEB_IMAGE.text}Object.defineProperty(globalThis, "${LOAD_GLOBAL}", { value: ${loader}, configurable: true });\n`;
