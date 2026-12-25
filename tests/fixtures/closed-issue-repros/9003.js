var __out = "";
function __s(x) {
  return typeof x === "object" && x !== null ? JSON.stringify(x) : String(x);
}
function __log(a, b, c) {
  __out += __s(a) + "|" + __s(b) + "|" + __s(c) + ";";
}
class A {
  f() {
    return 1;
  }
}
const a = new A();
A.prototype.f = () => 5;
__log(String(a.f())); // node: 5   ours: 1

var out = __out;
