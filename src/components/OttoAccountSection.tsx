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
  // Without a session the form is there, except while the automatic sign-in is on its way.
  const showsForm: boolean = !isOwnAccount && (wantsOwnAccount || (!sessionKey && automaticSignInState !== "working"));
  return (
    <div className="otto-account">
      <span className="field-label">Cuenta de OTTO</span>
      {sessionKey && (
        <p className="small otto-account-current">
          Sesión actual: <b>{busCameras.userName || "tu cuenta"}</b> ({isOwnAccount ? "tu cuenta" : "compartida"})
        </p>
      )}
      {!sessionKey && automaticSignInState === "working" && <p className="small muted">Ingresando…</p>}
      {!sessionKey && automaticSignInState === "allInUse" && <p className="small muted">Las cuentas compartidas están en uso. El mapa entra solo cuando se libere una, o podés usar tu cuenta.</p>}
      {!sessionKey && automaticSignInState === "failed" && <p className="small muted">No se pudo ingresar con una cuenta compartida; se reintenta solo.</p>}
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
        {isOwnAccount && <button type="button" className="text-link" onClick={busCameras.signOut}>Salir de mi cuenta</button>}
        {sessionKey && !isOwnAccount && (
          <button type="button" className="text-link" onClick={() => setWantsOwnAccount(!wantsOwnAccount)}>{wantsOwnAccount ? "Cancelar" : "Usar mi cuenta"}</button>
        )}
      </div>
      <ToggleRow label="Ingresar solo con una cuenta compartida" isChecked={settings.usesSharedOttoAccounts} onChange={(isChecked) => updateSettings({ usesSharedOttoAccounts: isChecked })} />
    </div>
  );
}
