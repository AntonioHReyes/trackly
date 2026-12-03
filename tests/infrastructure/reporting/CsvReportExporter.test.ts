import { describe, it, expect, afterEach } from "vitest";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CsvReportExporter } from "../../../src/infrastructure/reporting/CsvReportExporter.js";
import { ReportService } from "../../../src/application/services/ReportService.js";
import { Workspace } from "../../../src/domain/entities/Workspace.js";
import { Project } from "../../../src/domain/entities/Project.js";
import { TimeEntry } from "../../../src/domain/entities/TimeEntry.js";
import { InMemoryTimeEntryRepository } from "../../support/fakes/InMemoryTimeEntryRepository.js";
import { InMemoryProjectRepository } from "../../support/fakes/InMemoryProjectRepository.js";
import { InMemoryTagRepository } from "../../support/fakes/InMemoryTagRepository.js";

describe("CsvReportExporter", () => {
  let dir: string;

  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it("writes a flat CSV with one row per entry, quoting fields that need it", async () => {
    dir = await mkdtemp(join(tmpdir(), "trackly-csv-"));
    const entries = new InMemoryTimeEntryRepository();
    const projects = new InMemoryProjectRepository();
    const tags = new InMemoryTagRepository();
    const workspace = Workspace.create({ slug: "acme", name: "Acme", currency: "USD" });
    const project = Project.create({ workspaceId: workspace.id, name: "Website", hourlyRate: 20 });
    await projects.save(project);

    await entries.save(
      TimeEntry.addManual({
        workspaceId: workspace.id,
        description: "Fix, bug en sesión",
        startTs: new Date("2026-01-01T09:00:00Z"),
        endTs: new Date("2026-01-01T10:00:00Z"),
        projectId: project.id,
      }),
    );

    const report = new ReportService(entries, projects, tags);
    const data = await report.build(workspace, { workspaceId: workspace.id });

    const outPath = join(dir, "export.csv");
    await new CsvReportExporter().export(data, outPath);

    const content = await readFile(outPath, "utf8");
    expect(content.startsWith("\uFEFF")).toBe(true);
    const lines = content.slice(1).trim().split("\n");
    expect(lines[0]).toBe(
      "id,description,project,reference,tags,start,end,duration_hours,duration_hhmm,billable,amount,currency,commit",
    );
    expect(lines[1]).toContain('"Fix, bug en sesión"');
    expect(lines[1]).toContain("Website");
    expect(lines[1]).toContain("20.00");
    expect(lines[1]).toContain("01:00");
  });

  it("groups rows by project, then reference, then start time only when asked to", async () => {
    dir = await mkdtemp(join(tmpdir(), "trackly-csv-"));
    const entries = new InMemoryTimeEntryRepository();
    const projects = new InMemoryProjectRepository();
    const tags = new InMemoryTagRepository();
    const workspace = Workspace.create({ slug: "acme", name: "Acme", currency: "USD" });
    const alpha = Project.create({ workspaceId: workspace.id, name: "AlphaDriver" });
    const beta = Project.create({ workspaceId: workspace.id, name: "Beta" });
    await projects.save(alpha);
    await projects.save(beta);

    const add = (description: string, day: number, projectId: string | null, reference?: string) =>
      entries.save(
        TimeEntry.addManual({
          workspaceId: workspace.id,
          description,
          startTs: new Date(`2026-01-0${day}T09:00:00Z`),
          endTs: new Date(`2026-01-0${day}T10:00:00Z`),
          projectId,
          ...(reference !== undefined ? { reference } : {}),
        }),
      );
    await add("beta work", 1, beta.id, "T-1");
    await add("no project", 2, null);
    await add("alpha T-2 first", 3, alpha.id, "T-2");
    await add("alpha unreferenced", 4, alpha.id);
    await add("alpha T-2 second", 5, alpha.id, "T-2");
    await add("alpha other ticket", 6, alpha.id, "T-10");

    const data = await new ReportService(entries, projects, tags).build(workspace, {
      workspaceId: workspace.id,
    });
    const outPath = join(dir, "export.csv");
    const readRows = async (): Promise<string[][]> =>
      (await readFile(outPath, "utf8"))
        .slice(1)
        .trim()
        .split("\n")
        .slice(1)
        .map((line) => line.split(","));

    await new CsvReportExporter().export(data, outPath);
    expect((await readRows()).map((r) => r[1])).toEqual([
      "beta work",
      "no project",
      "alpha T-2 first",
      "alpha unreferenced",
      "alpha T-2 second",
      "alpha other ticket",
    ]);

    await new CsvReportExporter().export(data, outPath, { group: true });
    const rows = await readRows();
    expect(rows.map((r) => [r[1], r[2], r[3]])).toEqual([
      ["alpha T-2 first", "AlphaDriver", "T-2"],
      ["alpha T-2 second", "AlphaDriver", "T-2"],
      ["alpha other ticket", "AlphaDriver", "T-10"],
      ["alpha unreferenced", "AlphaDriver", ""],
      ["beta work", "Beta", "T-1"],
      ["no project", "", ""],
    ]);
  });
});
