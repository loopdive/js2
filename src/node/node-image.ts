// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9294) Node's modules compiled once, for programs that import some of them; `node-image-text.ts` has the text. */
import { LIBRARY_FILE } from "./contracts/node-library-files.js";
import { type LibraryImageContent, WEB_IMAGE } from "../compiler/library-image.js";
import { librarySupply, type SourceSupply } from "../compiler/realm-library-supply.js";

/** The global by which a program on the image takes over the loader of Node's modules. */
export const LOAD_GLOBAL = "__js2LoadNodeModule";

/** Has no code: on the image that is compiled already, and nowhere else does a program name it. */
export const NODE_ON_IMAGE: SourceSupply = librarySupply("node", "", [LOAD_GLOBAL]);

/** Of the image for commands: the method of the loader's library that sets up `process` for a program that uses it. */
export const SET_UP_PROCESS = "setUpProcess";

/**
 * The file of a program on the image that stands for `libraryText`. The global is gone once it ran: only a file that runs
 * before the first import of a module of Node can find it.
 */
export const filesOnImage = (setsUpProcess = false) => ({
  [LIBRARY_FILE]: `// @ts-nocheck
const load = ${LOAD_GLOBAL};
delete globalThis.${LOAD_GLOBAL};
${setsUpProcess ? `load.library.${SET_UP_PROCESS}();\n` : ""}export { load };
`,
});

/** With what the host of a program without a system has beside Node's modules. */
export const NODE_IMAGE: LibraryImageContent = {
  holds: [...WEB_IMAGE.holds, NODE_ON_IMAGE.library.name],
  globals: [...WEB_IMAGE.globals, LOAD_GLOBAL],
  onlyAdds: false,
  actsUnasked: true,
};

/** By this a store has the library, because its text takes seconds to make. A store is for one compiler, whose text is one. */
export const NODE_LIBRARY = "Node's modules";
/** (#10012) The same for WASI commands, with the modules that reach the system. */
export const NODE_COMMAND_LIBRARY = "Node's modules for WASI commands";
