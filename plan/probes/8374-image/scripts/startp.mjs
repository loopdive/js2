import fs from "fs";
const b = fs.readFileSync(process.argv[2]);
const c = () => {
  const u = process.cpuUsage();
  return ((u.user + u.system) / 1000) | 0;
};
let p = performance.now(),
  k = c();
const m = new WebAssembly.Module(b);
console.log("module", (performance.now() - p) | 0, "ms", c() - k, "CPU");
p = performance.now();
k = c();
try {
  new WebAssembly.Instance(m, {});
  console.log("ok");
} catch (e) {
  console.log(e instanceof WebAssembly.Exception ? "throws" : String(e.stack ?? e).slice(0, 600));
}
console.log(
  "instance",
  (performance.now() - p) | 0,
  "ms",
  c() - k,
  "CPU; max rss",
  (process.resourceUsage().maxRSS / 1024) | 0,
  "MB",
);
