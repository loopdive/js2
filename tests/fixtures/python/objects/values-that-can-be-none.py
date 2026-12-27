import math


class Node:
    def __init__(self, value, children=None):
        self.value = value
        self.children = children
        self.next = None

    def total(self):
        if not self.children:
            return self.value
        return self.value + sum([kid.total() for kid in self.children])


class Tree:
    def __init__(self, key):
        self.key = key
        self.left = None
        self.right = None

    def insert(self, key):
        side = self.left if key < self.key else self.right
        if side is not None:
            side.insert(key)
        elif key < self.key:
            self.left = Tree(key)
        else:
            self.right = Tree(key)

    def keys(self):
        left = self.left.keys() if self.left else []
        return left + [self.key] + (self.right.keys() if self.right else [])


def linked(values):
    head = None
    for value in values:
        node = Node(value)
        node.next = head
        head = node
    return head


def turned(head):
    previous = None
    while head:
        following = head.next
        head.next = previous
        previous = head
        head = following
    return previous


def values_of(head):
    found = []
    while head is not None:
        found.append(head.value)
        head = head.next
    return found


def chosen(number, standard=None):
    if number > 1:
        return Node(number)
    return standard


tree = Tree(5)
for key in [3, 8, 1, 4, 9]:
    tree.insert(key)
print(tree.keys())

print(values_of(turned(linked([1, 2, 2**60]))))

parent = Node(1, [Node(2), Node(3, [Node(4)])])
print(parent.total(), parent.children[1].children[0].value)
for kid in parent.children:
    print(kid.value, kid.children is None, len(kid.children or []))

leaf = parent.children[0]
try:
    print(leaf.children[0].value)
except TypeError as error:
    print(error)
try:
    for kid in leaf.children:
        print(kid.value)
except TypeError as error:
    print(error)
try:
    print(len(leaf.children))
except TypeError as error:
    print(error)
try:
    print(leaf in leaf.children)
except TypeError as error:
    print(error)
try:
    leaf.children[0] = leaf
except TypeError as error:
    print(error)
try:
    print(leaf.children.pop().value)
except AttributeError as error:
    print(error)

best = None
for node in parent.children:
    if best is None or node.value > best.value:
        best = node
print(best.value)

fallback = None
fallback = fallback if fallback else Node(6)
print(fallback.value, (chosen(1) or Node(7)).value, chosen(1) is None, chosen(2).value)


class Highest:
    def __init__(self):
        self.top = None

    def see(self, number):
        if self.top is None or number > self.top:
            self.top = number


def smallest(numbers, start=None):
    for number in numbers:
        if start is None or number < start:
            start = number
    return start


highest = Highest()
for operation in range(3):
    try:
        if operation == 0:
            print(highest.top + 1)
        elif operation == 1:
            print(3 < highest.top)
        else:
            highest.top -= 1
    except TypeError as error:
        print(error)
for number in [3, 9, 4]:
    highest.see(number)
print(highest.top, highest.top * 2, -highest.top)
print(smallest([3, 1, 2]), smallest([]), smallest([5], 4))
try:
    print("a" + smallest([]))
except TypeError as error:
    print(error)


def copied(value=None):
    copy = None
    if value:
        copy = value
    return copy


class Holder:
    def __init__(self, content=None):
        self.content = None
        if content:
            self.content = content


def largest(numbers: list[int]) -> int:
    top = None
    for number in numbers:
        if top is None or number > top:
            top = number
    return top


print(copied(), copied(3), copied("text"), Holder().content, Holder([1]).content)
print(largest([3, 5, 4]))
root = None
for number in [2.25, 1.0]:
    if root is None or number > root:
        root = number
print(math.sqrt(root))
for holder in [Holder(), Holder(["a", "b"])]:
    try:
        print(",".join(holder.content))
    except TypeError as error:
        print(error)
