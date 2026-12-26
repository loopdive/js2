function a() {
  class C {
    x = 1;
    g() {
      return this.x;
    }
  }
  return new C();
}
function b() {
  class C {
    y = "s";
    g() {
      return this.y;
    }
  }
  return new C();
}
var out = "" + a().g() + b().g();
