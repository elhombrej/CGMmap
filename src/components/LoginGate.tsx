// Initial page of the map: asks for a user and a password before the app loads. main.tsx renders the whole App
// inside this gate, so nothing of the map (and none of its network calls) starts until the operator has entered.
// The check happens in the browser, so it keeps casual visitors out but is not real security. The operator
// signs in once per browser tab session: the result is kept in sessionStorage, so reloading does not ask again.

import { useState, type FormEvent, type ReactElement, type ReactNode } from "react";

// The shared team credentials (the same ones used for Omnia).
const ACCEPTED_USER_NAME: string = "operador";
const ACCEPTED_PASSWORD: string = "operador";

// sessionStorage key that remembers the operator already signed in during this tab session.
const SIGNED_IN_STORAGE_KEY: string = "cgm-map-signed-in";

function readIsSignedIn(): boolean {
  try {
    return sessionStorage.getItem(SIGNED_IN_STORAGE_KEY) === "1";
  } catch {
    // Storage blocked: the operator simply has to sign in on every load.
    return false;
  }
}

function rememberSignedIn(): void {
  try {
    sessionStorage.setItem(SIGNED_IN_STORAGE_KEY, "1");
  } catch {
    // Storage blocked: nothing to remember.
  }
}

interface LoginGateProps {
  // The app, shown only after a successful sign in.
  children: ReactNode;
}

export function LoginGate({ children }: LoginGateProps): ReactElement {
  const [isSignedIn, setIsSignedIn] = useState<boolean>(readIsSignedIn);
  const [userName, setUserName] = useState<string>("");
  const [password, setPassword] = useState<string>("");
  const [hasFailed, setHasFailed] = useState<boolean>(false);

  // Once signed in, the gate disappears and the app takes over the page.
  if (isSignedIn) return <>{children}</>;

  const handleSubmit = (formEvent: FormEvent<HTMLFormElement>): void => {
    formEvent.preventDefault();
    if (userName.trim() === ACCEPTED_USER_NAME && password === ACCEPTED_PASSWORD) {
      rememberSignedIn();
      setIsSignedIn(true);
    } else {
      setHasFailed(true);
    }
  };

  return (
    <div className="login-page">
      <form className="dialog with-brackets" onSubmit={handleSubmit}>
        <div className="eyebrow">Equipo CGM</div>
        <h2 className="split-title">
          Mapa CGM <em>Ingresar.</em>
        </h2>
        <p>Usa las credenciales de Omnia para ingresar ;-)</p>
        <label className="field-label" htmlFor="login-user-input">Usuario</label>
        <input
          id="login-user-input"
          className="text-input"
          autoFocus
          autoComplete="username"
          value={userName}
          onChange={(changeEvent) => { setUserName(changeEvent.target.value); setHasFailed(false); }}
        />
        <label className="field-label" htmlFor="login-password-input" style={{ marginTop: 14 }}>Contraseña</label>
        <input
          id="login-password-input"
          className="text-input"
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={(changeEvent) => { setPassword(changeEvent.target.value); setHasFailed(false); }}
        />
        {hasFailed && (
          <div role="alert" style={{ marginTop: 12, color: "var(--adg-danger)" }}>Usuario o contraseña incorrectos.</div>
        )}
        <div className="button-row">
          <button type="submit" className="button primary with-brackets" disabled={!userName.trim() || !password}>
            Entrar <span className="arrow">→</span>
          </button>
        </div>
      </form>
    </div>
  );
}
