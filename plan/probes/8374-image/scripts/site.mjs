import v8 from "v8";
import fs from "fs";
import { pos } from "./f2/match.mjs";
const I = v8.deserialize(fs.readFileSync(process.argv[2]));
const f = I.functions.find((f) => f.name === process.argv[3]);
const N = +process.argv[4];
const walk = (b, path) => {
  b.forEach((o, i) => {
    if (
      o.op === "i32.const" &&
      o.value === N &&
      b[i + 1]?.op === "call" &&
      I.functions[pos(I, b[i + 1].funcIdx)].name === "__js_value_unsupported_at"
    ) {
      for (const [pb, pi, arm] of path.slice(-3)) {
        console.log("--", arm);
        console.log(
          pb
            .slice(Math.max(0, pi - 8), pi)
            .map(
              (o) =>
                o.op +
                " " +
                (o.op === "call"
                  ? I.functions[pos(I, o.funcIdx)].name
                  : o.op === "global.get"
                    ? I.globals[o.index].name
                    : (o.index ?? o.value ?? "")),
            )
            .join("\n"),
        );
      }
    }
    for (const k of ["then", "else", "body"]) if (Array.isArray(o[k])) walk(o[k], [...path, [b, i, k]]);
  });
};
walk(f.body, []);
