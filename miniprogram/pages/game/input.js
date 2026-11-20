// 地图上的触摸手势：
//   单指点按 -> tap；从选中格开始拖 -> 画路径；从别处开始拖 -> 平移；双指 -> 缩放。
// 触摸点用 canvas 事件里的 x / y（相对画布左上角）。
const DRAG_THRESHOLD = 8;

class Gestures {
  constructor(handlers) {
    this.h = handlers; // { isPathStart, tap, pathMove, pan, pinch }
    this.mode = null;
  }

  start(e) {
    const ts = e.touches;
    if (ts.length >= 2) {
      this.mode = 'pinch';
      this.pinchDist = dist(ts[0], ts[1]);
      this.pinchStart = this.h.pinchBegin();
      return;
    }
    this.mode = 'pending';
    this.sx = this.lx = ts[0].x;
    this.sy = this.ly = ts[0].y;
    this.path = this.h.isPathStart(ts[0].x, ts[0].y);
  }

  move(e) {
    const ts = e.touches;
    if (this.mode === 'pinch') {
      if (ts.length < 2) return;
      const k = dist(ts[0], ts[1]) / this.pinchDist;
      this.h.pinch(this.pinchStart * k, (ts[0].x + ts[1].x) / 2, (ts[0].y + ts[1].y) / 2);
      return;
    }
    if (!this.mode) return;
    const { x, y } = ts[0];
    if (this.mode === 'pending') {
      if (Math.abs(x - this.sx) + Math.abs(y - this.sy) < DRAG_THRESHOLD) return;
      this.mode = this.path ? 'path' : 'pan';
    }
    if (this.mode === 'path') {
      this.h.pathMove(x, y);
    } else {
      this.h.pan(x - this.lx, y - this.ly);
    }
    this.lx = x;
    this.ly = y;
  }

  end() {
    if (this.mode === 'pending') this.h.tap(this.sx, this.sy);
    // 双指松开一根时剩下那根不再当成单指拖动，等下一次 touchstart
    this.mode = null;
  }
}

function dist(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

module.exports = { Gestures };
