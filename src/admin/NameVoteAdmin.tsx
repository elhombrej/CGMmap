// Takes proposed names out of the vote for the application's name (src/components/NameVotePanel.tsx), with their votes.
// The server does it in removeNameVoteOption (apps-script/NameVote.gs), only for administrators.

import { useCallback, useEffect, useState, type ReactElement } from "react";
import type { NameVoteOption } from "../../shared/types";
import { fetchApiText, friendlyLoadError, postApiJson } from "../api";
import type { AdminToolProps } from "./AdminTools";

// The name the application has today, which the server never removes (NAME_VOTE_CURRENT_NAME in NameVote.gs).
const CURRENT_NAME_IDENTIFIER: string = "current";

export function NameVoteAdmin({ onNotify }: AdminToolProps): ReactElement {
  const [options, setOptions] = useState<NameVoteOption[] | null>(null);
  const [errorMessage, setErrorMessage] = useState<string>("");
  // The name whose "Quitar" was clicked and waits for a second click, because its votes cannot be recovered.
  const [identifierToConfirm, setIdentifierToConfirm] = useState<string>("");
  const [isSending, setIsSending] = useState<boolean>(false);

  const load = useCallback(async (): Promise<void> => {
    try {
      const answer: { options: NameVoteOption[] } = JSON.parse(await fetchApiText("namevote"));
      setOptions(answer.options);
      setErrorMessage("");
    } catch (error) {
      setErrorMessage(friendlyLoadError(error instanceof Error ? error.message : String(error)));
    }
  }, []);
  useEffect(() => void load(), [load]);

  const remove = async (option: NameVoteOption): Promise<void> => {
    setIsSending(true);
    try {
      const answer = await postApiJson<{ options?: NameVoteOption[]; error?: string }>({ action: "adminRemoveName", optionIdentifier: option.identifier });
      if (!answer.options) throw new Error(answer.error || "No se pudo quitar el nombre.");
      setOptions(answer.options);
      onNotify(`Quitado de la votación: ${option.name}`, true);
    } catch (error) {
      onNotify(error instanceof Error ? error.message : "No se pudo quitar el nombre.", false);
    } finally {
      setIsSending(false);
      setIdentifierToConfirm("");
    }
  };

  const proposedNames: NameVoteOption[] = (options ?? []).filter((option: NameVoteOption) => option.identifier !== CURRENT_NAME_IDENTIFIER);
  return (
    <div>
      <div className="switch-line">
        <span className="tile-title admin-name-title">Nombres de la votación</span>
        <button type="button" className="button" onClick={() => void load()}>Actualizar</button>
      </div>
      {errorMessage && <p className="small muted" role="status">{errorMessage}</p>}
      {options && proposedNames.length === 0 && <p className="small muted">Todavía no hay nombres propuestos.</p>}
      <ul className="admin-name-list">
        {proposedNames.map((option: NameVoteOption) => {
          const votesText: string = option.voterNames.length === 1 ? "1 voto" : `${option.voterNames.length} votos`;
          return (
            <li key={option.identifier}>
              <span className="grow">
                {option.name} <span className="small muted">· {votesText}</span>
              </span>
              {identifierToConfirm === option.identifier ? (
                <>
                  <button type="button" className="button" disabled={isSending} onClick={() => setIdentifierToConfirm("")}>Cancelar</button>
                  <button type="button" className="button primary" disabled={isSending} onClick={() => void remove(option)}>Quitar con sus votos</button>
                </>
              ) : (
                <button type="button" className="button" disabled={isSending} aria-label={`Quitar ${option.name}`} onClick={() => setIdentifierToConfirm(option.identifier)}>Quitar</button>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
