// inst.mjs <image> <test...>: how consumer and image install the built-in caller
import fs from "fs";
import v8 from "v8";
import { index, link2 } from "./link2.mjs";
import { pos } from "./match.mjs";
const args = process.argv.slice(2);
globalThis.__SHOW = (m, tag) => {
  const T = m.types.flatMap?.((t) => (t.kind === "rec" ? t.types : [t]));
  for (const f of m.functions) {
    const walk = (b) =>
      b.forEach((o, i) => {
        if (o.op === "call") {
          const g = m.functions[pos(m, o.funcIdx)];
          if (g?.name === "__install_builtin_caller") {
            console.log(
              tag,
              f.name,
              b
                .slice(Math.max(0, i - 12), i + 1)
                .map(
                  (o) =>
                    o.op +
                    " " +
                    (o.op === "call"
                      ? m.functions[pos(m, o.funcIdx)]?.name
                      : o.op.startsWith("global")
                        ? m.globals[o.index]?.name
                        : o.op === "ref.func"
                          ? m.functions[pos(m, o.funcIdx)]?.name + ":" + m.functions[pos(m, o.funcIdx)]?.typeIdx
                          : o.typeIdx !== undefined
                            ? o.typeIdx + "=" + T[o.typeIdx]?.name
                            : ""),
                )
                .join("\n   "),
            );
          }
        }
        for (const k of ["then", "else", "body"]) if (Array.isArray(o[k])) walk(o[k]);
      });
    walk(f.body);
  }
};
