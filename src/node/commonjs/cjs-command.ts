// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { freshName, loadedCommonJs, requiredSpecifiers } from "./cjs-module-loader.js";
import { ModuleCache } from "./cjs-module-cache.js";
import { wrapperNames } from "./cjs-wrapper-names.js";
import { LOADER_EXPORT } from "../contracts/cjs-loader-abi.js";
import { virtualFilename } from "../../shared/contracts/virtual-filename.js";
import { ts } from "../../ts-api.js";
import { parseModule } from "../../resolve/module-specifiers.js";
import { type NodeImportOptions, shippedModule } from "../library/shipped-modules.js";
import { isWorkerThreadsModule } from "../../wasi/contracts/thread-host.js";

/** What the program of a graph is, and what it runs in. */
export interface ProgramKind extends Pick<NodeImportOptions, "privateFs"> {
  /** Whether a CommonJS entry is an ES module instead, so that its `module.exports` are the exports of the program. */
  readonly exportsEntry?: boolean;
  /** Whether the program has a system, and with it Node's `fs` and an environment from outside. */
  readonly hasSystem?: boolean;
  /** Whether it has Node's `process`, so that what one file changes of the environment another one reads. */
  readonly hasProcess?: boolean;
}

/** Node modules available without resolving a file on disk. */
export const supplies = (specifier: string, { hasSystem, privateFs, hasProcess }: ProgramKind): boolean =>
  (hasSystem === true && isWorkerThreadsModule(specifier)) ||
  shippedModule(specifier, hasSystem === true, privateFs, hasProcess) !== undefined;

export const diagnosticsChannel = (id: string) => id === "diagnostics_channel" || id === "node:diagnostics_channel";

/** A lone Node command has no file graph. Direct worker imports were linked by threadedProgram. */
export function commandSource(entry: string, text: string): string {
  if (!/require|\\u/.test(text) || !/\.(?:c?[jt]s|[jt]sx)$/.test(entry)) return text;
  const source = parseModule(entry, text);
  if (ts.isExternalModule(source)) return text;
  const names = wrapperNames(source);
  if (names.declared.has("require") || (!names.requires.length && !names.keepsRequire)) return text;
  const kind = { hasSystem: true, hasProcess: true };
  const linked = new Set([...requiredSpecifiers(names)].filter((id) => supplies(id, kind)));
  const filename = virtualFilename(entry) ?? virtualFilename(entry.split(/[\\/]/).pop()!);
  const paths = filename ? { filename, command: true, resolve: () => undefined } : undefined;
  const cache =
    filename && [...linked].some(diagnosticsChannel)
      ? new ModuleCache(freshName(source, "__cjs_cache"), filename, { entry: true, trace: true, local: true })
      : undefined;
  const links = { linked, freshModule: true, soleCommand: true, paths, cache };
  return `${loadedCommonJs(source, links, undefined)}${LOADER_EXPORT}();\n`;
}
