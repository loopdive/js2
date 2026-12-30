// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #10108: the website bundles the compiler for browsers. Node's modules are the website's stand-ins there, or else
 * empty. A named import that such a module lacks is an error, and then the website is not deployed.
 * #10202: a global of Node's that the compiler reads while it loads stops every page that compiles.
 */
import { isBuiltin } from "node:module";
import { createContext, Script } from "node:vm";
import { build, type BuildFailure, type BuildResult } from "esbuild";
import { expect, it } from "vitest";
import websiteConfig from "../website/playground/vite.config.js";

const PAGE_GLOBALS = { TextDecoder, TextEncoder, URL, WebAssembly, crypto, performance, setTimeout };

// Follow static imports only. Vite builds workers separately, and the compiler is needed at first compile.
it("the editor can start without the compiler, its Intl data or the TypeScript emitter", async () => {
  const { metafile } = await build({
    entryPoints: ["website/playground/main.ts"],
    bundle: true,
    format: "esm",
    write: false,
    metafile: true,
    packages: "external",
    external: ["*.css"],
    plugins: [
      {
        name: "editor startup",
        setup({ onResolve }) {
          onResolve({ filter: /.*/ }, ({ path, kind }) => {
            if (kind === "dynamic-import" || path.includes("?")) return { path, external: true };
          });
        },
      },
    ],
  });
  const paths = Object.keys(metafile.inputs);
  expect(paths).toContain("website/playground/program.ts");
  expect(paths).not.toContain("src/index.ts");
  expect(paths).not.toContain("src/stdlib/generated/intl-library.ts");
  const eager = Object.values(metafile.inputs).flatMap(({ imports }) =>
    imports.filter(({ kind }) => kind === "import-statement").map(({ path }) => path),
  );
  expect(eager).not.toContain("typescript");
});

it("the compiler's bundle for browsers finds each name that it imports, and loads without Node's globals", async () => {
  const { resolve } = await websiteConfig({ command: "build", mode: "production" });
  const standIns: Record<string, string> = resolve.alias;
  const result = await build({
    entryPoints: ["src/index.ts"],
    bundle: true,
    write: false,
    format: "iife",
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
  expect(result.errors.map(({ text, location }) => `${location?.file}: ${text}`)).toEqual([]);

  const [bundle] = (result as BuildResult<{ write: false }>).outputFiles;
  const page = createContext({ ...PAGE_GLOBALS });
  expect(() => new Script(bundle!.text).runInContext(page)).not.toThrow();
});

// #10309. An exact alias lookup in esbuild misses Vite's prefix matching.
it("Vite resolves the WASI component adapter's file reader in the browser build", async () => {
  const { resolveConfig } = await import("vite");
  const { resolve } = await websiteConfig({ command: "build", mode: "production" });
  const config = await resolveConfig({ configFile: false, resolve }, "build");
  const file = await config.createResolver()("node:fs/promises");
  expect(file).toBe(resolve.alias["node:fs/promises"]);
  const fs = await import(/* @vite-ignore */ file!);
  await expect(fs.readFile("adapter.wasm")).rejects.toThrow("not available in browser builds");
});

it("the browser cannot open or close native compiler diagnostics", async () => {
  const { resolve } = await websiteConfig({ command: "build", mode: "production" });
  const fs = await import(/* @vite-ignore */ resolve.alias["node:fs"]);
  for (const name of ["openSync", "closeSync"]) {
    expect(fs.default[name]).toBe(fs[name]);
    expect(() => fs[name]()).toThrow(name + "() is not available in browser builds");
  }
});
