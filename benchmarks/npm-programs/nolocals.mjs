// nolocals.mjs IN.wasm OUT.wasm : drops the names of locals (they repeat, and wasm-as refuses the text then)
import fs from "fs";
const b = fs.readFileSync(process.argv[2]);
let p = 8;
const out = [b.subarray(0, 8)];
const leb = () => {
  let r = 0,
    s = 0,
    x;
  do {
    x = b[p++];
    r += (x & 127) * 2 ** s;
    s += 7;
  } while (x & 128);
  return r;
};
const enc = (n) => {
  const r = [];
  do {
    let x = n % 128;
    n = Math.floor(n / 128);
    r.push(n ? x | 128 : x);
  } while (n);
  return Buffer.from(r);
};
while (p < b.length) {
  const at = p,
    id = b[p++],
    size = leb(),
    end = p + size;
  if (id === 0) {
    const s = p,
      n = leb(),
      name = b.toString("utf8", p, p + n);
    p += n;
    if (name === "name") {
      const parts = [b.subarray(s, p)];
      while (p < end) {
        const q = p,
          sub = b[p++],
          len = leb();
        p += len;
        if (sub !== 2) parts.push(b.subarray(q, p));
      }
      const c = Buffer.concat(parts);
      out.push(Buffer.from([0]), enc(c.length), c);
      continue;
    }
  }
  p = end;
  out.push(b.subarray(at, end));
}
fs.writeFileSync(process.argv[3], Buffer.concat(out));
