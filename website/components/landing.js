// What moves on the pages that introduce js2, the homepage and /python/ (#10567): the background behind the title, the
// title that types itself, and the questions that open.

(function hydrateFaqAccordions() {
  const items = document.querySelectorAll(".approach-faq details");
  if (!items.length) return;

  const prefersReducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const timing = { duration: 240, easing: "cubic-bezier(0.2, 0, 0, 1)" };

  const clearAnimationState = (details) => {
    details.classList.remove("is-animating", "is-collapsing");
    details.style.height = "";
    delete details.dataset.animating;
  };

  const animateOpen = (details) => {
    const startHeight = `${details.offsetHeight}px`;
    details.open = true;
    const endHeight = `${details.offsetHeight}px`;

    details.dataset.animating = "true";
    details.classList.add("is-animating");
    details.style.height = startHeight;

    const animation = details.animate({ height: [startHeight, endHeight] }, timing);
    animation.onfinish = () => clearAnimationState(details);
    animation.oncancel = () => clearAnimationState(details);
  };

  const animateClose = (details, summary) => {
    const startHeight = `${details.offsetHeight}px`;
    const endHeight = `${summary.offsetHeight}px`;

    details.dataset.animating = "true";
    details.classList.add("is-animating", "is-collapsing");
    details.style.height = startHeight;

    const animation = details.animate({ height: [startHeight, endHeight] }, timing);
    animation.onfinish = () => {
      details.open = false;
      clearAnimationState(details);
    };
    animation.oncancel = () => clearAnimationState(details);
  };

  items.forEach((details) => {
    const summary = details.querySelector("summary");
    if (!(summary instanceof HTMLElement)) return;

    summary.addEventListener("click", (event) => {
      if (prefersReducedMotion.matches) return;
      event.preventDefault();
      if (details.dataset.animating) return;

      if (details.open) {
        animateClose(details, summary);
      } else {
        animateOpen(details);
      }
    });
  });
})();

