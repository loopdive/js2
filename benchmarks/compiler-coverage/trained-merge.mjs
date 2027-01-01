// Maps the coverage of the trained Acorn pipeline (second bundle) onto the first bundle's lines, file by file, and
// writes prog.acorn-trained for ana.mjs (lines that ran there and not at module load).
import fs from "node:fs";
const root = process.cwd() + "/.tmp/plan/";
const sections = (bundle) => {
  const lines = fs.readFileSync(bundle, "utf8").split("\n");
  const map = new Map();
  let file,
    start = 0;
  const close = (end) => {
    if (file) map.set(file, { start, end });
  };
  for (let i = 0; i < lines.length; i++) {
    const m =
      /^(?:  )?\/\/ ((?:src|packages|node_modules|scripts|tests|benchmarks)\/\S+\.(?:ts|js|mjs|cjs|json))$/.exec(
        lines[i],
      );
    if (m) {
      close(i);
      file = m[1];
      start = i + 1;
    }
  }
  close(lines.length);
  return { lines, map };
};
const A = sections(root + "b/compiler.mjs"),
  B = sections(root + "acorn-trained.mjs");
const ranB = fs.readFileSync(root + "b/out/script.acorn-trained");
const loadA = new Uint8Array(A.lines.length);
for (const f of fs.readdirSync(root + "b/out").filter((f) => f.startsWith("load."))) {
  const a = fs.readFileSync(root + "b/out/" + f);
  for (let i = 0; i < a.length; i++) if (a[i]) loadA[i] = 1;
}
const out = new Uint8Array(A.lines.length);
let aligned = 0,
  unaligned = 0,
  missing = 0,
  ran = 0;
const unalignedFiles = [];
for (const [file, a] of A.map) {
  if (!file.startsWith("src/")) continue;
  const b = B.map.get(file);
  if (!b) {
    missing++;
    continue;
  }
  if (a.end - a.start !== b.end - b.start) {
    unaligned++;
    unalignedFiles.push(`${file} ${a.end - a.start}/${b.end - b.start}`);
    continue;
  }
  aligned++;
  for (let k = 0; k < a.end - a.start; k++)
    if (ranB[b.start + k] && !loadA[a.start + k]) {
      out[a.start + k] = 1;
      ran++;
    }
}
fs.writeFileSync(root + "b/out/prog.guard-acorn-trained", out);
console.log({
  filesInA: [...A.map.keys()].filter((f) => f.startsWith("src/")).length,
  aligned,
  unaligned,
  missing,
  ran,
});
console.log(unalignedFiles.slice(0, 10).join("\n"));
