// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#8373) The library of the object Temporal, `src/stdlib/temporal`, for a program that names it. */
import { TEMPORAL } from "../stdlib/generated/temporal-library.js";
import { librarySupply } from "./realm-library-supply.js";

export const TEMPORAL_LIBRARY = librarySupply("temporal", TEMPORAL, ["Temporal"], {
  members: ["toTemporalInstant"],
  isLarge: true,
});
