// The formal one-line description of an incident, for pasting into a report or message:
//   "Siniestro por Av. Italia y Luis Causa entre Bulevar Artigas obstruyendo dirección Este."
// The first street is the one the event is on, the second the nearest corner and the third (when known) the far
// end of the block. Used by the "Copiar información" buttons in src/components/FeaturePopup.tsx.

export interface IncidentTextParts {
  // "Siniestro", "Vehículo detenido", "Obras"…
  incident: string;
  street: string;
  cornerStreet: string;
  farStreet: string;
  // Empty when unknown: the sentence then ends after the streets.
  direction: string;
}

export function buildIncidentText({ incident, street, cornerStreet, farStreet, direction }: IncidentTextParts): string {
  const streets: string = [street, cornerStreet].filter(Boolean).join(" y ");
  const place: string = streets ? ` por ${streets}${farStreet && cornerStreet ? ` entre ${farStreet}` : ""}` : "";
  return `${incident}${place}${direction ? ` obstruyendo dirección ${direction}` : ""}.`;
}
