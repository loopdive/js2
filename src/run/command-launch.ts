// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Match guest invocations against precompiled programs, before allocating transfer buffers. */
import { evalFlags, mapKey, type GuestPackageMap } from "../shared/contracts/eval-command.js";
import { scriptLaunch } from "../shared/contracts/script-command.js";
import type { Stream } from "./command-children.js";
import type { CommandSurroundings } from "./wasi-command.js";

export interface LaunchRequest {
  op?: "start" | "poll" | "kill";
  id: number;
  signal?: unknown;
  ipc?: boolean;
  streams: Stream[];
  file: string;
  args: string[];
  cwd?: string;
  packageMap?: GuestPackageMap;
  envPairs: string[];
  timeout?: number;
  maxBuffer?: number;
}

const texts = (items: unknown): items is string[] =>
  Array.isArray(items) && items.every((s) => typeof s === "string" && !s.includes("\0"));

const absolute = (path?: string): path is string =>
  typeof path === "string" && path.startsWith("/") && !path.includes("\0");

function evaluationKey(cwd: string, execArgv: readonly string[], nodeOptions?: string) {
  return JSON.stringify({ cwd, execArgv, nodeOptions: nodeOptions || undefined });
}

/** Match Node's option vector through the source. Subsequent strings are ordinary process.argv data. */
function evaluations(command: CommandSurroundings) {
  type Image = { binary: Uint8Array; startup: string };
  type Variants = { readMap: string; images: Map<string, Image> };
  const commands = new Map<string, Image | Variants>();
  for (const { cwd, execArgv, binary, packageMap, nodeOptions } of command.childEvaluations ?? []) {
    const key = evaluationKey(cwd, execArgv, nodeOptions);
    const previous = commands.get(key);
    if (
      !absolute(cwd) ||
      !texts(execArgv) ||
      execArgv.length < 2 ||
      execArgv.findIndex(isEval) !== execArgv.length - 2 ||
      (previous && "binary" in previous) ||
      (previous && packageMap === undefined) ||
      !(binary instanceof Uint8Array)
    )
      throw new TypeError("childEvaluations requires a distinct absolute cwd and Node options ending in -e and source");
    const { mapName: name, noWarnings } = evalFlags(execArgv, nodeOptions);
    const image = {
      binary: new Uint8Array(binary),
      startup: nodeOptions ? JSON.stringify({ cwd, execArgv, noWarnings }) : key,
    };
    if (packageMap === undefined) {
      commands.set(key, image);
      continue;
    }
    const version = mapKey(packageMap);
    if (!name || !version || previous?.images.has(version))
      throw new TypeError("childEvaluations requires a package map flag and distinct guest maps");
    const variants = previous ?? {
      readMap: name.startsWith("/") ? name : cwd.replace(/\/$/, "") + "/" + name,
      images: new Map<string, Image>(),
    };
    variants.images.set(version, image);
    commands.set(key, variants);
  }
  return (key: string, map?: GuestPackageMap) => {
    const entry = commands.get(key);
    if (!entry || "binary" in entry) return map === undefined ? entry : undefined;
    if (map === undefined) return { readMap: entry.readMap };
    const version = mapKey(map);
    return version ? entry.images.get(version) : undefined;
  };
}

const isEval = (arg: string) => arg === "-e" || arg === "--eval";

/** No path resolution on the host. A flag after the script belongs to process.argv. */
function scripts(command: CommandSurroundings, images: ReadonlyMap<string, Uint8Array>) {
  const commands = new Map<string, { filename: string; binary: Uint8Array; flags: string }>();
  const key = (cwd: string, args: readonly string[], preserve: boolean) => JSON.stringify([cwd, args, preserve]);
  // CLI and environment variants may share an image. Snapshot that image once per parent.
  const snapshots = new WeakMap<Uint8Array, Uint8Array>();
  for (const item of command.childScripts ?? []) {
    const { cwd, script, execArgv = [], preserveSymlinksEnv = false, binary } = item;
    const { filename } = scriptLaunch(item);
    const id = key(cwd, [...execArgv, script], preserveSymlinksEnv);
    if (commands.has(id) || !(binary instanceof Uint8Array) || (!execArgv.length && cwd === "/" && images.has(script)))
      throw new TypeError("childScripts requires distinct script launches and Wasm bytes");
    const image = snapshots.get(binary) ?? new Uint8Array(binary);
    snapshots.set(binary, image);
    commands.set(id, { filename, binary: image, flags: JSON.stringify(execArgv) });
  }
  return (request: LaunchRequest, env: Record<string, string>) => {
    if (!commands.size || request.packageMap !== undefined) return;
    const cwd = request.cwd === undefined ? "/" : request.cwd;
    let at = 1;
    while (request.args[at]?.startsWith("-")) at++;
    if (at >= request.args.length || !absolute(cwd)) return;
    const item = commands.get(key(cwd, request.args.slice(1, at + 1), env.NODE_PRESERVE_SYMLINKS === "1"));
    if (!item) return;
    env.JS2_WASI_EXEC_ARGV = item.flags;
    env.JS2_WASI_CWD = cwd;
    return { binary: item.binary, args: [item.filename, ...request.args.slice(at + 1)] };
  };
}

