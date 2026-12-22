import fs from "fs";
import v8 from "v8";
import { pos } from "./match.mjs";
const I = v8.deserialize(fs.readFileSync(".tmp/f2/m/imageR.bin"));
const nm = (h) => I.functions[pos(I, h)].name;
const cnt = (b) => {
  let n = 0;
  const w = (x) => {
    if (Array.isArray(x)) x.forEach(w);
    else if (x && typeof x === "object") {
      if (x.op) n++;
      Object.values(x).forEach(w);
    }
  };
  w(b);
  return n;
};
const s = I.functions[pos(I, I.startFuncIdx)];
console.log("start", s.name, cnt(s.body));
const show = (f, d) => {
  for (const o of f.body)
    if (o.op === "call") {
      const g = I.functions[pos(I, o.funcIdx)];
      if (d < 3 || cnt(g.body) > 3000) console.log(" ".repeat(d * 2) + g.name, cnt(g.body));
      if (d < 2) show(g, d + 1);
    }
};
show(s, 1);
console.log(
  I.functions
    .map((f) => [f.name, cnt(f.body), f.locals.length])
    .sort((a, b) => b[1] - a[1])
    .slice(0, 25)
    .map((x) => x.join(" "))
    .join("\n"),
);
