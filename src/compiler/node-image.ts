// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9294) Node's modules compiled once, for programs that import some of them. Its text is made for a program that may
 * use one only, so the compiler loads this file on demand.
 */
import { libraryText, wholeModules } from "../node-library/library-text.js";
import { SHIPPED_LIBRARY } from "../node-library/shipped-library.js";
import { SHIPPED_MODULES, shippedModule } from "../node-library/shipped-modules.js";
import { LIBRARY_FILE } from "../shared/contracts/node-library-files.js";
import { HOST_LIBRARIES } from "./global-libraries.js";
import { imageWith, type LibraryImageSource } from "./library-image.js";
import { librarySupply, type SourceSupply } from "./realm-library-supply.js";
import { WEB_LIBRARY_PARTS } from "./web-library.js";

/** The global by which a program on the image takes over the loader of Node's modules. */
const LOAD = "__js2LoadNodeModule";

/** Has no code: on the image that is compiled already, and nowhere else does a program name it. */
export const NODE_ON_IMAGE: SourceSupply = librarySupply("node", "", [LOAD]);

/** The file of a program on the image that stands for `libraryText`: the program's own code finds no such global. */
export const FILES_ON_IMAGE = {
  [LIBRARY_FILE]: `// @ts-nocheck\nconst load = ${LOAD};\ndelete globalThis.${LOAD};\nexport { load };\n`,
};

/**
 * Every module that a program without a system can import, and what the host of such a program has beside them. A test
 * takes fewer `modules`: all take minutes.
 */
export function nodeImage(
  modules = [...SHIPPED_MODULES].filter((id) => shippedModule(`node:${id}`, false)),
): LibraryImageSource {
  const { text, holds, globals } = imageWith([...HOST_LIBRARIES, ...WEB_LIBRARY_PARTS]);
  const load = libraryText(SHIPPED_LIBRARY, wholeModules(modules), () => true);
  return {
    text: `${text}Object.defineProperty(globalThis, "${LOAD}", { value: (${load})([], "/"), configurable: true });\n`,
    holds: [...holds, NODE_ON_IMAGE.library.name],
    globals: [...globals, LOAD],
    actsUnasked: true,
  };
}
