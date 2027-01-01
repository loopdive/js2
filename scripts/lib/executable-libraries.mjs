// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9694) What `js2` (scripts/js2-executable.mjs) carries compiled, by the name of the asset that holds it. */
import { HOST_IMAGE, INTL_IMAGE, WEB_IMAGE } from "../../src/compiler/library-image.ts";
import { TEMPORAL_LIBRARY } from "../../src/compiler/temporal-library.ts";
import { wholeLibrary } from "../test262-whole-library.mjs";

/** A quick build goes on the first that holds what its program needs, so the small one stands first. */
export const EXECUTABLE_IMAGES = { host: HOST_IMAGE, web: WEB_IMAGE, intl: INTL_IMAGE };

/** (#9704) Any other build goes on this one, where it needs no more than `Temporal` and `Intl`. */
export const EXECUTABLE_LIBRARY = wholeLibrary(TEMPORAL_LIBRARY);
