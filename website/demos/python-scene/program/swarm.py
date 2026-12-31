# 9,000 balls chase three leaders. Each ball is an object with its own speed.
import math

COUNT = 9000
PULL = 10.0
SWIRL = 0.5
DRAG = 1.0


class Ball:
    def __init__(self, x: float, y: float, z: float, eager: float) -> None:
        self.eager = eager
        self.x = x
        self.y = y
        self.z = z
        self.vx = 0.0
        self.vy = 0.0
        self.vz = 0.0
        self.size = 0.05
        self.red = 0.2
        self.green = 0.2
        self.blue = 0.2


class Label:
    def __init__(self) -> None:
        self.text = ""
        self.x = 0.0
        self.y = 0.0
        self.z = 0.0


class Dice:
    def __init__(self, seed: int) -> None:
        self.seed = seed

    def between(self, low: float, high: float) -> float:
        self.seed = self.seed * 48271 % 2147483647
        return low + (high - low) * self.seed / 2147483647


dice = Dice(7)
things: list[Ball] = []
for i in range(COUNT):
    things.append(
        Ball(dice.between(-5.0, 5.0), dice.between(-3.0, 3.0), dice.between(-5.0, 5.0), dice.between(0.4, 1.6))
    )
labels = [Label(), Label(), Label()]


def lead(time: float) -> None:
    for i in range(3):
        angle = time * 0.7 + i * math.tau / 3
        labels[i].x = 4.0 * math.cos(angle)
        labels[i].y = 1.8 * math.sin(angle * 1.7)
        labels[i].z = 4.0 * math.sin(angle)


# The page calls this for each frame. x, y and z are where the pointer is; near is 1 while it is over the scene.
def update(time: float, step: float, x: float, y: float, z: float, near: float) -> None:
    lead(time)
    speeds = [0.0, 0.0, 0.0]
    slower = 1.0 - DRAG * step
    for i in range(len(things)):
        ball = things[i]
        leader = labels[i % 3]
        dx = leader.x - ball.x
        dy = leader.y - ball.y
        dz = leader.z - ball.z
        pull = PULL * ball.eager / (math.sqrt(dx * dx + dy * dy + dz * dz) + 0.6)
        ball.vx = (ball.vx + (dx - dz * SWIRL) * pull * step) * slower
        ball.vy = (ball.vy + dy * pull * step) * slower
        ball.vz = (ball.vz + (dz + dx * SWIRL) * pull * step) * slower
        if near > 0.0:
            # The pointer pushes the balls away.
            px = ball.x - x
            py = ball.y - y
            pz = ball.z - z
            push = 30.0 / (1.0 + 4.0 * (px * px + py * py + pz * pz)) * step
            ball.vx += px * push
            ball.vy += py * push
            ball.vz += pz * push
        ball.x += ball.vx * step
        ball.y += ball.vy * step
        ball.z += ball.vz * step

        speed = math.sqrt(ball.vx * ball.vx + ball.vy * ball.vy + ball.vz * ball.vz)
        speeds[i % 3] += speed
        heat = min(speed / 7.0, 1.0)
        ball.red = 0.04 + 1.4 * heat * heat
        ball.green = 0.1 + 0.3 * heat * heat
        ball.blue = 0.9 * (1.0 - heat)
    for i in range(3):
        average = speeds[i] / (COUNT / 3)
        labels[i].text = f"Swarm {i + 1}: {int(average * 10) / 10} m/s"
