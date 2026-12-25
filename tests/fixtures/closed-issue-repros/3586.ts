var __out = "";
function __s(x: any): any {
  return typeof x === "object" && x !== null ? JSON.stringify(x) : String(x);
}
function __log(a: any, b: any, c: any): any {
  __out += __s(a) + "|" + __s(b) + "|" + __s(c) + ";";
}
function test(): number {
  function* g(): Generator<number, number, number> {
    let s = 0;
    for (let i = 0; i < 3; i++) {
      s += yield i; // ← the trigger
    }
    return s;
  }
  const it = g();
  it.next();
  it.next(10);
  it.next(20);
  return it.next(30).value; // node: 60
}

try {
  __log(test() as any, 0, 0);
} catch (e) {
  __log("threw", 0, 0);
}
var out = __out;
