/** Bundles what does not run from its sources, into out/: `npx tsx examples/module-server/prepare.mts`. */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { build } from "esbuild";

const HERE = import.meta.dirname;
const OUT = join(HERE, "out");
/** Installed beside the bundles instead of being in them. */
const packages = Object.fromEntries(
  ["typescript", "binaryen"].map((name) => {
    const manifest = join(HERE, "../../node_modules", name, "package.json");
    return [name, JSON.parse(readFileSync(manifest, "utf8")).version as string];
  }),
);

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT);
const { outputFiles } = await build({
  entryPoints: ["server", "compile-thread", "build"].map((name) => join(HERE, `${name}.ts`)),
  outdir: OUT,
  outExtension: { ".js": ".mjs" },
  chunkNames: "chunk-[hash]",
  bundle: true,
  splitting: true,
  platform: "node",
  format: "esm",
  external: [...Object.keys(packages), "typescript7", "typescript7/*"],
  logLevel: "error",
  write: false,
});
const hash = createHash("sha256").update(JSON.stringify(packages));
for (const { path, contents } of outputFiles) {
  writeFileSync(path, contents);
  hash.update(contents);
}
writeFileSync(join(OUT, "compiler.json"), JSON.stringify({ id: hash.digest("hex").slice(0, 16) }));
writeFileSync(join(OUT, "package.json"), JSON.stringify({ type: "module", dependencies: packages }));
await build({
  entryPoints: [join(HERE, "host.ts")],
  outfile: join(HERE, "site/host.js"),
  bundle: true,
  minify: true,
  format: "esm",
  target: "es2022",
});
