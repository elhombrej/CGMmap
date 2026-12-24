// The signal plans each checked corner is expected to run, copied from the operators' Excel sheet. The order is
// the sheet's row order (rows 5 to 24), because "Copiar columna" (planCheckClipboard.ts) pastes one value per row.
// planCheck.ts asks Omnia about each `spot` listed here and compares the answer with these plans.

export type PlanShift = "morning" | "evening";

// One "Plan mañana" or "Plan tarde" cell of the sheet.
export interface ExpectedPlan {
  // The cell as written in the sheet, shown in the drawer and in the email.
  label: string;
  // Every plan code that counts as correct for that cell.
  acceptedCodes: string[];
}

// One row of the sheet.
export interface CheckedCorner {
  // The controller number, sent to Omnia as ControllerID.
  spot: number;
  corner: string;
  plans: Record<PlanShift, ExpectedPlan>;
}

// Builds one sheet row. A cell with alternatives is written "PLAN_A o PLAN_B", which accepts either one.
// "PLAN / FA" also accepts the "FA" variant of the same plan (NOLDMASS02 or FALDMASS02).
function sheetRow(spot: number, corner: string, morningLabel: string, eveningLabel: string): CheckedCorner {
  const readCell = (label: string): ExpectedPlan => {
    const hasFaVariant: boolean = /\/\s*FA$/.test(label);
    const listedCodes: string[] = label.replace(/\/\s*FA$/, "").split(/\s+o\s+/).map((code: string) => code.trim());
    const faCodes: string[] = hasFaVariant ? listedCodes.map((code: string) => code.replace(/^NO/, "FA")) : [];
    return { label, acceptedCodes: [...listedCodes, ...faCodes] };
  };
  return { spot, corner, plans: { morning: readCell(morningLabel), evening: readCell(eveningLabel) } };
}

export const CHECKED_CORNERS: CheckedCorner[] = [
  sheetRow(1001, "Rambla y Ciudadela", "NOLDMAWW03", "NOLDTAEE03"),
  sheetRow(1006, "Rambla y Errazquin", "NOLDMAWW01", "NOLDTAEE01"),
  sheetRow(1010, "Rambla y Bv Espana, Av Brasil", "FELDMAWW01", "NOLDTAEE01"),
  sheetRow(6001, "Avelino Miranda y Av Italia, 8 de Octubre", "NOLDMAWW02 o FALDMAWW01", "NOLDTAEE02 o FALDTAEE01"),
  sheetRow(6016, "Av. Italia y Bolivia", "NOLDMAWW01", "NOLDTAEE01 o FELDTAEE01"),
  sheetRow(7002, "Bv Artigas y Pedernal", "NOLDMASS01", "NOLDTANN01"),
  sheetRow(7006, "Bv Artigas y Garibaldi", "NOLDMASS01", "NOLDTANN01"),
  sheetRow(7009, "Bv Artigas y Av Italia, Salida Tres Cruces", "NOLDMASS01 o FALDMASS01", "NOLDTANN01 o FALDTANN01"),
  sheetRow(7017, "Bv Artigas y Bv España", "NOLDMASS05 o NOLDVAEQ03", "NOLDTASS05"),
  sheetRow(7024, "Bv Artigas y Millán", "NOLDMAEE02", "NOLDTAWW02"),
  sheetRow(9005, "Gral Flores y Vilardebó, Colorado, Garibaldi, Terra", "NOLDMASS02", "NOLDTANN01 o FALDTDEQ01"),
  sheetRow(9007, "Gral Flores y Bv Artigas", "NOLDMASS02 / FA", "NOLDTANN02 / FA"),
  sheetRow(10012, "8 de Octubre y Serrato, Miro, Larravide", "FELDMAWW01", "NOLDTAEE01"),
  sheetRow(10019, "8 de Octubre y Centenario", "NOLDMAWW03", "NOLDTAEE04"),
  sheetRow(11008, "Rivera y L A de Herrera", "NOLDMAWW03", "NOLDTAEE03"),
  sheetRow(11011, "Rivera y Bv Batlle y Ordóñez", "NOLDMAWW02", "NOLDTAEE03 o FELDTAEE02"),
  sheetRow(13002, "Agraciada y San Martín", "FELVMASS01", "NOLVTANN02"),
  sheetRow(13010, "Bv Artigas y Agraciada, Maturana", "NOLVMAEQ01", "NOLVTAEQ01"),
  sheetRow(15001, "CM Ramirez y Grecia", "NOLDMAEE02", "NOLDTAWW04"),
  sheetRow(15005, "C M Ramirez y Camambu", "NOLVMAEE01", "NOLVTAWW01"),
];
