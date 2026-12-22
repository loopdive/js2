// scan2.mjs <out>: the compiler's own source walk (programObjects) over every Temporal test with its harness, no compile.
// Approximation: a global is pristine when no top-level declaration of the assembled script has its name; no type facts.
import fs from "fs";
const H = await import(process.cwd() + "/tests/_tmp_h.mjs");
const ts = H.ts;
const walk = (d) =>
  fs
    .readdirSync(d, { withFileTypes: true })
    .flatMap((e) =>
      e.isDirectory()
        ? walk(d + "/" + e.name)
        : e.name.endsWith(".js") && !e.name.includes("_FIXTURE")
          ? [d + "/" + e.name]
          : [],
    );
const roots = (process.argv[3] ?? "built-ins/Temporal,intl402/Temporal").split(",");
const files = roots.flatMap((d) => walk("test262/test/" + d)).sort();
const every = +(process.argv[4] ?? 1);
const keys = new Set(
  H.NATIVE_REALM_CATALOG.intrinsics
    .flatMap((r) => [...r.properties.map((p) => p.key.value), ...(r.initialStringKeys ?? [])])
    .filter((x) => typeof x === "string"),
);
const ids = new Set(H.NATIVE_REALM_CATALOG.intrinsics.map((r) => r.id));
const out = fs.openSync(process.argv[2], "w");
let bad = 0;
const t = Date.now();
let n = 0;
for (const [i, f] of files.entries()) {
  if (i % every) continue;
  n++;
  const s = fs.readFileSync(f, "utf8");
  let x;
  globalThis.__FACTS_SINK = (v) => (x = v);
  let err;
  let sf;
  const spelled = new Set(),
    globalsNamed = new Set();
  try {
    const src = H.assembleOriginalHarness(s, H.parseMeta(s)).primary.source;
    sf = ts.createSourceFile("test.js", src, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    const decl = new Set(["Temporal"]);
    for (const st of sf.statements) {
      if (st.name) decl.add(st.name.text);
      if (ts.isVariableStatement(st))
        for (const d of st.declarationList.declarations) if (ts.isIdentifier(d.name)) decl.add(d.name.text);
    }
    const v = (n) => {
      if (ts.isIdentifier(n) || ts.isStringLiteralLike(n)) {
        if (keys.has(n.text)) spelled.add(n.text);
        if (
          ts.isIdentifier(n) &&
          ids.has("%" + n.text + "%") &&
          !(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n)
        )
          globalsNamed.add(n.text);
      }
      ts.forEachChild(n, v);
    };
    v(sf);
    H.programObjects(
      [sf],
      false,
      { isPristineGlobal: (n) => !decl.has(n.text), foldsBuiltinMember: () => false },
      undefined,
      undefined,
      undefined,
      { codeStrictness: () => false, generatorObjects: true },
    );
  } catch (e) {
    if (e.message !== "FACTS_SINK") err = e.message;
  }
  if (!x) bad++;
  fs.writeSync(
    out,
    JSON.stringify({
      f: f.slice(13),
      ...(x ?? { refused: String(err).slice(0, 200) }),
      spelled: [...spelled],
      globals: [...globalsNamed],
    }) + "\n",
  );
}
console.log("files", n, "no facts", bad, ((Date.now() - t) / 1000).toFixed(0) + "s");
