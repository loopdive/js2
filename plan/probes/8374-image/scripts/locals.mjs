// locals.mjs <file>: an ordinary program; CPU, bytes, and the locals of the largest functions
import fs from "fs";
const C = await import(process.cwd() + "/.tmp/bundles/full.mjs");
const o = {
  fileName: "test.js",
  target: "standalone",
  wholeProgram: { kind: "prepared-program-required", version: 1 },
  allowJs: true,
  skipSemanticDiagnostics: true,
  scriptGoal: true,
  sourceMap: false,
  emitWat: false,
  hostBridge: "always",
  exceptionKindExport: true,
};
const c = process.cpuUsage();
let r;
try {
  r = await C.compile(fs.readFileSync(process.argv[2], "utf8"), o);
} catch (e) {
  console.log("throw", e.message.slice(0, 300));
}
const d = process.cpuUsage(c);
console.log(
  process.argv[2],
  ((d.user + d.system) / 1000) | 0,
  "ms CPU",
  (process.resourceUsage().maxRSS / 1024) | 0,
  "MB",
  r?.success,
  r?.binary?.length,
  r?.errors?.[0]?.message?.slice(0, 400),
);
