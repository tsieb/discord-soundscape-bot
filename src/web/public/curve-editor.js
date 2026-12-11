// Pace curve editor. x is the length of a silence (square-root scaled, so the
// first minute gets as much room as the following fourteen); y is how likely
// that length is. Drag points, double-click to add, right-click to remove.

const TICKS = [
  [5, '5s'],
  [30, '30s'],
  [60, '1m'],
  [180, '3m'],
  [300, '5m'],
  [600, '10m'],
  [900, '15m'],
];
const PAD = { top: 14, right: 14, bottom: 26, left: 14 };
const HIT_RADIUS = 14;
const MAX_POINTS = 24;

const token = (name) =>
  getComputedStyle(document.documentElement).getPropertyValue(name).trim();

export const createCurveEditor = (
  canvas,
  { points: initial, editable, onChange },
) => {
  const context = canvas.getContext('2d');
  let points = initial.map((point) => ({ ...point }));
  let dragging = -1;
  let hover = -1;

  const maxT = () => Math.max(900, points[points.length - 1].t);
  const maxD = () => Math.max(...points.map((point) => point.d), 0.001);

  const size = () => ({
    width: canvas.clientWidth,
    height: canvas.clientHeight,
  });
  const toX = (t) => {
    const { width } = size();
    return PAD.left + Math.sqrt(t / maxT()) * (width - PAD.left - PAD.right);
  };
  const toY = (d, top = maxD()) => {
    const { height } = size();
    return (
      height - PAD.bottom - (d / (top * 1.1)) * (height - PAD.top - PAD.bottom)
    );
  };
  const fromX = (x) => {
    const { width } = size();
    const unit = Math.min(
      1,
      Math.max(0, (x - PAD.left) / (width - PAD.left - PAD.right)),
    );
    return unit * unit * maxT();
  };
  const fromY = (y, top) => {
    const { height } = size();
    const unit = (height - PAD.bottom - y) / (height - PAD.top - PAD.bottom);
    return Math.max(0, unit * top * 1.1);
  };

  const draw = () => {
    const ratio = window.devicePixelRatio || 1;
    const { width, height } = size();
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, width, height);

    const border = token('--color-border');
    const muted = token('--color-muted-fg');
    const signal = token('--color-signal-strong');
    const surface = token('--color-surface');

    context.font = `11px ${token('--font-body')}`;
    context.textAlign = 'center';
    context.lineWidth = 1;
    for (const [t, label] of TICKS) {
      const x = Math.round(toX(t)) + 0.5;
      context.strokeStyle = border;
      context.beginPath();
      context.moveTo(x, PAD.top);
      context.lineTo(x, height - PAD.bottom);
      context.stroke();
      context.fillStyle = muted;
      context.fillText(label, x, height - 8);
    }

    const base = height - PAD.bottom;
    context.beginPath();
    context.moveTo(toX(points[0].t), base);
    for (const point of points) {
      context.lineTo(toX(point.t), toY(point.d));
    }
    context.lineTo(toX(points[points.length - 1].t), base);
    context.closePath();
    context.globalAlpha = 0.22;
    context.fillStyle = signal;
    context.fill();
    context.globalAlpha = 1;

    context.beginPath();
    points.forEach((point, index) => {
      const x = toX(point.t);
      const y = toY(point.d);
      if (index === 0) {
        context.moveTo(x, y);
      } else {
        context.lineTo(x, y);
      }
    });
    context.strokeStyle = signal;
    context.lineWidth = 2;
    context.stroke();

    if (editable) {
      points.forEach((point, index) => {
        context.beginPath();
        context.arc(
          toX(point.t),
          toY(point.d),
          index === hover || index === dragging ? 6.5 : 4.5,
          0,
          Math.PI * 2,
        );
        context.fillStyle = surface;
        context.fill();
        context.strokeStyle = signal;
        context.lineWidth = 2;
        context.stroke();
      });
    }
  };

  const locate = (event) => {
    const box = canvas.getBoundingClientRect();
    return { x: event.clientX - box.left, y: event.clientY - box.top };
  };

  const nearest = ({ x, y }) => {
    let best = -1;
    let bestDistance = HIT_RADIUS;
    points.forEach((point, index) => {
      const distance = Math.hypot(toX(point.t) - x, toY(point.d) - y);
      if (distance < bestDistance) {
        best = index;
        bestDistance = distance;
      }
    });
    return best;
  };

  const commit = () => {
    onChange(
      points.map((point) => ({
        t: Math.round(point.t * 10) / 10,
        d: Math.round(point.d * 1000) / 1000,
      })),
    );
  };

  if (editable) {
    let dragTop = 1;

    canvas.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) {
        return;
      }
      dragging = nearest(locate(event));
      if (dragging !== -1) {
        dragTop = maxD();
        canvas.setPointerCapture(event.pointerId);
        draw();
      }
    });

    canvas.addEventListener('pointermove', (event) => {
      const position = locate(event);
      if (dragging === -1) {
        const next = nearest(position);
        if (next !== hover) {
          hover = next;
          canvas.style.cursor = hover === -1 ? 'crosshair' : 'grab';
          draw();
        }
        return;
      }

      const before = dragging > 0 ? points[dragging - 1].t + 1 : 0;
      const after =
        dragging < points.length - 1 ? points[dragging + 1].t - 1 : 3600;
      points[dragging] = {
        t: Math.min(after, Math.max(before, fromX(position.x))),
        d: Math.min(dragTop * 1.5, fromY(position.y, dragTop)),
      };
      draw();
    });

    const release = () => {
      if (dragging === -1) {
        return;
      }
      dragging = -1;
      if (!points.some((point) => point.d > 0)) {
        points[0].d = 1;
      }
      draw();
      commit();
    };
    canvas.addEventListener('pointerup', release);
    canvas.addEventListener('pointercancel', release);

    canvas.addEventListener('dblclick', (event) => {
      if (points.length >= MAX_POINTS) {
        return;
      }
      const position = locate(event);
      const t = fromX(position.x);
      if (points.some((point) => Math.abs(point.t - t) < 1)) {
        return;
      }
      points = [...points, { t, d: fromY(position.y, maxD()) }].sort(
        (left, right) => left.t - right.t,
      );
      draw();
      commit();
    });

    canvas.addEventListener('contextmenu', (event) => {
      const index = nearest(locate(event));
      if (index === -1) {
        return;
      }
      event.preventDefault();
      if (points.length > 2) {
        points.splice(index, 1);
        if (!points.some((point) => point.d > 0)) {
          points[0].d = 1;
        }
        draw();
        commit();
      }
    });
  }

  new ResizeObserver(draw).observe(canvas);
  draw();

  return {
    setPoints: (next) => {
      points = next.map((point) => ({ ...point }));
      draw();
    },
  };
};
