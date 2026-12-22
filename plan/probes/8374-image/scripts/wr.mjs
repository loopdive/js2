import fs from "fs";
import v8 from "v8";
import { flat } from "./match.mjs";
const I = v8.deserialize(fs.readFileSync(process.argv[2]));
const T = flat(I);
T.forEach((t, i) => {
  if (/fn_wrap/.test(t.name ?? "") || (i >= 36 && i < 52)) console.log(i, JSON.stringify(t).slice(0, 230));
});
console.log(
  I.types
    .map((t, i) => t.kind + (t.kind === "rec" ? t.types.length : ""))
    .slice(0, 30)
    .join(" "),
);
