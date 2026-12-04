"""Extracts the lookup tables and worked examples from the "Tiempos De Viaje
Formatter" workbook into JSON fixtures for the travel time calculator.

The workbook stays the source of truth while the Apps Script version is being
built. This script reads a copy of it (never the original on Google Drive) and
writes three files into the fixtures folder:

- referenceTables.json: the VMS limits, the shift slots, the weekday names and
  the error message, all taken from the "Tablas" sheet.
- historicSummary.json: the four pivot tables the "Presentacion" sheet reads
  with GETPIVOTDATA (average, standard deviation, variation and latest value),
  flattened to one entry per VMS, weekday and 15-minute slot. This is the small
  summary that replaces "Historico N 2" in the new design.
- examples.json: two kinds of examples. "liveSheets" are the three Presentacion
  sheets exactly as Excel last calculated them, inputs and outputs. "reports"
  are the frozen operator reports (Reporte Final and the two parcial reports)
  with what was actually published on those days.

The Node test runner in test/runExamples.js loads these files and checks the
JavaScript calculator against them.

Usage: python extractWorkbook.py <path to workbook copy> <fixtures folder>
"""

from __future__ import annotations

import json
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Dict, List, Optional

from pyxlsb import open_workbook

WEEKDAY_NAMES: List[str] = ["Domingo", "Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado"]
LIVE_SHEET_NAMES: List[str] = ["Presentacion", "Presentacion (parcial)", "Presentacion (parcial 2)"]
FIRST_SLOT_ROW: int = 6
LAST_SLOT_ROW: int = 25


@dataclass
class SheetGrid:
    """All non-empty cell values of one sheet, addressed by 1-based row and column."""

    cells: Dict[int, Dict[int, Any]]

    def value(self, row: int, column: int) -> Any:
        return self.cells.get(row, {}).get(column)


def read_sheet(workbook: Any, sheet_name: str, maximum_row: Optional[int] = None) -> SheetGrid:
    """Loads a sheet into a SheetGrid. Stops early at maximum_row so the large
    history sheet is never read by accident."""
    cells: Dict[int, Dict[int, Any]] = {}
    with workbook.get_sheet(sheet_name) as sheet:
        for row in sheet.rows():
            if not row:
                continue
            row_number: int = row[0].r + 1
            if maximum_row is not None and row_number > maximum_row:
                break
            for cell in row:
                if cell.v is not None and cell.v != "":
                    cells.setdefault(row_number, {})[cell.c + 1] = cell.v
    return SheetGrid(cells)


def column_number_from_letters(letters: str) -> int:
    """Turns a column name such as "bd" into its 1-based number (56)."""
    number: int = 0
    for character in letters.upper():
        number = number * 26 + (ord(character) - ord("A") + 1)
    return number


def is_error_value(value: Any) -> bool:
    """pyxlsb reports Excel errors such as #N/A as hexadecimal strings like '0x2a'."""
    return isinstance(value, str) and value.startswith("0x")


def clean_value(value: Any) -> Any:
    """Normalises a cached cell value for JSON: errors become None, everything else stays."""
    return None if is_error_value(value) else value


def extract_reference_tables(tablas: SheetGrid) -> Dict[str, Any]:
    """Reads the small tables of the "Tablas" sheet.

    Columns D to H hold the VMS table (VMS, ARTERIA Sentido, Turno, T Max,
    T Min), columns M to O the Turnosporhora table (Turno, Cuenta, Hora) and
    column R the error message used when an estimate is far above the maximum.
    """
    vms_limits: List[Dict[str, Any]] = []
    shift_slots: Dict[str, List[str]] = {}
    row_number: int = 2
    while tablas.value(row_number, 4) is not None or tablas.value(row_number, 13) is not None:
        vms_name = tablas.value(row_number, 4)
        if vms_name is not None:
            vms_limits.append({
                "vms": vms_name,
                "arterySide": tablas.value(row_number, 5),
                "shift": tablas.value(row_number, 6),
                "maximumMinutes": tablas.value(row_number, 7),
                "minimumMinutes": tablas.value(row_number, 8),
            })
        shift_name = tablas.value(row_number, 13)
        if shift_name is not None:
            shift_slots.setdefault(str(shift_name).strip(), []).append(tablas.value(row_number, 15))
        row_number += 1
    return {
        "vmsLimits": vms_limits,
        "shiftSlots": shift_slots,
        "weekdayNames": WEEKDAY_NAMES,
        "errorMessage": tablas.value(2, 18),
    }


