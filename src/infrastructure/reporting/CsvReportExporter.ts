import { writeFile } from "node:fs/promises";
import type { ReportExporter } from "../../application/ports/ReportExporter.js";
import type { ReportData } from "../../application/services/ReportService.js";
import type { TimeEntry } from "../../domain/entities/TimeEntry.js";

const HEADERS = [
  "id",
  "description",
  "project",
  "reference",
  "tags",
  "start",
  "end",
  "duration_hours",
  "duration_hhmm",
  "billable",
  "amount",
  "currency",
  "commit",
];

// Without a BOM, Excel and Numbers on macOS decode the file as Mac Roman and
// mangle accents ("sesión" -> "sesi√≥n").
const UTF8_BOM = "\uFEFF";

/** Quotes a field per RFC 4180 only when it needs it (comma, quote, or newline). */
function csvField(value: string): string {
  if (/[",\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

/** Renders decimal hours as `HH:mm` (e.g. `1.5` -> `01:30`), for readers who'd rather not do the math. */
function formatHoursAsHHMM(hours: number): string {
  const totalMinutes = Math.round(hours * 60);
  const wholeHours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return `${String(wholeHours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
}

const collator = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });

/**
 * Orders entries so each project's rows sit together (alphabetically, entries
 * without a project last), then by reference within a project, then
 * chronologically — a reader reconciling hours per project/ticket shouldn't
 * have to jump between rows scattered across the period.
 */
function groupedByProjectAndReference(
  entries: readonly TimeEntry[],
  projectName: (entry: TimeEntry) => string,
): TimeEntry[] {
  const lastWhenEmpty = (a: string, b: string): number =>
    a === b ? 0 : a === "" ? 1 : b === "" ? -1 : collator.compare(a, b);
  return [...entries].sort(
    (a, b) =>
      lastWhenEmpty(projectName(a), projectName(b)) ||
      lastWhenEmpty(a.reference ?? "", b.reference ?? "") ||
      a.startTs.getTime() - b.startTs.getTime(),
  );
}

export interface CsvExportOptions {
  /** Group rows by project and reference instead of keeping them chronological. */
  group?: boolean;
}

/** CSV dump of every entry in a `ReportData` (`tck export csv`). */
export class CsvReportExporter implements ReportExporter {
  async export(data: ReportData, outPath: string, options: CsvExportOptions = {}): Promise<void> {
    const projectName = (entry: TimeEntry): string =>
      entry.projectId ? (data.projectNameById.get(entry.projectId) ?? "") : "";
    const ordered = options.group
      ? groupedByProjectAndReference(data.entries, projectName)
      : data.entries;
    const rows = ordered.map((entry) => {
      const project = projectName(entry);
      const tags = entry.tagIds.map((id) => data.tagNameById.get(id) ?? id).join(";");
      const amount = data.amountByEntryId.get(entry.id);
      // Rounded duration, so the CSV totals match the PDF's.
      const hours = data.hoursByEntryId.get(entry.id) ?? entry.durationHours();
      return [
        entry.id,
        entry.description,
        project,
        entry.reference ?? "",
        tags,
        entry.startTs.toISOString(),
        entry.endTs ? entry.endTs.toISOString() : "",
        hours.toFixed(4),
        formatHoursAsHHMM(hours),
        entry.billable ? "true" : "false",
        amount ? amount.toDecimal().toFixed(2) : "",
        data.workspace.currency,
        entry.git?.commit ?? "",
      ].map(csvField);
    });

    const lines = [HEADERS.join(","), ...rows.map((row) => row.join(","))];
    await writeFile(outPath, UTF8_BOM + lines.join("\n") + "\n", "utf8");
  }
}
