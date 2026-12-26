// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { TEST262_REALM_LIBRARIES } from "../test262-realm-libraries.mjs";

/** (#8908) An esbuild plugin: what ships without src/stdlib/ carries the linked `libraries` themselves. */
export const inlineRealmLibraries = (libraries = TEST262_REALM_LIBRARIES) => ({
  name: "inline-realm-libraries",
  setup(buildApi) {
    buildApi.onLoad({ filter: /[\\/]scripts[\\/]test262-realm-libraries\.mjs$/ }, () => ({
      contents: `export const TEST262_REALM_LIBRARIES = ${JSON.stringify(libraries)};`,
      loader: "js",
    }));
  },
});
