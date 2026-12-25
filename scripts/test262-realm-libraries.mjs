// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#8373) The realm libraries the test262 worker supplies. The compile decides which of them a test needs. */
import { build } from "esbuild";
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

/**
 * (#9333) What a run with compiled libraries supplies: one library with Temporal and with every member of Intl, because a
 * program can be on one compiled library, and tests of `intl402/Temporal` name both. The bundler renames what both texts
 * declare.
 *
 * @param {string} intlText the text of the whole Intl library, from the compiler
 */
export async function wholeRealmLibraries(intlText) {
  const texts = { temporal: TEMPORAL_TEXT, intl: intlText };
  const plugin = {
    name: "texts",
    setup(builder) {
      builder.onResolve({ filter: /^text:/ }, ({ path }) => ({ path: path.slice(5), namespace: "text" }));
      builder.onLoad({ filter: /.*/, namespace: "text" }, ({ path }) => ({ contents: texts[path] }));
    },
  };
  const { outputFiles } = await build({
    stdin: { contents: 'import "text:temporal";\nimport "text:intl";' },
    bundle: true,
    write: false,
    format: "esm",
    target: "esnext",
    charset: "utf8",
    plugins: [plugin],
  });
  const library = {
    name: "temporal-intl",
    globals: ["Temporal", "Intl"],
    members: ["toTemporalInstant"],
    isLarge: true,
  };
  return [{ library, text: `${outputFiles[0].text}export {};\n` }];
}
