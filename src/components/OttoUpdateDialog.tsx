// One-time announcement of the OTTO update (the live bus cameras). App.tsx shows it once per browser, to whoever is not signed in to OTTO
// (settings.ottoUpdateSeenAt); afterwards "Recientes" (AlertsDrawer.tsx) keeps a reminder to sign in to OTTO, until the
// operator signs in or clears it. Built on the same .dialog card as
// NameDialog.tsx, but wider and centred in the window, with a short burst of confetti (confetti.ts) behind it (styles:
// .otto-* in src/styles/theme.css). The text lives in the constants below.

import { useEffect, useRef, type ReactElement } from "react";
import { Icon } from "../icons";
import { startConfetti } from "./confetti";

const OTTO_UPDATE_TITLE: string = "¡Bienvenido, OTTO!";
const OTTO_UPDATE_SUBTITLE: string = "No te pierdas nunca más un bondi.";

interface OttoImprovement {
  iconName: string;
  // The sentence, with the words that let someone skim the list in bold.
  text: ReactElement;
}

const OTTO_IMPROVEMENTS: OttoImprovement[] = [
  { iconName: "bus", text: <><b>Ver todos los OTTO</b> sin abrir la aplicación de escritorio.</> },
  { iconName: "history", text: <>Grabar transmisiones y <b>regresarlas en el tiempo dentro del mapa</b>.</> },
  { iconName: "cctv", text: <><b>¡Los OTTO trabajan por vos!</b> Los colectivos guardan automáticamente grabaciones en los incidentes de siniestros y vehículos detenidos.</> },
  { iconName: "route", text: <>Ver las <b>rutas completas asignadas</b> a los colectivos en tiempo real.</> },
  { iconName: "bell", text: <>Alertas y <b>notificaciones si los colectivos graban incidentes</b> que no hayas visto.</> },
  { iconName: "map-pin", text: <><b>Poner puntos en el mapa</b> (clic derecho) para que avise si pasan colectivos.</> },
  { iconName: "zap", text: <>Mejoras de rendimiento: <b>la transmisión nunca se corta</b>, como sí pasa en el programa de escritorio.</> },
  { iconName: "search", text: <>Zoom mejorado y mejora de video con Microsoft Edge.</> },
  { iconName: "table", text: <>Los <b>incidentes presentan la lista de colectivos</b> que pasarán por el lugar.</> },
  { iconName: "check", text: <>Y otras pequeñas mejoras de UI y UX.</> },
];

interface OttoUpdateDialogProps {
  // Whether to offer the sign-in: this computer reaches the OTTO server.
  canSignIn: boolean;
  // Closes the dialog and takes the operator to the sign-in form of the left panel.
  onSignIn: () => void;
  onClose: () => void;
}

export function OttoUpdateDialog({ canSignIn, onSignIn, onClose }: OttoUpdateDialogProps): ReactElement {
  const canvasReference = useRef<HTMLCanvasElement>(null);
  // One burst when the dialog opens.
  useEffect(() => (canvasReference.current ? startConfetti(canvasReference.current) : undefined), []);

  return (
    <div className="dialog-backdrop otto-dialog-backdrop" role="dialog" aria-modal="true" aria-labelledby="otto-dialog-title">
      <canvas ref={canvasReference} className="otto-dialog-confetti" aria-hidden="true" />
      <div className="dialog otto-dialog with-brackets">
        <div className="otto-dialog-scroll">
          <span className="otto-dialog-icon"><Icon name="bus" size={34} /></span>
          <div className="eyebrow">Novedad</div>
          <h2 id="otto-dialog-title" className="split-title">{OTTO_UPDATE_TITLE}</h2>
          <p className="otto-dialog-subtitle">{OTTO_UPDATE_SUBTITLE}</p>
          <p>
            Iniciá sesión con tu cuenta de OTTO en la sección izquierda y tené todas las funciones del programa de escritorio y muchas mejoras más:
          </p>
          <ul className="otto-improvements">
            {OTTO_IMPROVEMENTS.map((improvement: OttoImprovement) => (
              <li key={improvement.iconName}>
                <Icon name={improvement.iconName} size={18} />
                <span>{improvement.text}</span>
              </li>
            ))}
          </ul>
          <p className="otto-dialog-closing">
            ¡Espero que les guste y que haga su día más productivo!
            <br />
            <b>Hecho con ❤️ para el equipo</b>
          </p>
        </div>
        <div className="button-row">
          <button type="button" className={`button ${canSignIn ? "" : "primary"}`} onClick={onClose}>{canSignIn ? "Ahora no" : "Entendido"}</button>
          {canSignIn && (
            <button type="button" className="button primary with-brackets" onClick={onSignIn}>
              Iniciar sesión en OTTO <span className="arrow">→</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
