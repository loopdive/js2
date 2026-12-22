// bytes.mjs <image> <test>: are the image's sections, encoded once, a byte prefix of the linked program's?
import fs from "fs";
import v8 from "v8";
import { index, link2 } from "./link2.mjs";
import { emitBinary } from "./emit.mjs";
const X = index(v8.deserialize(fs.readFileSync(process.argv[2])));
globalThis.__X = X;
const sect = (b) => {
  let p = 8;
  const S = {};
  const u = () => {
    let r = 0,
      h = 0,
      x;
    do {
      x = b[p++];
      r += (x & 127) * 2 ** h;
      h += 7;
    } while (x & 128);
    return r;
  };
  while (p < b.length) {
    const id = b[p++];
    const n = u();
    const e = p + n;
    const c = id ? u() : 0;
    S[id] = { count: c, body: b.subarray(p, e) };
    p = e;
  }
  return S;
};
const linked = fs.readFileSync(process.argv[3]);
const A = sect(emitBinary(X.I)),
  B = sect(linked);
for (const id of new Set([...Object.keys(A), ...Object.keys(B)])) {
  const a = A[id],
    b = B[id];
  if (!a || !b) {
    console.log("section", id, a ? "only image" : "only linked");
    continue;
  }
  let k = 0;
  while (k < a.body.length && a.body[k] === b.body[k]) k++;
  console.log(
    "section",
    id,
    "image",
    a.count,
    "items",
    a.body.length,
    "bytes; linked",
    b.count,
    b.body.length,
    "; common prefix",
    k,
    k === a.body.length ? "= whole image" : "",
  );
}
