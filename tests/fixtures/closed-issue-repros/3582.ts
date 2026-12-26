var __out = "";
function __s(x: any): any {
  return typeof x === "object" && x !== null ? JSON.stringify(x) : String(x);
}
function __log(a: any, b: any, c: any): any {
  __out += __s(a) + "|" + __s(b) + "|" + __s(c) + ";";
}
let log = 0;
function* g() {
  try {
    yield 1;
    return 5;
  } finally {
    log = 3;
  }
}
function test(): number {
  const it = g();
  const a = it.next().value as number;
  const r = it.next();
  return log * 100 + a * 10 + (r.value as number);
}

try {
  __log(test() as any, 0, 0);
} catch (e) {
  __log("threw", 0, 0);
}
var out = __out;
