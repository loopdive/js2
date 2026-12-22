// facts.mjs <json facts> <program: small|lib|file>: one compile, one line
import fs from "fs";
const C = await import(process.cwd() + "/.tmp/bundles/full.mjs");
const FAM =
  "error wrapper array date regexp object function bigint collection buffer typedArray symbol proxy promise math console json reflect intl generator arrayIterator collectionIterator stringIterator".split(
    " ",
  );
const FLAGS =
  "present functions namesSymbol iteratorKey delegatesYield derivedClasses argumentsObjects reflectLists readsDescriptors globalObject deletes createsFromPrototype mathOwnProperties mutableObjectStatics protoNames methodValues statics".split(
    " ",
  );
const q = JSON.parse(process.argv[2]);
const pick = (v, all) =>
  v === "all" ? all : Array.isArray(v) ? v : v?.but ? all.filter((x) => !v.but.includes(x)) : [];
globalThis.__FULL_REALM = !!q.realm;
globalThis.__FULL_OBJECTS = q.off
  ? undefined
  : {
      flags: pick(q.flags, FLAGS),
      families: pick(q.families, FAM),
      wrappers: q.wrappers === false ? [] : ["String", "Number", "Boolean"],
      primitives: ["bigint", "symbol"],
      ...(q.names
        ? {
            methods: (all) => {
              if (q.names === "list") {
                console.log(all.map((n, i) => i + ":" + n).join(" "));
                process.exit();
              }
              return all.filter((n) => (q.names.but ? !q.names.but.includes(n) : q.names.includes(n)));
            },
          }
        : {}),
      ...(q.slice ? { methods: (all) => all.slice(q.slice[0], q.slice[1]) } : {}),
    };
const lib = fs.readFileSync(".tmp/mini/temporal-mini.js", "utf8");
const cons = `var t = new Temporal.PlainTime(1, 2, 3); var out = t.hour + t.minute; if (out !== 3) throw 1;`;
const src =
  { small: "var o = { a: 1 }; if (o.a !== 1) throw 1;", lib: lib + "\n" + cons }[process.argv[3]] ??
  fs.readFileSync(process.argv[3], "utf8");
const o = {
  fileName: "test.js",
  target: "standalone",
  wholeProgram: { kind: "prepared-program-required", version: 1 },
  allowJs: true,
  skipSemanticDiagnostics: true,
  scriptGoal: true,
  sourceMap: false,
  emitWat: !!process.env.WAT,
  hostBridge: "always",
  exceptionKindExport: true,
};
const c = process.cpuUsage();
let r,
  m = "";
try {
  r = await C.compile(src, o);
} catch (e) {
  m = "THROW " + String(e.message).slice(0, 400);
}
const d = process.cpuUsage(c);
if (r && !r.success)
  m = "REFUSED " + (r.errors.find((e) => e.severity === "error") ?? r.errors[0]).message.slice(0, 400);
if (!m) {
  fs.writeFileSync(process.env.OUT || ".tmp/f2/facts.wasm", r.binary);
  if (process.env.WAT) fs.writeFileSync(process.env.WAT, r.wat);
  const t = performance.now();
  try {
    await WebAssembly.instantiate(r.binary, {});
    m = "ok";
  } catch (e) {
    m = String(e).slice(0, 60);
  }
  m += ` first compile+start ${(performance.now() - t).toFixed(0)} ms`;
}
console.log(
  process.argv[2],
  process.argv[3],
  `rss ${(process.resourceUsage().maxRSS / 1024) | 0} MB, cpu ${Math.round((d.user + d.system) / 1000)} ms`,
  r?.binary?.length ?? "",
  m,
);
