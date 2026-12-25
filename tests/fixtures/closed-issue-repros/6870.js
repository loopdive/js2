function L(x) {
  return typeof x[0] + x[0];
}
var out = L([true, false]) + L("ab");
