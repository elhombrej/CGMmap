// Antel and UTE service numbers of each traffic-light controller, plus the numbers and e-mail operators give out
// when a company asks for a contact. The data is private: it comes from Apps Script (?src=servicenumbers,
// apps-script/ServiceNumbers.gs), which only answers a signed-in page, and is fetched once per page open.
// A controller is matched by its code (the number before "-1" in Omnia's title), the "#" column of the sheets.

import { useEffect, useState } from "react";
import { fetchApiText } from "../api";

// The answer of ?src=servicenumbers: each row is [controller code, name in the sheet, service number].
export interface RawServiceNumbers {
  contacts?: { gustavoFleitasPhone?: string; operatorsPhone?: string; operatorsEmail?: string };
  antel?: string[][];
  ute?: string[][];
}

// The numbers operators give out when Antel or UTE ask for a contact.
export interface ServiceContacts {
  gustavoFleitasPhone: string;
  operatorsPhone: string;
  operatorsEmail: string;
}

export interface ControllerServiceNumbers {
  // Antel service numbers ("P42635").
  antel: string[];
  // What the Antel column says when it holds no number: "Fibra IM" (the controller uses the Intendencia's own
  // fibre, so there is no Antel service) or "Solicitado" (requested, no number yet). Shown instead of a number.
  antelNotes: string[];
  // UTE service numbers (10 digits); a controller can have more than one.
  ute: string[];
}

export interface ServiceDirectory {
  contacts: ServiceContacts;
  byControllerCode: Map<string, ControllerServiceNumbers>;
}

// Spreadsheets drop the leading zeros of numeric UTE services ("0026331000" → 26331000); UTE numbers have 10 digits.
function normalizeUteNumber(value: string): string {
  return /^\d{1,10}$/.test(value) ? value.padStart(10, "0") : value;
}

// Adds a service number to a controller's list once (the sheets repeat a controller for each of its services).
function addUnique(list: string[], value: string): void {
  if (value && value !== "-" && !list.includes(value)) list.push(value);
}

export function buildServiceDirectory(raw: RawServiceNumbers): ServiceDirectory {
  const byControllerCode: Map<string, ControllerServiceNumbers> = new Map();
  const entryFor = (code: string): ControllerServiceNumbers => {
    let entry: ControllerServiceNumbers | undefined = byControllerCode.get(code);
    if (!entry) byControllerCode.set(code, (entry = { antel: [], antelNotes: [], ute: [] }));
    return entry;
  };
  for (const [code, , service] of raw.antel ?? []) {
    const value: string = (service ?? "").trim();
    const entry: ControllerServiceNumbers = entryFor(code);
    if (/fibra/i.test(value)) addUnique(entry.antelNotes, "Fibra de la IM (sin servicio Antel)");
    else if (/solicitad/i.test(value)) addUnique(entry.antelNotes, "Servicio solicitado, todavía sin número");
    else addUnique(entry.antel, value);
  }
  for (const [code, , service] of raw.ute ?? []) addUnique(entryFor(code).ute, normalizeUteNumber((service ?? "").trim()));
  return {
    contacts: {
      gustavoFleitasPhone: raw.contacts?.gustavoFleitasPhone ?? "",
      operatorsPhone: raw.contacts?.operatorsPhone ?? "",
      operatorsEmail: raw.contacts?.operatorsEmail ?? "",
    },
    byControllerCode,
  };
}

// Loads the directory once. `null` while loading; "error" when it could not be read (the popup says so).
export function useServiceDirectory(): ServiceDirectory | "error" | null {
  const [directory, setDirectory] = useState<ServiceDirectory | "error" | null>(null);
  useEffect(() => {
    let isCancelled: boolean = false;
    fetchApiText("servicenumbers")
      .then((text: string) => {
        if (!isCancelled) setDirectory(buildServiceDirectory(JSON.parse(text) as RawServiceNumbers));
      })
      .catch((error: unknown) => {
        console.warn("[Mapa CGM] números de servicio:", error);
        if (!isCancelled) setDirectory("error");
      });
    return () => {
      isCancelled = true;
    };
  }, []);
  return directory;
}
