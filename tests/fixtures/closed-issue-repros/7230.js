class A {}
class B extends A {
  m() {}
}
function h(x) {
  return "m" in x;
}
var b = new B();
var out = "" + h(b) + h(new A());
b.q = 1;
Object.defineProperty(b, "q", { enumerable: false });
out += Object.keys(b).length;
