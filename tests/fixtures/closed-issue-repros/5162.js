function P() {
  this.v = this.g(2);
}
P.prototype.g = function (n) {
  return n + 1;
};
var out = "" + new P().v;