/** Guest names are exact keys. The host never looks them up in its filesystem. */
export function prepareLaunch(root: Uint8Array, command: CommandSurroundings) {
  const { selfSpawn, allowChildTCP } = command;
  const snippets = evaluations(command);
  const entry = command.args?.[0];
  if (!absolute(selfSpawn) || !absolute(entry))
    throw new TypeError("selfSpawn requires absolute guest executable and entry paths");
  const images = new Map([[entry, root]]);
  for (const [name, bytes] of command.childPrograms ?? []) {
    if (!absolute(name) || images.has(name) || !(bytes instanceof Uint8Array))
      throw new TypeError("childPrograms requires distinct absolute guest paths and Wasm bytes");
    images.set(name, new Uint8Array(bytes));
  }
  const script = scripts(command, images);
  return (request: LaunchRequest) => {
    if (request?.file !== selfSpawn || !texts(request.args) || request.args[0] !== selfSpawn) return undefined;
    const [, name] = request.args;
    const env = childEnvironment(request, selfSpawn);
    if (!env) return undefined;
    let binary: Uint8Array | undefined;
    let args: string[];
    const linked = script(request, env);
    if (linked) ({ binary, args } = linked);
    else if (absolute(name)) {
      if (request.cwd !== undefined || request.packageMap !== undefined) return undefined;
      binary = images.get(name);
      args = request.args.slice(1);
    } else {
      const cwd = request.cwd === undefined ? "/" : request.cwd;
      const at = request.args.findIndex(isEval);
      if (!absolute(cwd) || at < 1 || at + 1 >= request.args.length) return undefined;
      const execArgv = request.args.slice(1, at + 2);
      const key = evaluationKey(cwd, execArgv, env.NODE_OPTIONS);
      const selected = snippets(key, request.packageMap);
      if (!selected || "readMap" in selected) return selected;
      binary = selected.binary;
      env.JS2_WASI_EVAL = selected.startup;
      args = ["[eval]", ...request.args.slice(at + 2)];
    }
    if (!binary) return undefined;
    // Transfer a private copy only after stream, concurrency and size checks have passed.
    return () => {
      const header = Buffer.from(JSON.stringify({ args, env, allowChildTCP, totalMemory: command.totalMemory }) + "\n");
      const data = new Uint8Array(header.length + binary.length);
      data.set(header);
      data.set(binary, header.length);
      return data;
    };
  };
}

/** Guest names and values go to WASI only, never the executable, flags or environment of the host. */
function childEnvironment(request: LaunchRequest, executable: string) {
  if (!texts(request.envPairs)) return undefined;
  const env: Record<string, string> = Object.create(null);
  for (const pair of request.envPairs) {
    const split = pair.indexOf("=");
    if (split < 1) return undefined;
    const key = pair.slice(0, split);
    if (
      ![
        "JS2_WASI_EVAL",
        "JS2_WASI_EXEC_ARGV",
        "JS2_WASI_TOTAL_MEMORY",
        "JS2_WASI_CWD",
        "JS2_WASI_SPAWN_FD",
        "JS2_WASI_TCP_FD",
        "JS2_WASI_IPC_FD",
        "JS2_WASI_PIPES",
      ].includes(key)
    )
      env[key] = pair.slice(split + 1);
  }
  if (request.op === "start") {
    if (!Array.isArray(request.streams) || request.streams.length > 32) return undefined;
    const pipes = request.streams.flatMap((s, fd) => (fd >= 3 && s === "pipe" ? [fd] : []));
    if (pipes.length) env.JS2_WASI_PIPES = pipes.join(",");
  }
  if (request.ipc === true) {
    const fd = Number(env.NODE_CHANNEL_FD);
    if (
      request.op !== "start" ||
      !Number.isInteger(fd) ||
      fd < 3 ||
      fd >= 32 ||
      (request.streams[fd] !== "ignore" && !(fd === 3 && request.streams.length === 3)) ||
      env.NODE_CHANNEL_SERIALIZATION_MODE !== "json"
    )
      return undefined;
  } else {
    Reflect.deleteProperty(env, "NODE_CHANNEL_FD");
    Reflect.deleteProperty(env, "NODE_CHANNEL_SERIALIZATION_MODE");
  }
  env.JS2_WASI_EXEC_PATH = executable;
  return env;
}
