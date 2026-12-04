# Travel times

The calculation from the "Tiempos De Viaje Formatter" workbook (sheet
"Presentacion", columns G to X), rewritten in plain JavaScript so it can run as
a Google Apps Script API. It is tested locally against the workbook first.

## Files

- `src/TravelTimeCalculator.js`: the calculation. It runs unchanged in Apps
  Script (paste it as a script file) and in Node.
- `tools/extractWorkbook.py`: reads a **copy** of the workbook and writes the
  fixtures: lookup tables, the historic summary (the four pivot tables) and the
  worked examples.
- `test/runExamples.js`: checks the calculator against those examples.
- `fixtures/`: generated, not committed. It holds operator names and
  historic data.

## Run the tests locally

```bash
python3 -m venv .venv && .venv/bin/pip install pyxlsb
.venv/bin/python tools/extractWorkbook.py "/path/to/copy of Tiempos De Viaje Formatter.xlsb" fixtures
npm test
```

## What the tests check

1. **Live sheets.** The three Presentacion sheets as Excel last calculated
   them. Every historic value, estimate and published minute must match
   exactly.
2. **Frozen reports.** Reporte Final and the two parcial reports. Each
   reported estimate must give the reported minutes, and the full calculation
   is compared with what was published.

## The rules, in short

- **Estimate.** For each slot after the first ("Inicio"), the estimate is the
  previous slot's Acyclica time × (1 + the historic variation for this VMS,
  weekday and slot).
- **Published.** Take the minutes of the estimate plus one, then keep the
  result between the VMS `T Min` and `T Max`. If the minutes are already above
  `T Max`, show "No publicar" instead.
- **Acyclica times.** Acyclica's "mm:ss" is read by Excel as "hh:mm" and
  converted back. Paste rows are assigned to the shift's slots in order; the
  "Time" column is ignored.
