// From by-file.json: per area, the files where no line ran for any program (beyond module load), and the files where
// lines ran for one program only. Lines are bundle lines (types stripped).
import fs from "node:fs";
const rows = JSON.parse(
  fs.readFileSync(
    process.cwd() + "/.tmp/plan/b/" + (process.env.TRAINED ? "by-file-trained.json" : "by-file.json"),
    "utf8",
  ),
);
const areas = process.argv.slice(2);
for (const prefix of areas) {
  const mine = rows.filter((r) => r.f.startsWith(prefix));
  const idle = mine.filter((r) => r.one + r.few + r.many === 0);
  const single = mine.filter((r) => r.one > 0 && r.few + r.many <= 0.1 * r.n && r.one + r.few + r.many > 0);
  const sum = (list, k) => list.reduce((a, r) => a + r[k], 0);
  console.log(
    prefix.padEnd(34),
    "files",
    String(mine.length).padStart(4),
    "lines",
    String(sum(mine, "n")).padStart(6),
    "| idle files",
    String(idle.length).padStart(4),
    "lines",
    String(sum(idle, "n")).padStart(6),
    "| mostly one program: files",
    String(single.length).padStart(3),
    "lines",
    String(sum(single, "n")).padStart(6),
    "| never-lines in files that ran",
    String(sum(mine, "never") - sum(idle, "never")).padStart(6),
  );
}
