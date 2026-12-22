import v8 from "v8";
import fs from "fs";
import { pos } from "./match.mjs";
const I = v8.deserialize(fs.readFileSync(process.argv[2]));
const re = new RegExp(process.argv[3]);
const show = (b, d = 0) =>
  b
    .map((o) => {
      const nm =
        o.op === "call"
          ? I.functions[pos(I, o.funcIdx)]?.name
          : o.op.startsWith("global")
            ? I.globals[o.index]?.name
            : "";
      const { op, then, else: e, body, catches, ...r } = o;
      return (
        " ".repeat(d) +
        op +
        " " +
        (nm || JSON.stringify(r)) +
        (then ? "\n" + show(then, d + 1) : "") +
        (e ? "\n" + " ".repeat(d) + "else\n" + show(e, d + 1) : "") +
        (body ? "\n" + show(body, d + 1) : "")
      );
    })
    .join("\n");
for (const f of I.functions.filter((f) => re.test(f.name)))
  console.log("== " + f.name + "\n" + show(f.body).slice(0, +(process.argv[4] ?? 3000)));
