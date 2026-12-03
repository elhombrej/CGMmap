// Asks for the operator's name the first time the app opens (and when they click their name in the
// sidebar). The name is what other users see next to "Visto" / "No ubicable" and in the online list.
// src/App.tsx shows it when settings.userName is empty and saves the result through updateSettings.

import { useState, type FormEvent, type ReactElement } from "react";

interface NameDialogProps {
  initialName: string;
  canCancel: boolean;
  onSave: (userName: string) => void;
  onCancel: () => void;
}

export function NameDialog({ initialName, canCancel, onSave, onCancel }: NameDialogProps): ReactElement {
  const [userName, setUserName] = useState<string>(initialName);
  const trimmedName: string = userName.trim();

  const handleSubmit = (formEvent: FormEvent<HTMLFormElement>): void => {
    formEvent.preventDefault();
    if (trimmedName) onSave(trimmedName.slice(0, 40));
  };

  return (
    <div className="dialog-backdrop" role="dialog" aria-modal="true" aria-labelledby="name-dialog-title">
      <form className="dialog with-brackets" onSubmit={handleSubmit}>
        <div className="eyebrow">Equipo CGM</div>
        <h2 id="name-dialog-title" className="split-title">
          ¿Quién está mirando? <em>Tu nombre.</em>
        </h2>
        <p>Se muestra a los demás cuando marcás un evento como visto o no ubicable.</p>
        <label className="field-label" htmlFor="user-name-input">
          Nombre <span style={{ color: "var(--adg-teal-ink)" }}>*</span>
        </label>
        <input id="user-name-input" className="text-input" autoFocus maxLength={40} value={userName} onChange={(changeEvent) => setUserName(changeEvent.target.value)} />
        <div className="button-row">
          {canCancel && (
            <button type="button" className="button" onClick={onCancel}>Cancelar</button>
          )}
          <button type="submit" className="button primary with-brackets" disabled={!trimmedName}>
            Entrar <span className="arrow">→</span>
          </button>
        </div>
      </form>
    </div>
  );
}
