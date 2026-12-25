var __out = "";
function __s(x: any): any {
  return typeof x === "object" && x !== null ? JSON.stringify(x) : String(x);
}
function __log(a: any, b: any, c: any): any {
  __out += __s(a) + "|" + __s(b) + "|" + __s(c) + ";";
}
function test(): string {
  let s = "a";
  const fs: (() => string)[] = [];
  for (let i = 0; i < 2; i++) fs.push(() => s);
  s = "z";
  return fs[0]();
} // node "z", standalone "a"
function test2(): number {
  let o = { v: 1 };
  const fs: (() => number)[] = [];
  for (let i = 0; i < 2; i++) fs.push(() => o.v);
  o = { v: 9 };
  return fs[0]();
} // node 9, wasm 1 (both lanes)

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