// The background is drawn by WebGL and only moves while it is visible.
(function mountPuzzleBackground() {
  const canvas = document.querySelector(".puzzle-bg");
  if (!(canvas instanceof HTMLCanvasElement)) {
    return;
  }
  const gl = canvas.getContext("webgl", {
    alpha: true,
    antialias: true,
    depth: false,
    stencil: false,
    preserveDrawingBuffer: false,
    powerPreference: "low-power",
  });
  if (!gl) return;

  const basePieceWidth = 220;
  const basePieceHeight = 228;
  const mobilePieceWidth = 200;
  const mobilePieceAspect = basePieceHeight / basePieceWidth;
  const seedBase = 37;
  const tabsize = 20;
  const jitter = 4;
  const cycleDuration = 25.8;
  const activePortion = 0.7;
  const targetFrameMs = 1000 / 30;
  const desktopLineHalfWidth = 3.4;
  const mobileLineHalfWidth = 2.7;
  const segmentSteps = 12;

  let seed = seedBase;
  let a = 0;
  let b = 0;
  let c = 0;
  let d = 0;
  let e = 0;
  let t = 0;
  let j = 0;
  let flip = false;
  let xi = 0;
  let yi = 0;
  let xn = 0;
  let yn = 0;
  let vertical = false;
  let width = 0;
  let height = 0;
  let deviceWidth = 0;
  let deviceHeight = 0;
  let raf = 0;
  let lastFrameMs = 0;
  let isInView = true;
  let isVisible = document.visibilityState !== "hidden";
  let shouldAnimate = true;
  let vertexCount = 0;
  let currentLineHalfWidth = desktopLineHalfWidth;

  const random = () => {
    const x = Math.sin(seed) * 10000;
    seed += 1;
    return x - Math.floor(x);
  };
  const uniform = (min, max) => min + random() * (max - min);
  const rbool = () => random() > 0.5;
  const sl = () => (vertical ? height / yn : width / xn);
  const sw = () => (vertical ? width / xn : height / yn);
  const ol = () => sl() * (vertical ? yi : xi);
  const ow = () => sw() * (vertical ? xi : yi);
  const l = (v) => Math.round((ol() + sl() * v) * 100) / 100;
  const w = (v) => Math.round((ow() + sw() * v * (flip ? -1 : 1)) * 100) / 100;
  const p0l = () => l(0.0);
  const p0w = () => w(0.0);
  const p1l = () => l(0.2);
  const p1w = () => w(a);
  const p2l = () => l(0.5 + b + d);
  const p2w = () => w(-t + c);
  const p3l = () => l(0.5 - t + b);
  const p3w = () => w(t + c);
  const p4l = () => l(0.5 - 2.0 * t + b - d);
  const p4w = () => w(3.0 * t + c);
  const p5l = () => l(0.5 + 2.0 * t + b - d);
  const p5w = () => w(3.0 * t + c);
  const p6l = () => l(0.5 + t + b);
  const p6w = () => w(t + c);
  const p7l = () => l(0.5 + b + d);
  const p7w = () => w(-t + c);
  const p8l = () => l(0.8);
  const p8w = () => w(e);
  const p9l = () => l(1.0);
  const p9w = () => w(0.0);
  const segmentPoints = (isVertical) => {
    const pts = isVertical
      ? [
          { x: p0w(), y: p0l() },
          { x: p1w(), y: p1l() },
          { x: p2w(), y: p2l() },
          { x: p3w(), y: p3l() },
          { x: p4w(), y: p4l() },
          { x: p5w(), y: p5l() },
          { x: p6w(), y: p6l() },
          { x: p7w(), y: p7l() },
          { x: p8w(), y: p8l() },
          { x: p9w(), y: p9l() },
        ]
      : [
          { x: p0l(), y: p0w() },
          { x: p1l(), y: p1w() },
          { x: p2l(), y: p2w() },
          { x: p3l(), y: p3w() },
          { x: p4l(), y: p4w() },
          { x: p5l(), y: p5w() },
          { x: p6l(), y: p6w() },
          { x: p7l(), y: p7w() },
          { x: p8l(), y: p8w() },
          { x: p9l(), y: p9w() },
        ];
    return pts;
  };
  const first = () => {
    e = uniform(-j, j);
    next();
  };
  const next = () => {
    const flipold = flip;
    flip = rbool();
    a = flip === flipold ? -e : e;
    b = uniform(-j, j);
    c = uniform(-j, j);
    d = uniform(-j, j);
    e = uniform(-j, j);
  };
  const cubicPoint = (p0, p1, p2, p3, u) => {
    const omu = 1 - u;
    const omu2 = omu * omu;
    const u2 = u * u;
    return {
      x: omu2 * omu * p0.x + 3 * omu2 * u * p1.x + 3 * omu * u2 * p2.x + u2 * u * p3.x,
      y: omu2 * omu * p0.y + 3 * omu2 * u * p1.y + 3 * omu * u2 * p2.y + u2 * u * p3.y,
    };
  };
  const sampleCurveChain = (pts) => {
    const out = [pts[0]];
    const appendCurve = (p0, p1, p2, p3) => {
      for (let step = 1; step <= segmentSteps; ++step) {
        out.push(cubicPoint(p0, p1, p2, p3, step / segmentSteps));
      }
    };
    appendCurve(pts[0], pts[1], pts[2], pts[3]);
    appendCurve(pts[3], pts[4], pts[5], pts[6]);
    appendCurve(pts[6], pts[7], pts[8], pts[9]);
    return out;
  };
  const pushVertex = (buffer, x, y, centerY, edgeCoord) => {
    buffer.push(x, y, centerY, edgeCoord);
  };
  const appendPolylineTriangles = (polyline, buffer) => {
    for (let i = 0; i < polyline.length - 1; ++i) {
      const p0 = polyline[i];
      const p1 = polyline[i + 1];
      const dx = p1.x - p0.x;
      const dy = p1.y - p0.y;
      const len = Math.hypot(dx, dy);
      if (!len) continue;
      const nx = (-dy / len) * currentLineHalfWidth;
      const ny = (dx / len) * currentLineHalfWidth;
      pushVertex(buffer, p0.x + nx, p0.y + ny, p0.y, 1.0);
      pushVertex(buffer, p0.x - nx, p0.y - ny, p0.y, -1.0);
      pushVertex(buffer, p1.x + nx, p1.y + ny, p1.y, 1.0);
      pushVertex(buffer, p1.x + nx, p1.y + ny, p1.y, 1.0);
      pushVertex(buffer, p0.x - nx, p0.y - ny, p0.y, -1.0);
      pushVertex(buffer, p1.x - nx, p1.y - ny, p1.y, -1.0);
    }
  };
  const buildGeometry = () => {
    const triangles = [];
    seed = seedBase;
    t = tabsize / 200.0;
    j = jitter / 100.0;

    vertical = false;
    for (yi = 1; yi < yn; ++yi) {
      xi = 0;
      first();
      for (; xi < xn; ++xi) {
        appendPolylineTriangles(sampleCurveChain(segmentPoints(false)), triangles);
        next();
      }
    }

    vertical = true;
    for (xi = 1; xi < xn; ++xi) {
      yi = 0;
      first();
      for (; yi < yn; ++yi) {
        appendPolylineTriangles(sampleCurveChain(segmentPoints(true)), triangles);
        next();
      }
    }

    return new Float32Array(triangles);
  };

  const createShader = (type, source) => {
    const shader = gl.createShader(type);
    if (!shader) return null;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      console.error(gl.getShaderInfoLog(shader));
      gl.deleteShader(shader);
      return null;
    }
    return shader;
  };
  const vertexShader = createShader(
    gl.VERTEX_SHADER,
    `
      attribute vec2 aPosition;
      attribute float aCenterY;
      attribute float aEdgeCoord;
      uniform vec2 uResolution;
      varying vec2 vUv;
      varying float vEdgeCoord;
      void main() {
        vec2 zeroToOne = aPosition / uResolution;
        vec2 clip = zeroToOne * 2.0 - 1.0;
        gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);
        vUv = vec2(zeroToOne.x, aCenterY / uResolution.y);
        vEdgeCoord = aEdgeCoord;
      }
    `,
  );
  const fragmentShader = createShader(
    gl.FRAGMENT_SHADER,
    `
      precision mediump float;
      uniform float uTime;
      uniform float uCycleDuration;
      uniform float uActivePortion;
      varying vec2 vUv;
      varying float vEdgeCoord;
      float hash(float n) {
        return fract(sin(n) * 43758.5453123);
      }
      void main() {
        float cycle = fract(uTime / uCycleDuration);
        float sweep = min(cycle / uActivePortion, 1.0);
        float center = mix(-0.16, 1.16, sweep);
        float strike = center;
        float frontAnchor = strike + 0.22;
        float frontGlowDist = abs(vUv.y - frontAnchor);
        float frontDelta = frontAnchor - vUv.y;
        float front =
          smoothstep(-0.05, 0.0, frontDelta) *
          (1.0 - smoothstep(0.0, 0.085, frontDelta));
        float frontGlow = smoothstep(0.095, 0.0, frontGlowDist);
        float behind = frontAnchor - vUv.y;
        float afterglow =
          (1.0 - smoothstep(0.02, 0.56, behind)) *
          step(0.0, behind);
        float cometLane = floor(vUv.x * 6.0);
        float cometPhase = fract(vUv.x * 6.0);
        float cometHead = smoothstep(0.16, 0.0, abs(cometPhase - 0.5));
        float cometTrail =
          (1.0 - smoothstep(0.0, 0.32, 0.5 - cometPhase)) *
          step(cometPhase, 0.5);
        float cometGlow = smoothstep(0.42, 0.0, abs(cometPhase - 0.5));
        float cometStrength = 0.75 + 0.25 * hash(cometLane + floor(uTime * 2.0) * 11.0);
        float comet = (cometHead * 1.2 + cometTrail * 0.42) * cometStrength;
        float cometBloom = cometGlow * cometStrength;
        float alpha = afterglow * 0.2 + frontGlow * 0.18;
        alpha += front * 0.64;
        alpha += front * comet * 1.7;
        alpha += frontGlow * cometBloom * 0.95;
        float edgeT = abs(vEdgeCoord);
        float normalEdge = 1.0 - smoothstep(0.04, 1.0, edgeT);
        float cometEdge = 1.0 - smoothstep(0.0, 1.0, edgeT);
        float edgeSoft = mix(normalEdge, cometEdge, clamp(cometBloom * 0.95, 0.0, 1.0));
        alpha *= edgeSoft;
        alpha *= smoothstep(0.0, 0.08, vUv.y);
        alpha *= smoothstep(1.05, 0.6, vUv.y);
        alpha *= 0.82;
        vec3 bgTint = vec3(0.08, 0.11, 0.18);
        vec3 glowTint = vec3(0.72, 0.79, 0.96);
        float headMix = clamp(front * 0.95 + frontGlow * 0.45 + cometBloom * 0.55, 0.0, 1.0);
        vec3 color = mix(bgTint, glowTint, clamp(afterglow * 0.9 + headMix, 0.0, 1.0));
        color = mix(color, vec3(1.0), clamp(front * 0.8 + comet * 0.55, 0.0, 1.0));
        gl_FragColor = vec4(color, alpha);
      }
    `,
  );
  if (!vertexShader || !fragmentShader) return;
  const program = gl.createProgram();
  if (!program) return;
  gl.attachShader(program, vertexShader);
  gl.attachShader(program, fragmentShader);
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    console.error(gl.getProgramInfoLog(program));
    return;
  }
  gl.useProgram(program);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);

  const positionLoc = gl.getAttribLocation(program, "aPosition");
  const centerYLoc = gl.getAttribLocation(program, "aCenterY");
  const edgeCoordLoc = gl.getAttribLocation(program, "aEdgeCoord");
  const resolutionLoc = gl.getUniformLocation(program, "uResolution");
  const timeLoc = gl.getUniformLocation(program, "uTime");
  const cycleDurationLoc = gl.getUniformLocation(program, "uCycleDuration");
  const activePortionLoc = gl.getUniformLocation(program, "uActivePortion");
  const buffer = gl.createBuffer();
  if (!buffer) return;
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.enableVertexAttribArray(positionLoc);
  gl.vertexAttribPointer(positionLoc, 2, gl.FLOAT, false, 16, 0);
  gl.enableVertexAttribArray(centerYLoc);
  gl.vertexAttribPointer(centerYLoc, 1, gl.FLOAT, false, 16, 8);
  gl.enableVertexAttribArray(edgeCoordLoc);
  gl.vertexAttribPointer(edgeCoordLoc, 1, gl.FLOAT, false, 16, 12);

  const prefersReducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const clearFrame = () => {
    gl.viewport(0, 0, deviceWidth, deviceHeight);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
  };
  const draw = (timeSeconds) => {
    gl.viewport(0, 0, deviceWidth, deviceHeight);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(program);
    gl.uniform2f(resolutionLoc, width, height);
    gl.uniform1f(timeLoc, timeSeconds);
    gl.uniform1f(cycleDurationLoc, cycleDuration);
    gl.uniform1f(activePortionLoc, activePortion);
    gl.drawArrays(gl.TRIANGLES, 0, vertexCount);
  };
  const frame = (nowMs) => {
    raf = 0;
    if (!shouldAnimate) return;
    if (nowMs - lastFrameMs >= targetFrameMs) {
      lastFrameMs = nowMs;
      draw(nowMs * 0.001);
    }
    raf = window.requestAnimationFrame(frame);
  };
  const startLoop = () => {
    if (raf || !shouldAnimate) return;
    raf = window.requestAnimationFrame(frame);
  };
  const stopLoop = () => {
    if (raf) {
      window.cancelAnimationFrame(raf);
      raf = 0;
    }
    clearFrame();
  };
  const updateAnimationState = () => {
    shouldAnimate = !(prefersReducedMotion.matches || !isInView || !isVisible);
    canvas.classList.toggle("is-paused", !shouldAnimate);
    if (shouldAnimate) startLoop();
    else stopLoop();
  };
  const render = () => {
    width = document.documentElement.clientWidth;
    height = window.innerHeight;
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    deviceWidth = Math.max(1, Math.round(width * dpr));
    deviceHeight = Math.max(1, Math.round(height * dpr));
    canvas.width = deviceWidth;
    canvas.height = deviceHeight;
    canvas.style.height = `${height}px`;
    const isMobile = window.innerWidth <= 720;
    const pieceWidth = isMobile ? mobilePieceWidth : basePieceWidth;
    const pieceHeight = isMobile ? mobilePieceWidth * mobilePieceAspect : basePieceHeight;
    currentLineHalfWidth = isMobile ? mobileLineHalfWidth : desktopLineHalfWidth;
    xn = Math.max(2, Math.ceil(width / pieceWidth));
    if (isMobile) {
      const actualPieceWidth = width / xn;
      const actualPieceHeight = actualPieceWidth * mobilePieceAspect;
      yn = Math.max(2, Math.ceil(height / actualPieceHeight));
    } else {
      yn = Math.max(2, Math.ceil(height / pieceHeight));
    }
    const geometry = buildGeometry();
    vertexCount = geometry.length / 4;
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, geometry, gl.STATIC_DRAW);
    clearFrame();
    if (shouldAnimate) draw(performance.now() * 0.001);
  };

  render();
  updateAnimationState();

  const heroWrap = document.querySelector(".hero-wrap");
  if (heroWrap && "IntersectionObserver" in window) {
    const observer = new IntersectionObserver(
      ([entry]) => {
        isInView = !!entry?.isIntersecting;
        updateAnimationState();
      },
      { threshold: 0.08 },
    );
    observer.observe(heroWrap);
  }

  document.addEventListener("visibilitychange", () => {
    isVisible = document.visibilityState !== "hidden";
    updateAnimationState();
  });
  prefersReducedMotion.addEventListener?.("change", updateAnimationState);

  window.addEventListener("resize", () => {
    render();
  });
})();

