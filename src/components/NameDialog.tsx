// Asks for the operator's first name and last name the first time the app opens (and when they click their
// name in the top bar). The full name is what other users see next to "Visto" / "No ubicable" and in the
// online list; the first name alone goes into "Recibe" and "Registra" when an event is copied for the sheet.
// src/App.tsx shows it while the first or last name is missing and saves the result through updateSettings.

import { useState, type FormEvent, type ReactElement } from "react";

// What the dialog saves.
export interface OperatorName {
  firstName: string;
  lastName: string;
}

interface NameDialogProps {
  initialFirstName: string;
  initialLastName: string;
  canCancel: boolean;
  onSave: (name: OperatorName) => void;
  onCancel: () => void;
}

export function NameDialog({ initialFirstName, initialLastName, canCancel, onSave, onCancel }: NameDialogProps): ReactElement {
  const [firstName, setFirstName] = useState<string>(initialFirstName);
  const [lastName, setLastName] = useState<string>(initialLastName);
  const trimmedFirstName: string = firstName.trim();
  const trimmedLastName: string = lastName.trim();

  const handleSubmit = (formEvent: FormEvent<HTMLFormElement>): void => {
    formEvent.preventDefault();
    if (trimmedFirstName && trimmedLastName) onSave({ firstName: trimmedFirstName.slice(0, 30), lastName: trimmedLastName.slice(0, 30) });
  };

  return (
    <div className="dialog-backdrop" role="dialog" aria-modal="true" aria-labelledby="name-dialog-title">
      <form className="dialog with-brackets" onSubmit={handleSubmit}>
        <div className="eyebrow">Equipo CGM</div>
        <h2 id="name-dialog-title" className="split-title">
          ¿Quién está mirando? <em>Tu nombre.</em>
        </h2>
        <p>Se muestra a los demás cuando marcás un evento como visto o no ubicable. El nombre va en "Recibe" y "Registra" al copiar una fila.</p>
        <label className="field-label" htmlFor="first-name-input">
          Nombre <span style={{ color: "var(--adg-teal-ink)" }}>*</span>
        </label>
        <input id="first-name-input" className="text-input" autoFocus maxLength={30} autoComplete="given-name" value={firstName} onChange={(changeEvent) => setFirstName(changeEvent.target.value)} />
        <label className="field-label" htmlFor="last-name-input" style={{ marginTop: 14 }}>
          Apellido <span style={{ color: "var(--adg-teal-ink)" }}>*</span>
        </label>
        <input id="last-name-input" className="text-input" maxLength={30} autoComplete="family-name" value={lastName} onChange={(changeEvent) => setLastName(changeEvent.target.value)} />
        <div className="button-row">
          {canCancel && (
            <button type="button" className="button" onClick={onCancel}>Cancelar</button>
          )}
          <button type="submit" className="button primary with-brackets" disabled={!trimmedFirstName || !trimmedLastName}>
            Entrar <span className="arrow">→</span>
          </button>
        </div>
      </form>
    </div>
  );
}
