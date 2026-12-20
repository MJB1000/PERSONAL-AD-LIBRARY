import { createWriteStream } from "node:fs";
import { mkdir } from "node:fs/promises";
import { PNG } from "pngjs";

const BG = [0x0a, 0x0a, 0x0b, 255];
const ACCENT = [124, 106, 245, 255];
const WHITE = [255, 255, 255, 255];

function set(png, x, y, color) {
  if (x < 0 || y < 0 || x >= png.width || y >= png.height) return;
  const i = (png.width * y + x) << 2;
  png.data[i] = color[0];
  png.data[i + 1] = color[1];
  png.data[i + 2] = color[2];
  png.data[i + 3] = color[3];
}

function fillRoundRect(png, x0, y0, x1, y1, radius, color) {
  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      let cx = x;
      let cy = y;
      const left = x < x0 + radius;
      const right = x >= x1 - radius;
      const top = y < y0 + radius;
      const bottom = y >= y1 - radius;
      if (left && top) {
        cx = x0 + radius;
        cy = y0 + radius;
      } else if (right && top) {
        cx = x1 - radius - 1;
        cy = y0 + radius;
      } else if (left && bottom) {
        cx = x0 + radius;
        cy = y1 - radius - 1;
      } else if (right && bottom) {
        cx = x1 - radius - 1;
        cy = y1 - radius - 1;
      } else {
        set(png, x, y, color);
        continue;
      }
      const dx = x - cx;
      const dy = y - cy;
      if (dx * dx + dy * dy <= radius * radius) set(png, x, y, color);
    }
  }
}

function stamp(png, x, y, radius, color) {
  const x0 = Math.floor(x - radius);
  const y0 = Math.floor(y - radius);
  const x1 = Math.ceil(x + radius);
  const y1 = Math.ceil(y + radius);
  for (let yy = y0; yy <= y1; yy += 1) {
    for (let xx = x0; xx <= x1; xx += 1) {
      const dx = xx + 0.5 - x;
      const dy = yy + 0.5 - y;
      if (dx * dx + dy * dy <= radius * radius) set(png, xx, yy, color);
    }
  }
}

function line(png, x0, y0, x1, y1, radius, color) {
  const steps = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0)));
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps;
    stamp(png, x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, radius, color);
  }
}

function draw(size) {
  const png = new PNG({ width: size, height: size });
  for (let i = 0; i < png.data.length; i += 4) {
    png.data[i] = BG[0];
    png.data[i + 1] = BG[1];
    png.data[i + 2] = BG[2];
    png.data[i + 3] = BG[3];
  }
  const margin = Math.round(size * 0.08);
  fillRoundRect(png, margin, margin, size - margin, size - margin, Math.round(size * 0.22), ACCENT);
  const cx = size / 2;
  const top = size * 0.3;
  const bottom = size * 0.72;
  const half = size * 0.16;
  const thick = Math.max(2, size * 0.028);
  line(png, cx, top, cx - half, bottom, thick, WHITE);
  line(png, cx, top, cx + half, bottom, thick, WHITE);
  const midY = top + (bottom - top) * 0.58;
  line(png, cx - half * 0.46, midY, cx + half * 0.46, midY, thick, WHITE);
  return png;
}

await mkdir("public/icons", { recursive: true });
for (const size of [192, 512]) {
  await new Promise((resolve, reject) => {
    draw(size)
      .pack()
      .pipe(createWriteStream(`public/icons/icon-${size}.png`))
      .on("finish", resolve)
      .on("error", reject);
  });
}
