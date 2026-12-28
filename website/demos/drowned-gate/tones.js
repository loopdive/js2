// All sounds are made here from waves and noise; nothing is recorded.
export class Tones {
  isOn = false;

  toggle() {
    this.isOn = !this.isOn;
    if (this.isOn && !this.at) this.begin();
    this.at?.resume();
    this.out?.gain.setTargetAtTime(this.isOn ? 0.75 : 0, this.at.currentTime, 0.2);
    return this.isOn;
  }

  begin() {
    const at = (this.at = new AudioContext());
    this.out = new GainNode(at, { gain: 0 });
    this.out.connect(new DynamicsCompressorNode(at, { threshold: -16 })).connect(at.destination);
    this.noise = new AudioBuffer({ length: at.sampleRate * 3, sampleRate: at.sampleRate });
    const data = this.noise.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    // A large hall: noise that fades is its echo.
    const hall = new AudioBuffer({ length: at.sampleRate * 4, numberOfChannels: 2, sampleRate: at.sampleRate });
    for (const side of [0, 1]) {
      const echo = hall.getChannelData(side);
      for (let i = 0; i < echo.length; i++) echo[i] = (Math.random() * 2 - 1) * (1 - i / echo.length) ** 3;
    }
    this.hall = new ConvolverNode(at, { buffer: hall });
    this.hall.connect(new GainNode(at, { gain: 0.5 })).connect(this.out);
    const loop = (type, frequency, gain) => {
      const from = new AudioBufferSourceNode(at, { buffer: this.noise, loop: true });
      const filter = new BiquadFilterNode(at, { type, frequency, Q: 0.6 });
      const volume = new GainNode(at, { gain });
      from.connect(filter).connect(volume).connect(this.out);
      from.start();
      return { filter, volume };
    };
    this.sea = loop("lowpass", 420, 0.14);
    this.rain = loop("highpass", 2600, 0);
    this.wind = loop("bandpass", 500, 0.02);
    this.engine = [54, 54.6, 108.7].map((frequency, i) => {
      const wave = new OscillatorNode(at, { type: i === 2 ? "triangle" : "sawtooth", frequency });
      const volume = new GainNode(at, { gain: 0 });
      wave
        .connect(new BiquadFilterNode(at, { type: "lowpass", frequency: 240 }))
        .connect(volume)
        .connect(this.out);
      wave.start();
      return { wave, volume, frequency };
    });
    // Slow open chords under everything.
    [73.4, 110, 146.8, 220, 329.6].forEach((frequency, i) => {
      const volume = new GainNode(at, { gain: 0.016 });
      const slow = new OscillatorNode(at, { frequency: 0.03 + i * 0.017 });
      slow.connect(new GainNode(at, { gain: 0.012 })).connect(volume.gain);
      for (const detune of [-6, 5]) {
        const wave = new OscillatorNode(at, { type: "triangle", frequency, detune });
        wave.connect(volume);
        wave.start();
      }
      volume.connect(this.hall);
      slow.start();
    });
  }

  /** The sounds that never stop follow the ship and the weather. */
  follow(world) {
    if (!this.isOn) return;
    const now = this.at.currentTime;
    const speed = Math.abs(world["ship.speed"] ?? 0);
    for (const { wave, volume, frequency } of this.engine) {
      wave.frequency.setTargetAtTime(frequency * (1 + speed / 45), now, 0.15);
      volume.gain.setTargetAtTime(0.02 + Math.min(speed, 70) * 0.0007, now, 0.15);
    }
    this.wind.volume.gain.setTargetAtTime(0.01 + speed * 0.0014 + (world["sea.waves"] ?? 0) * 0.06, now, 0.3);
    this.wind.filter.frequency.setTargetAtTime(380 + speed * 14, now, 0.3);
    this.sea.volume.gain.setTargetAtTime(0.08 + (world["sea.waves"] ?? 0) * 0.3, now, 0.5);
    this.rain.volume.gain.setTargetAtTime((world["sky.rain"] ?? 0) * 0.05, now, 0.5);
  }

  play(pitch, volume, seconds, kind) {
    if (!this.isOn) return;
    const { at } = this;
    const now = at.currentTime;
    pitch = Math.min(6000, Math.max(20, pitch || 440));
    volume = Math.min(1, Math.max(0, volume || 0.3));
    seconds = Math.min(8, Math.max(0.05, seconds || 0.6));
    const gain = new GainNode(at, { gain: 0 });
    gain.connect(this.out);
    if (kind !== "zap") gain.connect(this.hall);
    const isSlow = kind === "choir" || kind === "whale";
    gain.gain.linearRampToValueAtTime(volume * 0.5, now + (isSlow ? seconds * 0.35 : 0.008));
    gain.gain.exponentialRampToValueAtTime(0.0005, now + seconds);
    const wave = (type, frequency, to = frequency, share = 1) => {
      const one = new OscillatorNode(at, { type, frequency });
      one.frequency.exponentialRampToValueAtTime(Math.max(18, to), now + seconds);
      one.connect(new GainNode(at, { gain: share })).connect(gain);
      one.start(now);
      one.stop(now + seconds + 0.05);
    };
    const hiss = (frequency, to, share) => {
      const one = new AudioBufferSourceNode(at, { buffer: this.noise, loop: true });
      const filter = new BiquadFilterNode(at, { type: "lowpass", frequency });
      filter.frequency.exponentialRampToValueAtTime(to, now + seconds);
      one
        .connect(filter)
        .connect(new GainNode(at, { gain: share }))
        .connect(gain);
      one.start(now, Math.random() * 2);
      one.stop(now + seconds + 0.05);
    };
    if (kind === "thud") (wave("sine", pitch * 1.6, pitch * 0.5, 1.2), hiss(900, 60, 0.7));
    else if (kind === "thunder") (hiss(1400, 50, 2.2), wave("sine", pitch, 24, 0.8));
    else if (kind === "zap")
      (wave("sawtooth", pitch * 2.2, pitch * 0.4, 0.5), wave("square", pitch, pitch * 0.3, 0.25));
    else if (kind === "choir")
      for (const by of [1, 1.5, 2, 2.52, 3])
        (wave("triangle", pitch * by, pitch * by * 1.004, 0.28), wave("sine", pitch * by * 1.006, pitch * by, 0.28));
    else if (kind === "whale")
      (wave("sine", pitch, pitch * 2.3, 0.9), wave("triangle", pitch * 2.02, pitch * 3.1, 0.3), hiss(300, 120, 0.3));
    else
      for (const [by, share] of [
        [1, 0.8],
        [2.01, 0.35],
        [2.76, 0.22],
        [5.4, 0.1],
      ])
        wave("sine", pitch * by, pitch * by, share);
  }
}
