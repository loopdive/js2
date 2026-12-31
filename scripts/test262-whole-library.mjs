// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/** What the library of `wholeRealmLibraries` is called and defines. */
export const wholeLibrary = ({ library }) => ({ ...library, name: "temporal-intl", globals: ["Temporal", "Intl"] });

/**
 * (#9333) What a run with compiled libraries supplies: one library with Temporal and with every member of Intl, because a
 * program can be on one compiled library, and tests of `intl402/Temporal` name both. The bundler renames what both texts
 * declare.
 *
 * @param {{ TEMPORAL_LIBRARY: { library: object, text: string }, wholeIntlLibraryText: () => string }} compiler
 */
export async function wholeRealmLibraries({ TEMPORAL_LIBRARY, wholeIntlLibraryText }) {
  // The worker of the npm package has this function too, and no run there calls it: the package does not need esbuild.
  const { build } = await import("esbuild");
  const texts = { temporal: TEMPORAL_LIBRARY.text, intl: wholeIntlLibraryText() };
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
  return [{ library: wholeLibrary(TEMPORAL_LIBRARY), text: `${outputFiles[0].text}export {};\n` }];
}
