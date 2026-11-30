// Software view of the standalone instrument. All model coordinates are in mm.
// The depth buffer keeps thin inclined bars, posts and tracker layers correctly
// occluded through a full orbit. Only camera or geometry changes redraw it.
const boxFaces = [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a, b) => a.map((v, i) => v - b[i]);
const clamp = (n, min, max) => Math.max(min, Math.min(max, n));
const materials = {
  carbon: [54, 69, 83],
  core: [161, 153, 122],
  frame: [69, 82, 93],
  aluminium: [155, 174, 185],
  bolt: [207, 224, 228],
  fibreX: [53, 133, 187],
  fibreY: [46, 137, 109],
  pcb: [40, 116, 81],
  plastic: [40, 49, 58],
  concrete: [159, 151, 138],
  steel: [132, 107, 90],
  air: [89, 77, 64],
  chassis: [65, 74, 85],
  faceplate: [159, 167, 168],
  cutaway: [161, 187, 198],
  cable: [63, 70, 82],
  cableBlue: [55, 100, 159]
};
const light = [.37, -.51, .78];
const skins = ['carbon', 'carbon', 'core', 'core', 'core', 'core'];

function surface(points, material, longAxis, doubleSided) {
  const a = sub(points[1], points[0]),
    b = sub(points[2], points[0]);
  const cross = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const length = Math.hypot(...cross);
  if (length < 1e-8) return null;
  const normal = cross.map(n => n / length);
  const components = normal.map(Math.abs);
  const major = components.indexOf(Math.max(...components));
  const axes = [0, 1, 2].filter(i => i !== major);
  // T-slot grooves run along the extrusion; the U coordinate crosses it.
  if (material === 'aluminium' && axes[0] === longAxis) axes.reverse();
  return {
    points,
    normal,
    axes,
    material,
    doubleSided
  };
}

