// The changes of each version, to read. src/App.tsx shows it when the operator presses the button beside the version in
// the top bar (TopBar.tsx). The text comes from src/versionChanges.ts, where every new version adds its entry. Built on
// the same .dialog card as NameDialog.tsx (styles: .version-changes-* in src/styles/theme.css).

import { useEffect, type MouseEvent, type ReactElement } from "react";
import { Icon } from "../icons";
import { VERSION_CHANGES, type VersionChanges } from "../versionChanges";

interface VersionChangesDialogProps {
  onClose: () => void;
}

// "2026-12-29" as "29 de diciembre". Used for the date beside each version. Midday keeps the day the same in any time zone.
function formatPublishedDate(date: string): string {
  return new Date(`${date}T12:00:00`).toLocaleDateString("es-UY", { day: "numeric", month: "long" });
}

export function VersionChangesDialog({ onClose }: VersionChangesDialogProps): ReactElement {
  // Escape closes it, like the close button and a click outside the card.
  useEffect(() => {
    const handleKeyDown = (keyboardEvent: KeyboardEvent): void => {
      if (keyboardEvent.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);

  // Only a press on the backdrop itself closes it: presses inside the card also reach this handler.
  const handleBackdropPress = (mouseEvent: MouseEvent<HTMLDivElement>): void => {
    if (mouseEvent.target === mouseEvent.currentTarget) onClose();
  };

  return (
    <div className="dialog-backdrop version-changes-backdrop" role="dialog" aria-modal="true" aria-labelledby="version-changes-title" onMouseDown={handleBackdropPress}>
      <div className="dialog version-changes-dialog">
        <div className="version-changes-header">
          <h2 id="version-changes-title" className="split-title">Cambios de cada versión</h2>
          <button type="button" className="version-changes-close" onClick={onClose} title="Cerrar" aria-label="Cerrar" autoFocus>
            <Icon name="x" size={18} />
          </button>
        </div>
        {/* Reachable with the keyboard, so the arrows scroll it. */}
        <div className="version-changes-list" tabIndex={0} role="region" aria-labelledby="version-changes-title">
          {VERSION_CHANGES.map((entry: VersionChanges) => (
            <section key={entry.version}>
              <h3>
                v{entry.version}
                <span className="version-changes-date">{formatPublishedDate(entry.date)}</span>
                {entry.version === __APP_VERSION__ && <span className="tag is-source">Versión actual</span>}
              </h3>
              <ul>
                {entry.changes.map((change: string) => <li key={change}>{change}</li>)}
              </ul>
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}
