var out = "";
function log() {
  for (var i = 0; i < arguments.length; i++) out += String(arguments[i]) + " ";
}
function foo() {}
var b = foo.bind({});
Object.defineProperty(b, "zz", { value: 1, configurable: true });
Function.prototype.property = 12;
log(b.property, b.zz);
