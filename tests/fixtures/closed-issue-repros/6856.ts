var __out = "";
function __s(x: any): any {
  return typeof x === "object" && x !== null ? JSON.stringify(x) : String(x);
}
function __log(a: any, b: any, c: any): any {
  __out += __s(a) + "|" + __s(b) + "|" + __s(c) + ";";
}
class M extends Map<any, any> {
  constructor() {
    super();
  }
  get(k: any) {
    return super.get(k);
  }
}
function t2(): number {
  const m = new Map<any, any>();
  m.set("a", 5);
  return m.get("a") === 5 ? 1 : 0;
}
function t3(): number {
  const m = new M();
  m.set("a", 5);
  const v = m.get("a");
  return v + 1;
}

try {
  __log(t2() as any, 0, 0);
} catch (e) {
  __log("threw", 0, 0);
}
try {
  __log(t3() as any, 0, 0);
} catch (e) {
  __log("threw", 0, 0);
}
var out = __out;
