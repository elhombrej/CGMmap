// One-time announcement: CGM Conector was approved and is in Microsoft Edge Add-ons. App.tsx shows it once per
// browser (settings.hasSeenStoreAnnouncement), not to a copy already installed from the store. Built on the same
// .dialog card as NameDialog.tsx, but fixed and centred in the window, with the extension's own icon and a short
// burst of confetti drawn on a canvas behind the card (styles: .store-dialog* in src/styles/theme.css).

import { useEffect, useRef, type ReactElement } from "react";
import { CONNECTOR_STORE_URL } from "../connector/extensionConnector";
// The same 128 px icon the extension shows in the browser toolbar (extension/icons/).
import connectorIconUrl from "../../extension/icons/icon-128.png";

interface ConnectorStoreDialogProps {
  // True when some copy is already installed (by hand or of unknown origin): adds the step to remove it first.
  hasOtherCopy: boolean;
  onClose: () => void;
}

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
function startConfetti(canvas: HTMLCanvasElement): () => void {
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

export function ConnectorStoreDialog({ hasOtherCopy, onClose }: ConnectorStoreDialogProps): ReactElement {
  const canvasReference = useRef<HTMLCanvasElement>(null);
  // One burst when the dialog opens.
  useEffect(() => (canvasReference.current ? startConfetti(canvasReference.current) : undefined), []);

  return (
    <div className="dialog-backdrop store-dialog-backdrop" role="dialog" aria-modal="true" aria-labelledby="store-dialog-title">
      <canvas ref={canvasReference} className="store-dialog-confetti" aria-hidden="true" />
      <div className="dialog store-dialog with-brackets">
        <img className="store-dialog-icon" src={connectorIconUrl} alt="" width={88} height={88} />
        <div className="eyebrow">Novedad</div>
        <h2 id="store-dialog-title" className="split-title">
          CGM Conector, <em>oficial.</em>
        </h2>
        <p>
          Me alegra mucho contarles que la extensión oficial fue aprobada y ya está disponible en la tienda de Microsoft Edge. Instalala para aprovechar
          herramientas más completas y un mejor monitoreo: Vía pública, controladores y cámaras Omnia.
        </p>
        {hasOtherCopy && (
          <p className="small muted">Si la tenías instalada a mano, quitala primero en <b>edge://extensions</b> para no tener dos copias.</p>
        )}
        <div className="button-row">
          <button type="button" className="button" onClick={onClose}>Ahora no</button>
          <a className="button primary with-brackets" href={CONNECTOR_STORE_URL} target="_blank" rel="noopener noreferrer" onClick={onClose}>
            Ir a la tienda <span className="arrow">→</span>
          </a>
        </div>
      </div>
    </div>
  );
}
