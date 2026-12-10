import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it } from "vitest";
import type {
  JobView_Serialize as JobView,
  PipelineView_Serialize as PipelineView,
} from "../bindings";
import { formatDuration, GitPipelines } from "./GitPipelines";

afterEach(() => clearMocks());

const pipeline = (id: number, title: string, status: PipelineView["status"]): PipelineView => ({
  id,
  number: id + 100,
  title,
  workflow: "CI",
  branch: "main",
  sha: "abcdef1234567",
  actor: "camille",
  event: "push",
  status,
  created_at: 1_796_600_000,
  finished_at: status === "running" ? null : 1_796_600_125,
  url: `https://github.com/orbit/app/actions/runs/${id}`,
});

const job = (id: number, name: string, status: JobView["status"]): JobView => ({
  id,
  name,
  stage: "test",
  status,
  started_at: 1_796_600_000,
  finished_at: 1_796_600_030,
  url: `https://github.com/orbit/app/actions/runs/11/job/${id}`,
});

function mockForge(calls: unknown[], failure?: unknown) {
  mockIPC((command, args) => {
    calls.push([command, args]);
    if (command === "forge_pipelines") {
      if (failure) throw failure;
      return {
        project: "orbit/app",
        pipelines: [
          pipeline(11, "fix: sync", "failed"),
          pipeline(12, "feat: pipelines", "running"),
        ],
      };
    }
    if (command === "forge_pipeline_jobs") {
      const { pipeline: id } = args as { pipeline: number };
      return id === 11 ? [job(5, "lint", "failed"), job(6, "build", "success")] : [];
    }
    if (command === "forge_job_log") return "step 1\nerror: boom";
    return null;
  });
}

describe("CI/CD", () => {
  it("lists pipelines, shows the jobs of the selected one and a job's log", async () => {
    const calls: unknown[] = [];
    mockForge(calls);
    render(() => <GitPipelines path="/r/orbit" />);
    expect(await screen.findByText("orbit/app")).toBeTruthy();
    expect(screen.getAllByText("fix: sync").length).toBeGreaterThan(0);
    expect(screen.getByText(/#111 · CI · main · abcdef12 · camille/)).toBeTruthy();
    expect(screen.getAllByRole("img", { name: "Failed" }).length).toBeGreaterThan(0);
    expect(screen.getByText("2m 5s")).toBeTruthy();

    fireEvent.click(await screen.findByText("lint"));
    const log = await screen.findByText(/error: boom/);
    expect(log.tagName).toBe("PRE");
    expect(calls).toContainEqual(["forge_job_log", { repo: "/r/orbit", job: 5 }]);

    fireEvent.click(screen.getByText("feat: pipelines"));
    await waitFor(() =>
      expect(calls).toContainEqual(["forge_pipeline_jobs", { repo: "/r/orbit", pipeline: 12 }]),
    );
    expect(await screen.findByText("No jobs.")).toBeTruthy();
    expect(screen.queryByText(/error: boom/)).toBeNull();
  });

  it("says why when the repo has no matching forge account", async () => {
    mockForge([], {
      kind: "Invalid",
      message: "No GitHub or GitLab account in Orbit matches this repo's remotes.",
    });
    render(() => <GitPipelines path="/r/orbit" />);
    expect(
      await screen.findByText("No GitHub or GitLab account in Orbit matches this repo's remotes."),
    ).toBeTruthy();
  });

  it("formats durations", () => {
    expect(formatDuration(12)).toBe("12s");
    expect(formatDuration(185)).toBe("3m 5s");
    expect(formatDuration(3720)).toBe("1h 2m");
  });
});
