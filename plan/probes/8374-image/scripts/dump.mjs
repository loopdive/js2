// dump.mjs <name> <file>: one module (before the final passes) as JSON, so the linker work needs no recompiles. <name>: image | alone:<consumer>
import { comp, lib, cons } from "./stab.mjs";
import fs from "fs";
import v8 from "v8";
const jobs = {
  image: lib + "\n",
  image2: lib + "\n" + fs.readFileSync(".tmp/f2/arity.js", "utf8"),
  ...Object.fromEntries(Object.entries(cons).map(([k, s]) => ["alone-" + k, "var Temporal;\n" + s])),
};
for (const [k, s] of Object.entries(cons)) jobs["neg-" + k] = "var Temporal;\n" + s.replace(/out !== /, "out === ");
const HH = (n) => fs.readFileSync("test262/harness/" + n, "utf8");
for (const f of fs.readFileSync(".tmp/mini/list.txt", "utf8").trim().split("\n")) {
  const s = fs.readFileSync("test262/" + f, "utf8");
  const incl = (s.match(/includes:\s*\[([^\]]*)\]/)?.[1] ?? "")
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);
  jobs["t-" + (f.split("PlainTime/")[1] ?? f).replace(/\W/g, "_")] =
    "var Temporal;\n" + ["assert.js", "sta.js", ...incl].map(HH).join("\n") + "\n" + s;
}
for (const k of process.argv.slice(2)) {
  let c;
  try {
    c = await comp(jobs[k]);
  } catch (e) {
    console.log(k, "REFUSED", e.message.slice(0, 160));
    continue;
  }
  const m = { ...c.mod };
  for (const x of Object.keys(m)) if (typeof m[x] === "function") delete m[x];
  let b;
  try {
    b = v8.serialize(m);
  } catch (e) {
    console.log(k, "cannot serialize", e.message);
    continue;
  }
  fs.writeFileSync(`.tmp/f2/m/${k}.bin`, b);
  console.log(k, c.cpu, b.length, Object.keys(m).join(" "));
}
