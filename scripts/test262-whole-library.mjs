// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Apart from ./test262-realm-libraries.mjs, which the npm package replaces by its data (./lib/inline-realm-libraries.mjs).
import { TEST262_REALM_LIBRARIES } from "./test262-realm-libraries.mjs";

/**
 * (#9333) What a run with compiled libraries supplies: one library with Temporal and with every member of Intl, because a
 * program can be on one compiled library, and tests of `intl402/Temporal` name both. The bundler renames what both texts
 * declare.
 *
 * @param {string} intlText the text of the whole Intl library, from the compiler
 */
export async function wholeRealmLibraries(intlText) {
  // The worker of the npm package has this function too, and no run there calls it: the package does not need esbuild.
  const { build } = await import("esbuild");
  const [temporal] = TEST262_REALM_LIBRARIES;
  const texts = { temporal: temporal.text, intl: intlText };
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
    globals: [...temporal.library.globals, "Intl"],
    members: temporal.library.members,
  };
  return [{ library, text: `${outputFiles[0].text}export {};\n`, sources: [temporal] }];
}
