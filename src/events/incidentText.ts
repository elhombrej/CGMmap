// The formal one-line description of an incident, for pasting into a report or message:
//   "Siniestro por Av. Italia entre Luis Causa y Bulevar Artigas, obstruye 1 carril al Este."
// When it does not block lanes, or the number is not known, only the direction is said: "… obstruyendo dirección Este."
// The first street is the one the event is on, the second the nearest corner and the third (when known) the far
// end of the block; with only a corner it is an intersection: "Av. Italia y Luis Causa". Used by the "Copiar información" buttons in src/components/FeaturePopup.tsx.

export interface IncidentTextParts {
  // "Siniestro", "Vehículo detenido", "Obras"…
  incident: string;
  street: string;
  cornerStreet: string;
  farStreet: string;
  // Empty when unknown: the sentence then ends after the streets.
  direction: string;
  // "obstruye 1 carril al Este" (laneSentence in src/dayReport/reportContent.ts), said instead of the direction alone.
  lanes?: string;
}

export function buildIncidentText({ incident, street, cornerStreet, farStreet, direction, lanes = "" }: IncidentTextParts): string {
  // Between two streets: the main street first, then both cross streets ("A entre B y C"). With a single cross
  // street it is an intersection ("A y B").
  const streets: string = street && cornerStreet && farStreet ? `${street} entre ${cornerStreet} y ${farStreet}` : [street, cornerStreet].filter(Boolean).join(" y ");
  const place: string = streets ? ` por ${streets}` : "";
  if (lanes) return `${incident}${place}, ${lanes}.`;
  return `${incident}${place}${direction ? ` obstruyendo dirección ${direction}` : ""}.`;
}