def extract_flat_pivot(pivot: SheetGrid) -> Dict[str, Dict[str, Dict[str, float]]]:
    """Reads a pivot laid out as one row per VMS and weekday ("Calculos1Promedio",
    "Calculos2ultimo"): column A is the VMS, column B the weekday, row 4 the slots."""
    result: Dict[str, Dict[str, Dict[str, float]]] = {}
    header: Dict[int, Any] = pivot.cells.get(4, {})
    for row_number in sorted(pivot.cells):
        if row_number <= 4:
            continue
        vms_name = pivot.value(row_number, 1)
        weekday = pivot.value(row_number, 2)
        if weekday not in WEEKDAY_NAMES or vms_name is None:
            continue
        for column_number, slot in header.items():
            if column_number <= 2:
                continue
            value = pivot.value(row_number, column_number)
            if isinstance(value, float):
                result.setdefault(vms_name, {}).setdefault(weekday, {})[str(slot)] = value
    return result


def extract_nested_pivot(pivot: SheetGrid) -> Dict[str, Dict[str, Dict[str, float]]]:
    """Reads a pivot laid out as a VMS row followed by its weekday rows
    ("Calculos3Desvest", "CalculosTablaVariacion"): column A holds either the
    VMS name or a weekday, row 4 the slots."""
    result: Dict[str, Dict[str, Dict[str, float]]] = {}
    header: Dict[int, Any] = pivot.cells.get(4, {})
    current_vms: Optional[str] = None
    for row_number in sorted(pivot.cells):
        if row_number <= 4:
            continue
        label = pivot.value(row_number, 1)
        if label is None:
            continue
        if label not in WEEKDAY_NAMES:
            current_vms = None if str(label).startswith("Total") else label
            continue
        if current_vms is None:
            continue
        for column_number, slot in header.items():
            if column_number <= 1:
                continue
            value = pivot.value(row_number, column_number)
            if isinstance(value, float):
                result.setdefault(current_vms, {}).setdefault(label, {})[str(slot)] = value
    return result


def merge_summary(**pivots: Dict[str, Dict[str, Dict[str, float]]]) -> Dict[str, Any]:
    """Combines the four pivots into vms -> weekday -> slot -> {average, deviation, variation, latest}."""
    summary: Dict[str, Any] = {}
    for field_name, pivot in pivots.items():
        for vms_name, weekdays in pivot.items():
            for weekday, slots in weekdays.items():
                for slot, value in slots.items():
                    summary.setdefault(vms_name, {}).setdefault(weekday, {}).setdefault(slot, {})[field_name] = value
    return summary


def extract_live_sheet(sheet: SheetGrid, sheet_name: str) -> Dict[str, Any]:
    """Reads one Presentacion sheet as Excel last calculated it.

    Inputs: the VMS in A6, the shift in A9, the weekday in C12, Beta in C16 and
    the DatosActuales table (columns AC VMS, AE Hora, AF Tiempo), which already
    holds the Acyclica times converted to minutes and seconds.
    Outputs: columns G to X of rows 6 to 25, one row per slot of the shift.
    """
    actual_times: List[Dict[str, Any]] = []
    for row_number in sorted(sheet.cells):
        if row_number < 5:
            continue
        vms_name = sheet.value(row_number, 29)
        slot = sheet.value(row_number, 31)
        if vms_name is None or slot in (None, ""):
            continue
        time_value = clean_value(sheet.value(row_number, 32))
        actual_times.append({"vms": vms_name, "slot": slot, "actualTime": time_value if isinstance(time_value, float) else None})

    output_columns: Dict[str, int] = {
        "slot": 7, "historicAverage": 8, "deviation": 9, "variation": 10, "latest": 11,
        "actual": 15, "estimate": 21, "published": 24,
    }
    expected_rows: List[Dict[str, Any]] = []
    for row_number in range(FIRST_SLOT_ROW, LAST_SLOT_ROW + 1):
        slot = sheet.value(row_number, 7)
        if slot in (None, ""):
            continue
        expected_rows.append({name: clean_value(sheet.value(row_number, column)) for name, column in output_columns.items()})

    return {
        "sheet": sheet_name,
        "vms": sheet.value(6, 1),
        "shift": sheet.value(9, 1),
        "weekday": sheet.value(12, 3),
        "beta": sheet.value(16, 3),
        "actualTimes": actual_times,
        "expectedRows": expected_rows,
    }


