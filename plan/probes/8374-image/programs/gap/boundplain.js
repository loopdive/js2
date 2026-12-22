var nt = function () {}.bind();
class A {
  constructor() {}
}
var r = Reflect.construct(A, [], nt);
if (Object.getPrototypeOf(r) !== Object.prototype) throw new Error("x");
