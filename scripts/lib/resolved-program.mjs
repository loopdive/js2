// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { dirname } from "node:path";

import { typedEntryProgram } from "../../src/benchmarks/prepared-compile.ts";
import { ModuleResolver } from "../../src/index.ts";
import { withNodeModules } from "../../src/node-library/with-node-modules.ts";
import { resolveCjsLoaderGraph } from "../../src/resolve/cjs-loader-graph.ts";

/**
 * The program of the file `path`, resolved from the packages installed in `root` (standalone: ESM `exports` maps, the
 * `process.env` fold), behind a typed entry with its `exports`. Every CommonJS file loads as in Node, Node's own modules
 * are files of the program, and each file is keyed with its import edges, so that a bare specifier such as
 * `import { twice } from "dep"` reaches the file the resolver found.
 */
export async function resolvedProgram(root, path, exports) {
  const resolver = new ModuleResolver(root, { allowJs: true, target: "standalone" });
  const entry = resolver.canonicalize(path);
  const { files, fileKeys, projectResolutions } = resolveCjsLoaderGraph(entry, dirname(entry), resolver);
  const [unresolved] = resolver.getDiagnostics();
  if (unresolved) throw new Error(`${unresolved.file}:${unresolved.line}: ${unresolved.message}`);
  const key = fileKeys.get(entry);
  const typed = typedEntryProgram(files[key], exports, key);
  const program = { files: { ...files, ...typed.files }, resolutions: projectResolutions };
  const { files: joined, resolutions } = await withNodeModules(program);
  return { ...typed, files: joined, projectResolutions: resolutions };
}
