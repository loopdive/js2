var __out = "";
function __s(x: any): any {
  return typeof x === "object" && x !== null ? JSON.stringify(x) : String(x);
}
function __log(a: any, b: any, c: any): any {
  __out += __s(a) + "|" + __s(b) + "|" + __s(c) + ";";
}
const obj = {
  *gen() {
    yield this.v;
  },
  async am() {
    return this.v;
  },
  v: 1,
};
function run(): string {
  const out: string[] = [];
  try {
    const g = obj.gen;
    [...g()];
    out.push("gen-ok");
  } catch (e) {
    out.push("gen-caught");
  }
  try {
    const a = obj.am;
    a().catch(() => {});
    out.push("async-ok");
  } catch (e) {
    out.push("async-caught");
  }
  return out.join(",");
}

try {
  __log(run() as any, 0, 0);
} catch (e) {
  __log("threw", 0, 0);
}
var out = __out;
