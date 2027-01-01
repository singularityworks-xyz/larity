// biome-ignore-all lint/suspicious/noBitwiseOperators: Preserve the preview's seeded grain and allocation-free pixel indexing.
// Fixed sampling grid keeps the grain stationary during native window resizes.
// Only the column coordinates and the brief ripple profile change each frame.
import { type Appearance, defaultAppearance, palettes } from "./appearance";

export function createEucalyptus(
  scene: HTMLElement,
  glass: HTMLCanvasElement,
  paused: boolean
) {
  const controller = new AbortController();
  let art = document.createElement("canvas");
  scene.prepend(art);
  let ctx: CanvasRenderingContext2D | undefined;
  let gpu: ((field: Float32Array, live: boolean, lift: number) => void) | null =
    null;
  let progress = 0;
  let replaceGpuPalette: ((value: Float32Array) => void) | undefined;
  let grainStrength: WebGLUniformLocation | null;
  let release: () => void = () => undefined;
  function accelerated(
    canvas: HTMLCanvasElement,
    w: number,
    h: number,
    ns: Float32Array,
    os: Float32Array,
    lut: Float32Array
  ) {
    const gl = canvas.getContext("webgl2", {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      powerPreference: "low-power",
      failIfMajorPerformanceCaveat: true,
    });
    if (!gl) {
      return null;
    }
    const prog = gl.createProgram();
    if (!prog) {
      return null;
    }
    release = () => gl.getExtension("WEBGL_lose_context")?.loseContext();
    const attach = (kind: number, source: string) => {
      const shader = gl.createShader(kind);
      if (!shader) {
        throw new Error("Shader allocation failed");
      }
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(prog, shader);
      gl.deleteShader(shader);
    };
    attach(
      gl.VERTEX_SHADER,
      `#version 300 es
void main(){
gl_Position=vec4(gl_VertexID==1?3.0:-1.0,gl_VertexID==2?3.0:-1.0,0.,1.);
}`
    );
    attach(
      gl.FRAGMENT_SHADER,
      `#version 300 es
precision highp float;
precision highp sampler2D;
uniform sampler2D grainMap,colorsMap,columns,rings;
uniform float lift, grainStrength;
uniform bool live;
out vec4 color;
void main(){
ivec2 xy=ivec2(int(gl_FragCoord.x),758-int(gl_FragCoord.y));
vec3 texel=texelFetch(grainMap,xy,0).xyz;
float y=texelFetch(columns,ivec2(xy.x,0),0).r+float(xy.y)*texelFetch(columns,ivec2(xy.x,1),0).r;
float glint=0.;
if(live){
y+=texelFetch(rings,ivec2(int(texel.z),0),0).r+lift;
glint=texelFetch(rings,ivec2(int(texel.z),1),0).r;
}
float m=(y-1920.)*.0031;
int j=int(clamp(y+texel.y*grainStrength*(21.+30./(1.+m*m)),0.,4095.));
vec4 c=texelFetch(colorsMap,ivec2(j%256,j/256),0);
vec3 base=clamp(roundEven(c.rgb+texel.x*grainStrength*c.a),0.,255.);
color=vec4((base+glint*(vec3(229.,255.,178.)-c.rgb))/255.,1.);
}`
    );
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      throw new Error(gl.getProgramInfoLog(prog) ?? "Shader linking failed");
    }
    // biome-ignore lint/correctness/useHookAtTopLevel: This is WebGL, not a React hook.
    gl.useProgram(prog);
    gl.disable(gl.DITHER);
    const set = (
      unit: number,
      name: string,
      width: number,
      height: number,
      data: Float32Array | null,
      rgba: boolean
    ) => {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        rgba ? gl.RGBA32F : gl.R32F,
        width,
        height,
        0,
        rgba ? gl.RGBA : gl.RED,
        gl.FLOAT,
        data
      );
      gl.uniform1i(gl.getUniformLocation(prog, name), unit);
    };
    const fixed = new Float32Array(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      fixed[i * 4] = ns[i] ?? 0;
      fixed[i * 4 + 1] = os[i] ?? 0;
      fixed[i * 4 + 2] = radii[i] ?? 0;
    }
    set(0, "grainMap", w, h, fixed, true);
    set(1, "colorsMap", 256, 16, lut, true);
    replaceGpuPalette = (value) => {
      gl.activeTexture(gl.TEXTURE1);
      gl.texSubImage2D(
        gl.TEXTURE_2D,
        0,
        0,
        0,
        256,
        16,
        gl.RGBA,
        gl.FLOAT,
        value
      );
    };
    grainStrength = gl.getUniformLocation(prog, "grainStrength");
    set(2, "columns", w, 2, null, false);
    set(3, "rings", 1200, 2, null, false);
    const l = gl.getUniformLocation(prog, "lift"),
      active = gl.getUniformLocation(prog, "live");
    if (gl.getError() !== gl.NO_ERROR) {
      throw new Error("Texture initialization failed");
    }
    canvas.addEventListener(
      "webglcontextlost",
      () => {
        fallback();
        draw();
      },
      { once: true, signal: controller.signal }
    );
    return (field: Float32Array, live: boolean, lift: number) => {
      gl.activeTexture(gl.TEXTURE2);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, 2, gl.RED, gl.FLOAT, field);
      if (live) {
        gl.activeTexture(gl.TEXTURE3);
        gl.texSubImage2D(
          gl.TEXTURE_2D,
          0,
          0,
          0,
          1200,
          1,
          gl.RED,
          gl.FLOAT,
          warp
        );
        gl.texSubImage2D(
          gl.TEXTURE_2D,
          0,
          0,
          1,
          1200,
          1,
          gl.RED,
          gl.FLOAT,
          glow
        );
      }
      gl.uniform1f(grainStrength, options.grain / 100);
      gl.uniform1i(active, live ? 1 : 0);
      gl.uniform1f(l, lift * 135);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };
  }
  function fallback() {
    const replacement = document.createElement("canvas");
    replacement.width = art.width;
    replacement.height = art.height;
    art.replaceWith(replacement);
    art = replacement;
    gpu = null;
    replaceGpuPalette = undefined;
    ctx = art.getContext("2d", { alpha: false }) ?? undefined;
    if (!ctx) {
      return;
    }
    const image = ctx.createImageData(art.width, art.height);
    buffer = image;
    sourcePixels = new Uint32Array(image.data.buffer);
  }
  let boostStart = Number.NEGATIVE_INFINITY;
  let paletteTransition:
    | {
        start: number;
        from: Float32Array;
        to: Float32Array;
      }
    | undefined;
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  let playing = !paused,
    t = 2.5,
    visible = false,
    previous = 0,
    frame = 0;
  let buffer: { width: number; height: number },
    noise: Float32Array,
    offset: Float32Array,
    table: Float32Array;
  const options = { grain: 100, speed: 0.85, width: 100, swell: 100 };
  function palette(appearance = defaultAppearance) {
    const col = palettes[appearance.palette].map((h) =>
      [0, 2, 4].map((i) => Number.parseInt(h.slice(i, i + 2), 16))
    );
    const base = appearance.mode === "dark" ? [16, 17, 19] : [251, 251, 248];
    const prominence = appearance.gradient / 100;
    if (appearance.mode === "dark") {
      col[0] = base;
    }
    const stops = [
      [-1, 0],
      [-0.46, 0],
      [-0.245, 3],
      [-0.015, 4],
      [0.145, 2],
      [0.305, 1],
      [0.535, 0],
      [1, 0],
    ] as const;
    let lut = new Float32Array(4096 * 4),
      s = 1;
    for (let k = 0; k < 4096; k++) {
      const p = k / 2047.5 - 1;
      while (s < stops.length - 1 && p > (stops[s]?.[0] ?? 1)) {
        s++;
      }
      const [a, l] = stops[s - 1] ?? stops[0],
        [b, r] = stops[s] ?? stops[7],
        u = (p - a) / (b - a),
        f = u * (0.45 + 0.55 * u * (3 - 2 * u));
      const veil = 0.12 + 0.18 * Math.exp(-(((p + 0.015) / 0.1) ** 2));
      for (let c = 0; c < 3; c++) {
        const pigment =
          ((col[l]?.[c] ?? 0) * (1 - f) + (col[r]?.[c] ?? 0) * f) * (1 - veil) +
          (col[0]?.[c] ?? 0) * veil;
        const background = base[c] ?? 0;
        lut[k * 4 + c] = background + (pigment - background) * prominence;
      }
      lut[k * 4 + 3] = 5 + 12 * Math.exp(-(((p + 0.075) / 0.15) ** 2));
    }
    return lut;
  }
  function texture(w: number, h: number): [Float32Array, Float32Array] {
    let seed = 71_234;
    function rand() {
      seed = (Math.imul(seed, 1_664_525) + 1_013_904_223) >>> 0;
      return seed / 4_294_967_296 - 0.5;
    }
    const a = new Float32Array(w * h),
      b = new Float32Array(w * h);
    for (let i = 0; i < a.length; i++) {
      a[i] = (rand() + rand() + rand()) * 2;
      b[i] =
        (rand() + rand() + rand()) * 1.65 +
        (b[i - 1] || 0) * 0.21 +
        (b[i - w] || 0) * 0.21;
    }
    return [a, b];
  }
  const fields = new WeakMap();
  let pulse = Number.NEGATIVE_INFINITY;
  let radii: Uint16Array;
  const warp = new Float32Array(1200),
    glow = new Float32Array(1200);
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: Keep the renderer paths and refraction sampling allocation-free.
  function paint(
    target: CanvasRenderingContext2D | undefined,
    img: { width: number; height: number },
    ns: Float32Array,
    os: Float32Array,
    lut: Float32Array,
    time: number,
    amount: number
  ) {
    const { width: w, height: h } = img;
    const p = (performance.now() - pulse) / 1110;
    const live = p >= 0 && p < 1 && !reduced.matches;
    const lift = live ? Math.sin(Math.PI * p) ** 2 : 0;
    if (live) {
      const front = 32 + 800 * (1 - (1 - p) ** 1.35);
      const strength = Math.min(1, p * 12) * (1 - p * p);
      for (let r = 0; r < 1200; r++) {
        const z = (r - front) / (42 + 55 * p);
        const peak = Math.exp(-z * z);
        warp[r] =
          strength *
          (255 * (0.65 - z) * peak - 95 * Math.exp(-((z + 1.7) ** 2)));
        glow[r] = strength * 0.43 * peak;
      }
    }
    let field = fields.get(img);
    if (!field) {
      field = new Float32Array(2 * w);
      fields.set(img, field);
    }
    const a = options.swell / 100,
      phase = time * 1.23;
    const rise = 0.038 * Math.sin(0.68 * phase),
      tilt = 0.34 + 0.09 * Math.sin(0.54 * phase);
    for (let x = 0; x < w; x++) {
      const u = x / w - 0.5;
      const crest = 4.65 * u - phase + 0.32 * Math.sin(phase * 0.51);
      const mid =
        0.47 +
        rise -
        tilt * u +
        a *
          (0.073 * Math.sin(crest) +
            0.038 * Math.sin(3.6 * u + phase * 0.73) +
            0.024 * Math.cos(7 * u - phase * 1.34));
      const spread =
        ((1 +
          a *
            (0.095 * Math.cos(crest + 0.7) +
              0.058 * Math.sin(phase * 0.83 + 3 * u)) -
          0.075 * u) *
          options.width) /
        100;
      const step = 2047.5 / (spread * h);
      field[x] = 2047.5 - mid * h * step;
      field[w + x] = step;
    }
    if (gpu && progress >= 0.34) {
      gpu(field, live, lift);
      return;
    }
    if (gpu) {
      gpu(field, live, lift);
      const px = tile.data;
      for (let n = 0; n < indices.length; n++) {
        const i = indices[n] ?? 0,
          y = ly[n] ?? 0,
          x = lx[n] ?? 0;
        const y0 =
          (field[x] ?? 0) +
          (field[w + x] ?? 0) * y +
          (live ? (warp[radii[i] ?? 0] ?? 0) + lift * 135 : 0);
        const m = (y0 - 1920) * 0.0031;
        const j =
          Math.min(
            4095,
            Math.max(
              0,
              (y0 + (os[i] ?? 0) * amount * (21 + 30 / (1 + m * m))) | 0
            )
          ) * 4;
        const grain = (ns[i] ?? 0) * (lut[j + 3] ?? 0) * amount,
          k = n * 4;
        px[k] = (lut[j] ?? 0) + grain;
        px[k + 1] = (lut[j + 1] ?? 0) + grain;
        px[k + 2] = (lut[j + 2] ?? 0) + grain;
        px[k + 3] = 255;
        if (live) {
          const g = glow[radii[i] ?? 0] ?? 0;
          px[k] = (px[k] ?? 0) + (229 - (lut[j] ?? 0)) * g;
          px[k + 1] = (px[k + 1] ?? 0) + (255 - (lut[j + 1] ?? 0)) * g;
          px[k + 2] = (px[k + 2] ?? 0) + (178 - (lut[j + 2] ?? 0)) * g;
        }
      }
    } else {
      if (!(target && img instanceof ImageData)) {
        return;
      }
      cpuPaint(img, field, live, lift, ns, os, lut);
      target.putImageData(img, 0, 0);
      if (progress >= 0.34) {
        return;
      }
      for (let i = 0; i < indices.length; i++) {
        glassPixels[i] = sourcePixels[indices[i] ?? 0] ?? 0;
      }
    }
    gc?.putImageData(tile, 0, 0);
  }
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: Pixel loops inline channel writes to preserve CPU fallback performance.
  function cpuPaint(
    img: ImageData,
    field: Float32Array,
    live: boolean,
    lift: number,
    ns: Float32Array,
    os: Float32Array,
    lut: Float32Array
  ) {
    const { width: w, height: h, data: px } = img;
    for (let y = 0, i = 0; y < h; y++) {
      for (let x = 0; x < w; x++, i++) {
        const y0 =
          (field[x] ?? 0) +
          (field[w + x] ?? 0) * y +
          (live ? (warp[radii[i] ?? 0] ?? 0) + lift * 135 : 0);
        const m = (y0 - 1920) * 0.0031;
        const j =
          Math.min(
            4095,
            Math.max(0, (y0 + (os[i] ?? 0) * (21 + 30 / (1 + m * m))) | 0)
          ) * 4;
        const grain = (ns[i] ?? 0) * (lut[j + 3] ?? 0),
          k = i * 4;
        px[k] = (lut[j] ?? 0) + grain;
        px[k + 1] = (lut[j + 1] ?? 0) + grain;
        px[k + 2] = (lut[j + 2] ?? 0) + grain;
        px[k + 3] = 255;
        if (live) {
          const g = glow[radii[i] ?? 0] ?? 0;
          px[k] = (px[k] ?? 0) + (229 - (lut[j] ?? 0)) * g;
          px[k + 1] = (px[k + 1] ?? 0) + (255 - (lut[j + 1] ?? 0)) * g;
          px[k + 2] = (px[k + 2] ?? 0) + (178 - (lut[j + 2] ?? 0)) * g;
        }
      }
    }
  }
  const gc = glass.getContext("2d");
  if (!gc) {
    throw new Error("Canvas unavailable");
  }
  glass.width = 304;
  glass.height = 96;
  const tile = gc.createImageData(304, 96),
    indices = new Int32Array(304 * 96);
  const glassPixels = new Uint32Array(tile.data.buffer);
  const lx = new Uint16Array(indices.length),
    ly = new Uint16Array(indices.length);
  let sourcePixels: Uint32Array;
  function setupLens(w: number, h: number) {
    const scale = w / 360;
    for (let i = 0; i < indices.length; i++) {
      const x = (i % 304) / 2 - 75.75,
        y = Math.floor(i / 304) / 2 - 23.75;
      const nx = x - Math.max(-52, Math.min(52, x)),
        r = Math.hypot(nx, y) / 24;
      const k = 0.69 + 0.98 * Math.min(1, r) ** 6;
      const sx = w / 2 + scale * (x * 0.86 + nx * (k - 0.86)),
        sy = h * (1 - 72 / 460) + scale * y * k;
      lx[i] = Math.round(sx);
      ly[i] = Math.round(sy);
      indices[i] = (lx[i] ?? 0) + w * (ly[i] ?? 0);
    }
  }
  function draw() {
    if (paletteTransition) {
      const { start, from, to } = paletteTransition;
      const amount =
        1 - Math.max(0, 1 - (performance.now() - start) / 480) ** 3;
      for (let i = 0; i < table.length; i++) {
        const origin = from[i] ?? 0;
        table[i] = origin + ((to[i] ?? 0) - origin) * amount;
      }
      if (amount === 1) {
        paletteTransition = undefined;
      }
      replaceGpuPalette?.(table);
    }
    if (buffer) {
      paint(ctx, buffer, noise, offset, table, t, options.grain / 100);
    }
  }
  function resize() {
    const w = 594,
      h = 759;
    if (!(w && h) || (buffer && w === art.width && h === art.height)) {
      return;
    }
    art.width = w;
    art.height = h;
    buffer = { width: w, height: h };
    [noise, offset] = texture(w, h);
    radii = new Uint16Array(w * h);
    for (let i = 0; i < radii.length; i++) {
      const x = (i % w) - 297,
        y = ((i / w) | 0) - 640;
      radii[i] = Math.round(Math.sqrt(x * x + y * y));
    }
    setupLens(w, h);
    try {
      gpu = accelerated(art, w, h, noise, offset, table);
    } catch (e) {
      console.warn(e);
    }
    if (!gpu) {
      fallback();
    }
    draw();
  }
  function loop(now: number) {
    frame = 0;
    if (!(playing && visible) || document.hidden) {
      return;
    }
    if (now - previous >= 15) {
      const age = now - boostStart;
      const speed = 1 + 1.42 * (1 - Math.exp(-age / 65)) * Math.exp(-age / 680);
      t += Math.min(now - previous, 80) * 0.000_65 * options.speed * speed;
      previous = now;
      draw();
    }
    frame = requestAnimationFrame(loop);
  }
  function run() {
    if (frame) {
      cancelAnimationFrame(frame);
    }
    frame = 0;
    previous = performance.now();
    if (playing && visible && !document.hidden) {
      frame = requestAnimationFrame(loop);
    }
  }
  table = palette();
  resize();
  const observer = new IntersectionObserver(([entry]) => {
    visible = Boolean(entry?.isIntersecting);
    run();
  });
  observer.observe(scene);
  document.addEventListener("visibilitychange", run, {
    signal: controller.signal,
  });
  return {
    setAppearance(value: Appearance, boost: boolean) {
      const next = palette(value);
      if (boost && playing && visible && !document.hidden && !reduced.matches) {
        boostStart = performance.now();
        paletteTransition = {
          start: boostStart,
          from: table.slice(),
          to: next,
        };
      } else {
        paletteTransition = undefined;
        table = next;
        replaceGpuPalette?.(table);
      }
      options.grain = value.grain * 2;
      draw();
    },
    capture() {
      cancelAnimationFrame(frame);
      playing = false;
      draw();
      const still = document.createElement("canvas");
      still.width = art.width;
      still.height = art.height;
      const context = still.getContext("2d");
      if (!context) {
        return;
      }
      context.drawImage(art, 0, 0);
      return still.toDataURL("image/jpeg", 0.9);
    },
    setProgress(v: number) {
      const hidden = progress >= 0.34;
      progress = v;
      if (hidden && v < 0.34 && !playing) {
        draw();
      }
    },
    setPaused(value: boolean) {
      playing = !value;
      if (value && paletteTransition) {
        table = paletteTransition.to;
        paletteTransition = undefined;
        replaceGpuPalette?.(table);
      }
      pulse = Number.NEGATIVE_INFINITY;
      draw();
      run();
    },
    ripple() {
      if (playing && !reduced.matches) {
        pulse = performance.now();
      }
    },
    dispose() {
      controller.abort();
      observer.disconnect();
      cancelAnimationFrame(frame);
      release();
      art.remove();
    },
  };
}
