// counts callee functions per call site (wasm function + code offset) of the shared callers; stops the run after LIMIT calls in the warm part
Error.stackTraceLimit = 3;
const sites = new Map();
let n = 0,
  all = 0;
const SKIP = +(process.env.SKIP ?? 0),
  LIMIT = +(process.env.LIMIT ?? 400000);
exports.c = (f) => {
  if (all++ < SKIP) return;
  if (n++ > LIMIT) exports.end();
  const o = {};
  Error.captureStackTrace(o, exports.c);
  const [, h, s] = o.stack.split("\n");
  const k =
    h.replace(/.*at (\S+).*/, "$1") +
    " < " +
    s
      .trim()
      .replace(/^at /, "")
      .replace(/\(?wasm:\/\/wasm\/[^:]*:wasm-function/, "");
  let m = sites.get(k);
  if (!m) sites.set(k, (m = new Map()));
  const t = f === null ? "null" : f.name;
  m.set(t, (m.get(t) ?? 0) + 1);
};
exports.end = () => {
  require("fs").writeFileSync(
    process.env.OUT,
    JSON.stringify([...sites].map(([k, m]) => [k, [...m].sort((a, b) => b[1] - a[1])])),
  );
  console.log("calls", n, "sites", sites.size);
  process.exit(0);
};
