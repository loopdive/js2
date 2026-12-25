// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#8373) The realm libraries the test262 worker supplies. The compile decides which of them a test needs. */
import { linkedTemporalLibrary } from "./lib/temporal-library.mjs";

const TEMPORAL_TEXT = `${linkedTemporalLibrary()}
const realm = globalThis;
Object.defineProperty(realm, "Temporal", { value: Temporal, writable: true, enumerable: false, configurable: true });
export {};
`;

export const TEST262_REALM_LIBRARIES = [
  {
    library: { name: "temporal", globals: ["Temporal"], members: ["toTemporalInstant"], isLarge: true },
    kind: "source",
    text: TEMPORAL_TEXT,
  },
];
