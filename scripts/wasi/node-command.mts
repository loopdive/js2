// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Run a Node test as a WASI command. The standalone census has its own verdict.
 * Usage: node --import tsx scripts/wasi/node-command.mts [loader flags] entry [children...]
 * All paths are relative to test/. A map requires a Node version with the flag at build time.
 */
import { readFileSync, realpathSync, statSync } from "node:fs";
import { totalmem } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { compileProject, type CompileResult } from "../../src/index.ts";
import { projectGuestFilename } from "../../src/resolve/keyed-project-graph.ts";
import { runCommand } from "../../src/threads.ts";
import type { ProjectResolutionOptions } from "../../src/project-resolution.ts";
import { evaluation, physical } from "../node/tests/eval-command.mts";
import { withGuestMap } from "../node/tests/guest-package-map.mts";
import { scriptLaunch, type ScriptCommand } from "../../src/node/contracts/script-command.ts";
import { loaderFlags, type EvalCommand } from "../../src/node/contracts/eval-command.ts";
import { withNodeLoader } from "../node/tests/package-map.mts";
import { CHECKOUT } from "../node/tests/fetch.mjs";
import { flagsOf } from "../node/tests/source-facts.mts";

const targets = ["standalone", "linear"] as const;
type Target = (typeof targets)[number];

function image(result: CompileResult | undefined, name: string, target: Target) {
  if (!result?.success) {
    const why = result?.errors.map((e) => e.message).join("\n") ?? "no output";
    throw Error(`${name} (${target}): ${why}`);
  }
  return result.binary;
}

async function buildCommand(projectRoot: string, file: string, hooks: ProjectResolutionOptions) {
  const result = await compileProject(file, {
    target: "standalone",
    environment: "wasi",
    platform: "node",
    besideLinear: true,
    prefer: "quick-build",
    skipSemanticDiagnostics: true,
    emitWat: false,
    resolve: { projectRoot, ...hooks },
  });
  return { standalone: image(result, file, "standalone"), linear: image(result.linear, file, "linear") };
}

