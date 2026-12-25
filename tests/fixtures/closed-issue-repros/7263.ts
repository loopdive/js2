var __out = "";
function __s(x: any): any {
  return typeof x === "object" && x !== null ? JSON.stringify(x) : String(x);
}
function __log(a: any, b: any, c: any): any {
  __out += __s(a) + "|" + __s(b) + "|" + __s(c) + ";";
}
function* inner3() {
  yield 10;
  yield 20;
}
function* outer3(): Generator<number, void, number> {
  const x = yield 1;
  yield* inner3();
  yield x;
}
function test(): number {
  const it = outer3();
  it.next(0);
  it.next(5);
  it.next(9);
  return it.next(7).value as number; // Node: 5
}

try {
  __log(test() as any, 0, 0);
} catch (e) {
  __log("threw", 0, 0);
}
var out = __out;
