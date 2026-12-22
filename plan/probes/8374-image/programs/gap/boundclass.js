class E1 extends Error {}
var ok = false;
var nt = Object.defineProperty(function () {}.bind(), "prototype", {
  get: function () {
    throw new E1();
  },
});
class A {
  constructor() {}
}
try {
  Reflect.construct(A, [], nt);
} catch (e) {
  ok = e instanceof E1;
}
if (!ok) throw new Error("x");
