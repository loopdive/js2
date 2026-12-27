// The scenes of the page, with edits for those who don't want to type.
import planets from "./program/planets.py?raw";
import swarm from "./program/swarm.py?raw";
import waves from "./program/waves.py?raw";

export const SCENES = [
  {
    id: "swarm",
    title: "Swarm",
    source: swarm,
    distance: 12,
    pitch: 0.35,
    edits: [
      { title: "Pull harder", from: "PULL = 10.0", to: "PULL = 40.0" },
      { title: "Swirl the other way", from: "SWIRL = 0.5", to: "SWIRL = -0.7" },
      { title: "Bigger balls", from: "self.size = 0.05", to: "self.size = 0.1" },
      { title: "Boxes", from: "COUNT = 9000", to: 'COUNT = 9000\nshape = "box"' },
    ],
  },
  {
    id: "planets",
    title: "Planets",
    source: planets,
    distance: 24,
    pitch: 0.42,
    edits: [
      { title: "Ten times as fast", from: "SPEED = 1.0", to: "SPEED = 10.0" },
      { title: "A bigger Earth", from: '"Earth", 2.8, 0.22', to: '"Earth", 2.8, 0.55' },
      { title: "Other names", from: "{self.name}, year", to: "Planet {self.name}, birthday" },
      { title: "A red sun", from: "0.9, 3.0, 1.7, 0.5", to: "0.9, 3.0, 0.4, 0.2" },
    ],
  },
  {
    id: "waves",
    title: "Waves",
    source: waves,
    distance: 14,
    pitch: 0.65,
    isGround: true,
    edits: [
      { title: "Higher waves", from: "HEIGHT = 0.55", to: "HEIGHT = 1.1" },
      { title: "Steps", from: "        level = ", to: "        box.y = math.floor(box.y * 4) / 4\n        level = " },
      { title: "Balls", from: 'shape = "box"', to: 'shape = "ball"' },
      { title: "Sunset", from: "0.45 + 0.2 * level", to: "0.3 - 0.2 * level" },
    ],
  },
];
