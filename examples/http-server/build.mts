// Compiles `server.cjs` with Node's own modules: `npx tsx examples/http-server/build.mts`. Takes about 6 minutes and
// 9 GB of memory. The result is `out/server.wasm`, whose only imports are the clock and the timers of its host.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build as bundle } from "esbuild";
import { NodeLibrary } from "../../scripts/node-lib/lib-source.mts";
import { CHECKOUT } from "../../scripts/node-tests/fetch.mjs";
import { loadTestGraph } from "../../scripts/node-tests/graph.mts";
import { compileMulti } from "../../src/index.ts";

const pathOf = (name: string): string => fileURLToPath(new URL(name, import.meta.url));
const textOf = (name: string): string => readFileSync(pathOf(name), "utf8");

/** `gateway.cjs` and the files it requires, in one script behind Node's modules. */
function gatewayScript(): string {
  const { script, missingModules } = loadTestGraph(pathOf("gateway.cjs"), pathOf("."), new NodeLibrary(CHECKOUT));
  if (script === undefined || missingModules.length > 0) throw new Error(`not provided: ${missingModules.join(", ")}`);
  const [text] = Object.values(script.whole().files);
  return text!;
}

const files = { "./clock.js": textOf("clock.js"), "./gateway.js": gatewayScript(), "./entry.js": textOf("entry.js") };
const result = await compileMulti(files, "./entry.js", {
  allowJs: true,
  emitWat: false,
  ir: true,
  skipSemanticDiagnostics: true,
  target: "standalone",
});
if (!result.success) throw new Error(result.errors.map(({ message }) => message).join("\n"));
mkdirSync(pathOf("out"), { recursive: true });
writeFileSync(pathOf("out/server.wasm"), result.binary);
await bundle({
  entryPoints: [pathOf("host.mts")],
  outfile: pathOf("out/host.mjs"),
  bundle: true,
  format: "esm",
  platform: "node",
});
