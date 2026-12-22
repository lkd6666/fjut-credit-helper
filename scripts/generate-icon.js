/**
 * 纯 Node.js 生成应用高分辨率 PNG 与多尺寸 Windows ICO 图标（零外部依赖）
 * 主题：深海学院蓝渐变圆角盾牌 + 白色学士帽与金色学分星芒
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  const combined = Buffer.concat([typeBuf, data]);
  crcBuf.writeUInt32BE(crc32(combined), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePNG(width, height, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    sig,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', idat),
    makeChunk('IEND', Buffer.alloc(0))
  ]);
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function smoothstep(edge0, edge1, x) {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function sdRoundedBox(px, py, bx, by, r) {
  const qx = Math.abs(px) - bx + r;
  const qy = Math.abs(py) - by + r;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}

function pointInPolygon(x, y, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0], yi = poly[i][1];
    const xj = poly[j][0], yj = poly[j][1];
    const intersect = ((yi > y) !== (yj > y)) && (x < (xj - xi) * (y - yi) / (yj - yi + 1e-12) + xi);
    if (intersect) inside = !inside;
  }
  return inside;
}

function distToSegment(px, py, ax, ay, bx, by) {
  const vx = bx - ax, vy = by - ay;
  const wx = px - ax, wy = py - ay;
  const c1 = vx * wx + vy * wy;
  if (c1 <= 0) return Math.hypot(px - ax, py - ay);
  const c2 = vx * vx + vy * vy;
  if (c2 <= c1) return Math.hypot(px - bx, py - by);
  const b = c1 / c2;
  return Math.hypot(px - (ax + b * vx), py - (ay + b * vy));
}

function renderIcon(size) {
  const buf = Buffer.alloc(size * size * 4);
  const samples = size <= 48 ? 4 : 2;
  const invSamples = 1 / samples;

  const capTop = [
    [0.0, -0.44],
    [0.54, -0.18],
    [0.0, 0.08],
    [-0.54, -0.18]
  ];

  const blend = (dst, r, g, b, a) => {
    const outA = a + dst[3] * (1 - a);
    if (outA < 1e-6) return [0, 0, 0, 0];
    return [
      (r * a + dst[0] * dst[3] * (1 - a)) / outA,
      (g * a + dst[1] * dst[3] * (1 - a)) / outA,
      (b * a + dst[2] * dst[3] * (1 - a)) / outA,
      outA
    ];
  };

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let accR = 0, accG = 0, accB = 0, accA = 0;
      for (let sy = 0; sy < samples; sy++) {
        for (let sx = 0; sx < samples; sx++) {
          const nx = ((x + (sx + 0.5) * invSamples) / size) * 2 - 1;
          const ny = ((y + (sy + 0.5) * invSamples) / size) * 2 - 1;

          let col = [0, 0, 0, 0];

          // 1. 圆角渐变背景卡片 (#1D4ED8 -> #0F766E)
          const bgD = sdRoundedBox(nx, ny, 0.88, 0.88, 0.34);
          if (bgD < 0.02) {
            const a = 1 - smoothstep(-0.015, 0.015, bgD);
            const t = clamp((nx + ny + 1.6) / 3.2, 0, 1);
            const glow = Math.exp(-((nx + 0.38) ** 2 + (ny + 0.48) ** 2) * 2.2) * 36;
            const r = clamp(24 + t * (14 - 24) + glow * 0.7, 0, 255);
            const g = clamp(78 + t * (132 - 78) + glow, 0, 255);
            const b = clamp(216 + t * (168 - 216) + glow * 0.5, 0, 255);
            col = blend(col, r, g, b, a);
          }

          // 2. 底部淡淡高光环
          const ringDist = Math.abs(Math.hypot(nx, ny) - 0.68);
          if (bgD < 0 && ringDist < 0.03) {
            const ra = (1 - smoothstep(0.0, 0.025, ringDist)) * 0.14;
            col = blend(col, 255, 255, 255, ra);
          }

          // 3. 学士帽底部帽筒（弧形底）
          const inBandX = Math.abs(nx) <= 0.33;
          const topEdge = 0.03 + (0.08 - 0.03) * (1 - Math.abs(nx) / 0.33);
          const bottomEdge = 0.32 - 0.11 * (nx / 0.33) * (nx / 0.33);
          if (inBandX && ny >= topEdge && ny <= bottomEdge) {
            col = blend(col, 232, 244, 255, 0.94);
          }

          // 4. 学士帽顶菱形（纯白微带立体感）
          if (pointInPolygon(nx, ny, capTop)) {
            const shade = clamp((ny + 0.44) / 0.52, 0, 1);
            col = blend(col, 255 - shade * 10, 255 - shade * 6, 255, 0.99);
          }

          // 5. 流苏挂绳（暖琥珀金 #FBBF24）
          const dTassel1 = distToSegment(nx, ny, 0.0, -0.18, 0.43, -0.05);
          const dTassel2 = distToSegment(nx, ny, 0.43, -0.05, 0.43, 0.25);
          const dTassel = Math.min(dTassel1, dTassel2);
          if (dTassel < 0.036) {
            const ta = 1 - smoothstep(0.02, 0.036, dTassel);
            col = blend(col, 251, 191, 36, ta);
          }
          // 流苏小圆坠
          const dKnob = Math.hypot(nx - 0.43, ny - 0.28);
          if (dKnob < 0.068) {
            const ka = 1 - smoothstep(0.048, 0.068, dKnob);
            col = blend(col, 245, 158, 11, ka);
          }

          // 6. 右下角翠绿对勾徽章（代表学分达标）
          const bx = nx - 0.45, by = ny - 0.45;
          const badgeR = Math.hypot(bx, by);
          if (badgeR < 0.27) {
            const ba = 1 - smoothstep(0.24, 0.27, badgeR);
            col = blend(col, 16, 185, 129, ba);
            const check1 = distToSegment(bx, by, -0.10, 0.0, -0.02, 0.09);
            const check2 = distToSegment(bx, by, -0.02, 0.09, 0.12, -0.09);
            const dc = Math.min(check1, check2);
            if (dc < 0.045) {
              const ca = 1 - smoothstep(0.028, 0.045, dc);
              col = blend(col, 255, 255, 255, ca);
            }
          }

          accR += col[0] * col[3];
          accG += col[1] * col[3];
          accB += col[2] * col[3];
          accA += col[3];
        }
      }
      const total = samples * samples;
      const outA = accA / total;
      const idx = (y * size + x) * 4;
      if (outA > 1e-6) {
        buf[idx] = Math.round(clamp(accR / accA, 0, 255));
        buf[idx + 1] = Math.round(clamp(accG / accA, 0, 255));
        buf[idx + 2] = Math.round(clamp(accB / accA, 0, 255));
        buf[idx + 3] = Math.round(clamp(outA * 255, 0, 255));
      }
    }
  }
  return encodePNG(size, size, buf);
}

function buildIco(pngBuffers) {
  const count = pngBuffers.length;
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(count, 4);

  const entries = [];
  let offset = 6 + count * 16;
  for (const { size, data } of pngBuffers) {
    const entry = Buffer.alloc(16);
    entry[0] = size >= 256 ? 0 : size;
    entry[1] = size >= 256 ? 0 : size;
    entry[2] = 0;
    entry[3] = 0;
    entry.writeUInt16LE(1, 4);
    entry.writeUInt16LE(32, 6);
    entry.writeUInt32LE(data.length, 8);
    entry.writeUInt32LE(offset, 12);
    entries.push(entry);
    offset += data.length;
  }

  return Buffer.concat([header, ...entries, ...pngBuffers.map((p) => p.data)]);
}

const assetsDir = path.join(__dirname, '..', 'assets');
fs.mkdirSync(assetsDir, { recursive: true });

const sizes = [16, 24, 32, 48, 64, 128, 256];
const rendered = sizes.map((size) => ({ size, data: renderIcon(size) }));

fs.writeFileSync(path.join(assetsDir, 'icon.png'), rendered.find((r) => r.size === 256).data);
fs.writeFileSync(path.join(assetsDir, 'icon.ico'), buildIco(rendered));
console.log('已生成 assets/icon.png 和 assets/icon.ico');
