import fs from "node:fs";
process.argv = [process.argv[0], "x", "none", "none", process.argv[2]];
const { text } = await import("./proof.mjs");
import { opt } from "./stab.mjs";
const C = await import(process.cwd() + "/.tmp/bundles/" + process.env.B + ".mjs");
const t = process.cpuUsage();
const r = await C.compile("var Temporal;\n" + text(process.argv[4]), opt);
const u = process.cpuUsage(t);
console.log(
  process.argv[4],
  r.success
    ? "ok " + r.binary.length
    : "REFUSED " +
        r.errors
          .filter((e) => e.severity === "error")
          .map((e) => e.message.slice(0, 300))
          .join(" ; "),
  Math.round((u.user + u.system) / 1000) + " ms",
);
if (r.binary?.length) fs.writeFileSync(".tmp/f2/m/src.wasm", r.binary);
