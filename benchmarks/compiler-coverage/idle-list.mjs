import fs from "node:fs";
import { codeLines } from "../../scripts/lib/line-counts.mjs";
const rows = JSON.parse(
  fs.readFileSync(
    process.cwd() + "/.tmp/plan/b/" + (process.env.TRAINED ? "by-file-trained.json" : "by-file.json"),
    "utf8",
  ),
);
const trainedPath = process.cwd() + "/.tmp/plan/b/trained-by-file.json";
const trained = fs.existsSync(trainedPath) ? new Map(JSON.parse(fs.readFileSync(trainedPath, "utf8"))) : undefined;
const [mode, ...areas] = process.argv.slice(2);
let total = 0,
  totalFiles = 0;
for (const prefix of areas) {
  const idle = rows.filter((r) => r.f.startsWith(prefix) && r.one + r.few + r.many === 0);
  const withLines = idle.map((r) => ({
    ...r,
    code: fs.existsSync(r.f) ? codeLines(r.f, fs.readFileSync(r.f, "utf8")) : 0,
    t: trained?.get(r.f),
  }));
  const code = withLines.reduce((a, r) => a + r.code, 0);
  total += code;
  totalFiles += idle.length;
  console.log(`${prefix}: ${idle.length} files that ran for no program, ${code} code lines`);
  if (mode === "list")
    console.log(
      "   " +
        withLines
          .sort((a, b) => b.code - a.code)
          .map(
            (r) =>
              `${r.f.slice(prefix.length).replace(/\.ts$/, "")}:${r.code}${r.t === undefined ? "" : r.t > 0 ? "(T" + r.t + ")" : ""}`,
          )
          .join("  "),
    );
}
console.log("sum", totalFiles, "files", total, "code lines");