function buildInstrument(plan, slabMode) {
  const faces = [],
    bounds = [[Infinity, Infinity, Infinity], [-Infinity, -Infinity, -Infinity]];
  function face(points, material, axis, doubleSided = false) {
    const f = surface(points, material, axis, doubleSided);
    if (!f) return;
    faces.push(f);
    for (const p of points) for (let i = 0; i < 3; i++) {
      bounds[0][i] = Math.min(bounds[0][i], p[i]);
      bounds[1][i] = Math.max(bounds[1][i], p[i]);
    }
  }
  function box(x0, x1, y0, y1, z0, z1, material, axis) {
    if (x1 <= x0 || y1 <= y0 || z1 <= z0) return;
    const verts = [z0, z1].flatMap(z => [[x0, y0, z], [x1, y0, z], [x1, y1, z], [x0, y1, z]]);
    boxFaces.forEach((indices, i) => face(indices.map(j => verts[j]), Array.isArray(material) ? material[i] : material, axis));
  }
  function block(x, y, z, w, d, h, material, axis) {
    box(x - w / 2, x + w / 2, y - d / 2, y + d / 2, z - h / 2, z + h / 2, material, axis);
  }
  function screw(x, y, z) {
    const rim = Array.from({
      length: 6
    }, (_, k) => [x + 3.2 * Math.cos(k * Math.PI / 3), y + 3.2 * Math.sin(k * Math.PI / 3), z + 3]);
    face(rim, 'bolt');
    for (let k = 0; k < 6; k++) {
      const a = rim[k],
        b = rim[(k + 1) % 6];
      face([[a[0], a[1], z], [b[0], b[1], z], b, a], 'frame');
    }
  }
  const slab = plan.parts.find(p => p.id === 'slab'),
    air = plan.parts.find(p => p.id === 'air-cavity');
  const stations = plan.panels;
  const floor = Math.min(...stations.map(p => p.z - p.t / 2)) - 158;
  if (slab && slabMode !== 'off') {
    const x0 = slab.x - slab.w / 2,
      x1 = slab.x + slab.w / 2,
      y0 = slab.y - slab.d / 2,
      y1 = slab.y + slab.d / 2;
    const z0 = slab.z - slab.h / 2,
      z1 = slab.z + slab.h / 2;
    // The same (+x, -y) inspection cut as the reference instrument exposes
    // the actual reinforcement meshes and the simulated air cavity.
    const cutX = clamp(Math.min(slab.x - 40, air ? air.x - air.w / 2 - 35 : Infinity), x0 + 20, x1 - 20);
    const cutY = clamp(Math.max(slab.y + 40, air ? air.y + air.d / 2 + 35 : -Infinity), y0 + 20, y1 - 20);
    if (slabMode === 'cut') {
      box(x0, cutX, y0, y1, z0, z1, 'concrete');
      box(cutX, x1, cutY, y1, z0, z1, 'concrete');
      box(cutX, x1, y0, cutY, z0, z1, 'cutaway');
    } else {
      box(x0, x1, y0, y1, z0, z1, slabMode === 'ghost' ? 'cutaway' : 'concrete');
    }
    if (air) block(air.x, air.y, air.z, air.w, air.d, air.h, 'air');
    for (const p of plan.parts.filter(p => p.faces?.length)) {
      const verts = p.vertices.map(v => [v[0] + p.x, v[1] + p.y, v[2] + p.z]);
      for (const idx of p.faces) face(idx.map(i => verts[i]), 'steel', null, true);
    }
  }
  for (const s of stations) {
    const hx = s.w / 2,
      hy = s.d / 2,
      ax = hx + 8,
      ay = hy + 8,
      fx = ax + 30,
      fy = ay + 30;
    const z = s.z,
      bot = z - s.t / 2,
      top = z + s.t / 2,
      h = s.t + 22,
      pcbH = Math.max(28, h + 14);
    function piece(x0, x1, y0, y1, z0, z1, mat, axis) {
      box(s.x + x0, s.x + x1, s.y + y0, s.y + y1, z0, z1, mat, axis);
    }
    piece(-ax, ax, -ay, ay, bot - 8, bot, skins);
    piece(-hx, hx, -hy, hy, bot, z, 'fibreY');
    piece(-hx, hx, -hy, hy, z, top, 'fibreX');
    piece(-ax, 0, -ay, ay, top, top + 8, skins);
    piece(0, ax, 0, ay, top, top + 8, skins);
    if (slabMode === 'solid') piece(0, ax, -ay, 0, top, top + 8, skins);
    for (const side of [-1, 1]) {
      const rx = side * (ax + 15),
        ry = side * (ay + 15);
      piece(-fx, fx, ry - 15, ry + 15, z - h / 2, z + h / 2, 'frame');
      piece(rx - 15, rx + 15, -ay, ay, z - h / 2, z + h / 2, 'frame');
      for (const t of [-.775, -.325, .325, .775]) {
        screw(s.x + rx, s.y + t * ay, z + h / 2);
        screw(s.x + t * ax, s.y + ry, z + h / 2);
      }
    }
    piece(-hx, hx, fy + .4, fy + 2, z - pcbH / 2, z + pcbH / 2, 'pcb');
    piece(fx + .4, fx + 2, -hy, hy, z - pcbH / 2, z + pcbH / 2, 'pcb');
    const sockets = Math.max(2, Math.round(2 * hx / 110));
    for (let i = 0; i < sockets; i++) {
      const x = -hx + (i + .5) * 2 * hx / sockets,
        y = -hy + (i + .5) * 2 * hy / sockets;
      piece(x - 17, x + 17, fy + 2, fy + 11, z - 6, z + 6, 'plastic');
      piece(fx + 2, fx + 11, y - 17, y + 17, z - 6, z + 6, 'plastic');
    }
  }

  // The two gantries share the module footprint. The upper one can stand on
  // the slab only when all four 110 mm footplates fit on its surface.
  const station = stations[0],
    px = station.w / 2 + 68,
    py = station.d / 2 + 68;
  const x = station.x,
    y = station.y,
    upper = stations.filter(s => s.role === 'upper'),
    lower = stations.filter(s => s.role === 'lower');
  const onSlab = slab && Math.abs(x - slab.x) + px + 55 <= slab.w / 2 && Math.abs(y - slab.y) + py + 55 <= slab.d / 2;
  const upperBase = onSlab ? slab.z + slab.h / 2 : floor;
  const upperTop = Math.max(...upper.map(s => s.z + s.t / 2)) + 68,
    lowerTop = Math.max(...lower.map(s => s.z + s.t / 2)) + 38;
  function ring(z, cap = false) {
    for (const side of [-1, 1]) {
      block(x, y + side * py, z, 2 * px + (cap ? 40 : -40), 30, 30, 'aluminium', 0);
      block(x + side * px, y, z, 30, 2 * py - 40, 30, 'aluminium', 1);
    }
  }
  for (const sx of [-1, 1]) for (const sy of [-1, 1]) {
    const xx = x + sx * px,
      yy = y + sy * py;
    for (const [z0, z1] of [[floor, lowerTop], [upperBase, upperTop]]) {
      box(xx - 20, xx + 20, yy - 20, yy + 20, z0, z1, 'aluminium', 2);
      block(xx, yy, z0 + 4, 110, 110, 8, 'frame');
    }
  }
  ring(upperTop - 15, true);
  for (const s of stations) ring(s.z - s.t / 2 - 26);
  if (slab) {
    const pierX = Math.max(slab.w / 2 - 75, px + 120),
      bottom = slab.z - slab.h / 2;
    for (const side of [-1, 1]) {
      const xx = slab.x + side * pierX;
      box(xx - 65, xx + 65, slab.y - slab.d / 2 + 30, slab.y + slab.d / 2 - 30, floor, bottom, 'concrete');
    }
  }

  // The front-end crate sits behind the right-hand stand. It has one front
  // plate per visible board slot and a separate concentrator on its lid.
  const cx = x + px + 330,
    cy = y + py - 40,
    front = cx + 150;
  const slots = plan.readoutBoardCount ? clamp(plan.readoutBoardCount, 2, 16) : 0;
  block(cx, cy, floor + 115, 300, 440, 190, 'chassis');
  block(cx, cy, floor + 232, 220, 160, 44, 'chassis');
  for (const sx of [-1, 1]) for (const sy of [-1, 1]) {
    block(cx + sx * 125, cy + sy * 195, floor + 10, 20, 20, 20, 'plastic');
  }
  for (let i = 0; i < slots; i++) {
    const yy = cy - 200 + (i + .5) * 400 / slots;
    block(front + 1.5, yy, floor + 115, 3, 400 / slots - 3, 160, 'faceplate');
    block(front + 6, yy, floor + 70, 8, 200 / slots, 26, 'plastic');
  }
  // Route the two readout ports from every station around the rear post.
  for (const [index, s] of stations.entries()) for (const port of [0, 1]) {
    const hx = s.w / 2,
      hy = s.d / 2,
      offset = (index * 2 + port - stations.length) * 7;
    const path = [port ? [x + hx + 52, y + hy * .55, s.z] : [x + hx * .55, y + hy + 52, s.z], port ? [x + px - 6, y + hy * .8, s.z] : [x + hx * .8, y + py - 6, s.z], [x + px + 26, y + py + 26 + offset * .3, s.z - 40], [x + px + 34, y + py + 30 + offset * .3, floor + 60], [cx - 230, cy + offset, floor + 50], [cx - 150, cy + offset, floor + 60 + index % 4 * 22]];
    for (let j = 1; j < path.length; j++) {
      const start = path[j - 1],
        end = path[j],
        axis = sub(end, start);
      const length = Math.hypot(...axis),
        horizontal = Math.hypot(axis[0], axis[1]);
      if (!length) continue;
      const u = horizontal ? [-axis[1] / horizontal, axis[0] / horizontal, 0] : [1, 0, 0];
      const v = [-axis[2] * u[1] / length, axis[2] * u[0] / length, (axis[0] * u[1] - axis[1] * u[0]) / length];
      const ring = Array.from({
        length: 6
      }, (_, i) => u.map((n, k) => 3.6 * (n * Math.cos(i * Math.PI / 3) + v[k] * Math.sin(i * Math.PI / 3))));
      for (let k = 0; k < ring.length; k++) {
        const a = ring[k],
          b = ring[(k + 1) % ring.length];
        face([[start, a], [start, b], [end, b], [end, a]].map(([p, d]) => p.map((n, i) => n + d[i])), port ? 'cableBlue' : 'cable');
      }
    }
  }
  const opaque = faces.filter(f => f.material !== 'cutaway');
  const ghost = faces.filter(f => f.material === 'cutaway');
  return {
    faces: opaque.concat(ghost),
    bounds,
    floor
  };
}

