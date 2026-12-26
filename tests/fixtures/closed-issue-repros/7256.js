var __out = "";
function __s(x) {
  return typeof x === "object" && x !== null ? JSON.stringify(x) : String(x);
}
function __log(a, b, c) {
  __out += __s(a) + "|" + __s(b) + "|" + __s(c) + ";";
}
function F() {
  this.a = 70;
}
function G() {
  this.a = 1;
}
class X extends F {
  m() {
    return this.a + 2;
  }
}
F = G;
function test() {
  return new X().m();
} // node: 3 (X was bound to F's value at class evaluation: 72)

try {
  __log(test(), 0, 0);
} catch (e) {
  __log("threw", 0, 0);
}
var out = __out;
