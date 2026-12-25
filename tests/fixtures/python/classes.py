"""Instances with fields, None, and lists of references."""
import math


class Point:
    """A point."""

    def __init__(self, x: float, y: float = 0.0) -> None:
        self.x = x
        self.y = y

    def plus(self, other: "Point") -> "Point":
        return Point(self.x + other.x, self.y + other.y)

    def size(self) -> float:
        return math.sqrt(self.x * self.x + self.y * self.y)

    def __repr__(self) -> str:
        return f"Point({self.x}, {self.y})"


class Node:
    value: int
    next: "Node | None"

    def __init__(self, value: int, next: "Node | None" = None) -> None:
        self.value = value
        self.next = next


class Stack:
    def __init__(self, name: str):
        self.name = name
        self.items: list[int] = []
        self.head: Node | None = None
        self.count = 0
        self.busy = False

    def push(self, value: int) -> None:
        self.items.append(value)
        self.head = Node(value, self.head)
        self.count += 1
        self.busy = not self.busy

    def total(self) -> int:
        node = self.head
        result = 0
        while node is not None:
            result += node.value
            node = node.next
        return result

    def find(self, value: int) -> Node | None:
        node = self.head
        while node:
            if node.value == value:
                return node
            node = node.next

    def __str__(self) -> str:
        return f"{self.name}: {self.items}"


class Tree:
    def __init__(self, depth: int) -> None:
        self.left: Tree | None = Tree(depth - 1) if depth > 0 else None
        self.right: Tree | None = None
        if depth > 0:
            self.right = Tree(depth - 1)

    def count(self) -> int:
        result = 1
        if self.left is not None:
            result += self.left.count()
        if self.right:
            result += self.right.count()
        return result


p = Point(3.0, 4.0)
print(p, p.size(), p.plus(Point(1.0)))
p.x += 2.5
p.y = -p.y
print(p.x, p.y, [p, Point(0.5, 1e22)])
s = Stack("stack")
for i in range(5):
    s.push(i * i)
print(s, s.total(), s.count, s.busy, len(s.items))
found = s.find(9)
print(found is None, found.value, found.next.value, s.find(7) is None, s.find(7) == None)
print(found is s.head, found == s.find(9), found != s.head)
print(Tree(6).count())
grid = [[1, 2], [3, 4]]
grid[1][0] = 7
grid.append([5])
grid[2].append(6)
print(grid, len(grid), grid[-1][1])
words = ["a", "bc"]
words.append("d" + words[1])
for word in words:
    print(word, end=";")
print()
points = [p, None, Point(1.0, 1.0)]
points[1] = Point(2.0)
points.append(None)
for q in points:
    print(q, end=" ")
print(points)
points[-1] = p
print(points[3] is p, points * 2)
names: list[list[str]] = []
names.append([])
names[0].append("x")
print(len(names), names[0][0])
zeros = [0] * 5
zeros[2] = 3
print(zeros)
n: Node | None = Node(1)
n.next = n
print(n.next.next.next.value)
n = None
print(n is None)


class Parent:
    size: int

    def __init__(self, child: "Child | None") -> None:
        self.child = child
        self.size = child.size if child else 0


class Child:
    def __init__(self, parent: Parent) -> None:
        self.parent = parent
        self.size = parent.size + 1


print(Child(Parent(Child(Parent(None)))).size)


class Loud:
    def __init__(self, items: list[int]) -> None:
        self.items = items

    def __repr__(self) -> str:
        self.items.append(len(self.items))
        print("<", end="")
        return f"Loud {self.items}"


print("before", Loud([]), [Loud([5]), None], sep="|", end="!\n")


def last(nodes: list[Node]) -> int:
    node: Node | None = None
    for node in nodes:
        pass
    return node.value


print(last([Node(3), Node(4)]))
counter = Stack("counter")


def replace(name: str = "new") -> None:
    global counter
    counter.push(1)
    print(counter)
    counter = Stack(name)


replace()
replace("newer")
print(counter)
