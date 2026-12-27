// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #10108: the website bundles the compiler for browsers. Node's modules are the website's stand-ins there, or else
 * empty. A named import that such a module lacks is an error, and then the website is not deployed.
 * A name that only Node has, read while the compiler loads, stops the playground and each program on a page.
 */
import { isBuiltin } from "node:module";
import { createContext, runInContext } from "node:vm";
import { build, type BuildFailure } from "esbuild";
import { expect, it } from "vitest";
import websiteConfig from "../website/playground/vite.config.js";

it("the compiler's bundle for browsers finds each name that it uses, and loads", async () => {
  const { resolve } = await websiteConfig({ command: "build", mode: "production" });
  const standIns: Record<string, string> = resolve.alias;
  const { errors, outputFiles } = await build({
    entryPoints: ["src/index.ts"],
    bundle: true,
    write: false,
    format: "iife",
    globalName: "js2",
    platform: "browser",
    logLevel: "silent",
    plugins: [
      {
        name: "Node's modules on the website",
        setup({ onResolve, onLoad }) {
          onResolve({ filter: /.*/ }, ({ path }) => {
            if (standIns[path]) return { path: standIns[path] };
            return isBuiltin(path) ? { path, namespace: "empty" } : undefined;
          });
          onLoad({ filter: /.*/, namespace: "empty" }, () => ({ contents: "export default {};" }));
        },
      },
    ],
  }).catch((failure: BuildFailure) => ({ ...failure, outputFiles: [] }));
  expect(errors.map(({ text, location }) => `${location?.file}: ${text}`)).toEqual([]);
  // A context has the names of the language, but none of Node's.
  const page = createContext({ console, TextDecoder, TextEncoder, URL, performance, setTimeout, WebAssembly });
  runInContext(outputFiles[0]!.text, page);
  expect(runInContext("typeof js2.compile", page)).toBe("function");
});
