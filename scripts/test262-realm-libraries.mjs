// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#8373) The realm libraries the test262 worker supplies. The compile decides which of them a test needs. */
import { temporalGlobalLibrary } from "./lib/temporal-library.mjs";

export const TEST262_REALM_LIBRARIES = [
  {
    library: { name: "temporal", globals: ["Temporal"], members: ["toTemporalInstant"], isLarge: true },
    kind: "source",
    text: `${temporalGlobalLibrary()}export {};\n`,
  },
];
