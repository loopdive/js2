var b = { x: 1 };
var o = {
  ...b,
  m() {
    return this.x;
  },
};
var out = "" + o.m();
