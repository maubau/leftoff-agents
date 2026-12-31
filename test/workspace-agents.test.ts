import { deepStrictEqual, match, rejects, strictEqual } from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, test } from "node:test";
import { agentIdFromTitle, displayName, findAgentByName, paseoWorkspace, resolveAgent } from "../src/core/agents.ts";
import { report } from "../src/commands/report.ts";
import { ConfigSchema } from "../src/core/config.ts";
import { loadProject, resolveProject, type Project } from "../src/core/project.ts";
import { registerProject } from "../src/core/registry.ts";
import { latestReport } from "../src/core/report.ts";
import { reportMessage } from "../src/hub/messages.ts";
import { emptyState } from "../src/hub/state.ts";
import { Data } from "../src/web/data.ts";
import { isolateHost, tempProject } from "./helpers.ts";

const exec = promisify(execFile);
const base = { done: [], doing: [], blocked: [], next: [], option: [] };
let paseoHome = "";

type Entry = { cwd: string; title: string; archivedAt?: string | null };
async function paseoRegistry(entries: Entry[]): Promise<void> {
  await mkdir(join(paseoHome, "projects"), { recursive: true });
  await writeFile(join(paseoHome, "projects", "workspaces.json"), JSON.stringify(entries.map((e) => ({ kind: "worktree", archivedAt: null, ...e }))), "utf8");
}

beforeEach(async () => {
  const dir = await isolateHost("leftoff-ws-");
  paseoHome = join(dir, "paseo");
  process.env.PASEO_HOME = paseoHome;
});
afterEach(() => {
  delete process.env.PASEO_HOME;
  delete process.env.PASEO_AGENT_ID;
  delete process.env.LEFTOFF_AGENT;
});

/** A real linked worktree of the project's repo, as Paseo makes them. */
async function worktree(project: Project, name: string): Promise<string> {
  const path = join(dirname(project.root), `wt-${name}`);
  await exec("git", ["worktree", "add", "-q", "-b", name, path], { cwd: project.root });
  return path;
}

/** One report as an agent of `host`, in session `session`, working in `cwd`. */
async function reportFrom(root: string, cwd: string, host: "claude-code" | "codex", session: string, text: string) {
  process.env.PASEO_AGENT_ID = session;
  const project = await resolveProject(cwd);
  strictEqual(project.root, root);
  return report(project, { ...base, host, status: "progress", done: [text] });
}

test("Paseo's workspace registry is read by directory; archived, missing and broken ones are no workspace", async () => {
  const p = await tempProject({ id: "clipforge", name: "Clipforge" });
  await paseoRegistry([{ cwd: p.root, title: " Clipforge-UX-UI-Claude " }, { cwd: "/elsewhere", title: "Old", archivedAt: "2026-09-01T00:00:00Z" }]);
  deepStrictEqual(await paseoWorkspace(p.root), { cwd: p.root, title: "Clipforge-UX-UI-Claude" });
  strictEqual(await paseoWorkspace("/elsewhere"), undefined, "archived");
  strictEqual(await paseoWorkspace("/nowhere"), undefined, "unknown directory");
  await writeFile(join(paseoHome, "projects", "workspaces.json"), "{not json", "utf8");
  strictEqual(await paseoWorkspace(p.root), undefined, "unreadable registry");
  strictEqual(await paseoWorkspace(p.root, { PASEO_HOME: join(paseoHome, "absent") }), undefined, "no registry");
});

test("the agent's id is the workspace's name, without the project's own name in it", () => {
  const clipforge = { id: "clipforge", config: { name: "Clipforge" } } as Project;
  const leftoff = { id: "leftoff", config: { name: "Leftoff Agents" } } as Project;
  strictEqual(agentIdFromTitle("Clipforge-UX-UI-Claude", clipforge), "ux-ui-claude");
  strictEqual(agentIdFromTitle("Clipforge-Test-Review-Codex", clipforge), "test-review-codex");
  strictEqual(agentIdFromTitle("Leftoff Agents Web Dev - Claude", leftoff), "web-dev-claude");
  strictEqual(agentIdFromTitle("Clipforge", clipforge), "clipforge", "a name that is only the project's stays");
  strictEqual(agentIdFromTitle("Revisione è già finita!", clipforge), "revisione-e-gia-finita", "ids are plain ASCII");
  strictEqual(agentIdFromTitle("???", clipforge), "agent");
});

