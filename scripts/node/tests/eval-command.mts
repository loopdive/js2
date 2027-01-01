// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { Script } from "node:vm";
import { lstatSync, realpathSync, statSync } from "node:fs";
import { join, posix } from "node:path";
import { evalFlags, mapKey, rejectedEntry, type EvalCommand } from "../../../src/node/contracts/eval-command.ts";
import { projectGuestFilename } from "../../../src/resolve/keyed-project-graph.ts";

/** Resolve a guest path only inside the supplied project, including after following symlinks. */
export function physical(root: string, guest: string): string {
  const file = realpathSync(join(root, guest));
  if (file !== root && !projectGuestFilename(root, file)) throw Error(`Outside the command root: ${guest}`);
  return file;
}

type EvalSource = { source: string; inputType: "commonjs" | "module" };

// A valid script always wins automatic detection, even if it declares CommonJS names.
// Only the module parser needs a Node process started with experimental VM modules.
function evalSource(source: string, { inputType, detectModule, stripTypes }: ReturnType<typeof evalFlags>): EvalSource {
  if (!inputType || inputType === "commonjs") {
    try {
      new Script(source);
      return { source, inputType: "commonjs" };
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      if (inputType || (!detectModule && !stripTypes))
        return { source: rejectedEntry(String(error)), inputType: "commonjs" };
    }
  }
  const file = fileURLToPath(new URL("./eval-syntax.mjs", import.meta.url));
  const result = execFileSync(process.execPath, ["--no-warnings", "--experimental-vm-modules", file], {
    input: JSON.stringify({ source, inputType, detectModule, stripTypes }),
    encoding: "utf8",
    env: {},
    maxBuffer: Math.max(1024 * 1024, source.length * 6 + 1024),
  });
  const reply: { source?: unknown; error?: unknown; inputType?: unknown } = JSON.parse(result);
  const text = typeof reply.error === "string" ? rejectedEntry(reply.error) : reply.source;
  if (typeof text !== "string" || (reply.inputType !== "module" && reply.inputType !== "commonjs"))
    throw Error("Invalid Node syntax check response");
  return { source: text, inputType: reply.inputType };
}

export function evaluation(root: string, { cwd, execArgv, packageMap, nodeOptions }: EvalCommand) {
  if (!cwd.startsWith("/") || posix.resolve(cwd) !== cwd || cwd.includes("\\"))
    throw Error("Expected an absolute guest working directory");
  const directory = physical(root, cwd);
  if (
    execArgv.length < 2 ||
    !["-e", "--eval"].includes(execArgv.at(-2)!) ||
    execArgv.some((arg) => typeof arg !== "string" || arg.includes("\0"))
  )
    throw Error("Expected Node options ending in -e and source");
  const flags = evalFlags(execArgv, nodeOptions);
  const { mapName, preserveSymlinks, noWarnings } = flags;
  const { inputType, source } = evalSource(execArgv.at(-1)!, flags);
  const file = join(directory, inputType === "module" ? "[eval1].mjs" : "[eval].cjs");
  if (!statSync(directory).isDirectory() || lstatSync(file, { throwIfNoEntry: false }))
    throw Error(`Cannot reserve virtual command entry in ${cwd}`);
  if (packageMap !== undefined && (!mapName || !mapKey(packageMap)))
    throw Error("Expected a map option, canonical guest filename and source");
  let mapFile: string | undefined;
  let missingMap: string | undefined;
  if (mapName && !packageMap) {
    const guest = posix.resolve(cwd, mapName);
    try {
      mapFile = physical(root, guest);
    } catch (error) {
      if (inputType !== "module" || (error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      missingMap = guest;
    }
  }
  return {
    file,
    inputType,
    main: inputType === "module" && (!!flags.inputType || !flags.stripTypes),
    quiet: noWarnings || execArgv.slice(0, -2).includes("--no-warnings"),
    mapFile,
    missingMap,
    mapName,
    packageMap,
    nodeOptions,
    preserveSymlinks,
    cwd,
    execArgv: [...execArgv],
    source,
  };
}
