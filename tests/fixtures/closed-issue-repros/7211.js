function mk() {
  return class {
    #x = 1;
    static h(o) {
      return #x in o;
    }
  };
}
var A = mk(),
  B = mk();
var out = "" + A.h(new A()) + A.h(new B());
