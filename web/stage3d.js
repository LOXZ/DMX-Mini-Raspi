'use strict';

/*
 * 3D-Ansicht des Raums: Wände, Geräte, Lichtkegel und Lichtflecken.
 * Eigenes kleines WebGL ohne Bibliotheken, damit alles auch ohne Internet auf dem Pi läuft.
 * Koordinaten in Metern: x nach rechts, y nach oben, z nach vorne zum Publikum.
 */
window.Stage3D = (() => {
  const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const length = (a) => Math.hypot(a[0], a[1], a[2]);
  const norm = (a) => { const l = length(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
  const rad = (deg) => (deg * Math.PI) / 180;
  const deg = (r) => (r * 180) / Math.PI;
  const clamp01 = (v) => Math.min(1, Math.max(0, v));
  const UP = [0, 1, 0];
  const FOV = rad(50);

  function hexRgb(hex) {
    const n = parseInt(String(hex || '#000000').slice(1), 16) || 0;
    return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
  }

  /* ------------------------------------------------------------ Ausrichtung der Geräte */

  /** Waagrechte Blickrichtung: 0° zur Rückwand, 90° nach rechts, 180° zum Publikum. */
  const forward = (yaw) => [Math.sin(rad(yaw)), 0, -Math.cos(rad(yaw))];
  const rightOf = (yaw) => [Math.cos(rad(yaw)), 0, Math.sin(rad(yaw))];

  /** PAR, Bar: Neigung 0° = nach unten, 90° = waagrecht, 180° = nach oben. */
  function aimDir(place) {
    const t = rad(place.tilt);
    return norm(add(mul([0, -1, 0], Math.cos(t)), mul(forward(place.yaw), Math.sin(t))));
  }

  /** Moving Head: Pan und Tilt in der Mitte zeigen stehend nach oben, hängend nach unten. */
  function headFrame(place) {
    return {
      up: place.hang ? [0, -1, 0] : [0, 1, 0],
      f0: forward(place.yaw),
      r0: mul(rightOf(place.yaw), place.hang ? -1 : 1),
    };
  }

  const pivotOf = (place) => add([place.x, place.y, place.z], mul(headFrame(place).up, 0.36));

  function headDir(place, pan, tilt, panRange, tiltRange) {
    const { up, f0, r0 } = headFrame(place);
    const phi = rad((pan - 0.5) * panRange);
    const theta = rad((tilt - 0.5) * tiltRange);
    const across = add(mul(f0, Math.cos(phi)), mul(r0, Math.sin(phi)));
    return {
      dir: norm(add(mul(up, Math.cos(theta)), mul(across, Math.sin(theta)))),
      side: add(mul(r0, Math.cos(phi)), mul(f0, -Math.sin(phi))),
    };
  }

  /** Pan und Tilt (0…1), damit der Kopf auf einen Punkt im Raum zeigt; nimmt die Lösung nahe „current“. */
  function aim(place, target, panRange, tiltRange, current) {
    const { up, f0, r0 } = headFrame(place);
    const d = norm(sub(target, pivotOf(place)));
    const theta = deg(Math.acos(Math.max(-1, Math.min(1, dot(d, up)))));
    const near = current || { pan: 0.5, tilt: 0.5 };
    let phi = deg(Math.atan2(dot(d, r0), dot(d, f0)));
    if (theta < 0.5) phi = (near.pan - 0.5) * panRange;
    let best = null;
    for (let k = -3; k <= 3; k += 1) {
      for (const [p, t] of [[phi + 360 * k, theta], [phi + 180 + 360 * k, -theta]]) {
        const pan = p / panRange + 0.5;
        const tilt = t / tiltRange + 0.5;
        const outside = Math.max(0, -pan, pan - 1) * panRange + Math.max(0, -tilt, tilt - 1) * tiltRange;
        const cost = outside * 10 + Math.abs(pan - near.pan) * panRange + Math.abs(tilt - near.tilt) * tiltRange;
        if (!best || cost < best.cost) best = { pan: clamp01(pan), tilt: clamp01(tilt), cost, reach: outside < 1 };
      }
    }
    return { pan: best.pan, tilt: best.tilt, reach: best.reach };
  }

  /* ------------------------------------------------------------ Formen */

  function boxMesh() {
    const pos = [];
    const nor = [];
    for (let a = 0; a < 3; a += 1) {
      for (const s of [-1, 1]) {
        const u = (a + 1) % 3;
        const v = (a + 2) % 3;
        const normal = [0, 0, 0];
        normal[a] = s;
        for (const [cu, cv] of [[-1, -1], [1, -1], [1, 1], [-1, -1], [1, 1], [-1, 1]]) {
          const c = [0, 0, 0];
          c[a] = s * 0.5;
          c[u] = cu * 0.5;
          c[v] = cv * 0.5;
          pos.push(...c);
          nor.push(...normal);
        }
      }
    }
    return { pos, nor };
  }

  /** Zylinder entlang z von 0 bis 1, Radius 1. */
  function cylinderMesh(seg) {
    const pos = [];
    const nor = [];
    for (let i = 0; i < seg; i += 1) {
      const a0 = (i / seg) * 2 * Math.PI;
      const a1 = ((i + 1) / seg) * 2 * Math.PI;
      const c0 = [Math.cos(a0), Math.sin(a0)];
      const c1 = [Math.cos(a1), Math.sin(a1)];
      for (const [c, z] of [[c0, 0], [c1, 0], [c1, 1], [c0, 0], [c1, 1], [c0, 1]]) {
        pos.push(c[0], c[1], z);
        nor.push(c[0], c[1], 0);
      }
      for (const z of [0, 1]) {
        for (const c of [[0, 0], c0, c1]) {
          pos.push(c[0], c[1], z);
          nor.push(0, 0, z ? 1 : -1);
        }
      }
    }
    return { pos, nor };
  }

  /** Kegel: Spitze bei z = 0, Öffnung bei z = 1; je Ecke (cos, sin, z). */
  function coneMesh(seg) {
    const pos = [];
    for (let i = 0; i < seg; i += 1) {
      const a0 = (i / seg) * 2 * Math.PI;
      const a1 = ((i + 1) / seg) * 2 * Math.PI;
      const mid = (a0 + a1) / 2;
      pos.push(Math.cos(mid), Math.sin(mid), 0, Math.cos(a0), Math.sin(a0), 1, Math.cos(a1), Math.sin(a1), 1);
    }
    return { pos };
  }

  /* ------------------------------------------------------------ Shader */

  const SURFACE_VS = `
    attribute vec3 aPos;
    uniform mat4 uVP;
    varying vec3 vPos;
    void main() { vPos = aPos; gl_Position = uVP * vec4(aPos, 1.0); }`;

  const SURFACE_FS = `
    uniform int uCount;
    uniform vec4 uLP[MAXL];
    uniform vec4 uLD[MAXL];
    uniform vec3 uLC[MAXL];
    uniform vec3 uN;
    uniform vec3 uBase;
    uniform float uGrid;
    uniform float uHaze;
    varying vec3 vPos;
    void main() {
      vec3 sum = vec3(0.0);
      for (int i = 0; i < MAXL; i++) {
        if (i >= uCount) break;
        vec3 L = vPos - uLP[i].xyz;
        float d2 = dot(L, L);
        vec3 l = L * inversesqrt(d2);
        float spot = smoothstep(uLP[i].w, uLD[i].w, dot(l, uLD[i].xyz));
        float facing = max(dot(-l, uN), 0.0);
        sum += uLC[i] * (spot * facing / (d2 + 0.25));
      }
      vec3 base = uBase;
      if (uGrid > 0.0) {
        vec2 f = abs(fract(vPos.xz) - 0.5);
        base += vec3(0.035) * step(0.488, max(f.x, f.y));
      }
      vec3 color = base * 0.6 + sum * 0.9 + uHaze * vec3(0.03, 0.032, 0.036);
      gl_FragColor = vec4(1.0 - exp(-color * 1.5), 1.0);
    }`;

  const BODY_VS = `
    attribute vec3 aPos;
    attribute vec3 aNor;
    uniform mat4 uVP;
    uniform mat4 uModel;
    varying vec3 vN;
    void main() {
      vN = (uModel * vec4(aNor, 0.0)).xyz;
      gl_Position = uVP * uModel * vec4(aPos, 1.0);
    }`;

  const BODY_FS = `
    uniform vec3 uColor;
    uniform vec3 uEmit;
    varying vec3 vN;
    void main() {
      vec3 n = normalize(vN);
      float light = 0.35 + 0.65 * max(dot(n, normalize(vec3(0.4, 0.9, 0.5))), 0.0);
      gl_FragColor = vec4(uColor * light + uEmit, 1.0);
    }`;

  const LINE_VS = `
    attribute vec3 aPos;
    uniform mat4 uVP;
    void main() { gl_Position = uVP * vec4(aPos, 1.0); }`;

  const LINE_FS = `
    uniform vec3 uColor;
    void main() { gl_FragColor = vec4(uColor, 1.0); }`;

  const BEAM_VS = `
    attribute vec3 aPos;
    uniform mat4 uVP;
    uniform vec3 uApex;
    uniform vec3 uAxis;
    uniform vec3 uRight;
    uniform vec3 uUp;
    uniform float uLen;
    uniform float uRad;
    varying vec3 vW;
    varying vec3 vN;
    varying float vT;
    void main() {
      vec3 radial = uRight * aPos.x + uUp * aPos.y;
      vec3 w = uApex + radial * (aPos.z * uRad) + uAxis * (aPos.z * uLen);
      vW = w;
      vT = aPos.z;
      vN = radial - uAxis * (uRad / uLen);
      gl_Position = uVP * vec4(w, 1.0);
    }`;

  const BEAM_FS = `
    uniform vec3 uColor;
    uniform vec3 uEye;
    uniform vec3 uMin;
    uniform vec3 uMax;
    uniform float uStrength;
    uniform float uFade;
    varying vec3 vW;
    varying vec3 vN;
    varying float vT;
    void main() {
      if (any(lessThan(vW, uMin)) || any(greaterThan(vW, uMax))) discard;
      float facing = abs(dot(normalize(vN), normalize(uEye - vW)));
      float along = pow(max(1.0 - vT * uFade, 0.0), 1.4);
      gl_FragColor = vec4(uColor * (facing * facing * along * uStrength), 1.0);
    }`;

  /* ------------------------------------------------------------ Ansicht */

  function create() {
    const el = document.createElement('div');
    el.className = 'view3d';
    const canvas = document.createElement('canvas');
    const labels = document.createElement('div');
    labels.className = 'labels';
    const info = document.createElement('div');
    info.className = 'info';
    el.append(canvas, labels, info);

    const view = {
      el, onTap: null, onDrag: null,
      setScene() {}, setLive() {}, setInfo() {}, start() {}, resetCamera() {}, topView() {},
    };
    const gl = canvas.getContext('webgl', { antialias: true, alpha: false });
    if (!gl) {
      info.textContent = 'Dieser Browser kann keine 3D-Grafik (WebGL) anzeigen.';
      return view;
    }

    const maxVectors = gl.getParameter(gl.MAX_FRAGMENT_UNIFORM_VECTORS);
    const MAXL = Math.max(8, Math.min(64, Math.floor((maxVectors - 16) / 3)));
    const high = gl.getShaderPrecisionFormat(gl.FRAGMENT_SHADER, gl.HIGH_FLOAT).precision > 0;
    const header = `precision ${high ? 'highp' : 'mediump'} float;\n#define MAXL ${MAXL}\n`;

    function compile(type, source) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader));
      return shader;
    }

    function program(vs, fs) {
      const p = gl.createProgram();
      gl.attachShader(p, compile(gl.VERTEX_SHADER, vs));
      gl.attachShader(p, compile(gl.FRAGMENT_SHADER, header + fs));
      gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
      const u = {};
      for (let i = 0; i < gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); i += 1) {
        const name = gl.getActiveUniform(p, i).name;
        u[name.replace(/\[0\]$/, '')] = gl.getUniformLocation(p, name);
      }
      const a = {};
      for (let i = 0; i < gl.getProgramParameter(p, gl.ACTIVE_ATTRIBUTES); i += 1) {
        const name = gl.getActiveAttrib(p, i).name;
        a[name] = gl.getAttribLocation(p, name);
      }
      return { p, u, a };
    }

    let progs;
    try {
      progs = {
        surface: program(SURFACE_VS, SURFACE_FS), body: program(BODY_VS, BODY_FS),
        line: program(LINE_VS, LINE_FS), beam: program(BEAM_VS, BEAM_FS),
      };
    } catch (error) {
      console.error(error);
      info.textContent = 'Die 3D-Grafik konnte nicht gestartet werden.';
      return view;
    }

    function buffer(data, dynamic) {
      const b = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, b);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), dynamic ? gl.DYNAMIC_DRAW : gl.STATIC_DRAW);
      return { b, count: data.length / 3 };
    }

    function mesh(shape) {
      return { pos: buffer(shape.pos), nor: shape.nor ? buffer(shape.nor) : null, count: shape.pos.length / 3 };
    }

    const meshes = { box: mesh(boxMesh()), cyl: mesh(cylinderMesh(20)), cone: mesh(coneMesh(40)) };
    let roomBuffer = null;
    let faces = [];
    const lineBuffer = gl.createBuffer();

    let enabled = [];
    function use(prog) {
      enabled.forEach((loc) => gl.disableVertexAttribArray(loc));
      enabled = [];
      gl.useProgram(prog.p);
    }
    function attrib(loc, buf) {
      if (loc === undefined || loc < 0) return;
      gl.bindBuffer(gl.ARRAY_BUFFER, buf.b);
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, 3, gl.FLOAT, false, 0, 0);
      if (!enabled.includes(loc)) enabled.push(loc);
    }

    /* ---------------- Zustand */

    let scene = { room: { width: 10, depth: 8, height: 4 }, fixtures: [], selected: new Set(), labels: 'selected', markers: [], path: [] };
    const targets = {};
    const shown = {};
    const lastLit = {};
    let hazerOut = 0;
    let haze = 0;
    let strobe = false;
    let hint = '';
    const cam = { yaw: 0.3, pitch: 0.45, dist: 15, target: [0, 1.2, 0] };
    let camera = null;
    let pickers = [];
    let running = false;
    let last = 0;

    function buildRoom() {
      const { width: W, depth: D, height: H } = scene.room;
      const x0 = -W / 2;
      const x1 = W / 2;
      const z0 = -D / 2;
      const z1 = D / 2;
      // Jede Fläche: vier Ecken, Normale nach innen, Grundfarbe, Bodenraster
      const list = [
        [[x0, 0, z0], [x1, 0, z0], [x1, 0, z1], [x0, 0, z1], [0, 1, 0], [0.16, 0.16, 0.18], 1],
        [[x0, H, z0], [x1, H, z0], [x1, H, z1], [x0, H, z1], [0, -1, 0], [0.12, 0.12, 0.13], 0],
        [[x0, 0, z0], [x1, 0, z0], [x1, H, z0], [x0, H, z0], [0, 0, 1], [0.2, 0.2, 0.22], 0],
        [[x0, 0, z1], [x1, 0, z1], [x1, H, z1], [x0, H, z1], [0, 0, -1], [0.2, 0.2, 0.22], 0],
        [[x0, 0, z0], [x0, 0, z1], [x0, H, z1], [x0, H, z0], [1, 0, 0], [0.19, 0.19, 0.21], 0],
        [[x1, 0, z0], [x1, 0, z1], [x1, H, z1], [x1, H, z0], [-1, 0, 0], [0.19, 0.19, 0.21], 0],
      ];
      const data = [];
      faces = list.map(([a, b, c, d, normal, base, grid], i) => {
        data.push(...a, ...b, ...c, ...a, ...c, ...d);
        return { first: i * 6, point: a, normal, base, grid };
      });
      roomBuffer = buffer(data);
    }
    buildRoom();

    function resetCamera() {
      const r = scene.room;
      cam.yaw = 0.32;
      cam.pitch = 0.42;
      cam.dist = Math.max(r.width, r.depth) * 1.15 + 3;
      cam.target = [0, r.height * 0.3, 0];
    }
    resetCamera();

    function topView() {
      const r = scene.room;
      cam.yaw = 0;
      cam.pitch = 1.45;
      cam.dist = Math.max(r.width, r.depth) * 1.25 + 2;
      cam.target = [0, 0, 0];
    }

    function cameraNow(aspect) {
      const c = Math.cos(cam.pitch);
      // Im Hochformat weiter weg, damit der Raum auch seitlich ins Bild passt
      const dist = cam.dist * Math.max(1, Math.pow(1.15 / aspect, 0.7));
      const eye = add(cam.target, mul([Math.sin(cam.yaw) * c, Math.sin(cam.pitch), Math.cos(cam.yaw) * c], dist));
      const fwd = norm(sub(cam.target, eye));
      const right = norm(cross(fwd, UP));
      const up = cross(right, fwd);
      const f = 1 / Math.tan(FOV / 2);
      const near = 0.05;
      const far = 300;
      const nf = 1 / (near - far);
      const proj = [f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) * nf, -1, 0, 0, 2 * far * near * nf, 0];
      const z = mul(fwd, -1);
      const viewM = [right[0], up[0], z[0], 0, right[1], up[1], z[1], 0, right[2], up[2], z[2], 0,
        -dot(right, eye), -dot(up, eye), -dot(z, eye), 1];
      return { eye, fwd, right, up, aspect, vp: multiply(proj, viewM) };
    }

    function multiply(a, b) {
      const o = new Array(16);
      for (let c = 0; c < 4; c += 1) {
        for (let r = 0; r < 4; r += 1) {
          o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
        }
      }
      return o;
    }

    /** Ort und Achsen mal Größe als Matrix. */
    function placeM(origin, x, y, z, size) {
      return [x[0] * size[0], x[1] * size[0], x[2] * size[0], 0, y[0] * size[1], y[1] * size[1], y[2] * size[1], 0,
        z[0] * size[2], z[1] * size[2], z[2] * size[2], 0, origin[0], origin[1], origin[2], 1];
    }

    function basis(zAxis) {
      const z = norm(zAxis);
      let x = cross(UP, z);
      if (length(x) < 1e-3) x = cross([1, 0, 0], z);
      x = norm(x);
      return [x, cross(z, x), z];
    }

    /** Wo verlässt ein Strahl den Raum? (Die Fläche, die man von hier aus sieht.) */
    function roomExit(o, d) {
      const { width: W, depth: D, height: H } = scene.room;
      const lo = [-W / 2, 0, -D / 2];
      const hi = [W / 2, H, D / 2];
      let tNear = -Infinity;
      let tFar = Infinity;
      for (let i = 0; i < 3; i += 1) {
        if (Math.abs(d[i]) < 1e-9) {
          if (o[i] < lo[i] || o[i] > hi[i]) return null;
        } else {
          const t1 = (lo[i] - o[i]) / d[i];
          const t2 = (hi[i] - o[i]) / d[i];
          tNear = Math.max(tNear, Math.min(t1, t2));
          tFar = Math.min(tFar, Math.max(t1, t2));
        }
      }
      return tFar >= Math.max(tNear, 0) ? tFar : null;
    }

    /* ---------------- Szene je Bild aufbauen */

    function build(now) {
      const items = [];
      const lights = [];
      const extraBeams = [];
      const rings = [];
      const anchors = [];
      pickers = [];
      const flash = strobe ? ((now / 1000) * 8) % 1 < 0.4 : true;
      const dark = [0.24, 0.25, 0.29];
      const accent = [0.22, 0.4, 1.0];

      for (const f of scene.fixtures) {
        const p = f.place;
        if (!p) continue;
        const live = shown[f.id] || { colors: [[0, 0, 0]], pan: 0.5, tilt: 0.5 };
        const colors = live.colors.length ? live.colors.map((c) => (flash ? c : [0, 0, 0])) : [[0, 0, 0]];
        const avg = [0, 1, 2].map((j) => colors.reduce((s, c) => s + c[j], 0) / colors.length);
        const selected = scene.selected.has(f.id);
        const body = selected ? accent : dark;
        const origin = [p.x, p.y, p.z];
        const glow = (c) => mul(c, 1.4);
        let center;

        if (f.kind === 'hazer') {
          const fwd = forward(p.yaw);
          const right = rightOf(p.yaw);
          center = add(origin, [0, 0.13, 0]);
          items.push({ mesh: 'box', m: placeM(center, right, UP, fwd, [0.3, 0.26, 0.46]), color: body, emit: [0, 0, 0] });
          const out = hazerOut;
          items.push({ mesh: 'cyl', m: placeM(add(center, mul(fwd, 0.22)), right, UP, fwd, [0.05, 0.05, 0.04]), color: dark, emit: [out * 0.6, out * 0.6, out * 0.65] });
          if (out > 0.01) {
            extraBeams.push({ pos: add(center, mul(fwd, 0.26)), dir: norm(add(fwd, [0, 0.12, 0])), color: [0.75, 0.77, 0.82], half: 24, len: 2.2, strength: out * 0.22, fade: 1 });
          }
          pickers.push({ id: f.id, c: center, r: 0.35 });
        } else if (f.mover) {
          const { up } = headFrame(p);
          const { dir, side } = headDir(p, live.pan, live.tilt, f.panRange || 540, f.tiltRange || 270);
          const base = add(origin, mul(up, 0.07));
          items.push({ mesh: 'box', m: placeM(base, rightOf(p.yaw), up, forward(p.yaw), [0.36, 0.14, 0.3]), color: body, emit: [0, 0, 0] });
          for (const s of [-1, 1]) {
            const arm = add(add(base, mul(up, 0.2)), mul(side, 0.17 * s));
            items.push({ mesh: 'box', m: placeM(arm, side, up, cross(side, up), [0.04, 0.34, 0.1]), color: body, emit: [0, 0, 0] });
          }
          const pivot = pivotOf(p);
          const headUp = cross(dir, side);
          items.push({ mesh: 'cyl', m: placeM(sub(pivot, mul(dir, 0.13)), side, headUp, dir, [0.12, 0.12, 0.3]), color: body, emit: [0, 0, 0] });
          items.push({ mesh: 'cyl', m: placeM(add(pivot, mul(dir, 0.168)), side, headUp, dir, [0.1, 0.1, 0.006]), color: [0, 0, 0], emit: glow(avg) });
          lights.push({ id: f.id, pos: add(pivot, mul(dir, 0.18)), dir, color: avg, beam: p.beam, power: 14 });
          center = pivot;
          pickers.push({ id: f.id, c: pivot, r: 0.32 }, { id: f.id, c: base, r: 0.25 });
        } else if (f.kind === 'bar') {
          const dir = aimDir(p);
          const right = rightOf(p.yaw);
          const up2 = norm(cross(dir, right));
          center = add(origin, [0, 0.06, 0]);
          items.push({ mesh: 'box', m: placeM(center, right, up2, dir, [1.0, 0.09, 0.08]), color: body, emit: [0, 0, 0] });
          const n = colors.length;
          colors.forEach((c, i) => {
            const at = add(center, mul(right, (i - (n - 1) / 2) * (0.92 / n)));
            items.push({ mesh: 'box', m: placeM(add(at, mul(dir, 0.041)), right, up2, dir, [(0.92 / n) * 0.82, 0.055, 0.004]), color: [0, 0, 0], emit: glow(c) });
            lights.push({ id: f.id, bar: true, pos: add(at, mul(dir, 0.05)), dir, color: c, beam: p.beam, power: 2.6 });
          });
          for (const s of [-0.35, 0, 0.35]) pickers.push({ id: f.id, c: add(center, mul(right, s)), r: 0.2 });
        } else {
          const dir = aimDir(p);
          const [x, y, z] = basis(dir);
          center = [p.x, Math.max(p.y, 0.13), p.z];
          items.push({ mesh: 'cyl', m: placeM(sub(center, mul(dir, 0.12)), x, y, z, [0.11, 0.11, 0.24]), color: body, emit: [0, 0, 0] });
          items.push({ mesh: 'cyl', m: placeM(add(center, mul(dir, 0.121)), x, y, z, [0.095, 0.095, 0.006]), color: [0, 0, 0], emit: glow(avg) });
          if (p.y > 0.6) {
            // Befestigung nach oben
            items.push({ mesh: 'box', m: placeM(add(center, [0, 0.16, 0]), [1, 0, 0], UP, [0, 0, 1], [0.03, 0.2, 0.03]), color: dark, emit: [0, 0, 0] });
          }
          lights.push({ id: f.id, pos: add(center, mul(dir, 0.13)), dir, color: avg, beam: p.beam, power: 10 });
          pickers.push({ id: f.id, c: center, r: 0.26 });
        }
        if (selected) rings.push(center);
        anchors.push({ id: f.id, text: f.name, pos: add(center, [0, 0.42, 0]), selected });
      }

      // Zu viele Lichtquellen für die Grafikkarte: Segmente einer Bar zusammenfassen
      let surfaceLights = lights;
      if (lights.length > MAXL) {
        const merged = {};
        surfaceLights = [];
        for (const l of lights) {
          if (!l.bar) { surfaceLights.push(l); continue; }
          const m = merged[l.id] || (merged[l.id] = { ...l, pos: [0, 0, 0], color: [0, 0, 0], n: 0, beam: l.beam * 1.4 });
          m.pos = add(m.pos, l.pos);
          m.color = add(m.color, l.color);
          m.n += 1;
        }
        for (const m of Object.values(merged)) {
          surfaceLights.push({ ...m, pos: mul(m.pos, 1 / m.n), power: m.power * 0.9 });
        }
        surfaceLights.sort((a, b) => (b.color[0] + b.color[1] + b.color[2]) * b.power - (a.color[0] + a.color[1] + a.color[2]) * a.power);
        surfaceLights = surfaceLights.slice(0, MAXL);
      }
      return { items, lights, surfaceLights, extraBeams, rings, anchors };
    }

    /* ---------------- Zeichnen */

    const LP = new Float32Array(MAXL * 4);
    const LD = new Float32Array(MAXL * 4);
    const LC = new Float32Array(MAXL * 3);

    function draw(now) {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = Math.max(1, Math.round(canvas.clientWidth * dpr));
      const hgt = Math.max(1, Math.round(canvas.clientHeight * dpr));
      if (canvas.width !== w || canvas.height !== hgt) { canvas.width = w; canvas.height = hgt; }
      gl.viewport(0, 0, w, hgt);
      camera = cameraNow(w / hgt);
      const { vp, eye } = camera;
      const frame = build(now);

      gl.clearColor(0.015, 0.017, 0.022, 1);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.enable(gl.DEPTH_TEST);
      gl.disable(gl.BLEND);
      gl.disable(gl.CULL_FACE);
      gl.depthMask(true);

      // Raum mit Lichtflecken
      const count = frame.surfaceLights.length;
      frame.surfaceLights.forEach((l, i) => {
        const half = rad(Math.max(1, l.beam) / 2);
        const spread = Math.min(6, Math.max(0.3, (1 - Math.cos(rad(12.5))) / (1 - Math.cos(half))));
        LP.set([...l.pos, Math.cos(half)], i * 4);
        LD.set([...l.dir, Math.cos(half * 0.55)], i * 4);
        LC.set(mul(l.color, l.power * spread), i * 3);
      });
      const s = progs.surface;
      use(s);
      attrib(s.a.aPos, roomBuffer);
      gl.uniformMatrix4fv(s.u.uVP, false, vp);
      gl.uniform1i(s.u.uCount, count);
      gl.uniform4fv(s.u.uLP, LP);
      gl.uniform4fv(s.u.uLD, LD);
      gl.uniform3fv(s.u.uLC, LC);
      gl.uniform1f(s.u.uHaze, haze);
      for (const face of faces) {
        if (dot(face.normal, sub(eye, face.point)) <= 0) continue; // Wand zwischen Kamera und Raum
        gl.uniform3fv(s.u.uN, face.normal);
        gl.uniform3fv(s.u.uBase, face.base);
        gl.uniform1f(s.u.uGrid, face.grid);
        gl.drawArrays(gl.TRIANGLES, face.first, 6);
      }

      // Geräte
      const b = progs.body;
      use(b);
      gl.uniformMatrix4fv(b.u.uVP, false, vp);
      let bound = null;
      for (const item of frame.items) {
        const m = meshes[item.mesh];
        if (bound !== m) {
          attrib(b.a.aPos, m.pos);
          attrib(b.a.aNor, m.nor);
          bound = m;
        }
        gl.uniformMatrix4fv(b.u.uModel, false, item.m);
        gl.uniform3fv(b.u.uColor, item.color);
        gl.uniform3fv(b.u.uEmit, item.emit.map((v) => Math.min(1, v)));
        gl.drawArrays(gl.TRIANGLES, 0, m.count);
      }

      // Auswahlringe, Zielpunkte, Weg
      const ln = progs.line;
      use(ln);
      gl.uniformMatrix4fv(ln.u.uVP, false, vp);
      const lines = (points, color, mode) => {
        if (points.length < 2) return;
        gl.bindBuffer(gl.ARRAY_BUFFER, lineBuffer);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(points.flat()), gl.DYNAMIC_DRAW);
        gl.enableVertexAttribArray(ln.a.aPos);
        if (!enabled.includes(ln.a.aPos)) enabled.push(ln.a.aPos);
        gl.vertexAttribPointer(ln.a.aPos, 3, gl.FLOAT, false, 0, 0);
        gl.uniform3fv(ln.u.uColor, color);
        gl.drawArrays(mode, 0, points.length);
      };
      const ring = [];
      for (const c of frame.rings) {
        for (let i = 0; i < 40; i += 1) {
          const a0 = (i / 40) * 2 * Math.PI;
          const a1 = ((i + 1) / 40) * 2 * Math.PI;
          ring.push(add(c, [Math.cos(a0) * 0.45, 0, Math.sin(a0) * 0.45]), add(c, [Math.cos(a1) * 0.45, 0, Math.sin(a1) * 0.45]));
        }
      }
      lines(ring, [0.35, 0.55, 1.0], gl.LINES);
      const cross3 = [];
      for (const m of scene.markers) {
        for (const axis of [[0.18, 0, 0], [0, 0.18, 0], [0, 0, 0.18]]) cross3.push(sub(m, axis), add(m, axis));
      }
      lines(cross3, [1.0, 0.8, 0.25], gl.LINES);
      if (scene.path.length > 1) lines([...scene.path, scene.path[0]], [1.0, 0.8, 0.25], gl.LINE_STRIP);

      // Lichtkegel, durch Nebel besser sichtbar
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE);
      gl.depthMask(false);
      const bm = progs.beam;
      use(bm);
      attrib(bm.a.aPos, meshes.cone.pos);
      gl.uniformMatrix4fv(bm.u.uVP, false, vp);
      gl.uniform3fv(bm.u.uEye, eye);
      const r = scene.room;
      gl.uniform3fv(bm.u.uMin, [-r.width / 2, 0, -r.depth / 2]);
      gl.uniform3fv(bm.u.uMax, [r.width / 2, r.height, r.depth / 2]);
      const visible = 0.05 + 0.75 * haze;
      const beams = frame.lights.map((l) => ({ ...l, half: Math.max(1, l.beam) / 2, strength: visible * Math.sqrt(25 / Math.max(5, l.beam)) * (l.bar ? 0.75 : 1), fade: 0.85 }))
        .concat(frame.extraBeams);
      for (const beam of beams) {
        if (beam.color[0] + beam.color[1] + beam.color[2] < 0.01 || beam.strength <= 0) continue;
        const exit = beam.len || Math.min(40, (roomExit(beam.pos, beam.dir) || 10) * 1.5 + 0.5);
        const [x, y, z] = basis(beam.dir);
        gl.uniform3fv(bm.u.uApex, beam.pos);
        gl.uniform3fv(bm.u.uAxis, z);
        gl.uniform3fv(bm.u.uRight, x);
        gl.uniform3fv(bm.u.uUp, y);
        gl.uniform1f(bm.u.uLen, exit);
        gl.uniform1f(bm.u.uRad, exit * Math.tan(rad(beam.half)));
        gl.uniform3fv(bm.u.uColor, beam.color);
        gl.uniform1f(bm.u.uStrength, beam.strength);
        gl.uniform1f(bm.u.uFade, beam.fade);
        gl.drawArrays(gl.TRIANGLES, 0, meshes.cone.count);
      }
      gl.depthMask(true);
      gl.disable(gl.BLEND);

      placeLabels(frame.anchors, vp);
      const hazeText = haze > 0.01 ? `Nebel im Raum: ${Math.round(haze * 100)} %` : '';
      const text = [hint, hazeText].filter(Boolean).join(' · ');
      if (info.textContent !== text) info.textContent = text;
      info.hidden = !text;
    }

    const labelEls = {};
    function placeLabels(anchors, vp) {
      const w = canvas.clientWidth;
      const hgt = canvas.clientHeight;
      const seen = new Set();
      for (const a of anchors) {
        const show = scene.labels === 'all' || a.selected;
        if (!show) continue;
        const [x, y, z] = a.pos;
        const cw = vp[3] * x + vp[7] * y + vp[11] * z + vp[15];
        if (cw <= 0.05) continue;
        const cx = (vp[0] * x + vp[4] * y + vp[8] * z + vp[12]) / cw;
        const cy = (vp[1] * x + vp[5] * y + vp[9] * z + vp[13]) / cw;
        if (Math.abs(cx) > 1.1 || Math.abs(cy) > 1.1) continue;
        let el = labelEls[a.id];
        if (!el) {
          el = document.createElement('span');
          el.className = 'lbl';
          labels.append(el);
          labelEls[a.id] = el;
        }
        if (el.textContent !== a.text) el.textContent = a.text;
        el.classList.toggle('sel', a.selected);
        el.style.transform = `translate(${((cx + 1) / 2) * w}px, ${((1 - cy) / 2) * hgt}px) translate(-50%, -100%)`;
        el.hidden = false;
        seen.add(a.id);
      }
      for (const [id, el] of Object.entries(labelEls)) if (!seen.has(id)) el.hidden = true;
    }

    /* ---------------- Ablauf */

    function smooth(dt) {
      const kc = 1 - Math.exp(-dt * 16);
      const km = 1 - Math.exp(-dt * 6);
      for (const f of scene.fixtures) {
        const t = targets[f.id];
        if (!t) continue;
        const s = shown[f.id];
        if (!s || s.colors.length !== t.colors.length) {
          shown[f.id] = { colors: t.colors.map((c) => c.slice()), pan: t.pan ?? 0.5, tilt: t.tilt ?? 0.5 };
          continue;
        }
        s.colors.forEach((c, i) => { for (let j = 0; j < 3; j += 1) c[j] += (t.colors[i][j] - c[j]) * kc; });
        if (t.pan !== undefined) {
          s.pan += (t.pan - s.pan) * km;
          s.tilt += (t.tilt - s.tilt) * km;
        }
      }
      // Nebel baut sich langsam auf und verzieht sich noch langsamer
      const tau = hazerOut > haze ? 14 : 70;
      haze += (hazerOut - haze) * (1 - Math.exp(-dt / tau));
    }

    function frameLoop(now) {
      if (!el.isConnected) { running = false; return; }
      requestAnimationFrame(frameLoop);
      const dt = Math.min(0.1, (now - last) / 1000 || 0);
      last = now;
      smooth(dt);
      draw(now);
    }

    /* ---------------- Bedienung mit Maus und Finger */

    function rayAt(clientX, clientY) {
      if (!camera) return null;
      const box = canvas.getBoundingClientRect();
      const nx = ((clientX - box.left) / box.width) * 2 - 1;
      const ny = 1 - ((clientY - box.top) / box.height) * 2;
      const t = Math.tan(FOV / 2);
      const d = norm(add(add(camera.fwd, mul(camera.right, nx * t * camera.aspect)), mul(camera.up, ny * t)));
      return { o: camera.eye, d };
    }

    function pick(clientX, clientY) {
      const ray = rayAt(clientX, clientY);
      if (!ray) return { device: null, point: null };
      let best = null;
      for (const p of pickers) {
        const oc = sub(ray.o, p.c);
        const bq = dot(oc, ray.d);
        const disc = bq * bq - (dot(oc, oc) - p.r * p.r);
        if (disc < 0) continue;
        let t = -bq - Math.sqrt(disc);
        if (t < 0) t = -bq + Math.sqrt(disc);
        if (t > 0 && (!best || t < best.t)) best = { t, id: p.id };
      }
      const exit = roomExit(ray.o, ray.d);
      const point = exit === null ? null : add(ray.o, mul(ray.d, exit - 0.01));
      return { device: best && (exit === null || best.t < exit + 0.5) ? best.id : null, point };
    }

    function onPlane(clientX, clientY, y) {
      const ray = rayAt(clientX, clientY);
      if (!ray || Math.abs(ray.d[1]) < 1e-4) return null;
      const t = (y - ray.o[1]) / ray.d[1];
      return t > 0 ? add(ray.o, mul(ray.d, t)) : null;
    }

    const pointers = new Map();
    let gesture = null;

    canvas.addEventListener('pointerdown', (e) => {
      canvas.setPointerCapture(e.pointerId);
      pointers.set(e.pointerId, [e.clientX, e.clientY]);
      if (pointers.size === 1) {
        gesture = { start: [e.clientX, e.clientY], at: [e.clientX, e.clientY], time: Date.now(), moved: false, pan: e.button === 2 || e.shiftKey, drag: null };
        if (scene.mode === 'build' && e.button === 0 && view.onDrag) {
          const hit = pick(e.clientX, e.clientY);
          const f = hit.device && scene.fixtures.find((x) => x.id === hit.device);
          const point = f && onPlane(e.clientX, e.clientY, f.place.y);
          if (f && point) gesture.drag = { id: f.id, y: f.place.y, offset: [f.place.x - point[0], f.place.z - point[2]] };
        }
      } else if (gesture) {
        gesture.moved = true;
        gesture.drag = null;
        gesture.pinch = null;
      }
    });

    canvas.addEventListener('pointermove', (e) => {
      if (!pointers.has(e.pointerId) || !gesture) return;
      const before = pointers.get(e.pointerId);
      pointers.set(e.pointerId, [e.clientX, e.clientY]);
      if (pointers.size === 1) {
        const dx = e.clientX - before[0];
        const dy = e.clientY - before[1];
        if (Math.hypot(e.clientX - gesture.start[0], e.clientY - gesture.start[1]) > 6) gesture.moved = true;
        if (!gesture.moved) return;
        if (gesture.drag) {
          const point = onPlane(e.clientX, e.clientY, gesture.drag.y);
          if (point) view.onDrag(gesture.drag.id, point[0] + gesture.drag.offset[0], point[2] + gesture.drag.offset[1], false);
        } else if (gesture.pan) {
          panBy(dx, dy);
        } else {
          cam.yaw -= dx * 0.008;
          cam.pitch = Math.min(1.52, Math.max(0.03, cam.pitch + dy * 0.008));
        }
      } else if (pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        const dist = Math.hypot(a[0] - b[0], a[1] - b[1]);
        const mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
        if (gesture.pinch) {
          zoomBy(gesture.pinch.dist / Math.max(dist, 1));
          panBy(mid[0] - gesture.pinch.mid[0], mid[1] - gesture.pinch.mid[1]);
        }
        gesture.pinch = { dist, mid };
      }
    });

    const end = (e) => {
      if (!pointers.has(e.pointerId)) return;
      pointers.delete(e.pointerId);
      if (!gesture) return;
      if (pointers.size === 0) {
        if (gesture.drag && gesture.moved) {
          const point = onPlane(e.clientX, e.clientY, gesture.drag.y);
          if (point) view.onDrag(gesture.drag.id, point[0] + gesture.drag.offset[0], point[2] + gesture.drag.offset[1], true);
        } else if (!gesture.moved && e.type === 'pointerup' && Date.now() - gesture.time < 700 && view.onTap) {
          view.onTap(pick(e.clientX, e.clientY));
        }
        gesture = null;
      } else {
        gesture.pinch = null;
      }
    };
    canvas.addEventListener('pointerup', end);
    canvas.addEventListener('pointercancel', end);
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      zoomBy(Math.exp(e.deltaY * 0.0012));
    }, { passive: false });

    function zoomBy(factor) {
      cam.dist = Math.min(80, Math.max(1.5, cam.dist * factor));
    }

    function panBy(dx, dy) {
      if (!camera) return;
      const k = length(sub(camera.eye, cam.target)) * 0.0016;
      const flat = norm([camera.fwd[0], 0, camera.fwd[2]]);
      const move = add(mul(camera.right, -dx * k), cam.pitch > 1.2 ? mul(flat, dy * k) : mul(UP, dy * k));
      const r = scene.room;
      cam.target = [
        Math.min(r.width, Math.max(-r.width, cam.target[0] + move[0])),
        Math.min(r.height, Math.max(0, cam.target[1] + move[1])),
        Math.min(r.depth, Math.max(-r.depth, cam.target[2] + move[2])),
      ];
    }

    /* ---------------- Schnittstelle */

    Object.assign(view, {
      setScene(next) {
        const roomChanged = next.room && JSON.stringify(next.room) !== JSON.stringify(scene.room);
        scene = { ...scene, ...next };
        if (roomChanged) buildRoom();
      },
      setLive(preview, hazerLevel, strobeOn) {
        for (const [id, p] of Object.entries(preview || {})) {
          let colors = (p.colors || []).map(hexRgb);
          if (strobeOn) {
            // Der Strobe ist schneller als die Abfrage: hell zeigen und hier blitzen lassen
            if (colors.some((c) => c[0] + c[1] + c[2] > 0.03)) lastLit[id] = colors;
            else if (lastLit[id]) colors = lastLit[id];
          }
          targets[id] = { colors, pan: p.pan, tilt: p.tilt };
        }
        hazerOut = (hazerLevel || 0) / 255;
        strobe = !!strobeOn;
      },
      setInfo(text) { hint = text || ''; },
      start() {
        if (running) return;
        running = true;
        last = performance.now();
        requestAnimationFrame(frameLoop);
      },
      resetCamera,
      topView,
    });
    return view;
  }

  return { create, aim, aimDir, headDir };
})();
