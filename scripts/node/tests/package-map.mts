// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { realpathSync } from "node:fs";
import { resolve, sep } from "node:path";
import { MessageChannel, receiveMessageOnPort, Worker } from "node:worker_threads";
import type { ProjectResolutionOptions } from "../../../src/project-resolution.ts";
import { isRequireMiss } from "../../../src/node/commonjs/cjs-request-error.ts";
import type { PackageFailure } from "../../../src/node/resolve/package-errors.ts";

type Lookup = NonNullable<ProjectResolutionOptions["packageMap"]>;

interface Guest {
  projectRoot: string;
  evalFile?: string;
  mapName?: string;
  guestFilename?: string;
}

interface Reply {
  file?: string;
  code?: string;
  message: string;
  syntax?: string;
  diagnostic?: string;
}

/** Node uses the real config path except for the empty map after a parse error. */
function packageLookup(file: string, guest: Guest | undefined, ask: (...args: Parameters<Lookup>) => Reply): Lookup {
  const root = guest && guest.projectRoot + sep;
  let invalid: PackageFailure["invalid"];
  return (id, parent, edge) => {
    let reply = ask(id, parent, edge);
    if (reply.file) return reply.file;
    if (isRequireMiss(reply, id, parent)) return null;
    if (
      guest &&
      root &&
      (edge === "require" || guest.evalFile?.endsWith(".mjs")) &&
      parent.startsWith(root) &&
      (guest.guestFilename || (file.startsWith(root) && realpathSync(file).startsWith(root)))
    ) {
      const message = (text: string) => {
        if (parent === guest.evalFile) text = text.replaceAll(parent, () => parent.slice(0, -4));
        const display = invalid ? guest.mapName : guest.guestFilename;
        if (display) text = text.replaceAll(file, () => display);
        return text.replaceAll(root, "/");
      };
      // Only a rejection from the native static linker can prevent the ES command from starting.
      if (edge === "import") {
        if (
          reply.diagnostic &&
          reply.code &&
          [
            "ERR_PACKAGE_MAP_INVALID",
            "ERR_PACKAGE_MAP_EXTERNAL_FILE",
            "ERR_PACKAGE_MAP_KEY_NOT_FOUND",
            "ERR_MODULE_NOT_FOUND",
            "ERR_PACKAGE_PATH_NOT_EXPORTED",
            "ERR_INVALID_PACKAGE_TARGET",
          ].includes(reply.code)
        )
          return { importError: message(reply.diagnostic) };
        throw Error(`${reply.code}: ${reply.message}`);
      }
      if (reply.code === "ERR_PACKAGE_MAP_INVALID") {
        // The worker now has an empty map. Let execution order consume the parse error.
        invalid = { message: message(reply.message), syntax: reply.syntax };
        reply = ask(id, parent, edge);
      }
      if (reply.code === "ERR_PACKAGE_MAP_EXTERNAL_FILE" || reply.code === "ERR_PACKAGE_MAP_KEY_NOT_FOUND")
        return { code: reply.code, message: message(reply.message), invalid };
    }
    throw Error(`${reply.code}: ${reply.message}`);
  };
}

/** One native Node loader per map, shared by all entries in the build. */
export async function withPackageMap<T>(
  file: string,
  build: (lookup: Lookup) => Promise<T>,
  guest?: Guest,
): Promise<T> {
  return withNodeLoader(file, false, ({ packageMap }) => build(packageMap!), guest);
}

/** A native loader owns all resolution flags for the lifetime of one linked graph. */
export async function withNodeLoader<T>(
  file: string | undefined,
  preserve: boolean,
  build: (hooks: Pick<ProjectResolutionOptions, "packageMap" | "preserveSymlinks">) => Promise<T>,
  guest?: Guest,
): Promise<T> {
  if (!file && !preserve) return build({});
  const execArgv = ["--no-warnings", "--experimental-import-meta-resolve"];
  if (file) {
    if (!process.allowedNodeEnvironmentFlags.has("--experimental-package-map"))
      throw Error(`Node ${process.version} does not support --experimental-package-map`);
    execArgv.push("--experimental-package-map=" + resolve(file));
  }
  if (preserve) execArgv.push("--preserve-symlinks");
  const { port1, port2 } = new MessageChannel();
  const ready = new Int32Array(new SharedArrayBuffer(4));
  const worker = new Worker(new URL("./package-map-worker.mjs", import.meta.url), {
    execArgv,
    workerData: { port: port2, ready },
    transferList: [port2],
  });
  try {
    await new Promise<void>((accept, reject) => {
      worker.once("error", reject);
      port1.once("message", () => accept());
    });
    // The graph walk is synchronous. Only one lookup can be outstanding.
    let timedOut = false;
    const ask = (id: string, parent: string, edge: string, paths?: string[]): Reply => {
      if (timedOut) throw Error("Node loader worker unavailable");
      Atomics.store(ready, 0, 0);
      port1.postMessage({ id, parent, edge, paths });
      timedOut = Atomics.wait(ready, 0, 0, 10000) === "timed-out";
      if (timedOut) throw Error("Node loader lookup timed out");
      const response = receiveMessageOnPort(port1);
      if (!response) throw Error("Missing Node loader worker response");
      return response.message;
    };
    return await build({
      packageMap: file ? packageLookup(resolve(file), guest, ask) : undefined,
      preserveSymlinks: preserve
        ? (id, parent, paths) => {
            const reply = ask(id, parent, "require", paths);
            if (reply.file) return reply.file;
            if (isRequireMiss(reply, id, parent)) return null;
            throw Error(`${reply.code}: ${reply.message}`);
          }
        : undefined,
    });
  } finally {
    port1.close();
    await worker.terminate();
  }
}
