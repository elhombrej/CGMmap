// The button at the bottom right of the map with the vote for the application's name. The panel opens by itself every time
// the page opens, and the button closes and opens it. Each name shows its percentage and who voted for it; who proposed
// it is not known, not even by the server (apps-script/NameVote.gs). src/App.tsx places it beside the zoom buttons; the
// data comes from src/nameVote/useNameVote.ts and the styles are .name-vote-* in src/styles/theme.css.

import { useState, type CSSProperties, type FormEvent, type ReactElement } from "react";
import type { NameVoteOption } from "../../shared/types";
import { Icon } from "../icons";
import { useNameVote } from "../nameVote/useNameVote";

// The same limit as NAME_VOTE_MAXIMUM_LENGTH in apps-script/NameVote.gs.
const MAXIMUM_NAME_LENGTH: number = 40;

interface NameVotePanelProps {
  userName: string;
  // Asks for the operator's name (NameDialog.tsx): a vote needs one.
  onNeedUserName: () => void;
  onNotify: (message: string, isOk: boolean) => void;
}

export function NameVotePanel({ userName, onNeedUserName, onNotify }: NameVotePanelProps): ReactElement {
  // Not remembered on purpose: it starts open on every visit.
  const [isOpen, setIsOpen] = useState<boolean>(true);
  const nameVote = useNameVote(isOpen, userName, onNotify);
  const [proposedName, setProposedName] = useState<string>("");
  const [proposalError, setProposalError] = useState<string>("");
  const [isSending, setIsSending] = useState<boolean>(false);
  const totalVotes: number = (nameVote.options ?? []).reduce((total: number, option: NameVoteOption) => total + option.voterNames.length, 0);

  const handleVote = (optionIdentifier: string): void => {
    if (!userName) onNeedUserName();
    else nameVote.vote(nameVote.votedIdentifier === optionIdentifier ? null : optionIdentifier);
  };

  const handlePropose = async (formEvent: FormEvent<HTMLFormElement>): Promise<void> => {
    formEvent.preventDefault();
    if (!proposedName.trim() || isSending) return;
    setIsSending(true);
    const refusal: string = await nameVote.propose(proposedName);
    setIsSending(false);
    setProposalError(refusal);
    if (!refusal) setProposedName("");
  };

  return (
    <div className="name-vote">
      {isOpen && (
        <section id="name-vote-panel" className="name-vote-panel" aria-labelledby="name-vote-title">
          <header>
            <h2 id="name-vote-title">¿Cómo se debería llamar la aplicación?</h2>
            <p>{totalVotes === 1 ? "1 voto" : `${totalVotes} votos`} · Podés cambiar el tuyo cuando quieras.</p>
          </header>
          {nameVote.errorMessage && <p className="name-vote-error" role="status">Votación: {nameVote.errorMessage}</p>}
          {!nameVote.options && !nameVote.errorMessage && <p className="name-vote-loading">Cargando…</p>}
          <ul className="name-vote-list">
            {(nameVote.options ?? []).map((option: NameVoteOption) => {
              const isVoted: boolean = option.identifier === nameVote.votedIdentifier;
              const percentage: number = totalVotes ? Math.round((option.voterNames.length / totalVotes) * 100) : 0;
              return (
                <li key={option.identifier}>
                  <button
                    type="button"
                    className={`name-vote-option ${isVoted ? "is-voted" : ""}`}
                    style={{ "--name-vote-share": `${percentage}%` } as CSSProperties}
                    aria-pressed={isVoted}
                    title={isVoted ? "Quitar mi voto" : "Votar este nombre"}
                    onClick={() => handleVote(option.identifier)}
                  >
                    <span className="name-vote-mark">{isVoted && <Icon name="check" size={12} strokeWidth={3} />}</span>
                    <span className="name-vote-name">{option.name}</span>
                    <span className="name-vote-percentage">{percentage}%</span>
                    {option.voterNames.length > 0 && <span className="name-vote-voters">{option.voterNames.join(", ")}</span>}
                  </button>
                </li>
              );
            })}
          </ul>
          <form className="name-vote-form" onSubmit={(formEvent: FormEvent<HTMLFormElement>) => void handlePropose(formEvent)}>
            <input
              className="text-input"
              aria-label="Proponer otro nombre"
              placeholder="Proponer otro nombre"
              maxLength={MAXIMUM_NAME_LENGTH}
              autoComplete="off"
              value={proposedName}
              onChange={(changeEvent) => {
                setProposedName(changeEvent.target.value);
                setProposalError("");
              }}
            />
            <button type="submit" className="button" disabled={!proposedName.trim() || isSending || !nameVote.options}>Agregar</button>
          </form>
          {proposalError && <p className="name-vote-error" role="alert">{proposalError}</p>}
        </section>
      )}
      <button
        type="button"
        className="name-vote-toggle"
        onClick={() => setIsOpen((previous: boolean) => !previous)}
        aria-expanded={isOpen}
        aria-controls="name-vote-panel"
        title={isOpen ? "Cerrar la votación" : "Votar el nombre de la aplicación"}
        aria-label={isOpen ? "Cerrar la votación" : "Votar el nombre de la aplicación"}
      >
        <Icon name={isOpen ? "x" : "vote"} size={20} />
      </button>
    </div>
  );
}
