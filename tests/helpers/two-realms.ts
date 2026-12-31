// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// A program of two realms: the Test262 prelude, whose `$262.createRealm()` makes the second, and a test body.
import { readFileSync } from "node:fs";
import { createContext, runInContext, runInNewContext } from "node:vm";
import { compileAfterRpc } from "./prepared-compile-after-rpc.js";
import { agreesWithNode, runnerOptions } from "./prepared-node-agreement.js";
import { instantiatePreparedArtifact } from "../../src/test262/test262-prepared-runtime.js";
import { wasmErrorSite } from "../../scripts/lib/wasm-exn-render.mjs";

export const PRELUDE = readFileSync(new URL("../../scripts/test262-fyi-runtime.js", import.meta.url), "utf8");

/**
 * node's `out` for `body` after the prelude, in a fresh context whose private entry answers another one's global
 * object. Neither is the compiler's realm, which a body that writes a built-in prototype would change.
 */
export const inTwoRealms = (body: string): string =>
  String(
    runInContext(
      `(function () {\n${body}\nreturn out;\n})()`,
      createContext({ __js2wasm_create_realm: () => runInNewContext("globalThis") }),
    ),
  );

/** The innermost frames of the trap that ends `body` after the prelude. */
export async function stopOf(body: string): Promise<readonly string[]> {
  const { exports } = instantiatePreparedArtifact(
    await compileAfterRpc(`${PRELUDE}\n${body}`, runnerOptions()),
  ).instance;
  try {
    (exports.__module_init as () => void)();
  } catch (error) {
    return wasmErrorSite(error).frames.slice(0, 2);
  }
  return ["no stop"];
}

export const OTHER = "var other = $262.createRealm().global;\nvar out = '';\n";
/** Holds `body` after the prelude and {@link OTHER} to node's `out`. */
export const agreesInTwoRealms = (body: string) =>
  agreesWithNode(`${PRELUDE}\n${OTHER}${body}`, true, runnerOptions(), inTwoRealms);
