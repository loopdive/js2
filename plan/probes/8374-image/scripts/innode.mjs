import fs from "fs";
import vm from "vm";
const lib = fs.readFileSync(".tmp/f2/r/reallib.js", "utf8");
for (const f of process.argv.slice(2)) {
  const s = fs.readFileSync(f, "utf8");
  try {
    vm.runInNewContext(lib + "\n" + s, {}, {});
    console.log(f, "ok");
  } catch (e) {
    console.log(f, String(e).slice(0, 300));
  }
}
