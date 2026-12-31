/**
 * Vite plugin to serve the pre-built compiler bundle without going through
 * Vite's transform pipeline. This prevents the 9GB+ OOM caused by
 * import-analysis parsing the entire compiler source tree (#924).
 *
 * In dev mode:
 *   - Intercepts imports to `../src/index.js`, `../src/optimize.js`, `../src/runtime.js`
 *     from playground files and redirects them to a virtual shim module
 *   - The shim uses dynamic import(@vite-ignore) to load the pre-built bundle
 *     from `/@compiler-bundle.mjs`, which is served via middleware
 *   - Vite never parses the 2.3MB bundle — the browser loads it natively
 *
 * In production build:
 *   - Plugin is inactive (apply: "serve") — rollup handles source imports directly
 */
import type { Plugin } from "vite";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { execSync } from "node:child_process";
import { resolve } from "node:path";

const SHIM_ID = "\0compiler-bundle-shim";
const BINARYEN_URL = "\0binaryen-url";

/** What a browser has in place of the modules that the bundle leaves out. */
const STUBS: Readonly<Record<string, string>> = {
  path: "path-shim",
  fs: "node-fs-stub",
  module: "node-module-stub",
};

// Imports from src/ that should be redirected to the pre-built bundle.
const REDIRECTED_SOURCES = new Set([
  "../../src/index.js",
  "../../src/optimize.js",
  "../../src/runtime.js",
  "../../src/runtime/console-output.js",
  "../../src/compiler/python-modules.js",
  "../../src/compiler/python-session.js",
]);

/** The values that the playground's files import from the compiler. */
export function playgroundImports(): string[] {
  const names = readdirSync(import.meta.dirname)
    .filter((file) => file.endsWith(".ts"))
    .flatMap((file) => [
      ...readFileSync(resolve(import.meta.dirname, file), "utf-8").matchAll(/^import \{([^}]*)\} from "([^"]+)"/gm),
    ])
    .filter(([, , source]) => REDIRECTED_SOURCES.has(source!))
    .flatMap(([, list]) => list!.split(",").map((name) => name.trim()));
  return [...new Set(names)].filter((name) => name && !name.startsWith("type "));
}

export function compilerBundlePlugin(): Plugin {
  let bundleCache: string | null = null;

  return {
    name: "compiler-bundle",
    enforce: "pre", // run before Vite's internal resolver
    apply: "serve", // dev mode only

    resolveId(source, importer) {
      // Only intercept imports from playground files
      if (!importer || !importer.includes("/playground/")) return;
      if (source === "binaryen/index.js?url") return BINARYEN_URL;
      if (REDIRECTED_SOURCES.has(source)) {
        return SHIM_ID;
      }
    },

    load(id) {
      if (id === BINARYEN_URL) return 'export default "/@binaryen.mjs"';
      if (id !== SHIM_ID) return;

      // Return a tiny shim that dynamically imports the pre-built bundle.
      // The URL is constructed via expression so import-analysis won't
      // try to resolve/transform the 2.3MB bundle (which causes OOM).
      // Top-level await ensures exports are available synchronously to importers.
      return `
const __bundleUrl = "/@compiler-" + "bundle.mjs";
const __mod = await import(/* @vite-ignore */ __bundleUrl);

${playgroundImports()
  .map((name) => `export const ${name} = __mod.${name};`)
  .join("\n")}
`;
    },

    configureServer(server) {
      // Serve the compiler bundle as raw JS, bypassing Vite's transform pipeline.
      server.middlewares.use((req, res, next) => {
        const pathname = req.url?.split("?")[0];
        // Binaryen embeds a large Wasm binary. Transforming it as JavaScript overflows Vite's parser.
        if (pathname === "/@binaryen.mjs") {
          res.setHeader("Content-Type", "application/javascript; charset=utf-8");
          res.end(readFileSync(resolve(import.meta.dirname, "../../node_modules/binaryen/index.js")));
          return;
        }
        if (pathname !== "/@compiler-bundle.mjs") return next();

        if (!bundleCache) {
          const bundlePath = resolve(import.meta.dirname, "../../scripts/compiler-bundle.mjs");

          // Build the bundle on demand if it doesn't exist (gitignored artifact)
          if (!existsSync(bundlePath)) {
            const root = resolve(import.meta.dirname, "../..");
            console.log("[compiler-bundle] Building compiler bundle...");
            execSync("pnpm run build:compiler-bundle", {
              cwd: root,
              stdio: "inherit",
            });
          }

          let code = readFileSync(bundlePath, "utf-8");

          // Rewrite the bare specifiers of static imports to URLs that Vite resolves.
          code = code.replace(
            /^(import .* from )"(?:node:)?(\w+)"/gm,
            (_, start, name) => `${start}"/playground/stubs/${STUBS[name] ?? "node-stub"}.js"`,
          );

          // The bundle reads its settings from an environment that a browser does not have.
          bundleCache = `const process = { env: {} };\n${code}`;
        }

        res.setHeader("Content-Type", "application/javascript; charset=utf-8");
        res.setHeader("Cache-Control", "no-cache");
        res.end(bundleCache);
      });
    },
  };
}
