var out = "";
function log() {
  for (var i = 0; i < arguments.length; i++) out += String(arguments[i]) + " ";
}
var fe = function () {
  this.touched = true;
};
var o1 = {};
fe.call(o1);
var o3 = {};
fe.apply(o3);
var o4 = {};
fe.bind(o4)();
var o5 = { m: fe };
o5.m();
var ge = function () {
  return this.v;
};
log(o1.touched, o3.touched, o4.touched, o5.touched, ge.call({ v: 9 }));
