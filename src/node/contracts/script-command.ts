// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { loaderFlags } from "./eval-command.js";
import { virtualFilename } from "../../shared/contracts/virtual-filename.js";

/** A Node script invocation up to its filename. Remaining arguments are guest data. */
export interface ScriptCommand {
  readonly cwd: string;
  readonly script: string;
  readonly execArgv?: readonly string[];
  /** True when NODE_PRESERVE_SYMLINKS=1 must be present in the child environment. */
  readonly preserveSymlinksEnv?: boolean;
}

/** Preserve the spelling for matching, but give argv[1] the absolute guest path. */
export function scriptLaunch({ cwd, script, execArgv = [], preserveSymlinksEnv = false }: ScriptCommand) {
  if (
    typeof cwd !== "string" ||
    (cwd !== "/" && virtualFilename(cwd.slice(1)) !== cwd) ||
    typeof script !== "string" ||
    !script ||
    script.includes("\0") ||
    script.startsWith("-") ||
    script.endsWith("/") ||
    !Array.isArray(execArgv) ||
    execArgv.some((arg) => typeof arg !== "string" || arg.includes("\0")) ||
    typeof preserveSymlinksEnv !== "boolean"
  )
    throw new TypeError("childScripts requires a guest directory, Node flags and a script");
  const flags = loaderFlags(execArgv, preserveSymlinksEnv);
  if (flags.mapName) throw new TypeError("childScripts supports symlink switches only");
  const parts: string[] = [];
  for (const name of (script.startsWith("/") ? script : cwd + "/" + script).split("/")) {
    if (name === "..") parts.pop();
    else if (name && name !== ".") parts.push(name);
  }
  const filename = virtualFilename(parts.join("/"));
  if (!filename) throw new TypeError("childScripts requires a guest script filename");
  return { filename, flags };
}
