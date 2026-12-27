var __out = "";
function __s(x: any): any {
  return typeof x === "object" && x !== null ? JSON.stringify(x) : String(x);
}
function __log(a: any, b: any, c: any): any {
  __out += __s(a) + "|" + __s(b) + "|" + __s(c) + ";";
}
class Base {
  static x: number = 13;
}
class C extends Base {
  static m(): number {
    return super.x;
  }
}
function test(): number {
  return C.m();
} // returns 0, expected 13

class Base2 {
  static get x(): number {
    return 9;
  }
}
class C2 extends Base2 {
  static m(): number {
    return super.x;
  }
}
function test2(): number {
  return C2.m();
} // invalid Wasm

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
