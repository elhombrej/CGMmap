// Asks for the user and password of the bus camera platform (OTTO). It shows in two places: under the "Buses OTTO"
// switch of the sidebar (src/components/Sidebar.tsx) and in the bus cameras drawer (src/components/BusCamerasDrawer.tsx).
// The password goes straight to the platform (src/busCameras/useBusCameras.ts) and is not kept.

import { useState, type FormEvent, type ReactElement } from "react";
import { BUS_CAMERA_WEB_URL } from "../busCameras/busCameraApi";
import type { BusCameras } from "../busCameras/useBusCameras";

interface BusCameraSignInProps {
  busCameras: BusCameras;
  onSignedIn: () => void;
}

export function BusCameraSignIn({ busCameras, onSignedIn }: BusCameraSignInProps): ReactElement {
  const [userName, setUserName] = useState<string>("");
  const [password, setPassword] = useState<string>("");
  const [isSending, setIsSending] = useState<boolean>(false);
  const [failureMessage, setFailureMessage] = useState<string>("");

  const submit = async (formEvent: FormEvent): Promise<void> => {
    formEvent.preventDefault();
    setIsSending(true);
    setFailureMessage("");
    try {
      await busCameras.signIn(userName.trim(), password);
      onSignedIn();
    } catch (error) {
      setFailureMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setPassword("");
      setIsSending(false);
    }
  };

  const message: string = failureMessage || busCameras.errorMessage;
  return (
    <form className="bus-camera-sign-in" onSubmit={(formEvent: FormEvent) => void submit(formEvent)}>
      <p>Ingresá con tu usuario de OTTO. Si el navegador pide acceso a la red local, elegí Permitir.</p>
      <label>
        <span className="field-label">Usuario</span>
        <input className="text-input" name="bus-camera-user" value={userName} onChange={(changeEvent) => setUserName(changeEvent.target.value)} autoComplete="off" required />
      </label>
      <label>
        <span className="field-label">Contraseña</span>
        <input className="text-input" name="bus-camera-password" type="password" value={password} onChange={(changeEvent) => setPassword(changeEvent.target.value)} autoComplete="off" required />
      </label>
      <button className="button primary full" type="submit" disabled={isSending}>{isSending ? "Ingresando…" : "Ingresar"}</button>
      {message && <div className="status-line is-error" role="alert">{message}</div>}
      <a className="text-link" href={BUS_CAMERA_WEB_URL} target="_blank" rel="noreferrer">Abrir la página de OTTO</a>
    </form>
  );
}
