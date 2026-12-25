function SplayTreeNode(key, value) {
  this.key = key;
  this.value = value;
}
SplayTreeNode.prototype.left = null;
SplayTreeNode.prototype.right = null;
SplayTreeNode.prototype.traverse_ = function (f) {
  var current = this;
  while (current) {
    var left = current.left;
    if (left) left.traverse_(f);
    f(current);
    current = current.right;
  }
};
function id(x) {
  return x;
}
var root = new SplayTreeNode(0.5, { a: 1 });
root.left = new SplayTreeNode(0.25, {});
root.right = new SplayTreeNode(0.75, {});
var keys = [];
id(root).traverse_(function (node) {
  keys.push(node.key);
});
var out = keys.join();
