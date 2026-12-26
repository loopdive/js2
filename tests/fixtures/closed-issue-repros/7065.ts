var __out = "";
function __s(x: any): any {
  return typeof x === "object" && x !== null ? JSON.stringify(x) : String(x);
}
function __log(a: any, b: any, c: any): any {
  __out += __s(a) + "|" + __s(b) + "|" + __s(c) + ";";
}
class A {
  get g(): number {
    return 100;
  }
}
class B extends A {
  get g(): number {
    return 200;
  }
}
function read(a: A): number {
  return a.g;
}
function test(): number {
  return read(new B());
} // node 200, wasm 100

try {
  __log(test() as any, 0, 0);
} catch (e) {
  __log("threw", 0, 0);
}
var out = __out;