// A periodic material sample in local millimetres, modulated by diffuse light.
// Fibre pitch remains physical. Subpixel fibres resolve to their average tint.

function grain(u, v) {
  let h = Math.imul(u | 0, 374761393) + Math.imul(v | 0, 668265263);
  h = Math.imul(h ^ h >>> 13, 1274126177);
  return ((h ^ h >>> 16) & 255) / 255;
}
const textures = Object.fromEntries(Object.entries(materials).map(([mat, rgb]) => {
  const tex = new Int8Array(64 * 64);
  for (let v = 0; v < 64; v++) for (let u = 0; u < 64; u++) {
    let value = 0;
    const noise = grain(u, v) - .5;
    if (mat === 'carbon') value = (u + v >> 2 & 1 ? 8 : -5) + (u - v & 3) * 1.8 + noise * 4;
    if (mat === 'concrete' || mat === 'air') value = noise * 23 + (grain(u >> 2, v >> 2) - .5) * 12 + (noise < -.43 ? -15 : 0);
    if (mat === 'core') value = (u + (v >> 2 & 1) * 3) % 6 < 1 || (v & 7) === 0 ? 18 : -13;
    if (mat === 'aluminium') value = (u & 31) < 5 ? -53 : (u & 31) === 5 ? 29 : 5 + noise * 5;
    if (mat === 'pcb') value = u % 13 < 2 && v % 12 < 8 ? 32 : v % 13 < 2 ? -13 : 2;
    if (mat === 'steel') value = (u + v * 2 & 15) < 3 ? 13 : noise * 12;
    if (mat === 'fibreX' || mat === 'fibreY') value = 15 * Math.cos((mat === 'fibreX' ? u : v) * Math.PI / 32);
    tex[v * 64 + u] = value;
  }
  return [mat, {
    rgb,
    tex,
    palettes: new Map()
  }];
}));

