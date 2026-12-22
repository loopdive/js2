// cpu.mjs <bundle> : CPU best of 3 for normal and superset consumer
import fs from "fs";
const C = await import(process.argv[2]);
const lib = fs.readFileSync(".tmp/mini/temporal-mini.js", "utf8"),
  W = fs.readFileSync(".tmp/f2/witness.js", "utf8");
const cons = `var t = new Temporal.PlainTime(1, 2, 3); var out = t.hour + t.minute; if (out !== 3) throw 1;`;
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
for (const [k, s] of [
  ["normal", lib + "\n" + cons],
  ["W only", W],
  ["superset", lib + "\n" + W + "\n" + cons],
]) {
  let b = 1e9,
    r;
  for (let i = 0; i < 3; i++) {
    const c = process.cpuUsage();
    r = await C.compile(s, o);
    const d = process.cpuUsage(c);
    b = Math.min(b, (d.user + d.system) / 1000);
  }
  const h = (await import("crypto")).createHash("sha1").update(r.binary).digest("hex").slice(0, 10);
  console.log(k.padEnd(10), Math.round(b), "ms cpu", r.binary?.length, h);
}
