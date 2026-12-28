// The burst of confetti behind the one-time announcements (OttoUpdateDialog.tsx, ConnectorStoreDialog.tsx).

// One paper piece of confetti: where it is, how it moves and spins, and its colour.
interface ConfettiPiece {
  x: number;
  y: number;
  speedX: number;
  speedY: number;
  rotation: number;
  rotationSpeed: number;
  width: number;
  height: number;
  color: string;
}

// The map's teal, the extension icon's cyan, and a few festive colours.
const CONFETTI_COLORS: string[] = ["#287c8a", "#3fb8c9", "#f5b301", "#db2424", "#16a34a", "#8b5cf6"];
const CONFETTI_PIECE_COUNT: number = 160;
// The burst falls for this long, then the canvas is left empty.
const CONFETTI_DURATION_MILLISECONDS: number = 4500;

// Draws the confetti burst on the canvas until it has fallen off screen or the time is up. Returns a function that
// stops it, for when the dialog closes first. Skipped for operators who asked the system for reduced motion.
export function startConfetti(canvas: HTMLCanvasElement): () => void {
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return () => undefined;
  const context: CanvasRenderingContext2D | null = canvas.getContext("2d");
  if (!context) return () => undefined;
  canvas.width = window.innerWidth;
  canvas.height = window.innerHeight;
  // Pieces start above the top edge, spread across the width, and fall at different speeds.
  const pieces: ConfettiPiece[] = Array.from({ length: CONFETTI_PIECE_COUNT }, (): ConfettiPiece => ({
    x: Math.random() * canvas.width,
    y: -20 - Math.random() * canvas.height * 0.6,
    speedX: (Math.random() - 0.5) * 2.4,
    speedY: 2 + Math.random() * 3.5,
    rotation: Math.random() * Math.PI * 2,
    rotationSpeed: (Math.random() - 0.5) * 0.25,
    width: 6 + Math.random() * 6,
    height: 8 + Math.random() * 8,
    color: CONFETTI_COLORS[Math.floor(Math.random() * CONFETTI_COLORS.length)],
  }));
  const startTime: number = performance.now();
  let animationFrame: number = 0;
  const drawFrame = (now: number): void => {
    context.clearRect(0, 0, canvas.width, canvas.height);
    let isAnyVisible: boolean = false;
    pieces.forEach((piece: ConfettiPiece) => {
      piece.x += piece.speedX + Math.sin((now + piece.y) / 400) * 0.6;
      piece.y += piece.speedY;
      piece.rotation += piece.rotationSpeed;
      if (piece.y < canvas.height + 20) isAnyVisible = true;
      context.save();
      context.translate(piece.x, piece.y);
      context.rotate(piece.rotation);
      context.fillStyle = piece.color;
      // Squashing the width with the rotation makes the paper look like it flips while it falls.
      context.fillRect(-piece.width / 2, -piece.height / 2, piece.width * Math.abs(Math.cos(piece.rotation)), piece.height);
      context.restore();
    });
    if (isAnyVisible && now - startTime < CONFETTI_DURATION_MILLISECONDS) animationFrame = requestAnimationFrame(drawFrame);
    else context.clearRect(0, 0, canvas.width, canvas.height);
  };
  animationFrame = requestAnimationFrame(drawFrame);
  return () => cancelAnimationFrame(animationFrame);
}
