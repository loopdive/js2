// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9294) Node's modules compiled once, for programs that import some of them; `node-image-text.ts` has the text. */
import { LIBRARY_FILE } from "../shared/contracts/node-library-files.js";
import { type LibraryImageContent, WEB_IMAGE } from "./library-image.js";
import { librarySupply, type SourceSupply } from "./realm-library-supply.js";

/** The global by which a program on the image takes over the loader of Node's modules. */
export const LOAD_GLOBAL = "__js2LoadNodeModule";

/** Has no code: on the image that is compiled already, and nowhere else does a program name it. */
export const NODE_ON_IMAGE: SourceSupply = librarySupply("node", "", [LOAD_GLOBAL]);

/**
 * The file of a program on the image that stands for `libraryText`. The global is gone once it ran: only a file that runs
 * before the first import of a module of Node can find it.
 */
export const FILES_ON_IMAGE = {
  [LIBRARY_FILE]: `// @ts-nocheck\nconst load = ${LOAD_GLOBAL};\ndelete globalThis.${LOAD_GLOBAL};\nexport { load };\n`,
};

/** With what the host of a program without a system has beside Node's modules. */
export const NODE_IMAGE: LibraryImageContent = {
  holds: [...WEB_IMAGE.holds, NODE_ON_IMAGE.library.name],
  globals: [...WEB_IMAGE.globals, LOAD_GLOBAL],
  actsUnasked: true,
};

/** By this a store has the library, because its text takes seconds to make. A store is for one compiler, whose text is one. */
export const NODE_LIBRARY = "Node's modules";
