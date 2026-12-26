// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { temporalGlobalLibrary } from "./lib/temporal-library.mjs";

/** (#8373) The realm libraries the test262 worker supplies. The compile decides which of them a test needs. */
export const TEST262_REALM_LIBRARIES = [
  {
    library: { name: "temporal", globals: ["Temporal"], members: ["toTemporalInstant"], isLarge: true },
    kind: "source",
    text: `${temporalGlobalLibrary()}export {};\n`,
  },
];

/**
 * (#9640) The libraries that a run compiles once: those, and Intl's, which `compiler` has the text of and joins itself
 * where none is supplied compiled.
 *
 * @param {{ INTL_LIBRARY: string, completeIntlLibrary: () => string }} compiler
 */
export const compiledTest262Libraries = ({ INTL_LIBRARY, completeIntlLibrary }) => [
  ...TEST262_REALM_LIBRARIES,
  { library: { name: INTL_LIBRARY, globals: ["Intl"], members: [] }, kind: "source", text: completeIntlLibrary() },
];