function sampleFace(face, frame, pitch, pixelScale) {
  const {
    material,
    normal,
    axes
  } = face;
  const facing = dot(normal, frame.depth);
  if (!face.doubleSided && facing <= .00001) return null;
  const side = facing < 0 ? -1 : 1;
  const key = Math.max(0, side * dot(normal, light));
  const lighting = Math.round(64 * (.57 + .51 * key + .07 * (1 - Math.abs(facing))));
  const {
    rgb,
    tex,
    palettes
  } = textures[material];
  const fibre = material === 'fibreX' || material === 'fibreY';
  const frequency = fibre ? 64 / pitch : material === 'carbon' ? .48 : material === 'aluminium' ? .8 : .7;
  const strength = fibre ? clamp((pitch * pixelScale - .65) / 1.5, 0, 1) : 1;
  let colors = palettes.get(lighting);
  if (!colors) {
    colors = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      const n = i - 128;
      const [r, g, b] = rgb.map(value => clamp((value + n) * lighting / 64, 0, 255) | 0);
      colors[i] = r | g << 8 | b << 16 | 0xff000000;
    }
    palettes.set(lighting, colors);
  }
  return {
    axes,
    tex,
    frequency,
    colors,
    strength,
    fibre,
    ghost: material === 'cutaway'
  };
}

// Scan a convex face one row at a time. Z and the two texture coordinates
// interpolate affinely because the camera is orthographic.