test("outside Paseo, or with LEFTOFF_AGENT, identity is what it always was", async () => {
  const p = await tempProject({ id: "clipforge", name: "Clipforge" });
  deepStrictEqual(await resolveAgent(p, "claude-code"), { id: "claude" });
  deepStrictEqual(await resolveAgent(p, "codex"), { id: "codex" });
  await paseoRegistry([{ cwd: p.root, title: "Clipforge-UX-UI-Claude" }]);
  strictEqual((await resolveAgent(p, "claude-code", { ...process.env, LEFTOFF_AGENT: "mine" })).id, "mine");
  strictEqual((await resolveAgent(p, "other")).id, "agent", "an unknown host has no workspace to speak for");
});

test("Clipforge: three workspaces are three agents, each keeping its own session, and the old «claude» lets go of the session it lost", async () => {
  const p = await tempProject({ id: "clipforge", name: "Clipforge", agents: [{ id: "claude", control: "paseo", host: "claude-code", paseoAgent: "session-A" }] });
  await registerProject("clipforge", p.root);
  const ux = await worktree(p, "meek-ostrich");
  const dev = await worktree(p, "main-dev");
  const review = await worktree(p, "sulky-cobra");
  await paseoRegistry([
    { cwd: ux, title: "Clipforge-UX-UI-Claude" },
    { cwd: dev, title: "Clipforge-Main-Dev-Codex-S" },
    { cwd: review, title: "Clipforge-Test-Review-Codex" },
  ]);

  await reportFrom(p.root, ux, "claude-code", "session-A", "ritocchi UI");
  await reportFrom(p.root, dev, "codex", "session-B", "fix editor");
  await reportFrom(p.root, review, "codex", "session-C", "revisione");

  const agents = (await loadProject(p.root)).config.agents;
  deepStrictEqual(
    agents.map((a) => [a.id, a.host, a.paseoAgent ?? null, a.label ?? null, a.control]),
    [
      ["claude", "claude-code", null, null, "inbox"],
      ["ux-ui-claude", "claude-code", "session-A", "Clipforge-UX-UI-Claude", "paseo"],
      ["main-dev-codex-s", "codex", "session-B", "Clipforge-Main-Dev-Codex-S", "paseo"],
      ["test-review-codex", "codex", "session-C", "Clipforge-Test-Review-Codex", "paseo"],
    ],
  );
  strictEqual((await latestReport(await loadProject(p.root), "main-dev-codex-s"))?.done[0], "fix editor");

  // The UX session is replaced by a new one: same workspace, same agent, new link — and only that link.
  await reportFrom(p.root, ux, "claude-code", "session-A2", "seconda sessione");
  const after = (await loadProject(p.root)).config.agents;
  strictEqual(after.find((a) => a.id === "ux-ui-claude")!.paseoAgent, "session-A2");
  strictEqual(after.find((a) => a.id === "main-dev-codex-s")!.paseoAgent, "session-B");
  strictEqual(after.length, 4, "no agent was added by the new session");

  // The owner renames the workspace: still the same agent, shown under its new name.
  await paseoRegistry([{ cwd: ux, title: "Clipforge-UX-UI-Claude v2" }, { cwd: dev, title: "Clipforge-Main-Dev-Codex-S" }, { cwd: review, title: "Clipforge-Test-Review-Codex" }]);
  await reportFrom(p.root, ux, "claude-code", "session-A2", "dopo rinomina");
  const renamed = (await loadProject(p.root)).config.agents.find((a) => a.workspace === ux)!;
  deepStrictEqual([renamed.id, renamed.label], ["ux-ui-claude", "Clipforge-UX-UI-Claude v2"]);
});

