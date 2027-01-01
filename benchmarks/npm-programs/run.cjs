// run.cjs FILE.wasm|FILE.js  : prints the program's lines; the second "times" line is the warm one
const fs = require("fs");
const f = process.argv[2];
if (f.endsWith(".js")) {
  (0, eval)(fs.readFileSync(f, "utf8"));
} else {
  let mem;
  const v = () => new DataView(mem.buffer);
  const now = (id) => (id === 0 ? BigInt(Date.now()) * 1000000n : BigInt(Math.round(performance.now() * 1e6)));
  const none = (a, b) => {
    v().setUint32(a, 0, true);
    v().setUint32(b, 0, true);
    return 0;
  };
  const w = {
    args_get: () => 0,
    args_sizes_get: none,
    environ_get: () => 0,
    environ_sizes_get: none,
    clock_time_get: (i, p, t) => {
      v().setBigUint64(t, now(i), true);
      return 0;
    },
    clock_res_get: (i, r) => {
      v().setBigUint64(r, 1000000n, true);
      return 0;
    },
    random_get: (s, n) => {
      new Uint8Array(mem.buffer, s, n).fill(7);
      return 0;
    },
    sched_yield: () => 0,
    proc_exit: (c) => process.exit(c),
    fd_write: (o, ps, n, wr) => {
      let t = 0;
      for (let p = ps; p < ps + 8 * n; p += 8) {
        const s = v().getUint32(p, true),
          l = v().getUint32(p + 4, true);
        fs.writeSync(o, new Uint8Array(mem.buffer, s, l));
        t += l;
      }
      v().setUint32(wr, t, true);
      return 0;
    },
    fd_read: (i, p, c, r) => {
      v().setUint32(r, 0, true);
      return 0;
    },
    fd_fdstat_get: (x, s) => {
      if (x > 2) return 8;
      v().setBigUint64(s, 2n, true);
      v().setBigUint64(s + 8, -1n, true);
      v().setBigUint64(s + 16, -1n, true);
      return 0;
    },
    fd_prestat_get: () => 8,
  };
  const m = new WebAssembly.Module(fs.readFileSync(f));
  const imp = {};
  for (const { module, name } of WebAssembly.Module.imports(m)) (imp[module] ??= {})[name] = w[name] ?? (() => 52);
  const census = process.env.OUT ? require("./census.cjs") : undefined;
  if (census) imp.c = { c: census.c };
  const { exports } = new WebAssembly.Instance(m, imp);
  mem = exports.memory;
  exports._start();
  census?.end();
}
