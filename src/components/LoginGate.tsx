// Initial page of the map: asks for a user and a password before the app loads. main.tsx renders the whole App
// inside this gate, so nothing of the map (and none of its network calls) starts until the operator has entered.
//
// The user and password are NOT checked here: they go to the server (signIn in src/api.ts), which compares them
// with its own secrets (Script Properties AUTH_USER / AUTH_PASSWORD in apps-script/Auth.gs, or the .env file of
// server/index.ts locally) and answers a signed token. Every later request carries that token, and the server
// refuses data without it, so this page cannot be skipped by editing the page's code.
// When the server later refuses the token (it expired), api.ts fires AUTH_EXPIRED_EVENT and the gate comes back.

import { useEffect, useState, type FormEvent, type ReactElement, type ReactNode } from "react";

import { AUTH_EXPIRED_EVENT, readAuthToken, signIn } from "../api";

interface LoginGateProps {
  // The app, shown only while the session has a token.
  children: ReactNode;
}

export function LoginGate({ children }: LoginGateProps): ReactElement {
  const [isSignedIn, setIsSignedIn] = useState<boolean>(() => readAuthToken() !== "");
  const [userName, setUserName] = useState<string>("");
  const [password, setPassword] = useState<string>("");
  const [errorMessage, setErrorMessage] = useState<string>("");
  const [isChecking, setIsChecking] = useState<boolean>(false);

  // Back to the login form when the server rejects the stored token.
  useEffect(() => {
    const handleExpired = (): void => {
      setPassword("");
      setIsSignedIn(false);
    };
    window.addEventListener(AUTH_EXPIRED_EVENT, handleExpired);
    return () => window.removeEventListener(AUTH_EXPIRED_EVENT, handleExpired);
  }, []);

  // Once signed in, the gate disappears and the app takes over the page.
  if (isSignedIn) return <>{children}</>;

  const handleSubmit = async (formEvent: FormEvent<HTMLFormElement>): Promise<void> => {
    formEvent.preventDefault();
    setIsChecking(true);
    setErrorMessage("");
    try {
      await signIn(userName.trim(), password);
      setPassword("");
      setIsSignedIn(true);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "No se pudo ingresar.");
    } finally {
      setIsChecking(false);
    }
  };

  return (
    <div className="login-page">
      <form className="dialog with-brackets" onSubmit={(formEvent) => void handleSubmit(formEvent)}>
        <div className="eyebrow">{__IS_ADMIN_SITE__ ? "Administración" : "Equipo CGM"}</div>
        <h2 className="split-title">
          Mapa CGM <em>Ingresar.</em>
        </h2>
        <p>{__IS_ADMIN_SITE__ ? "Usá la cuenta de administrador, que no es la de los operadores." : "Usa las credenciales de Omnia para ingresar ;-)"}</p>
        <label className="field-label" htmlFor="login-user-input">Usuario</label>
        <input
          id="login-user-input"
          className="text-input"
          autoFocus
          autoComplete="username"
          value={userName}
          onChange={(changeEvent) => { setUserName(changeEvent.target.value); setErrorMessage(""); }}
        />
        <label className="field-label" htmlFor="login-password-input" style={{ marginTop: 14 }}>Contraseña</label>
        <input
          id="login-password-input"
          className="text-input"
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={(changeEvent) => { setPassword(changeEvent.target.value); setErrorMessage(""); }}
        />
        {errorMessage && (
          <div role="alert" style={{ marginTop: 12, color: "var(--adg-danger)" }}>{errorMessage}</div>
        )}
        <div className="button-row">
          <button type="submit" className="button primary with-brackets" disabled={!userName.trim() || !password || isChecking}>
            {isChecking ? "Verificando…" : <>Entrar <span className="arrow">→</span></>}
          </button>
        </div>
      </form>
    </div>
  );
}