function raster(face, frame, ratio, width, height, depths, pixels, paint) {
  const {
    axes,
    tex,
    frequency,
    colors
  } = paint;
  const p = face.points.map(world => {
    const [x, y, z] = frame.project(world);
    return [x * ratio, y * ratio, z, world[axes[0]] * frequency, world[axes[1]] * frequency];
  });
  const [a, b, c] = p,
    dx1 = b[0] - a[0],
    dy1 = b[1] - a[1],
    dx2 = c[0] - a[0],
    dy2 = c[1] - a[1];
  const det = dx1 * dy2 - dx2 * dy1;
  if (Math.abs(det) < 1e-6) return;
  const gradients = [2, 3, 4].map(i => [(dy2 * (b[i] - a[i]) - dy1 * (c[i] - a[i])) / det, (dx1 * (c[i] - a[i]) - dx2 * (b[i] - a[i])) / det]);
  const yMin = Math.max(0, Math.ceil(Math.min(...p.map(v => v[1])) - .5)),
    yMax = Math.min(height, Math.ceil(Math.max(...p.map(v => v[1])) - .5));
  for (let y = yMin; y < yMax; y++) {
    const scan = y + .5;
    let left = Infinity,
      right = -Infinity;
    for (let i = 0; i < p.length; i++) {
      const s = p[i],
        e = p[(i + 1) % p.length];
      if (s[1] <= scan && scan < e[1] || e[1] <= scan && scan < s[1]) {
        const x = s[0] + (scan - s[1]) * (e[0] - s[0]) / (e[1] - s[1]);
        left = Math.min(left, x);
        right = Math.max(right, x);
      }
    }
    const x0 = Math.max(0, Math.ceil(left - .5)),
      x1 = Math.min(width, Math.ceil(right - .5));
    if (x1 <= x0) continue;
    const dx = x0 + .5 - a[0],
      dy = scan - a[1];
    let z = a[2] + gradients[0][0] * dx + gradients[0][1] * dy;
    let u = a[3] + gradients[1][0] * dx + gradients[1][1] * dy,
      v = a[4] + gradients[2][0] * dx + gradients[2][1] * dy;
    for (let i = y * width + x0, end = y * width + x1; i < end; i++) {
      if (z > depths[i] && paint.ghost) {
        const base = pixels[i],
          tint = colors[128];
        if (!base) pixels[i] = tint & 0xffffff | 0x25000000;else {
          const r = (base & 255) * 7 + (tint & 255) >> 3,
            g = (base >>> 8 & 255) * 7 + (tint >>> 8 & 255) >> 3;
          const b = (base >>> 16 & 255) * 7 + (tint >>> 16 & 255) >> 3;
          pixels[i] = r | g << 8 | b << 16 | 0xff000000;
        }
      } else if (z > depths[i]) {
        depths[i] = z;
        const texture = tex[((Math.floor(v) & 63) << 6) + (Math.floor(u) & 63)];
        // A broad reflection across the parallel polished fibres remains
        // visible below the resolution at which individual strands separate.
        const across = face.material === 'fibreY' ? v : u;
        const ribbon = paint.fibre ? Math.max(0, 1 - Math.abs((across / frequency - 90) / 110)) * 25 : 0;
        pixels[i] = colors[128 + (texture * paint.strength + ribbon | 0)];
      }
      z += gradients[0][0];
      u += gradients[1][0];
      v += gradients[2][0];
    }
  }
}

export function buildHardwareView(plan, slabMode = 'cut') {
  const parameters = plan.instrument?.parameters || {};
  const pitch = Math.max(parameters.fibD || 1, parameters.pitch || 1);
  const model = buildInstrument(plan, slabMode),
    image = document.createElement('canvas'),
    buffer = image.getContext('2d');
  let storage, depths;
  return {
    ...model,
    draw(ctx, frame, width, height, dpr) {
      // Supersample small screens, cap the buffer for tablets and large displays.
      const ratio = Math.min(Math.max(1.5, dpr), 2, Math.sqrt(1000000 / (width * height)));
      const w = Math.max(1, Math.round(width * ratio)),
        h = Math.max(1, Math.round(height * ratio));
      if (!storage || image.width !== w || image.height !== h) {
        image.width = w;
        image.height = h;
        storage = buffer.createImageData(w, h);
        depths = new Float32Array(w * h);
      }
      const pixels = new Uint32Array(storage.data.buffer);
      depths.fill(-Infinity);
      pixels.fill(0);
      for (const face of model.faces) {
        const paint = sampleFace(face, frame, pitch, frame.scale * ratio);
        if (paint) raster(face, frame, ratio, w, h, depths, pixels, paint);
      }
      buffer.putImageData(storage, 0, 0);
      ctx.drawImage(image, 0, 0, width, height);
    }
  };
}
