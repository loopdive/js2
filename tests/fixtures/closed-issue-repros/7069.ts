var __out = "";
function __s(x: any): any {
  return typeof x === "object" && x !== null ? JSON.stringify(x) : String(x);
}
function __log(a: any, b: any, c: any): any {
  __out += __s(a) + "|" + __s(b) + "|" + __s(c) + ";";
}
class C {
  v = 1;
}
function test(): number {
  const c = new C();
  const a: any = c;
  return c == a ? 1 : 0;
} // node 1, wasm 0 (both lanes)
function same(a: any, b: any): boolean {
  return a == b;
}
function test2(): boolean {
  return same(
    {
      valueOf() {
        return 1;
      },
    },
    1,
  );
} // node true; standalone IR-claimed: RuntimeError illegal cast

try {
  __log(test() as any, 0, 0);
} catch (e) {
  __log("threw", 0, 0);
}
try {
  __log(test2() as any, 0, 0);
} catch (e) {
  __log("threw", 0, 0);
}
var out = __out;
