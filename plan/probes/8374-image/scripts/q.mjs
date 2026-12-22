import { load, pos } from "./match.mjs";
for (const k of ["image2", "alone-plain"]) {
  const m = load(k);
  const f = m.functions[pos(m, m.startFuncIdx)];
  console.log(k, m.startFuncIdx, f.name, f.body.length, JSON.stringify(f.body.slice(0, 6)).slice(0, 400));
  console.log(
    m.functions
      .filter((f) => /init/.test(f.name))
      .map((f) => f.name.slice(-60) + ":" + f.body.length)
      .join(" "),
  );
}
