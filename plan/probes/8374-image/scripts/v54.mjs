// v54.mjs <out>: each PlainTime file from source (ordinary compile) and linked against the image; verdicts side by side
import { comp, lib, opt } from "./stab.mjs";
import { load } from "./match.mjs";
import { link } from "./link.mjs";
import { emitBinary } from "./emit.mjs";
import fs from "fs";
const C = await import(process.cwd() + "/.tmp/bundles/p.mjs");
const H = (n) => fs.readFileSync("test262/harness/" + n, "utf8");
const I = load("image2");
const out = fs.openSync(process.argv[2], "w");
const run = (b) => {
  const t = performance.now();
  try {
    new WebAssembly.Instance(new WebAssembly.Module(b), {});
    return ["ok", (performance.now() - t) | 0];
  } catch (e) {
    return [
      e instanceof WebAssembly.RuntimeError
        ? "trap"
        : e instanceof WebAssembly.Exception
          ? "throw"
          : String(e).slice(0, 200),
      (performance.now() - t) | 0,
    ];
  }
};
let marks = [],
  last;
globalThis.__MARK = (n) => {
  const u = process.cpuUsage();
  const now = (u.user + u.system) / 1000;
  marks.push([n, (now - last) | 0]);
  last = now;
};
const begin = () => {
  marks = [];
  const u = process.cpuUsage();
  last = (u.user + u.system) / 1000;
};
for (const f of fs.readFileSync(".tmp/mini/list.txt", "utf8").trim().split("\n")) {
  const s = fs.readFileSync("test262/" + f, "utf8");
  const incl = (s.match(/includes:\s*\[([^\]]*)\]/)?.[1] ?? "")
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);
  const test = ["assert.js", "sta.js", ...incl].map(H).join("\n") + "\n" + s;
  const row = { f };
  globalThis.__FULL_REALM = false;
  globalThis.__FULL_OBJECTS = undefined;
  globalThis.__LINK = undefined;
  begin();
  try {
    const r = await C.compile(lib + "\n" + test, opt);
    if (!r.success)
      row.source = "refused: " + (r.errors.find((e) => e.severity === "error") ?? r.errors[0]).message.slice(0, 140);
    else {
      const [v, ms] = run(r.binary);
      row.source = v;
      row.sourceBytes = r.binary.length;
      row.sourceMs = ms;
    }
  } catch (e) {
    row.source = "compile error: " + e.message.slice(0, 140);
  }
  row.sourceCpu = marks.concat(["end"]);
  begin();
  try {
    const c = await comp("var Temporal;\n" + test);
    row.cpu = c.cpu;
    row.marks = marks;
    const u = process.cpuUsage();
    const l = link(I, c.mod);
    const b = emitBinary(l.m);
    const d = process.cpuUsage(u);
    row.linkCpu = ((d.user + d.system) / 1000) | 0;
    row.stats = l.stats;
    row.bytes = b.length;
    const [v, ms] = run(b);
    row.linked = v;
    row.ms = ms;
    const fs2 = l.m.functions;
    const i = fs2.findIndex((x) => x.name === "<consumer-init>");
    fs2[i] = { ...fs2[i], body: [...fs2[i].body, { op: "unreachable" }] };
    row.ranToEnd = run(emitBinary(l.m))[0];
  } catch (e) {
    row.linked = /^(?!un|_)/.test(e.message)
      ? "refused: " + e.message.slice(0, 140)
      : "NOT LINKED " + e.message.slice(0, 200);
  }
  fs.writeSync(out, JSON.stringify(row) + "\n");
}
console.log("DONE");
