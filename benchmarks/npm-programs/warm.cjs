// warm.cjs OUT.cpuprofile FILE.wasm : profile of the warm half only: from the program's 4th reading of the time of day to the 5th
const out = process.argv[2];
process.argv.splice(2, 1);
const fs = require("fs");
const { Session } = require("inspector");
const s = new Session();
s.connect();
s.post("Profiler.enable");
s.post("Profiler.setSamplingInterval", { interval: 300 });
let n = 0;
const now = Date.now;
Date.now = () => {
  n++;
  if (n === 4) s.post("Profiler.start");
  if (n === 5) s.post("Profiler.stop", (e, r) => fs.writeFileSync(out, JSON.stringify(r.profile)));
  return now();
};
process.on("exit", () => console.error("clock readings", n));
require("./run.cjs");
