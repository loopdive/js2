import fs from "fs";
import v8 from "v8";
const c = () => {
  const u = process.cpuUsage();
  return ((u.user + u.system) / 1000) | 0;
};
const rss = () => (process.resourceUsage().maxRSS / 1024) | 0;
const say = (n, f) => {
  const p = performance.now(),
    k = c();
  let r;
  try {
    r = f();
  } catch (e) {
    r = undefined;
    console.log(n, e instanceof WebAssembly.Exception ? "throws" : String(e.stack ?? e).slice(0, 300));
  }
  console.log("  " + n.padEnd(26), (performance.now() - p).toFixed(1), "ms", c() - k, "CPU, peak", rss(), "MB");
  return r;
};
const b = fs.readFileSync(process.argv[2]);
console.log(process.argv[2].split("/").at(-1), b.length, "bytes; node alone", rss(), "MB");
const m = say("module", () => new WebAssembly.Module(b));
const i = say("instance", () => new WebAssembly.Instance(m, {}));
if (i?.exports.start) {
  say("realm + library", () => i.exports.start());
  say("consumer", () => i.exports.consumer());
}
