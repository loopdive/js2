// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { withThreadlessModule } from "../../src/compiler/worker-programs.ts";
import { typedEntryProgram } from "../../src/benchmarks/prepared-compile.ts";
import { ModuleResolver } from "../../src/index.ts";
import { projectGraphRoot, projectGuestFiles } from "../../src/project-resolution.ts";
import { privateFileError } from "../../src/node-library/private-files.ts";
import { withNodeModules } from "../../src/node-library/with-node-modules.ts";
import { resolveCjsLoaderGraph } from "../../src/resolve/cjs-loader-graph.ts";

/**
 * The program of the file `path`, resolved from the packages installed in `root` (standalone: ESM `exports` maps, the
 * `process.env` fold), behind a typed entry with its `exports`. Every CommonJS file loads as in Node, Node's own modules
 * are files of the program, and each file is keyed with its import edges, so that a bare specifier such as
 * `import { twice } from "dep"` reaches the file the resolver found.
 * `define` names constants, such as `process.env.NODE_ENV`, as the compiler's option does.
 * privateFs opts into a per-instance filesystem with optional guest text files. It exposes no host files.
 */
export async function resolvedProgram(root, path, exports, { privateFs = false, platform, define } = {}) {
  const error = privateFileError(privateFs);
  if (error) throw new Error(error);
  const resolver = new ModuleResolver(root, { allowJs: true, target: "standalone", define });
  const entry = resolver.canonicalize(path);
  const options = { privateFs, isForNode: platform === "node", hasProcess: platform === "node" };
  const graphRoot = projectGraphRoot(entry);
  const { files, fileKeys, projectResolutions, dependencyFilenames } = resolveCjsLoaderGraph(
    entry,
    graphRoot,
    resolver,
    options,
  );
  const [unresolved] = resolver.getDiagnostics();
  if (unresolved) throw new Error(`${unresolved.file}:${unresolved.line}: ${unresolved.message}`);
  const key = fileKeys.get(entry);
  const typed = typedEntryProgram(files[key], exports, key);
  // resolveCjsLoaderGraph turns JSON into lazy ES modules under their original file names.
  const jsonLoaders = Object.keys(files).filter((key) => key.endsWith(".json"));
  const linked = { ...files, ...typed.files };
  const joined = await withNodeModules(
    { files: options.isForNode ? withThreadlessModule(linked) : linked, resolutions: projectResolutions },
    options,
  );
  return {
    ...(privateFs ? { privateFs: true, guestFiles: projectGuestFiles(graphRoot, fileKeys, dependencyFilenames) } : {}),
    files: joined.files,
    entry: typed.entry,
    projectResolutions: joined.resolutions,
    jsonLoaders,
  };
}
