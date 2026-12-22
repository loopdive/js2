// prof.mjs <job>: CPU profile of the second compile of a consumer (the first warms the JIT)
import inspector from "node:inspector";
import fs from "fs";
import { comp, cons } from "./stab.mjs";
const s = "var Temporal;\n" + cons[process.argv[2] ?? "plain"];
const HH = (n) => fs.readFileSync("test262/harness/" + n, "utf8");
const src = process.argv[3]
  ? "var Temporal;\n" +
    ["assert.js", "sta.js", "propertyHelper.js"].map(HH).join("\n") +
    "\n" +
    fs.readFileSync(process.argv[3], "utf8")
  : s;
let marks = [],
  last;
globalThis.__MARK = (n) => {
  const u = process.cpuUsage();
  const now = (u.user + u.system) / 1000;
  marks.push(n + ":" + ((now - last) | 0));
  last = now;
};
if (process.env.IMAGE) globalThis.__IMAGE = true;
if (process.env.NOPROF) {
  for (let i = 0; i < 4; i++) {
    marks = [];
    {
      const u = process.cpuUsage();
      last = (u.user + u.system) / 1000;
    }
    const c = await comp(src);
    {
      const u = process.cpuUsage();
      marks.push("rest:" + (((u.user + u.system) / 1000 - last) | 0));
    }
    console.log(c.cpu, marks.join(" "), c.r.binary.length);
  }
  process.exit();
}
await comp(src);
const S = new inspector.Session();
S.connect();
const P = (m, a) => new Promise((r, j) => S.post(m, a, (e, x) => (e ? j(e) : r(x))));
await P("Profiler.enable");
await P("Profiler.setSamplingInterval", { interval: 1000 });
await P("Profiler.start");
marks = [];
{
  const u = process.cpuUsage();
  last = (u.user + u.system) / 1000;
}
const c = await comp(src);
const { profile } = await P("Profiler.stop");
fs.writeFileSync(".tmp/f2/p.cpuprofile", JSON.stringify(profile));
console.log(c.cpu, marks.join(" "));
