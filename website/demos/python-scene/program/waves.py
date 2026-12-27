# 8,100 boxes in rows. Each frame calculates every height anew, and the pointer throws a stone into the water.
import math

SIDE = 90
HEIGHT = 0.55
shape = "box"


class Box:
    def __init__(self, x: float, z: float) -> None:
        self.x = x
        self.y = 0.0
        self.z = z
        self.size = 0.062
        self.red = 0.0
        self.green = 0.0
        self.blue = 0.0


class Label:
    def __init__(self) -> None:
        self.text = ""
        self.x = 0.0
        self.y = 0.0
        self.z = 0.0


things: list[Box] = []
for row in range(SIDE):
    for column in range(SIDE):
        things.append(Box((column - SIDE / 2) * 0.14, (row - SIDE / 2) * 0.14))
labels = [Label()]


def height(x: float, z: float, time: float) -> float:
    far = math.sqrt(x * x + z * z)
    return HEIGHT * (math.sin(far * 1.6 - time * 2.2) + 0.5 * math.sin(x * 1.1 + time) + 0.4 * math.cos(z * 1.7 - time))


# The page calls this for each frame. x, y and z are where the pointer is; near is 1 while it is over the scene.
def update(time: float, step: float, x: float, y: float, z: float, near: float) -> None:
    top = things[0]
    for box in things:
        box.y = height(box.x, box.z, time)
        if near > 0.0:
            dx = box.x - x
            dz = box.z - z
            far = math.sqrt(dx * dx + dz * dz)
            box.y += 1.2 * math.cos(far * 5.0 - time * 8.0) / (1.0 + far * far * 2.0)
        level = box.y / (HEIGHT * 3.8) + 0.5
        box.red = 0.02 + 0.55 * level * level
        box.green = 0.06 + 0.5 * level
        box.blue = 0.45 + 0.2 * level
        if box.y > top.y:
            top = box
    crest = labels[0]
    crest.x = top.x
    crest.y = top.y + 0.15
    crest.z = top.z
    crest.text = f"Highest: {int(top.y * 10) / 10} m"
