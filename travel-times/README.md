# Travel times

The calculation from the "Tiempos De Viaje Formatter" workbook (sheet
"Presentacion", columns G to X), ported to TypeScript for the map's
"Tiempos de viaje" drawer, and the tools that check it against the workbook.

## Files

- `../src/travelTimes/publishCalculator.ts`: the calculation the app runs.
- `../src/travelTimes/publishReference.json`: what the calculation needs from
  the workbook (limits, shift slots, historic average and variation, and the
  first and last day of the history), built by `tools/buildPublishReference.ts`.
  It holds no operator names.
- `../src/travelTimes/shifts.ts`: the two shifts and their routes' paste order.
- `../src/travelTimes/acyclicaPaste.ts`: reads the Acyclica copy an operator
  pastes into the app, to compare it with the app's own values.
- `../apps-script/TravelTimes.gs`: loads the Acyclica table (`?src=tt`), with
  every route tagged with its shift.
- `tools/extractWorkbook.py`: reads a **copy** of the workbook and writes the
  fixtures: lookup tables, the historic summary (the four pivot tables) and the
  worked examples.
- `tools/buildPublishReference.ts`: writes `publishReference.json` from the
  fixtures (`npm run build:reference`).
- `tools/captureLiveSnapshots.sh`: saves the app's Acyclica table every 15
  minutes during the evening shift, to compare later with the workbook.
- `test/runExamples.ts`: the checks below (`npm test`).
- `fixtures/` and `live-snapshots/`: generated, not committed. They hold
  operator names and historic data.

## Shifts

| Shift | Slots | Report and list | Routes |
|---|---|---|---|
| Matutino ("Mañana") | 6:15 to 10:00 | 7:00 to 10:00 | 1.1, 1.2a, French > H. Yrigoyen, French > B. y Ordoñez, Total Av. Italia Entrada, Barradas > Bvar. España, Total Rambla Entrada |
| Vespertino ("Tarde") | 15:45 to 20:30 | 16:30 to 20:30 | 2.1a to 6.3, the 14 VMS signs of the workbook's paste table |

The slots are the workbook's "Turnosporhora" table. The slots before the
report start give its first row an estimate (otherwise it would be "Inicio").

The workbook has no variation for "Total - Rambla - Entrada", so the
reference builder works it out from the historic averages of each slot and the
one before. On the routes that have both, that is within 0.08 % at the median
and 0.85 % at most; the list marks the route as "variación estimada del
promedio".

## Update the history

Operators do it in the map: "Tiempos de viaje", "Configuración", drop a copy of
the workbook. `../src/travelTimes/historyWorkbook.ts` reads it in the browser and
`../apps-script/TravelTimesHistory.gs` keeps it for everyone. It takes the place
of `publishReference.json`, which stays as the start and as the list of routes.
`npx tsx test/readWorkbook.ts "<copy>.xlsb"` checks that reader against
`publishReference.json` (both from the same copy).

To change `publishReference.json` itself, with a newer copy of the workbook, run the
four commands below and commit it. The extraction reads the whole history sheet and stops
if the pivot tables were not refreshed after new days were added.

| Copy of the workbook | History |
|---|---|
| First copy | 2 June 2025 to 11 December 2025 |
| "Diciembre (operador 1)" | 2 June 2025 to 4 December 2026 |

## Run the tests locally

```bash
python3 -m venv .venv && .venv/bin/pip install pyxlsb
.venv/bin/python tools/extractWorkbook.py "/path/to/copy of Tiempos De Viaje Formatter.xlsb" fixtures
npm run build:reference
npm test
```

## What the tests check

1. **Live sheets.** The Presentacion sheets (one or three, depending on the
   copy) as Excel last calculated them. Every historic value, estimate and
   published minute must match exactly.
2. **Frozen reports.** Reporte Final and the two parcial reports. Each
   reported estimate must give the reported minutes, and the full calculation
   is compared with what was published. Skipped when the copy has no reports.
3. **Morning shift.** Not every copy has a morning example, so this checks the
   morning routes have limits and a full history, give minutes inside their
   limits, and that a morning paste is read in the right order.
4. **Paste reader.** Headers, bare pastes, swapped columns and a one-row offset.

## The rules, in short

- **Estimate.** For each slot after the first ("Inicio"), the estimate is the
  previous slot's Acyclica time × (1 + the historic variation for this VMS,
  weekday and slot).
- **Published.** Take the minutes of the estimate plus one, then keep the
  result between the VMS `T Min` and `T Max`. If the minutes are already above
  `T Max`, show "No publicar" instead. Unlike Excel's MINUTE, an estimate over
  an hour is not wrapped around (it only matters for Total Rambla, maximum 58).
- **Acyclica times.** Acyclica's "mm:ss" is read by Excel as "hh:mm" and
  converted back. Paste rows are assigned to the shift's slots in order; the
  "Time" column is ignored.
