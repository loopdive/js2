# The planets with their names, a belt of 4,000 rocks and Saturn's ring. Sizes and distances are not to scale.
import math

SPEED = 1.0
ROCKS = 4000
RING = 1600
light = "middle"


class Body:
    def __init__(self, distance: float, size: float, red: float, green: float, blue: float) -> None:
        self.distance = distance
        self.size = size
        self.red = red
        self.green = green
        self.blue = blue
        self.start = 0.0
        self.height = 0.0
        self.x = 0.0
        self.y = 0.0
        self.z = 0.0

    def years(self, time: float) -> float:
        # Kepler's third law: what is farther out takes longer.
        return SPEED * time * 0.8 / (self.distance * math.sqrt(self.distance))

    def move(self, time: float) -> None:
        if self.distance > 0.0:
            angle = self.start + self.years(time) * math.tau
            self.x = self.distance * math.cos(angle)
            self.z = self.distance * math.sin(angle)
            self.y = self.height


class Label:
    def __init__(self, name: str, planet: Body) -> None:
        self.name = name
        self.planet = planet
        self.text = name
        self.x = 0.0
        self.y = 0.0
        self.z = 0.0

    def follow(self, time: float) -> None:
        self.x = self.planet.x
        self.y = self.planet.y + self.planet.size + 0.15
        self.z = self.planet.z
        self.text = f"{self.name}, year {int(self.planet.years(time)) + 1}"


class Dice:
    def __init__(self, seed: int) -> None:
        self.seed = seed

    def between(self, low: float, high: float) -> float:
        self.seed = self.seed * 48271 % 2147483647
        return low + (high - low) * self.seed / 2147483647


dice = Dice(11)
things: list[Body] = [Body(0.0, 0.9, 3.0, 1.7, 0.5)]
labels: list[Label] = []


def planet(name: str, distance: float, size: float, red: float, green: float, blue: float) -> Body:
    body = Body(distance, size, red, green, blue)
    body.start = dice.between(0.0, math.tau)
    things.append(body)
    labels.append(Label(name, body))
    return body


planet("Mercury", 1.5, 0.12, 0.6, 0.55, 0.5)
planet("Venus", 2.1, 0.2, 0.9, 0.7, 0.35)
planet("Earth", 2.8, 0.22, 0.15, 0.4, 0.95)
planet("Mars", 3.5, 0.16, 0.9, 0.3, 0.15)
planet("Jupiter", 5.6, 0.5, 0.8, 0.6, 0.45)
saturn = planet("Saturn", 7.4, 0.42, 0.85, 0.72, 0.45)
planet("Uranus", 8.9, 0.3, 0.5, 0.85, 0.9)
planet("Neptune", 10.0, 0.3, 0.2, 0.35, 0.95)

for i in range(ROCKS):
    grey = dice.between(0.2, 0.5)
    rock = Body(dice.between(4.0, 4.8), dice.between(0.012, 0.035), grey, grey * 0.9, grey * 0.8)
    rock.start = dice.between(0.0, math.tau)
    rock.height = dice.between(-0.12, 0.12)
    things.append(rock)
rings_from = len(things)
for i in range(RING):
    things.append(Body(dice.between(0.6, 1.0), 0.016, 0.75, 0.68, 0.5))
    things[-1].start = dice.between(0.0, math.tau)


# The page calls this for each frame.
def update(time: float, step: float) -> None:
    for i in range(rings_from):
        things[i].move(time)
    for i in range(rings_from, len(things)):
        grain = things[i]
        angle = grain.start + time / grain.distance
        grain.x = saturn.x + grain.distance * math.cos(angle)
        grain.y = saturn.y + grain.distance * math.sin(angle) * 0.35
        grain.z = saturn.z + grain.distance * math.sin(angle)
    for label in labels:
        label.follow(time)
