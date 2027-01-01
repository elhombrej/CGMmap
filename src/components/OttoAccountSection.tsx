// "Cuenta de OTTO", inside the options of the "Buses OTTO" switch (src/components/Sidebar.tsx): says which account is in
// use, lets the operator sign in with their own, and turns the shared accounts on or off. The session itself is in
// src/busCameras/useOttoSession.ts.

import { useState, type ReactElement } from "react";
import type { BusCameras } from "../busCameras/useBusCameras";
import type { UpdateSettings, UserSettings } from "../settings";
import { ToggleRow } from "./AlertsDrawer";
import { BusCameraSignIn } from "./BusCameraSignIn";

interface OttoAccountSectionProps {
  busCameras: BusCameras;
  settings: UserSettings;
  updateSettings: UpdateSettings;
  // The operator signed in with their own account.
  onSignedIn: () => void;
}

export function OttoAccountSection({ busCameras, settings, updateSettings, onSignedIn }: OttoAccountSectionProps): ReactElement {
  const [wantsOwnAccount, setWantsOwnAccount] = useState<boolean>(false);
  const { sessionKey, isOwnAccount, automaticSignInState } = busCameras;
  // Nobody has to sign in while the map does it: the form shows only when asked for, or with the shared accounts off.
  const showsForm: boolean = !isOwnAccount && (wantsOwnAccount || (!sessionKey && !settings.usesSharedOttoAccounts));
  return (
    <div className="otto-account">
      <span className="field-label">Cuenta de OTTO</span>
      {sessionKey && (
        <p className="small otto-account-current">
          Sesión actual: <b>{busCameras.userName || "cuenta propia"}</b> ({isOwnAccount ? "propia" : "compartida"})
        </p>
      )}
      {!sessionKey && automaticSignInState === "working" && <p className="small muted">Conectando…</p>}
      {!sessionKey && automaticSignInState === "allInUse" && <p className="small muted">Las cuentas compartidas están en uso. El mapa se conecta solo cuando se libere una.</p>}
      {!sessionKey && automaticSignInState === "failed" && <p className="small muted">No se pudo conectar con OTTO; se reintenta solo.</p>}
      {showsForm && (
        <BusCameraSignIn
          busCameras={busCameras}
          onSignedIn={() => {
            setWantsOwnAccount(false);
            onSignedIn();
          }}
        />
      )}
      <div className="bus-camera-links">
        {isOwnAccount && <button type="button" className="text-link" onClick={busCameras.signOut}>Salir de esta cuenta</button>}
        {!isOwnAccount && settings.usesSharedOttoAccounts && (
          <button type="button" className="text-link" onClick={() => setWantsOwnAccount(!wantsOwnAccount)}>{wantsOwnAccount ? "Cancelar" : "Usar otra cuenta"}</button>
        )}
      </div>
      <ToggleRow label="Usar una cuenta compartida automáticamente" isChecked={settings.usesSharedOttoAccounts} onChange={(isChecked) => updateSettings({ usesSharedOttoAccounts: isChecked })} />
    </div>
  );
}