def extract_route_codes(presentacion: SheetGrid) -> Dict[str, str]:
    """Maps each Acyclica column header (such as "2.1 A") to its VMS name.

    In the main Presentacion sheet, column Z of the DatosActuales table names
    the column that holds each VMS's converted time (for example "bd"), and
    row 4 of that column holds the Acyclica header.
    """
    route_codes: Dict[str, str] = {}
    for row_number in range(5, 40):
        column_letters = presentacion.value(row_number, 26)
        vms_name = presentacion.value(row_number, 29)
        if not isinstance(column_letters, str) or vms_name is None:
            continue
        header = presentacion.value(4, column_number_from_letters(column_letters))
        if header is not None:
            route_codes[str(header).strip()] = vms_name
    return route_codes


def extract_report_rows(grid: SheetGrid, header_row: int, first_column: int, source: str) -> List[Dict[str, Any]]:
    """Reads a frozen operator report: Operador, VMS, Turno, Fecha, Dia Semana,
    Hora, Tiempo Acyclica, Tiempo Estimado, Tiempo Publicado."""
    field_names: List[str] = ["operator", "vms", "shift", "reportDate", "weekday", "slot", "acyclicaTime", "estimatedTime", "publishedMinutes"]
    rows: List[Dict[str, Any]] = []
    for row_number in sorted(grid.cells):
        if row_number <= header_row:
            continue
        values = [grid.value(row_number, first_column + offset) for offset in range(len(field_names))]
        if values[1] is None or values[5] is None:
            continue
        record = dict(zip(field_names, values))
        record["source"] = source
        rows.append(record)
    return rows


def main() -> None:
    workbook_path: Path = Path(sys.argv[1])
    fixtures_folder: Path = Path(sys.argv[2])
    fixtures_folder.mkdir(parents=True, exist_ok=True)

    with open_workbook(str(workbook_path)) as workbook:
        tablas = read_sheet(workbook, "Tablas")
        average_pivot = read_sheet(workbook, "Calculos1Promedio")
        deviation_pivot = read_sheet(workbook, "Calculos3Desvest")
        variation_pivot = read_sheet(workbook, "CalculosTablaVariacion")
        latest_pivot = read_sheet(workbook, "Calculos2ultimo")
        live_sheets: Dict[str, SheetGrid] = {name: read_sheet(workbook, name, maximum_row=400) for name in LIVE_SHEET_NAMES}
        final_report = read_sheet(workbook, "Reporte Final", maximum_row=2000)

    reference_tables = extract_reference_tables(tablas)
    reference_tables["routeCodes"] = extract_route_codes(live_sheets["Presentacion"])

    summary = merge_summary(
        average=extract_flat_pivot(average_pivot),
        deviation=extract_nested_pivot(deviation_pivot),
        variation=extract_nested_pivot(variation_pivot),
        latest=extract_flat_pivot(latest_pivot),
    )

    reports: List[Dict[str, Any]] = extract_report_rows(final_report, 1, 1, "Reporte Final")
    for name in LIVE_SHEET_NAMES[1:]:
        # The parcial sheets keep their frozen report in columns BK to BS, header on row 3.
        reports += extract_report_rows(live_sheets[name], 3, 63, name)

    examples = {
        "liveSheets": [extract_live_sheet(live_sheets[name], name) for name in LIVE_SHEET_NAMES],
        "reports": reports,
    }

    (fixtures_folder / "referenceTables.json").write_text(json.dumps(reference_tables, ensure_ascii=False, indent=1))
    (fixtures_folder / "historicSummary.json").write_text(json.dumps(summary, ensure_ascii=False))
    (fixtures_folder / "examples.json").write_text(json.dumps(examples, ensure_ascii=False, indent=1))
    print(f"VMS limits: {len(reference_tables['vmsLimits'])}, shifts: {list(reference_tables['shiftSlots'])}, route codes: {len(reference_tables['routeCodes'])}")
    print(f"Summary VMS: {len(summary)}, report rows: {len(reports)}")


if __name__ == "__main__":
    main()
