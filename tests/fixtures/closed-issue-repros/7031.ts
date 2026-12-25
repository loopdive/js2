var __out = "";
function __s(x: any): any {
  return typeof x === "object" && x !== null ? JSON.stringify(x) : String(x);
}
function __log(a: any, b: any, c: any): any {
  __out += __s(a) + "|" + __s(b) + "|" + __s(c) + ";";
}
let q: { p: number } = { p: 0 };
const q1 = q;
function* h(): Generator<number, void, number> {
  q.p = yield 1;
}
function t2(): number {
  const it = h();
  it.next(0);
  q = { p: 0 }; // rebind while suspended
  it.next(7);
  return q1.p * 10 + q.p; // JS: 70 — compiled: 7
}

try {
  __log(t2() as any, 0, 0);
} catch (e) {
  __log("threw", 0, 0);
}
var out = __out;
