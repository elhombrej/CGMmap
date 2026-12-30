// Checks the reader behind "Configuración" (src/travelTimes/historyWorkbook.ts) against publishReference.json, which
// tools/buildPublishReference.ts makes from the workbook's pivot tables. Both must agree for the same copy.
// Run it with the copy publishReference.json was built from: npx tsx test/readWorkbook.ts "<copy>.xlsb"

import { openAsBlob, readFileSync } from "node:fs";
import type { PublishReference } from "../../src/travelTimes/publishCalculator";
import { applyHistory, packAverage, packVariation } from "../../src/travelTimes/publishHistory";
import { readHistoryWorkbook } from "../../src/travelTimes/historyWorkbook";

const reference: PublishReference = JSON.parse(readFileSync(new URL("../../src/travelTimes/publishReference.json", import.meta.url), "utf8"));
const startedAt: number = Date.now();
const { history, missingSlotCount } = await readHistoryWorkbook(await openAsBlob(process.argv[2]), reference, () => undefined);
console.log(`Read in ${((Date.now() - startedAt) / 1000).toFixed(1)} s: ${history.from} to ${history.through}, ${missingSlotCount} empty slots, ${JSON.stringify(history).length} characters`);

const loaded: PublishReference = applyHistory(reference, history);
const mismatches: string[] = [];
if (loaded.historyFrom !== reference.historyFrom || loaded.historyThrough !== reference.historyThrough) mismatches.push("history range");
if (JSON.stringify(loaded.routes) !== JSON.stringify(reference.routes)) mismatches.push("routes or limits");
let checkedCount: number = 0;
Object.entries(reference.summary).forEach(([vms, weekdays]) => Object.entries(weekdays).forEach(([weekday, slots]) => Object.entries(slots).forEach(([slot, expected]) => {
  const found = loaded.summary[vms]?.[weekday]?.[slot];
  checkedCount += 1;
  // One unit of the stored form is allowed: the two sums add the same numbers in a different way.
  const isEqual: boolean =
    Math.abs(packAverage(found?.average ?? 0) - packAverage(expected.average ?? 0)) <= 1 && Math.abs(packVariation(found?.variation ?? 0) - packVariation(expected.variation ?? 0)) <= 1;
  if (!isEqual) mismatches.push(`${vms} ${weekday} ${slot}`);
})));
console.log(mismatches.length ? `FAIL ${mismatches.length} differences: ${mismatches.slice(0, 5).join("; ")}` : `PASS ${checkedCount} slots, limits and dates match publishReference.json`);
process.exitCode = mismatches.length ? 1 : 0;