test("a name that two workspaces share does not merge them", async () => {
  const p = await tempProject({ id: "clipforge", name: "Clipforge" });
  const a = await worktree(p, "one");
  const b = await worktree(p, "two");
  await paseoRegistry([{ cwd: a, title: "Review" }, { cwd: b, title: "Review" }]);
  await reportFrom(p.root, a, "claude-code", "s1", "uno");
  await reportFrom(p.root, b, "claude-code", "s2", "due");
  deepStrictEqual((await loadProject(p.root)).config.agents.map((x) => [x.id, x.paseoAgent]), [["review", "s1"], ["review-claude", "s2"]]);
});

test("the owner sees their own names: in alerts, in the panel, and in what they can say to the PM", async () => {
  const p = await tempProject({ id: "clipforge", name: "Clipforge" });
  await registerProject("clipforge", p.root);
  const ux = await worktree(p, "meek-ostrich");
  await paseoRegistry([{ cwd: ux, title: "Clipforge-UX-UI-Claude" }]);
  await reportFrom(p.root, ux, "claude-code", "session-A", "ritocchi UI");

  const project = await loadProject(p.root);
  strictEqual(displayName(project, "ux-ui-claude"), "Clipforge-UX-UI-Claude");
  strictEqual(displayName(project, "claude"), "Claude", "an agent with no workspace name keeps the capitalized id");
  const latest = (await latestReport(project, "ux-ui-claude"))!;
  strictEqual(reportMessage({ ...latest, status: "done" }, "it", displayName(project, latest.agent)).split("\n")[0], "✅ Clipforge-UX-UI-Claude (meek-ostrich) ha finito: ritocchi UI.");

  for (const said of ["ux-ui-claude", "Clipforge-UX-UI-Claude", "ux ui", "UX-UI"]) strictEqual(findAgentByName(project, said)?.id, "ux-ui-claude", said);
  strictEqual(findAgentByName(project, "nobody"), undefined);

  const overview = await new Data({ config: ConfigSchema.parse({}), state: () => emptyState() }).overview();
  const agent = overview.projects.find((x) => x.id === "clipforge")!.agents.find((x) => x.id === "ux-ui-claude")!;
  strictEqual(agent.name, "Clipforge-UX-UI-Claude");
  match(agent.summary, /ritocchi UI/);
});

