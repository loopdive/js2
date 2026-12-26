var __out = "";
function __s(x: any): any {
  return typeof x === "object" && x !== null ? JSON.stringify(x) : String(x);
}
function __log(a: any, b: any, c: any): any {
  __out += __s(a) + "|" + __s(b) + "|" + __s(c) + ";";
}
class A {
  v(): number {
    return 11;
  }
}
const Alias = class Named extends A {};
class B extends Alias {
  v(): number {
    return 22;
  }
}
function callV(a: A): number {
  return a.v();
}
function test(): number {
  return callV(new B());
} // node 22; compile error on every lane

try {
  __log(test() as any, 0, 0);
} catch (e) {
  __log("threw", 0, 0);
}
var out = __out;
