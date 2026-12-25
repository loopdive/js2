var f = function () {
  return "k";
};
class C {
  [f()] = 1;
  static ["s" + 1] = 2;
  get ["g" + 1]() {
    return 3;
  }
}
var out = new C().k + "," + C.s1 + "," + new C().g1;
