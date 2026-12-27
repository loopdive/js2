// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #10108: the website bundles the compiler for browsers. Node's modules are the website's stand-ins there, or else
 * empty. A named import that such a module lacks is an error, and then the website is not deployed.
 */
import { isBuiltin } from "node:module";
import { build, type BuildFailure } from "esbuild";
import { expect, it } from "vitest";
import websiteConfig from "../website/playground/vite.config.js";

it("the compiler's bundle for browsers finds each name that it imports", async () => {
  const { resolve } = await websiteConfig({ command: "build", mode: "production" });
  const standIns: Record<string, string> = resolve.alias;
  const { errors } = await build({
    entryPoints: ["src/index.ts"],
    bundle: true,
    write: false,
    format: "esm",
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
  }).catch((failure: BuildFailure) => failure);
  expect(errors.map(({ text, location }) => `${location?.file}: ${text}`)).toEqual([]);
});
