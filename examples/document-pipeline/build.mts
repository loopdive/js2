// Compiles the modules and bundles both hosts, Node and the page: `npx tsx examples/document-pipeline/build.mts [module …]`, into `out/`.
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build as bundle } from "esbuild";
import { compileProject } from "../../src/index.ts";
import type { Catalog, Pipeline, Shapes } from "./host/pipeline.ts";

export const HERE = dirname(fileURLToPath(import.meta.url));
export const OUT = join(HERE, "out");

const readJson = (name: string) => JSON.parse(readFileSync(join(HERE, name), "utf8"));
export const catalog: Catalog = readJson("modules.json");
export const shapes: Shapes = readJson("shapes.json");
export const pipeline: Pipeline = readJson("pipeline.json");

export async function build(modules: readonly string[] = Object.keys(catalog)): Promise<void> {
  mkdirSync(OUT, { recursive: true });
  await bundle({
    entryPoints: { thread: join(HERE, "host/node/thread.ts") },
    outdir: OUT,
    outExtension: { ".js": ".mjs" },
    bundle: true,
    format: "esm",
    platform: "node",
  });
  await bundle({
    entryPoints: { page: join(HERE, "page/page.ts"), "page-thread": join(HERE, "page/thread.ts") },
    outdir: OUT,
    bundle: true,
    format: "esm",
    target: "es2022",
    loader: { ".txt": "text" },
  });
  cpSync(join(HERE, "page/index.html"), join(OUT, "index.html"));
  for (const module of modules) {
    const source = join(HERE, "modules", `${module}.js`);
    const result = await compileProject(source, { allowJs: true, ir: true, target: "standalone", optimize: true });
    if (!result.success) throw new Error(result.errors.map(({ message }) => message).join("\n"));
    writeFileSync(join(OUT, `${module}.wasm`), result.binary);
    console.log(`${module}: ${Math.round(result.binary.length / 1000)} kB`);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const chosen = process.argv.slice(2);
  await build(chosen.length > 0 ? chosen : undefined);
}
