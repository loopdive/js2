// Builds every workload: `npx tsx examples/edge-workloads/build.mts [workload …]`. The results are in `out/`.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build as bundle, type Plugin } from "esbuild";
import { compileProject, type CompileOptions } from "../../src/index.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = join(HERE, "out");
const BINARYEN = join(HERE, "../../node_modules/binaryen/bin");

export const WORKERS = ["api", "session", "page", "redirects"] as const;
export const FUNCTIONS = ["volume-discount", "cart-validation"] as const;
export const TARGETS = ["standalone", "linear"] as const;
export type Target = (typeof TARGETS)[number];

/** What a build of `workload` is called; "js" is the source itself. */
export const outputOf = (workload: string, engine: Target | "js"): string => join(OUT, `${workload}-${engine}`);

async function compileTo(source: string, output: string, options: CompileOptions): Promise<void> {
  const result = await compileProject(source, { allowJs: true, ir: true, ...options });
  if (!result.success) throw new Error(result.errors.map(({ message }) => message).join("\n"));
  writeFileSync(output, result.binary);
}

/** Lets the bundler take `file` for the import "workload" and leave the WebAssembly to the platform. */
const workloadPlugin = (file: string): Plugin => ({
  name: "workload",
  setup(build) {
    build.onResolve({ filter: /^workload$/ }, () => ({ path: file }));
    build.onResolve({ filter: /\.wasm$/ }, ({ path }) => ({ path, external: true }));
  },
});

/** `workerd serve <directory>/config.capnp` runs it on the address that `--socket-addr http=…` names. */
async function writeWorker(directory: string, workload: string, isCompiled: boolean): Promise<void> {
  const source = join(HERE, "workers", `${workload}.js`);
  const plain = join(directory, "plain.js");
  if (!isCompiled) {
    writeFileSync(plain, `import { handle } from ${JSON.stringify(source)};\nexport const start = () => handle;\n`);
  }
  await bundle({
    entryPoints: [join(HERE, "workers/worker.js")],
    outfile: join(directory, "worker.js"),
    bundle: true,
    minify: true,
    format: "esm",
    plugins: [workloadPlugin(isCompiled ? join(HERE, "workers/compiled.js") : plain)],
  });
  const wasm = isCompiled ? `(name = "./program.wasm", wasm = embed "program.wasm"),` : "";
  writeFileSync(
    join(directory, "config.capnp"),
    readFileSync(join(HERE, "workers/config.capnp"), "utf8").replace("# PROGRAM", wasm),
  );
}

async function buildWorker(workload: string): Promise<void> {
  mkdirSync(outputOf(workload, "js"), { recursive: true });
  await writeWorker(outputOf(workload, "js"), workload, false);
  for (const target of TARGETS) {
    const directory = outputOf(workload, target);
    mkdirSync(directory, { recursive: true });
    await compileTo(join(HERE, "workers", `${workload}.js`), join(directory, "program.wasm"), {
      target,
      optimize: true,
    });
    await writeWorker(directory, workload, true);
  }
}

// Of what js2wasm and Binaryen can use, without what Wasmtime does not read yet.
const FEATURES = ["--all-features", "--disable-compact-imports", "--disable-custom-descriptors"];
const binaryen = (tool: string, ...args: string[]): string =>
  execFileSync(process.execPath, [join(BINARYEN, tool), ...FEATURES, ...args], {
    encoding: "utf8",
    maxBuffer: 2 ** 30,
  });

/** What joins a program of a target to Shopify, next to it in `shopify/`: later parts call earlier ones. */
const ADAPTERS: Record<Target, readonly string[]> = {
  standalone: ["adapter"],
  linear: ["memory-texts", "adapter"],
};

/** Joins the compiled `program` and its target's `ADAPTERS` to one module that exports only `run`. */
function linkFunction(program: string, target: Target, output: string): void {
  const [merged, text] = ["merged.wasm", "merged.wat"].map((name) => `${output}.${name}`);
  let joined = program;
  for (const part of ADAPTERS[target]) {
    const adapter = `${output}.${part}.wasm`;
    binaryen("wasm-as", join(HERE, "shopify", `${part}.wat`), "-o", adapter);
    binaryen("wasm-merge", joined, "program", adapter, part, "-o", merged!);
    joined = merged!;
  }
  // The program's exports have done their part, and keep the optimizer from dropping what only they reach.
  const module = binaryen("wasm-dis", merged!).replace(/^ \(export "__.*\n/gm, "");
  writeFileSync(text!, module);
  binaryen("wasm-opt", text!, "-Oz", "-o", output);
}

async function buildFunction(workload: string): Promise<void> {
  const source = join(HERE, "shopify", `${workload}.js`);
  for (const target of TARGETS) {
    const program = `${outputOf(workload, target)}.program.wasm`;
    await compileTo(source, program, { target, optimize: true, prefer: "compact" });
    linkFunction(program, target, `${outputOf(workload, target)}.wasm`);
  }
  // What Shopify's own build makes of the same file, up to the call of Javy (`bench.mts`).
  await bundle({
    stdin: {
      contents: `import { run } from "./${basename(source)}";\nShopifyFunction.writeOutput(run(ShopifyFunction.readInput()));`,
      resolveDir: dirname(source),
    },
    outfile: `${outputOf(workload, "js")}.js`,
    bundle: true,
    target: "es2022",
    format: "esm",
  });
}

export async function build(workloads: readonly string[]): Promise<void> {
  mkdirSync(OUT, { recursive: true });
  for (const workload of workloads) {
    await ((WORKERS as readonly string[]).includes(workload) ? buildWorker(workload) : buildFunction(workload));
    console.log(`built ${workload}`);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const chosen = process.argv.slice(2);
  await build(chosen.length > 0 ? chosen : [...WORKERS, ...FUNCTIONS]);
}
