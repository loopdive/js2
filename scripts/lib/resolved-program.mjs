// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { dirname, sep } from "node:path";

import { typedEntryProgram } from "../../src/benchmarks/prepared-compile.ts";
import { ModuleResolver } from "../../src/index.ts";
import { withNodeModules } from "../../src/node-library/with-node-modules.ts";
import { resolveCjsLoaderGraph } from "../../src/resolve/cjs-loader-graph.ts";

// (#10029) Keep the outermost node_modules so #9089 can identify the package of
// each file, including dependencies hoisted above a nested driver.
function graphRoot(entry) {
  const boundary = entry.indexOf(`${sep}node_modules${sep}`);
  return boundary < 0 ? dirname(entry) : entry.slice(0, boundary + 1);
}

/**
 * The program of the file `path`, resolved from the packages installed in `root` (standalone: ESM `exports` maps, the
 * `process.env` fold), behind a typed entry with its `exports`. Every CommonJS file loads as in Node, Node's own modules
 * are files of the program, and each file is keyed with its import edges, so that a bare specifier such as
 * `import { twice } from "dep"` reaches the file the resolver found.
 */
export async function resolvedProgram(root, path, exports) {
  const resolver = new ModuleResolver(root, { allowJs: true, target: "standalone" });
  const entry = resolver.canonicalize(path);
  const { files, fileKeys, projectResolutions } = resolveCjsLoaderGraph(entry, graphRoot(entry), resolver);
  const [unresolved] = resolver.getDiagnostics();
  if (unresolved) throw new Error(`${unresolved.file}:${unresolved.line}: ${unresolved.message}`);
  const key = fileKeys.get(entry);
  const typed = typedEntryProgram(files[key], exports, key);
  // resolveCjsLoaderGraph turns JSON into lazy ES modules under their original file names.
  const jsonLoaders = Object.keys(files).filter((key) => key.endsWith(".json"));
  const joined = await withNodeModules({ files: { ...files, ...typed.files }, resolutions: projectResolutions });
  return { files: joined.files, entry: typed.entry, projectResolutions: joined.resolutions, jsonLoaders };
}
