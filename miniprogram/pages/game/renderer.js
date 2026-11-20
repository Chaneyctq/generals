// Canvas 2D 绘制地图。坐标：世界像素 = 格子坐标 * size，(ox, oy) 是视口左上角对应的世界像素。
const T = { EMPTY: 0, MOUNTAIN: 1, CITY: 2, GENERAL: 3, FOG: 4, FOG_OBSTACLE: 5 };
const COLORS = ['#e5484d', '#3e8ef7', '#30a46c', '#8e4ec6', '#f76b15', '#12a594', '#d6409f', '#a18072'];
const C = {
  bg: '#0b0f14',
  fog: '#121820',
  fogIcon: '#1e2731',
  neutral: '#232c37',
  rock: '#2c3642',
  rockIcon: '#5d6a78',
  rockSnow: '#8b97a5',
  gold: '#f2b84b',
};

class Board {
  constructor(canvas, viewW, viewH, dpr) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    canvas.width = viewW * dpr;
    canvas.height = viewH * dpr;
    this.ctx.scale(dpr, dpr);
    this.viewW = viewW;
    this.viewH = viewH;
    this.frame = null;
  }

  setGame(w, h) {
    this.w = w;
    this.h = h;
    this.terrain = new Uint8Array(w * h).fill(T.FOG);
    this.owner = new Int8Array(w * h).fill(-1);
    this.army = new Int32Array(w * h);
    this.minSize = Math.min(this.viewW / w, this.viewH / h);
    this.maxSize = this.viewW / 5;
    this.size = Math.max(this.minSize, this.viewW / 10);
    this.ox = 0;
    this.oy = 0;
  }

  setCells(cells) {
    for (let i = 0; i < cells.length; i++) {
      const c = cells[i];
      this.terrain[i] = c & 7;
      this.owner[i] = ((c >> 3) & 15) - 1;
      this.army[i] = Math.floor(c / 128);
    }
  }

  tileAt(x, y) {
    const tx = Math.floor((x + this.ox) / this.size);
    const ty = Math.floor((y + this.oy) / this.size);
    if (tx < 0 || ty < 0 || tx >= this.w || ty >= this.h) return -1;
    return ty * this.w + tx;
  }

  adjacent(a, b) {
    if (a < 0 || b < 0) return false;
    const w = this.w;
    if (b === a - w || b === a + w) return b >= 0 && b < w * this.h;
    if (b === a - 1) return a % w !== 0;
    if (b === a + 1) return b % w !== 0;
    return false;
  }

  // 方向 0上 1右 2下 3左；越界返回 -1
  neighbor(i, dir) {
    const x = i % this.w, y = (i / this.w) | 0;
    if (dir === 0) return y > 0 ? i - this.w : -1;
    if (dir === 1) return x < this.w - 1 ? i + 1 : -1;
    if (dir === 2) return y < this.h - 1 ? i + this.w : -1;
    return x > 0 ? i - 1 : -1;
  }

  center(i) {
    const s = this.size;
    this.ox = (i % this.w + 0.5) * s - this.viewW / 2;
    this.oy = (((i / this.w) | 0) + 0.5) * s - this.viewH / 2;
    this.clamp();
  }

  // 格子离视口边缘不足 1.5 格时把它拉回来
  follow(i) {
    const s = this.size, m = s * 1.5;
    const x = (i % this.w) * s - this.ox;
    const y = ((i / this.w) | 0) * s - this.oy;
    if (x < m) this.ox -= m - x;
    if (x + s > this.viewW - m) this.ox += x + s - (this.viewW - m);
    if (y < m) this.oy -= m - y;
    if (y + s > this.viewH - m) this.oy += y + s - (this.viewH - m);
    this.clamp();
  }

  pan(dx, dy) {
    this.ox -= dx;
    this.oy -= dy;
    this.clamp();
  }

  // 以 (cx, cy) 为中心缩放
  zoomTo(size, cx, cy) {
    size = Math.max(this.minSize, Math.min(this.maxSize, size));
    const k = size / this.size;
    this.ox = (this.ox + cx) * k - cx;
    this.oy = (this.oy + cy) * k - cy;
    this.size = size;
    this.clamp();
  }

  clamp() {
    const mapW = this.w * this.size, mapH = this.h * this.size;
    const mx = this.viewW / 3, my = this.viewH / 3;
    this.ox = mapW <= this.viewW ? (mapW - this.viewW) / 2 : Math.max(-mx, Math.min(mapW - this.viewW + mx, this.ox));
    this.oy = mapH <= this.viewH ? (mapH - this.viewH) / 2 : Math.max(-my, Math.min(mapH - this.viewH + my, this.oy));
  }

  // 合并同一帧内的多次重绘请求
  requestDraw(state) {
    this.state = state;
    if (this.frame) return;
    this.frame = this.canvas.requestAnimationFrame(() => {
      this.frame = null;
      this.draw(this.state);
    });
  }

  draw({ selected, half, queue }) {
    const { ctx, size: s, w, h } = this;
    ctx.fillStyle = C.bg;
    ctx.fillRect(0, 0, this.viewW, this.viewH);
    const x0 = Math.max(0, Math.floor(this.ox / s));
    const y0 = Math.max(0, Math.floor(this.oy / s));
    const x1 = Math.min(w - 1, Math.floor((this.ox + this.viewW) / s));
    const y1 = Math.min(h - 1, Math.floor((this.oy + this.viewH) / s));
    const detailed = s >= 16; // 缩得很小时只画色块
    const gap = detailed ? 2 : s > 8 ? 1 : 0;
    const r = detailed ? s * 0.16 : 0;
    const fs = Math.floor(s * 0.36);

    for (let ty = y0; ty <= y1; ty++) {
      for (let tx = x0; tx <= x1; tx++) {
        const i = ty * w + tx;
        const px = tx * s - this.ox + gap / 2, py = ty * s - this.oy + gap / 2;
        const ts = s - gap;
        const t = this.terrain[i], o = this.owner[i], a = this.army[i];

        if (t === T.FOG || t === T.FOG_OBSTACLE) ctx.fillStyle = C.fog;
        else if (o >= 0) ctx.fillStyle = COLORS[o];
        else if (t === T.MOUNTAIN || t === T.CITY) ctx.fillStyle = C.rock;
        else ctx.fillStyle = C.neutral;
        this.rect(px, py, ts, ts, r);
        ctx.fill();

        if (!detailed) continue;
        // 己方/敌方格子顶部一道高光，做出一点厚度
        if (o >= 0) {
          ctx.fillStyle = 'rgba(255,255,255,0.18)';
          ctx.fillRect(px + r, py + 1, ts - 2 * r, 1.5);
          ctx.fillStyle = 'rgba(0,0,0,0.16)';
          ctx.fillRect(px + r, py + ts - 2.5, ts - 2 * r, 2);
        }

        if (t === T.MOUNTAIN) this.mountain(px, py, ts, C.rockIcon, C.rockSnow);
        else if (t === T.FOG_OBSTACLE) this.mountain(px, py, ts, C.fogIcon, C.fogIcon);
        else if (t === T.CITY) this.city(px, py, ts, o >= 0 ? 'rgba(255,255,255,0.28)' : 'rgba(255,255,255,0.14)');
        else if (t === T.GENERAL) this.crown(px, py, ts);

        if (a > 0) this.number(a, px + ts / 2, py + ts / 2, String(a).length > 3 ? fs * 0.8 : fs);
      }
    }

    for (const m of queue) this.arrow(m.from, m.to);

    if (selected >= 0) {
      const px = (selected % w) * s - this.ox, py = ((selected / w) | 0) * s - this.oy;
      ctx.strokeStyle = 'rgba(242,184,75,0.35)';
      ctx.lineWidth = 5;
      this.rect(px + 1, py + 1, s - 2, s - 2, r + 1);
      ctx.stroke();
      ctx.strokeStyle = C.gold;
      ctx.lineWidth = 2;
      this.rect(px + 1, py + 1, s - 2, s - 2, r + 1);
      ctx.stroke();
      if (half) {
        const bw = s * 0.5, bh = s * 0.24;
        ctx.fillStyle = C.gold;
        this.rect(px + (s - bw) / 2, py - bh * 0.55, bw, bh, bh / 2);
        ctx.fill();
        ctx.fillStyle = '#1a1300';
        ctx.font = `bold ${Math.floor(bh * 0.72)}px sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('50%', px + s / 2, py - bh * 0.55 + bh / 2 + 0.5);
      }
    }
  }

  rect(x, y, w, h, r) {
    const { ctx } = this;
    ctx.beginPath();
    if (!r) {
      ctx.rect(x, y, w, h);
      return;
    }
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  // 数字带一圈深色描边，压在任何底色上都清楚
  number(n, cx, cy, size) {
    const { ctx } = this;
    ctx.font = `bold ${Math.floor(size)}px sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgba(0,0,0,0.45)';
    ctx.strokeText(String(n), cx, cy + 1);
    ctx.fillStyle = '#ffffff';
    ctx.fillText(String(n), cx, cy + 1);
  }

  // 一大一小两座山，大的带雪顶
  mountain(px, py, s, color, snow) {
    const { ctx } = this;
    const p = (x, y) => [px + s * x, py + s * y];
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(...p(0.5, 0.78));
    ctx.lineTo(...p(0.66, 0.46));
    ctx.lineTo(...p(0.86, 0.78));
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(...p(0.14, 0.78));
    ctx.lineTo(...p(0.4, 0.24));
    ctx.lineTo(...p(0.66, 0.78));
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = snow;
    ctx.beginPath();
    ctx.moveTo(...p(0.4, 0.24));
    ctx.lineTo(...p(0.47, 0.38));
    ctx.lineTo(...p(0.33, 0.38));
    ctx.closePath();
    ctx.fill();
  }

  // 城堡轮廓，画淡一点，数字压在上面
  city(px, py, s, color) {
    const { ctx } = this;
    const l = px + s * 0.2, r = px + s * 0.8, top = py + s * 0.2, b = py + s * 0.82, m = s * 0.12;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(l, b);
    ctx.lineTo(l, top);
    ctx.lineTo(l + m, top);
    ctx.lineTo(l + m, top + m);
    ctx.lineTo(px + s / 2 - m / 2, top + m);
    ctx.lineTo(px + s / 2 - m / 2, top);
    ctx.lineTo(px + s / 2 + m / 2, top);
    ctx.lineTo(px + s / 2 + m / 2, top + m);
    ctx.lineTo(r - m, top + m);
    ctx.lineTo(r - m, top);
    ctx.lineTo(r, top);
    ctx.lineTo(r, b);
    ctx.closePath();
    ctx.fill();
  }

  crown(px, py, s) {
    const { ctx } = this;
    ctx.fillStyle = 'rgba(242,184,75,0.75)';
    ctx.beginPath();
    ctx.moveTo(px + s * 0.18, py + s * 0.8);
    ctx.lineTo(px + s * 0.16, py + s * 0.28);
    ctx.lineTo(px + s * 0.34, py + s * 0.48);
    ctx.lineTo(px + s * 0.5, py + s * 0.18);
    ctx.lineTo(px + s * 0.66, py + s * 0.48);
    ctx.lineTo(px + s * 0.84, py + s * 0.28);
    ctx.lineTo(px + s * 0.82, py + s * 0.8);
    ctx.closePath();
    ctx.fill();
  }

  // 在两格交界处画一个指向目标的箭头
  arrow(from, to) {
    const { ctx, size: s, w } = this;
    const fx = (from % w + 0.5) * s - this.ox, fy = (((from / w) | 0) + 0.5) * s - this.oy;
    const tx = (to % w + 0.5) * s - this.ox, ty = (((to / w) | 0) + 0.5) * s - this.oy;
    const mx = (fx + tx) / 2, my = (fy + ty) / 2;
    const dx = Math.sign(tx - fx), dy = Math.sign(ty - fy);
    const k = s * 0.16;
    ctx.beginPath();
    ctx.moveTo(mx + dx * k, my + dy * k);
    ctx.lineTo(mx - dx * k + dy * k, my - dy * k + dx * k);
    ctx.lineTo(mx - dx * k - dy * k, my - dy * k - dx * k);
    ctx.closePath();
    ctx.lineWidth = 2;
    ctx.lineJoin = 'round';
    ctx.strokeStyle = 'rgba(0,0,0,0.5)';
    ctx.stroke();
    ctx.fillStyle = C.gold;
    ctx.fill();
  }

  // 自己的王城（开局定位用）
  findGeneral(me) {
    for (let i = 0; i < this.terrain.length; i++) {
      if (this.terrain[i] === T.GENERAL && this.owner[i] === me) return i;
    }
    return -1;
  }

  isMountain(i) {
    return this.terrain[i] === T.MOUNTAIN;
  }
}

module.exports = { Board, COLORS };
