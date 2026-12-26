var __out = "";
function __s(x: any): any {
  return typeof x === "object" && x !== null ? JSON.stringify(x) : String(x);
}
function __log(a: any, b: any, c: any): any {
  __out += __s(a) + "|" + __s(b) + "|" + __s(c) + ";";
}
class A {
  s?: string;
  x?: number;
  constructor(s?: string, x?: number) {
    this.s = s;
    this.x = x;
  }
}
const a = new A();
__log(String(a.s), a.x, JSON.stringify(a));
// node: undefined undefined {} — we: null 0 {"s":null,"x":0}

var out = __out;
