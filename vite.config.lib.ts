import { builtinModules } from "node:module";
import { relative, resolve } from "node:path";
import { DiagnosticCategory } from "typescript";
import { defineConfig, normalizePath, type ConfigEnv, type Plugin, type UserConfig } from "vite";
import { compilerChunk } from "./scripts/build/compiler-chunk";
import { declarationPlaces } from "./scripts/build/declaration-places.mjs";
import { separateLibraryDeclarations } from "./scripts/build/library-phases";
import { sourceFolders } from "./scripts/lib/workspace-packages.mjs";
import dts from "vite-plugin-dts";

// Library build config for npm publishing as @loopdive/js2.
// Unlike vite.config.ts (which targets browsers for the playground),
// this targets modern Node so top-level await, dynamic imports, and
// bare `node:*` / `fs` / `path` imports are preserved as externals.
const nodeBuiltins = [...builtinModules, ...builtinModules.map((m) => `node:${m}`)];
const PROCESS_ENV_BINDING = "__js2wasmProcessEnv";
const OUT_DIR = resolve(import.meta.dirname, "dist");
const declarationSources = {
  include: sourceFolders(import.meta.dirname).map((folder) => `${folder}/**/*.ts`),
  exclude: sourceFolders(import.meta.dirname).map((folder) => `${folder}/**/*.test.ts`),
};
const places = declarationPlaces(import.meta.dirname);

export function createLibraryConfig({ mode }: ConfigEnv, { declarations = true, declarationOnly = false } = {}) {
  const jsrBuild = mode === "jsr";

  const plugins: Plugin[] = declarations
    ? [
        dts({
          ...(declarationOnly ? { declarationOnly: true } : {}),
          // The plugin lays the declarations out as the repository is; `declarationPlaces` says where each is
          // published and how it names the others (#10820).
          entryRoot: ".",
          ...declarationSources,
          beforeWriteFile(filePath, content) {
            const path = normalizePath(relative(OUT_DIR, filePath));
            return { filePath: resolve(OUT_DIR, places.placeOf(path)!), content: places.textOf(path, content) };
          },
          rollupTypes: false,
          // The declarations of the copied parser (src/frontend/typescript-syntax), which the public ones refer to.
          copyDtsFiles: true,
          // Don't ship .d.ts.map: the published tarball has no src/, so their
          // "../src/*.ts" sources are dead references that just double the file
          // count. tsconfig keeps declarationMap on for in-repo editor
          // go-to-definition; this overrides it for the published lib build only.
          compilerOptions: { declarationMap: false },
          afterDiagnostic(diagnostics) {
            const errors = diagnostics.filter((entry) => entry.category === DiagnosticCategory.Error);
            if (errors.length) throw new Error(`Library declarations failed with ${errors.length} TypeScript error(s)`);
          },
        }),
      ]
    : [];
  if (!jsrBuild && !declarationOnly) plugins.push(compilerChunk());
  return {
    plugins,
    publicDir: false,
    // #6782 — the library must load and compile without a global `process`
    // (browser bundles, `delete globalThis.process`). `src/` reads its switches
    // through `readEnv()`, but a few files cannot be edited without breaking
    // the #3518 source receipts that pin their exact text, so the build also
    // routes every remaining `process.env` through one binding that is `{}`
    // when the host has no `process`. In Node it is the live `process.env`
    // object, so reads and writes behave exactly as before.
    define: { "process.env": PROCESS_ENV_BINDING },
    // JSR's 20 MiB package cap requires a minified dist build. Preserve
    // observable Function/Class names while shrinking the generated runtime.
    esbuild: jsrBuild ? { keepNames: true, legalComments: "none" } : undefined,
    build: {
      target: "node20",
      outDir: OUT_DIR,
      emptyOutDir: true,
      sourcemap: false,
      minify: jsrBuild ? "esbuild" : false,
      lib: {
        entry: {
          index: "src/index.ts",
          cli: "src/cli.ts",
          runtime: "src/runtime.ts",
          optimize: "src/optimize.ts",
          threads: "src/threads.ts",
          "part-worker": "src/part-worker.ts",
          "test262-compiler": "src/test262/worker-compiler.ts",
        },
        formats: ["es"],
        fileName: (_format, entry) => `${entry}.js`,
      },
      rollupOptions: {
        external: [
          "typescript",
          "binaryen",
          // #1288: TS7 is opt-in via JS2WASM_TS7=1; mark all its subpaths as
          // external so the lib build doesn't try to bundle them when
          // ts-api.ts conditionally requires them. The package is installed
          // under the `typescript7` alias (`typescript7@npm:typescript@^7`) so
          // it can coexist with the typescript@5 runtime dependency; the old
          // `@typescript/native-preview` pattern is kept so a consumer pinning
          // the frozen preview package still resolves it as external.
          /^typescript7(\/.*)?$/,
          /^@typescript\/native-preview(\/.*)?$/,
          ...nodeBuiltins,
        ],
        output: {
          intro: `const ${PROCESS_ENV_BINDING} = globalThis.process?.env ?? {};`,
          preserveModules: false,
          inlineDynamicImports: false,
        },
      },
    },
  } satisfies UserConfig;
}

export default defineConfig((env) => {
  if (env.command !== "build") return createLibraryConfig(env);
  const config = createLibraryConfig(env, { declarations: false });
  config.plugins.push(separateLibraryDeclarations(declarationSources));
  return config;
});
