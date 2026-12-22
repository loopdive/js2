// without.mjs: the image compiled with every fact general but one, bytes and CPU; the second compile of each (JIT warm)
import fs from "fs";
import { comp, lib, FL, FAM } from "./stab.mjs";
const src = lib + "\n" + fs.readFileSync(".tmp/f2/arity.js", "utf8");
const say = (s) => console.log(s);
const base = async (n) => {
  globalThis.__WITHOUT = n;
  globalThis.__DROP = n;
  let r;
  try {
    r = await comp(src);
    say(`${n ?? "(all general)"} ${r.cpu} ms ${r.r.binary.length}`);
  } catch (e) {
    say(`${n} ${e.message.slice(0, 150)}`);
  }
};
await base(undefined);
await base(undefined);
for (const n of [
  "closuresBindReceivers",
  "closuresReadArgumentsEntry",
  "ambientThisMayBeGlobal",
  "observesNewTarget",
  "coercesReceiver",
  "catches",
  "realm",
  "methods",
  ...FL,
  "wrappers",
  "primitives",
  ...FAM,
])
  await base(n);
await base(undefined);
