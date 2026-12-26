// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9694) What `js2` (scripts/js2-executable.mjs) carries compiled, by the name of the file its build puts it in. */
import { HOST_IMAGE, WEB_IMAGE } from "../../src/compiler/library-image.ts";
import { TEST262_REALM_LIBRARIES } from "../test262-realm-libraries.mjs";

/** A program goes on the first that holds what it needs, so the small one stands first. */
export const EXECUTABLE_IMAGES = [
  ["host", HOST_IMAGE],
  ["web", WEB_IMAGE],
];

export const EXECUTABLE_LIBRARIES = TEST262_REALM_LIBRARIES.map((supply) => [supply.library.name, supply]);
