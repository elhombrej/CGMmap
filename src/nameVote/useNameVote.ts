// The shared vote for the application's name as this browser sees it: reads ?src=namevote (apps-script/NameVote.gs) every
// 15 seconds while the panel is open, and sends the votes and the names operators propose. A vote shows at once and goes
// back if the server refuses it. src/components/NameVotePanel.tsx is the only one that calls it.

import { useCallback, useEffect, useRef, useState } from "react";
import type { NameVoteOption, NameVoteOptionRequest, NameVoteRequest, NameVoteResponse } from "../../shared/types";
import { fetchApiText, friendlyLoadError, postApiJson } from "../api";

const POLL_MILLISECONDS: number = 15000;
const POLL_TIMEOUT_MILLISECONDS: number = 25000;

export interface NameVote {
  // Null until the first answer.
  options: NameVoteOption[] | null;
  errorMessage: string;
  // The name this operator voted for, or null.
  votedIdentifier: string | null;
  // Votes for a name; null takes the vote back.
  vote: (optionIdentifier: string | null) => void;
  // Adds a name to the list. Resolves to the reason when it was not added, "" when it was.
  propose: (name: string) => Promise<string>;
}

// The server keeps one vote per person whatever the capitals and accents (nameVoteKey in NameVote.gs).
function isSamePerson(firstName: string, secondName: string): boolean {
  const comparable = (name: string): string => name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\s+/g, " ").trim().toLowerCase();
  return comparable(firstName) === comparable(secondName);
}

export function useNameVote(isOpen: boolean, userName: string, onNotify: (message: string, isOk: boolean) => void): NameVote {
  const [options, setOptions] = useState<NameVoteOption[] | null>(null);
  const [errorMessage, setErrorMessage] = useState<string>("");
  // Counts the changes sent, and the ones without an answer: a reading asked for before a change must not undo it.
  const changeNumberReference = useRef<number>(0);
  const waitingChangesReference = useRef<number>(0);

  const load = useCallback(async (): Promise<void> => {
    const changeNumber: number = changeNumberReference.current;
    try {
      const answer: NameVoteResponse = JSON.parse(await fetchApiText("namevote", {}, POLL_TIMEOUT_MILLISECONDS));
      if (waitingChangesReference.current || changeNumber !== changeNumberReference.current) return;
      setOptions(answer.options ?? []);
      setErrorMessage("");
    } catch (error) {
      setErrorMessage(friendlyLoadError(error instanceof Error ? error.message : String(error)));
    }
  }, []);

  useEffect(() => {
    if (!isOpen) return undefined;
    void load();
    const timer: number = window.setInterval(() => !document.hidden && void load(), POLL_MILLISECONDS);
    return () => window.clearInterval(timer);
  }, [isOpen, load]);

  // Sends a change and shows the list the server answers. Resolves to the reason when it was refused, "" when saved.
  const send = useCallback(async (request: NameVoteRequest | NameVoteOptionRequest): Promise<string> => {
    changeNumberReference.current += 1;
    waitingChangesReference.current += 1;
    let refusal: string = "";
    try {
      const answer: NameVoteResponse = await postApiJson<NameVoteResponse>(request);
      if (answer.error) refusal = answer.error;
      // With another change on its way, this answer does not have it yet.
      else if (answer.options && waitingChangesReference.current === 1) setOptions(answer.options);
    } catch (error) {
      refusal = "No se pudo guardar: " + friendlyLoadError(error instanceof Error ? error.message : String(error));
    }
    waitingChangesReference.current -= 1;
    if (refusal && !waitingChangesReference.current) void load();
    return refusal;
  }, [load]);

  const vote = useCallback((optionIdentifier: string | null): void => {
    setOptions((previous: NameVoteOption[] | null) => previous && previous.map((option: NameVoteOption) => {
      const otherVoters: string[] = option.voterNames.filter((voterName: string) => !isSamePerson(voterName, userName));
      return { ...option, voterNames: option.identifier === optionIdentifier ? [...otherVoters, userName] : otherVoters };
    }));
    void send({ action: "nameVote", optionIdentifier, userName }).then((refusal: string) => {
      if (refusal) onNotify(refusal, false);
    });
  }, [onNotify, send, userName]);

  const propose = useCallback((name: string): Promise<string> => send({ action: "nameVoteOption", name }), [send]);

  const votedIdentifier: string | null = options?.find((option: NameVoteOption) => option.voterNames.some((voterName: string) => isSamePerson(voterName, userName)))?.identifier ?? null;
  return { options, errorMessage, votedIdentifier, vote, propose };
}