test("Paseo 0.23 keeps workspaces and sessions in its database: read through its CLI, with the workspace it names (andrea-the-pm seen as «claude»)", async () => {
  const p = await tempProject({ id: "harbor", name: "Harbor" });
  const pm = await worktree(p, "pm");
  const ux = await worktree(p, "ux");
  const { chmod } = await import("node:fs/promises");
  // The migrated home: a database, the old files renamed. A fake CLI answers for the daemon, and records its calls.
  await mkdir(join(paseoHome, "projects"), { recursive: true });
  await writeFile(join(paseoHome, "paseo.db"), "", "utf8");
  await writeFile(join(paseoHome, "projects", "workspaces.json.migrated"), "[]", "utf8");
  const bin = join(paseoHome, "fake-paseo");
  const calls = join(paseoHome, "calls.log");
  const workspaces = [
    { workspaceId: "wks_pm", project: "harbor", name: "Harbor PM", isolation: "worktree", status: "running", cwd: pm },
    { workspaceId: "wks_ux", project: "harbor", name: "Harbor UX", isolation: "worktree", status: "idle", cwd: ux },
    { workspaceId: "wks_other", project: "other", name: "Elsewhere", isolation: "local", status: "idle", cwd: "/elsewhere" },
  ];
  const sessions = [{ id: "sess-ux", name: "Harbor UX", provider: "claude/claude-opus-5-5", status: "idle", cwd: ux, archivedAt: null, workspaceId: "wks_ux" }];
  await writeFile(
    bin,
    `#!/bin/sh\necho "$@" >> "${calls}"\ncase "$3 $4" in\n  "workspace ls") cat <<'J'\n${JSON.stringify(workspaces)}\nJ\n;;\n  "ls --background") cat <<'J'\n${JSON.stringify(sessions)}\nJ\n;;\nesac\n`,
    "utf8",
  );
  await chmod(bin, 0o755);
  process.env.LEFTOFF_PASEO_BIN = bin;
  try {
    const project = await loadProject(p.root);
    // The PM's session, in the PM's workspace, its shell in another worktree: the workspace Paseo names decides.
    const named = await resolveAgent({ ...project, workRoot: ux }, "claude-code", { ...process.env, PASEO_AGENT_ID: "sess-pm", PASEO_WORKSPACE_ID: "wks_pm" });
    strictEqual(named.id, "pm");
    // A session found through Paseo's list of sessions.
    strictEqual((await resolveAgent(project, "claude-code", { ...process.env, PASEO_AGENT_ID: "sess-ux" })).id, "ux");
    // By directory, with nothing else said.
    strictEqual((await resolveAgent({ ...project, workRoot: pm }, "claude-code", { ...process.env })).id, "pm");
    // A workspace of another repository is not this project's agent.
    strictEqual((await resolveAgent(project, "claude-code", { ...process.env, PASEO_AGENT_ID: "x", PASEO_WORKSPACE_ID: "wks_other" })).id, "claude");
    match(await (await import("node:fs/promises")).readFile(calls, "utf8"), new RegExp(`^--home ${paseoHome.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} workspace ls --background --json`, "m"), "its own home, never the machine's, background ones too");
    // Asked once, not on every lookup.
    const asked = (await (await import("node:fs/promises")).readFile(calls, "utf8")).split("\n").filter((l) => l.includes("workspace ls")).length;
    await resolveAgent({ ...project, workRoot: pm }, "claude-code", { ...process.env });
    strictEqual((await (await import("node:fs/promises")).readFile(calls, "utf8")).split("\n").filter((l) => l.includes("workspace ls")).length, asked, "cached");
    // An agent already recorded for the directory Paseo started the session in: Paseo is not asked at all.
    const { clearPaseoCache } = await import("../src/core/agents.ts");
    clearPaseoCache();
    await rm(calls, { force: true });
    const known = { ...project, config: { ...project.config, agents: [...project.config.agents, { id: "harbor-pm", control: "inbox", host: "claude-code", workspace: pm }] } } as Project;
    const { resolveAgentId } = await import("../src/core/agents.ts");
    strictEqual(await resolveAgentId(known, "claude-code", { ...process.env, PASEO_AGENT_CWD: pm, PASEO_WORKSPACE_ID: "wks_pm" }), "harbor-pm");
    await rejects(stat(calls), "no CLI call");
    // A report goes the whole way: it learns the name the owner gave the workspace in Paseo since.
    strictEqual((await resolveAgent(known, "claude-code", { ...process.env, PASEO_AGENT_CWD: pm, PASEO_WORKSPACE_ID: "wks_pm" })).label, "Harbor PM");
    // A CLI that fails: no workspace, the host's default — a hook never fails on it.
    clearPaseoCache();
    await writeFile(bin, "#!/bin/sh\nexit 3\n", "utf8");
    strictEqual((await resolveAgent(project, "claude-code", { ...process.env, PASEO_AGENT_ID: "sess-ux", PASEO_WORKSPACE_ID: "wks_ux" })).id, "claude");
    // Without a database the CLI is never called: an empty home starts no daemon.
    const { paseoWorkspaces } = await import("../src/core/agents.ts");
    clearPaseoCache();
    await writeFile(bin, `#!/bin/sh\necho "$@" >> "${calls}"\n`, "utf8");
    await rm(calls, { force: true });
    deepStrictEqual(await paseoWorkspaces({ ...process.env, PASEO_HOME: join(paseoHome, "absent") }), []);
    await rejects(stat(calls), "never called");
  } finally {
    process.env.LEFTOFF_PASEO_BIN = "/bin/false";
    await rm(join(paseoHome, "paseo.db"), { force: true });
    (await import("../src/core/agents.ts")).clearPaseoCache();
  }
});
