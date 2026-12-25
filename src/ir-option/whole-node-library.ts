// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9294) Every shipped module of Node as one realm library, for programs that are not known when it is compiled. */
import { CONSOLE_LIBRARY, WHOLE_CONSOLE } from "../compiler/console-library.js";
import { HOST_LIBRARIES } from "../compiler/global-libraries.js";
import { librarySupply, type SourceSupply } from "../compiler/realm-library-supply.js";
import { libraryText, wholeModules } from "../node-library/library-text.js";
import { SHIPPED_LIBRARY } from "../node-library/shipped-library.js";
import { SHIPPED_MODULES } from "../node-library/shipped-modules.js";

/** The global by which a program on the library loads its modules. */
const LOAD = "__js2LoadNodeModule";

/** What Node's modules need of js2's libraries, and what their programs do: a program can be on one library only. */
const PARTS: readonly SourceSupply[] = [
  ...HOST_LIBRARIES,
  { library: CONSOLE_LIBRARY, kind: "source", text: WHOLE_CONSOLE },
];

/** A part's text among others, which have names in common with it. */
const inBlock = ({ text }: SourceSupply): string => `{\n${text.replace(/export \{\};\n$/, "")}}\n`;

const nodeText = (modules: Iterable<string>): string => `Object.defineProperty(globalThis, ${JSON.stringify(LOAD)}, {
  value: (${libraryText(SHIPPED_LIBRARY, wholeModules(modules), () => true)})([], "/"),
});
`;

/** A test takes fewer `modules`: all of them compile for many minutes. */
export const wholeNodeLibrary = (modules: Iterable<string> = SHIPPED_MODULES): SourceSupply =>
  librarySupply(
    "node",
    PARTS.map(inBlock).join("") + nodeText(modules),
    [...PARTS.flatMap(({ library }) => library.globals), LOAD],
    { members: PARTS.flatMap(({ library }) => library.members) },
  );

/** The file of a program on the library that stands for `libraryText`. */
export const LOAD_FROM_LIBRARY = `// @ts-nocheck\nconst load = ${LOAD};\nexport { load };\n`;