(function typeHeroTitle() {
  const title = document.getElementById("hero-title");
  if (!(title instanceof HTMLElement)) return;
  const typeEl = title.querySelector(".hero-title-type");
  const measureEl = title.querySelector(".hero-title-measure");
  if (!(typeEl instanceof HTMLElement)) return;
  if (!(measureEl instanceof HTMLElement)) return;

  let texts = [];
  try {
    texts = JSON.parse(title.dataset.texts ?? "[]");
  } catch {
    texts = [];
  }
  texts = texts.filter((text) => typeof text === "string" && text.length > 0);
  if (!texts.length) {
    const fallback = typeEl.textContent ?? "";
    if (fallback) texts = [fallback];
  }
  if (!texts.length) return;

  const longestText = texts.reduce((longest, text) => (text.length > longest.length ? text : longest), "");
  measureEl.textContent = longestText;

  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    typeEl.textContent = texts[0];
    typeEl.classList.add("is-done");
    return;
  }

  let textIndex = 0;
  let activeRaf = 0;
  let cycleTimer = 0;

  const prepareChars = (fullText) => {
    typeEl.textContent = "";
    const spans = [];
    for (const char of fullText) {
      const span = document.createElement("span");
      span.className = "hero-title-char";
      span.textContent = char;
      typeEl.appendChild(span);
      spans.push(span);
    }
    return spans;
  };

  const startCycle = (fullText) => {
    typeEl.classList.remove("is-done");
    typeEl.classList.add("is-typing");
    const chars = prepareChars(fullText);
    let index = 0;
    let lastStepAt = 0;

    const step = (now) => {
      if (!lastStepAt) lastStepAt = now;
      const interval = index < 8 ? 30 : 18;
      if (now - lastStepAt >= interval) {
        lastStepAt = now;
        const span = chars[index];
        if (!span) {
          typeEl.classList.remove("is-typing");
          typeEl.classList.add("is-done");
          cycleTimer = window.setTimeout(() => {
            textIndex = (textIndex + 1) % texts.length;
            startCycle(texts[textIndex]);
          }, 5600);
          return;
        }
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            span.classList.add("is-visible");
          });
        });
        index += 1;
      }
      activeRaf = window.requestAnimationFrame(step);
    };

    activeRaf = window.requestAnimationFrame(step);
  };

  cycleTimer = window.setTimeout(() => {
    startCycle(texts[textIndex]);
  }, 260);
})();
