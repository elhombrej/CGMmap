// Antel and UTE service numbers of each traffic-light controller, for the controller popup
// (src/controllers/serviceNumbers.ts polls ?src=servicenumbers once per page open).
//
// The numbers are private, so they are not in the repository and never in the static site. They are read from a
// Google Sheet that is NOT shared publicly (a copy of the CGM's "R-CGM-007 Controladores y números de servicio"
// workbook), and the answer is only given to a request with a valid sign-in token (doGet in Router.gs).
// The sheet is opened with SpreadsheetApp, so the account that deploys the web app must be able to open it, and
// the first run asks that account to approve the Google Sheets permission (run `checkServiceNumbers` once in the
// Apps Script editor). To change the data, edit the sheet; the answer is cached for SN_CACHE_SECONDS.

const SN_SHEET_ID = "1bL-CaJglLQwJ1asrZRLpivHPW1vz3pf3H_0V9sAuggA";
const SN_CACHE_SECONDS = 600;
const SN_CACHE_KEY = "servicenumbers:v1";

// ?src=servicenumbers -> { generatedAt, contacts: { gustavoFleitasPhone, operatorsPhone, operatorsEmail },
//   antel: [[controllerNumber, name, serviceNumber], …], ute: [[controllerNumber, name, serviceNumber], …] }
function handleServiceNumbers() {
  const cache = CacheService.getScriptCache();
  const cached = cache.get(SN_CACHE_KEY);
  if (cached) return cached;
  const spreadsheet = SpreadsheetApp.openById(SN_SHEET_ID);
  const sheets = spreadsheet.getSheets();
  const antelSheet = sheets.filter(function (sheet) { return /^antel.*itc/i.test(sheet.getName()) || /^antel-numeros de servicio/i.test(sheet.getName()); })[0];
  const uteSheet = sheets.filter(function (sheet) { return /^ute/i.test(sheet.getName()); })[0];
  if (!antelSheet || !uteSheet) throw new Error("service numbers sheet: Antel or UTE tab not found");
  const text = JSON.stringify({
    generatedAt: Date.now(),
    contacts: readServiceContacts(antelSheet),
    // Antel: columns # | Controladores | MASCARA | IP MODEM | IP SWITCH | No. SERVICIO (A, B, F).
    antel: readServiceRows(antelSheet, 5, 0, 1, 5),
    // UTE: columns # | Controladores | No. SERVICIO (A, B, C).
    ute: readServiceRows(uteSheet, 5, 0, 1, 2),
  });
  if (text.length < 95000) cache.put(SN_CACHE_KEY, text, SN_CACHE_SECONDS);   // CacheService values are limited to 100 KB
  return text;
}

// Reads rows from `firstRow` (1-based) on; keeps only those whose first column is a controller number.
function readServiceRows(sheet, firstRow, numberColumn, nameColumn, serviceColumn) {
  const rowCount = sheet.getLastRow() - firstRow + 1;
  if (rowCount < 1) return [];
  const values = sheet.getRange(firstRow, 1, rowCount, serviceColumn + 1).getDisplayValues();
  const rows = [];
  values.forEach(function (row) {
    const controllerNumber = String(row[numberColumn]).trim();
    const serviceNumber = String(row[serviceColumn]).replace(/\u00a0/g, " ").trim();
    if (/^\d+$/.test(controllerNumber) && serviceNumber) rows.push([controllerNumber, String(row[nameColumn]).trim(), serviceNumber]);
  });
  return rows;
}

// The numbers operators give out, found by their labels in the top rows ("Dar número de Gustavo Fleitas:" and
// "Si piden otro número dar cel operadores 1:" each followed by the number; the operators' e-mail address).
function readServiceContacts(sheet) {
  const top = sheet.getRange(1, 1, 3, Math.min(sheet.getLastColumn(), 20)).getDisplayValues();
  function valueAfterLabel(labelPattern) {
    for (let rowIndex = 0; rowIndex < top.length; rowIndex++) {
      for (let columnIndex = 0; columnIndex < top[rowIndex].length; columnIndex++) {
        if (!labelPattern.test(top[rowIndex][columnIndex])) continue;
        for (let next = columnIndex + 1; next < top[rowIndex].length; next++) {
          const candidate = String(top[rowIndex][next]).trim();
          if (candidate) return candidate;
        }
      }
    }
    return "";
  }
  let operatorsEmail = "";
  top.forEach(function (row) { row.forEach(function (cell) { if (!operatorsEmail && /^\S+@\S+\.\S+$/.test(String(cell).trim())) operatorsEmail = String(cell).trim(); }); });
  return {
    gustavoFleitasPhone: valueAfterLabel(/gustavo\s+fleitas/i),
    operatorsPhone: valueAfterLabel(/operadores\s*1/i),
    operatorsEmail: operatorsEmail,
  };
}

// Run once from the Apps Script editor: approves the Sheets permission and shows what the page will receive.
function checkServiceNumbers() {
  const answer = JSON.parse(handleServiceNumbers());
  Logger.log("contacts: " + JSON.stringify(answer.contacts));
  Logger.log("antel rows: " + answer.antel.length + ", ute rows: " + answer.ute.length);
}
