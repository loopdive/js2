var __out = "";
function __s(x: any): any {
  return typeof x === "object" && x !== null ? JSON.stringify(x) : String(x);
}
function __log(a: any, b: any, c: any): any {
  __out += __s(a) + "|" + __s(b) + "|" + __s(c) + ";";
}
class A {
  a = 1;
}
class B extends A {
  b = 2;
}
function k<T extends A>(x: T) {
  return Object.keys(x).join(",");
}
function test() {
  return k(new B());
} // node "a,b"

try {
  __log(test() as any, 0, 0);
} catch (e) {
  __log("threw", 0, 0);
}
var out = __out;