/** All entries use the same path for a given file, even across sibling directories and package boundaries. */
export async function nodeCommands(
  root: string,
  entry: string,
  children: readonly (string | EvalCommand | ScriptCommand)[],
  mapFile?: string,
  startup: Pick<ProjectResolutionOptions, "guestCommonJs" | "workerDirectories"> & {
    allowAsyncSpawn?: boolean;
    execArgv?: readonly string[];
    env?: Readonly<Record<string, string>>;
  } = {},
) {
  const projectRoot = realpathSync(root);
  function entryFile(name: string) {
    const file = resolve(projectRoot, name);
    const guest = projectGuestFilename(projectRoot, file);
    if (!guest || !projectGuestFilename(projectRoot, realpathSync(file)))
      throw Error(`Expected distinct entries under the test root: ${name}`);
    return { file, guest };
  }
  const names = new Set<string>();
  const entries = [entry, ...children.filter((child) => typeof child === "string")].map((name) => {
    const { file, guest } = entryFile(name);
    if (names.has(guest)) throw Error(`Expected distinct entries under the test root: ${name}`);
    names.add(guest);
    return { file, guest };
  });
  const flags = flagsOf(readFileSync(entries[0]!.file, "utf8"));
  const execArgv = [...(flags?.split(/\s+/) ?? []), ...(startup.execArgv ?? [])];
  const switches = loaderFlags(execArgv, startup.env?.NODE_PRESERVE_SYMLINKS === "1");
  const { mapName } = switches;
  if (mapName && mapFile) throw Error("Duplicate package map");
  const config = mapName ?? mapFile;
  const scripts = [];
  const evaluations = [];
  for (const child of children) {
    if (typeof child === "string") continue;
    if ("script" in child) {
      const { filename, flags } = scriptLaunch(child);
      if (!statSync(physical(projectRoot, child.cwd)).isDirectory()) throw Error("Expected a script working directory");
      const { file } = entryFile(filename.slice(1));
      scripts.push({ file, flags, command: child });
    } else evaluations.push(evaluation(projectRoot, child));
  }
  const link = (
    file: string,
    flags: ReturnType<typeof loaderFlags>,
    map?: string,
    project: ProjectResolutionOptions = {},
  ) =>
    withNodeLoader(
      map === undefined ? undefined : resolve(projectRoot, map),
      flags.preserveSymlinks,
      (hooks) =>
        buildCommand(projectRoot, file, {
          ...project,
          ...hooks,
          experimentalPackageMap: !!flags.mapName,
          preserveSymlinksMain: flags.preserveSymlinksMain,
        }),
      { projectRoot },
    );
  const first = entries[0]!;
  const main = first.guest;
  const { guestCommonJs, workerDirectories } = startup;
  const parent = await link(first.file, switches, config, { guestCommonJs, workerDirectories });
  // CLI and environment switches can select the same graph with different startup metadata.
  const variants = new Map<string, Awaited<ReturnType<typeof buildCommand>>>();
  const linkedScripts = [];
  for (const { file, flags, command } of scripts) {
    const key = JSON.stringify([file, flags]);
    let images = variants.get(key);
    if (!images) {
      images = await link(file, flags);
      variants.set(key, images);
    }
    linkedScripts.push({ command, images });
  }
  // A named script launch has its own options. Never inherit the parent's CLI switches.
  const programs = new Map<string, Awaited<ReturnType<typeof buildCommand>>>();
  if (entries.length > 1)
    await withNodeLoader(
      mapFile === undefined ? undefined : resolve(projectRoot, mapFile),
      false,
      async (hooks) => {
        for (const { file, guest } of entries.slice(1))
          programs.set(guest, await buildCommand(projectRoot, file, hooks));
      },
      { projectRoot },
    );
  const compiled = [];
  for (const item of evaluations) {
    const { file, cwd, execArgv, nodeOptions, source, mapFile, mapName, packageMap, preserveSymlinks, inputType } =
      item;
    const entrySource = inputType === "module" ? { moduleEval: { source, main: item.main } } : { commonJsEval: source };
    const build = (path?: string) =>
      withNodeLoader(
        path,
        preserveSymlinks,
        (hooks) =>
          buildCommand(projectRoot, file, {
            ...hooks,
            ...entrySource,
            experimentalPackageMap: mapName && item.quiet ? "quiet" : !!mapName,
          }),
        {
          projectRoot,
          evalFile: file,
          mapName,
          guestFilename: packageMap?.filename ?? item.missingMap,
        },
      );
    const images =
      packageMap || item.missingMap ? await withGuestMap(projectRoot, packageMap, build) : await build(mapFile);
    compiled.push({ cwd, execArgv, nodeOptions, packageMap, images });
  }
  // Match the Node test runner's os binding. Host facts travel at launch,
  // never in a compiled image that can be used on another machine.
  const env: Record<string, string> = { ...startup.env };
  if (execArgv.length) env.JS2_WASI_EXEC_ARGV = JSON.stringify(execArgv);
  return targets.map((target) => {
    const childScripts = linkedScripts.map(({ command, images }) => ({ ...command, binary: images[target] }));
    const childPrograms = new Map([...programs].map(([key, images]) => [key, images[target]]));
    const childEvaluations = compiled.map(({ images, ...command }) => ({ ...command, binary: images[target] }));
    return {
      target,
      binary: parent[target],
      command: {
        args: [main],
        totalMemory: totalmem(),
        env,
        selfSpawn: "/bin/js2",
        allowAsyncSpawn: startup.allowAsyncSpawn,
        childScripts,
        childPrograms,
        childEvaluations,
      },
    };
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const execArgv: string[] = [];
  while (args[0]?.startsWith("--")) {
    const arg = args.shift()!;
    execArgv.push(arg);
    if (arg === "--experimental-package-map" && args.length) execArgv.push(args.shift()!);
  }
  const value = process.env.NODE_PRESERVE_SYMLINKS;
  const env = value === undefined ? undefined : { NODE_PRESERVE_SYMLINKS: value };
  const [entry, ...children] = args;
  if (!entry) throw Error("Expected a test entry followed by optional child scripts relative to test/");
  const programs = await nodeCommands(join(CHECKOUT, "test"), entry, children, undefined, { execArgv, env });
  for (const { target, binary, command } of programs) {
    const status = runCommand(binary, command);
    console.error(JSON.stringify({ entry, target, status }));
    if (status !== 0) process.exitCode = 1;
  }
}
