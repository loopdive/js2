import math

class Point:
    def __init__(self, x, y):
        self.x = x
        self.y = y
    def dist(self, other):
        return math.sqrt((self.x - other.x) * (self.x - other.x) + (self.y - other.y) * (self.y - other.y))
    def __repr__(self):
        return f"P({self.x}, {self.y})"

class Node:
    def __init__(self, key, left=None):
        self.key = key
        self.left = left
        self.tags = []
    def depth(self):
        return 1 if self.left is None else 1 + self.left.depth()
    def tag(self, text):
        self.tags.append(text)

class Stack:
    def __init__(self):
        self.items = []
    def push(self, item):
        self.items.append(item)
    def pop(self):
        return self.items.pop()
    def size(self):
        return len(self.items)

def fact(n):
    if n <= 1:
        return 1
    return n * fact(n - 1)

def fib(n):
    a, b = 0, 1
    for _ in range(n):
        a, b = b, a + b
    return a

def primes(limit):
    found = []
    for n in range(2, limit):
        if all_free(n, found):
            found.append(n)
    return found

def all_free(n, found):
    for p in found:
        if n % p == 0:
            return False
    return True

def shout(text, times=2):
    return text.upper() + "!" * times

def words(line):
    return [w.strip(",.") for w in line.split(" ") if len(w) > 2]

def center(points):
    x = 0.0
    y = 0.0
    for p in points:
        x += p.x
        y += p.y
    return Point(x / len(points), y / len(points))

def chain(length):
    node = Node(0)
    for key in range(1, length):
        node = Node(key, node)
    return node

def largest(nodes):
    best = None
    for node in nodes:
        if best is None or node.key > best.key:
            best = node
    return best

def matmul(a, b):
    out = []
    for i in range(len(a)):
        row = []
        for j in range(len(b[0])):
            t = 0.0
            for k in range(len(b)):
                t += a[i][k] * b[k][j]
            row.append(t)
        out.append(row)
    return out

def bubble(xs):
    xs = xs[:]
    for i in range(len(xs)):
        for j in range(len(xs) - 1 - i):
            if xs[j] > xs[j + 1]:
                xs[j], xs[j + 1] = xs[j + 1], xs[j]
    return xs

def gcd(a, b):
    while b:
        a, b = b, a % b
    return a

def average(xs):
    return sum(xs) / len(xs)

def clamp(x, low=0.0, high=1.0):
    return max(low, min(x, high))

def vowels(text):
    count = 0
    for c in text.lower():
        if c in "aeiou":
            count += 1
    return count

def squares(n):
    for i in range(n):
        yield i * i

def search(xs, wanted):
    low, high = 0, len(xs) - 1
    while low <= high:
        middle = (low + high) // 2
        if xs[middle] < wanted:
            low = middle + 1
        elif xs[middle] > wanted:
            high = middle - 1
        else:
            return middle
    return -1

def main():
    print(Point(1.5, 2.0), Point(0.0, 0.0).dist(Point(3.0, 4.0)))
    print(fact(10), fib(30), primes(30))
    print(shout("hey"), words("the quick, brown fox is."), vowels("Education"))
    print(center([Point(1.0, 2.0), Point(3.0, 5.0)]), chain(5).depth())
    n = Node(3)
    n.tag("a")
    print(n.tags, largest([Node(1), Node(7), n]).key)
    print(matmul([[1.0, 2.0], [3.0, 4.0]], [[0.5, 0.0], [0.0, 0.5]]))
    print(bubble([3.5, 1.0, 2.0]), gcd(48, 18), average([1.0, 2.0, 4.5]), clamp(3.5))
    s = Stack()
    s.push(4)
    s.push(5)
    print(s.pop(), s.size(), sum(squares(5)), search([1.0, 3.0, 9.0], 9.0))
