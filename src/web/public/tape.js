// The tape: silence drawn as a line, each sound a mark on it, and the next
// one approaching from the right. The window covers the last ten minutes and
// the next three, with "now" fixed at three quarters of the width.

const PAST_MS = 10 * 60_000;
const FUTURE_MS = 3 * 60_000;
const NOW_AT = 0.76;

const token = (name) =>
  getComputedStyle(document.documentElement).getPropertyValue(name).trim();

export const createTape = (canvas) => {
  const context = canvas.getContext('2d');

  const draw = ({ session, beds }) => {
    const ratio = window.devicePixelRatio || 1;
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (
      canvas.width !== Math.round(width * ratio) ||
      canvas.height !== Math.round(height * ratio)
    ) {
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
    }

    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, width, height);

    const line = token('--color-stage-line');
    const muted = token('--color-stage-muted');
    const ink = token('--color-stage-fg');
    const signal = token('--color-signal');
    const bed = token('--color-bed');

    const now = Date.now();
    const nowX = width * NOW_AT;
    const baseline = Math.round(height * 0.58) + 0.5;
    const xFor = (time) =>
      time <= now
        ? nowX - ((now - time) / PAST_MS) * nowX
        : nowX + ((time - now) / FUTURE_MS) * (width - nowX);

    // Minute marks.
    context.font = `11px ${token('--font-body')}`;
    context.fillStyle = muted;
    context.strokeStyle = line;
    context.lineWidth = 1;
    context.textAlign = 'center';
    for (let minute = -10; minute <= 3; minute += 1) {
      const x = Math.round(xFor(now + minute * 60_000)) + 0.5;
      context.beginPath();
      context.moveTo(x, baseline);
      context.lineTo(x, baseline + (minute % 5 === 0 ? 9 : 5));
      context.stroke();
      if (
        minute !== 0 &&
        (minute % 5 === 0 || minute === 3) &&
        x > 18 &&
        x < width - 18
      ) {
        context.fillText(
          `${minute > 0 ? '+' : ''}${minute} min`,
          x,
          baseline + 23,
        );
      }
    }

    // The silence itself.
    context.beginPath();
    context.moveTo(0, baseline);
    context.lineTo(width, baseline);
    context.stroke();

    // Beds: a continuous band for as long as the session has been playing.
    if (beds > 0 && session.connectedAt !== null) {
      const from = Math.max(0, xFor(session.connectedAt));
      const thickness = Math.min(16, 5 + beds * 3);
      context.globalAlpha = 0.55;
      context.fillStyle = bed;
      context.fillRect(from, baseline - thickness, nowX - from, thickness);
      context.globalAlpha = 1;
    }

    // Sounds that already played.
    const playing = new Set(session.nowPlaying.map((event) => event.id));
    for (const event of session.recent) {
      if (now - event.at > PAST_MS) {
        continue;
      }

      const x = xFor(event.at);
      const end = Math.min(nowX, xFor(event.at + event.durationMs));
      const tall = 14 + Math.min(22, event.durationMs / 250);
      context.fillStyle = signal;
      context.globalAlpha = playing.has(event.id) ? 1 : 0.85;
      context.fillRect(x, baseline - tall, Math.max(2.5, end - x), tall);
      if (event.source === 'manual') {
        context.beginPath();
        context.arc(x + 1.25, baseline - tall - 6, 3, 0, Math.PI * 2);
        context.fill();
      }
      context.globalAlpha = 1;
    }

    // The next one, on its way.
    if (session.playing && session.nextAt !== null && session.nextAt > now) {
      const x = Math.min(width - 8, xFor(session.nextAt));
      context.strokeStyle = signal;
      context.lineWidth = 2;
      context.setLineDash([3, 4]);
      context.beginPath();
      context.moveTo(x, baseline - 30);
      context.lineTo(x, baseline);
      context.stroke();
      context.setLineDash([]);
      context.beginPath();
      context.arc(x, baseline - 34, 4, 0, Math.PI * 2);
      context.stroke();
    }

    // Now.
    context.strokeStyle = ink;
    context.lineWidth = 1.5;
    context.beginPath();
    context.moveTo(nowX, 6);
    context.lineTo(nowX, baseline + 9);
    context.stroke();
    context.fillStyle = ink;
    context.fillText('now', nowX, baseline + 23);
  };

  return { draw };
};
