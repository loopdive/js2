var o = {
  m() {
    try {
      (function () {
        throw 1;
      })();
    } catch (e) {}
    return this.v;
  },
  v: 3,
};
var out = "" + o.m();
