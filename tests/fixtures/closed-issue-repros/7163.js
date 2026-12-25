class C {
  #x = 1;
  static h(o) {
    return #x in o;
  }
}
var out = "" + C.h(new C()) + C.h({});
try {
  C.h(null);
  out += "n";
} catch (e) {
  out += e instanceof TypeError;
}
