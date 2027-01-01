// build.mts NAME standalone|linear OUT.wasm [names]
import { writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
const [src, target, out, names] = process.argv.slice(2);
const { compileProject } = await import(pathToFileURL(process.cwd() + "/src/index.ts").href);
const t = Date.now();
const r: any = await compileProject(src!, {
  target,
  environment: "wasi",
  ir: true,
  skipSemanticDiagnostics: true,
  emitWat: false,
  performanceReport: false,
  fileName: src,
  optimize: 3,
  ...(names ? { preserveDebugNames: true } : {}),
} as any);
if (!r.success) {
  console.log(
    "ERROR",
    r.errors
      .filter((e: any) => e.severity !== "warning")
      .slice(0, 5)
      .map((e: any) => `${e.line}:${e.column} ${e.message}`)
      .join("\n"),
  );
  process.exit(1);
}
writeFileSync(out!, r.binary);
console.log(
  out,
  r.binary.length,
  "bytes",
  ((Date.now() - t) / 1000).toFixed(1),
  "s",
  (process.resourceUsage().maxRSS / 1e6).toFixed(1),
  "GB",
);
