// Prints the SHA-256 of the Wasm each measured program compiles to, with one bundled compiler.
//   node bytes.mjs <compiler bundle> [names]      (names as in cov.mjs; default: all 21)
import fs from "node:fs";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
const root = process.cwd() + "/";
const [bundle, only] = process.argv.slice(2);
const M = await import(pathToFileURL(bundle).href);
const { buildDriver, COMMON_OPTIONS, PREPARED_OPTIONS } = await import(root + "benchmarks/octane/driver.mjs");
const { programNamed } = await import(root + "benchmarks/speed-guard/programs.mjs");
const AWFY = process.env.AWFY_BUNDLES ?? "";
const octane = (bench) => ({
  name: "octane-" + bench,
  compile: () =>
    M.compile(buildDriver(bench, { typed: true }), { fileName: "octane.ts", ...COMMON_OPTIONS, ...PREPARED_OPTIONS }),
});
const awfy = (file) => ({
  name: file.replace(".js", ""),
  compile: () =>
    M.compile(fs.readFileSync(AWFY + file, "utf8"), { fileName: "a.js", ...COMMON_OPTIONS, ...PREPARED_OPTIONS }),
});
const guard = (name) => ({ name: "guard-" + name, compile: () => programNamed(name).compile(M) });
const all = [
  guard("acorn-wasmgc"),
  guard("acorn-linear"),
  ...["crypto", "richards", "deltablue", "raytrace", "navier-stokes", "splay"].map(guard),
  ...["earley-boyer", "box2d", "regexp", "zlib", "code-load"].map(octane),
  ...(AWFY ? fs.readdirSync(AWFY) : []).filter((f) => f.endsWith(".js")).map(awfy),
];
const names = only ? new Set(only.split(",")) : undefined;
for (const job of all.filter((job) => !names || names.has(job.name))) {
  try {
    const result = await job.compile();
    console.log(
      job.name,
      result.success
        ? createHash("sha256").update(result.binary).digest("hex").slice(0, 16) + " " + result.binary.length
        : "FAIL",
    );
  } catch (error) {
    console.log(job.name, "THROW", String(error?.message ?? error).slice(0, 120));
  }
}
process.exit(0);
