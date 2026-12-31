import { deepStrictEqual, ok, strictEqual } from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { ConsoleChannel } from "../src/channels/console.ts";
import { ConfigSchema } from "../src/core/config.ts";
import { Hub } from "../src/hub/hub.ts";
import { DEFAULT_ACCOUNT, claudeWindows } from "../src/limits/claude.ts";
import { readClaudeUsage, recordClaudeUsage } from "../src/limits/claude-usage.ts";
import { claudeUsageFromPaseo, readPaseoClaudeUsage } from "../src/limits/paseo-usage.ts";
import { isolateHost } from "./helpers.ts";

beforeEach(async () => {
  await isolateHost("leftoff-paseo-usage-");
});

const at = Date.parse("2026-10-16T14:21:16Z");
/** Paseo's answer as its daemon gives it, with an invented login. */
const answer = (five = 23, week = 40) => ({
  requestId: "r1",
  fetchedAt: new Date(at).toISOString(),
  providers: [
    { providerId: "claude", displayName: "Claude (ada@example.com)", status: "available", planLabel: "Pro", balances: [], details: [], error: null, windows: [
      { id: "five_hour", label: "Session", shortLabel: "5h", summary: true, usedPct: five, remainingPct: 100 - five, resetsAt: "2026-10-16T18:30:00.862951+00:00", tone: "ok" },
      { id: "weekly", label: "Weekly", shortLabel: "wk", summary: true, usedPct: week, remainingPct: 100 - week, resetsAt: "2026-10-18T14:00:00+00:00", tone: "ok" },
      { id: "weekly_model_fable", label: "Weekly · Fable", shortLabel: "wk Fable", usedPct: 0, remainingPct: 100, resetsAt: "2026-10-18T14:00:00+00:00", tone: "ok" },
    ] },
    { providerId: "claude", displayName: "Claude", status: "unavailable", planLabel: null, windows: [], balances: [], details: [], error: "Login expired" },
    { providerId: "codex", displayName: "Codex", status: "available", planLabel: "Plus", windows: [], balances: [], details: [], error: null },
  ],
});

test("Paseo's usage answer gives the default account's 5-hour and weekly windows; anything else is a reason, not an error", () => {
  const read = claudeUsageFromPaseo(answer());
  ok(read.ok);
  deepStrictEqual(read.usage, { fiveHour: { percent: 23, resetsAt: Date.parse("2026-10-16T18:30:00.862Z") }, sevenDay: { percent: 40, resetsAt: Date.parse("2026-10-18T14:00:00Z") }, observedAt: at });
  ok(!JSON.stringify(read.usage).includes("example.com"), "the login's address is not kept");

  strictEqual(claudeUsageFromPaseo({ providers: "nope" }).ok, false, "a changed shape");
  const none = answer();
  none.providers = none.providers.slice(1);
  deepStrictEqual(claudeUsageFromPaseo(none), { ok: false, reason: "Paseo reports no Claude usage" });
  const two = answer();
  two.providers = [two.providers[0]!, two.providers[0]!];
  strictEqual(claudeUsageFromPaseo(two).ok, false, "two logins: which is which is unknown");
});

test("a daemon that cannot be reached is a reason, never a throw", async () => {
  const read = await readPaseoClaudeUsage(async () => {
    throw new Error("connect ECONNREFUSED");
  });
  deepStrictEqual(read, { ok: false, reason: "Paseo's daemon could not be asked for usage: connect ECONNREFUSED" });
});

test("the hub asks Paseo every five minutes and the panel's windows have the %; when Paseo fails, the status line's reading stays", async () => {
  let calls = 0;
  let fail = false;
  const lines: string[] = [];
  const config = ConfigSchema.parse({ language: "en", timezone: "Europe/Rome", statusChecks: { enabled: false }, limits: { enabled: true, codex: false } });
  let now = at + 1000;
  const hub = new Hub({ config, channel: new ConsoleChannel(), clock: () => now, log: (l) => void lines.push(l), paseoUsage: async () => {
    calls++;
    if (fail) throw new Error("connect ECONNREFUSED");
    return answer();
  } });
  await hub.tick(new Date(now));
  strictEqual(calls, 1);
  deepStrictEqual((await claudeWindows({ now, language: "en" })).map((w) => [w.id, w.usedPercent]).sort(), [["claude:10080", 40], ["claude:300", 23]]);
  strictEqual((await readClaudeUsage(DEFAULT_ACCOUNT))!.source, "paseo");

  now += 60_000;
  await hub.tick(new Date(now));
  strictEqual(calls, 1, "not again within five minutes");

  // Paseo goes away; a terminal session's status line reports meanwhile.
  fail = true;
  await recordClaudeUsage({ fiveHour: { percent: 30, resetsAt: Date.parse("2026-10-16T18:30:00Z") }, observedAt: now, source: "statusline" }, DEFAULT_ACCOUNT);
  now += 5 * 60_000;
  await hub.tick(new Date(now));
  await hub.tick(new Date((now += 5 * 60_000)));
  strictEqual(calls, 3);
  strictEqual(lines.filter((l) => /paseo usage unavailable, the status line stays the source/.test(l)).length, 1, "said once");
  strictEqual((await readClaudeUsage(DEFAULT_ACCOUNT))!.fiveHour!.percent, 30, "the status line's reading is the one shown");
});

test("an older reading never replaces a newer one, whichever source it comes from", async () => {
  await recordClaudeUsage({ fiveHour: { percent: 50, resetsAt: at + 3_600_000 }, observedAt: at, source: "paseo" }, DEFAULT_ACCOUNT);
  await recordClaudeUsage({ fiveHour: { percent: 10, resetsAt: at + 3_600_000 }, observedAt: at - 60_000, source: "statusline" }, DEFAULT_ACCOUNT);
  strictEqual((await readClaudeUsage(DEFAULT_ACCOUNT))!.fiveHour!.percent, 50);
});

/** `paseo usage --json` as Paseo 0.23 prints it, with invented logins. */
const entries = (five = 23, week = 40) => [
  { id: "u1", sourceId: "copilot", sourceLabel: "Copilot", account: { email: "ada@example.com" }, fetchedAt: new Date(at).toISOString(), report: { status: "available", windows: [{ id: "chat", label: "Chat", usedPct: 5, remainingPct: 95, resetsAt: "2026-10-20T00:00:00Z" }] } },
  { id: "u2", sourceId: "claude", sourceLabel: "Claude", account: { email: "ada@example.com", label: "Ada" }, fetchedAt: new Date(at).toISOString(), report: { status: "available", planLabel: "Max", windows: [
    { id: "five_hour", label: "Session", shortLabel: "5h", usedPct: five, remainingPct: 100 - five, resetsAt: "2026-10-16T18:30:00.862951+00:00", tone: "ok" },
    { id: "weekly", label: "Weekly", shortLabel: "wk", usedPct: week, remainingPct: 100 - week, resetsAt: "2026-10-18T14:00:00+00:00", tone: "ok" },
    { id: "weekly_model_fable", label: "Weekly · Fable", usedPct: 0, remainingPct: 100, resetsAt: "2026-10-18T14:00:00+00:00", tone: "ok" },
  ] }, providerInstances: [{ id: "claude", label: "Claude" }] },
  { id: "u3", sourceId: "claude", sourceLabel: "Claude", account: { email: "bob@example.com" }, fetchedAt: new Date(at).toISOString(), report: { status: "unavailable", problem: { kind: "expired" } }, providerInstances: [{ id: "pi", label: "Pi" }] },
];

test("Paseo 0.23's `paseo usage --json`: the available Claude login, its 5-hour and weekly windows; no address kept", () => {
  const read = claudeUsageFromPaseo(entries());
  ok(read.ok);
  deepStrictEqual(read.usage, { fiveHour: { percent: 23, resetsAt: Date.parse("2026-10-16T18:30:00.862Z") }, sevenDay: { percent: 40, resetsAt: Date.parse("2026-10-18T14:00:00Z") }, observedAt: at });
  ok(!JSON.stringify(read).includes("example.com"));
  // Two available: Paseo's own login (~/.claude) is the one.
  const two = entries();
  two[2] = { ...two[1]!, id: "u4", account: { email: "bob@example.com" }, providerInstances: [{ id: "pi", label: "Pi" }] } as never;
  ok(claudeUsageFromPaseo(two).ok);
  const ambiguous = entries();
  ambiguous[2] = { ...ambiguous[1]! } as never;
  strictEqual(claudeUsageFromPaseo(ambiguous).ok, false, "two of Paseo's own: which is which is unknown");
  deepStrictEqual(claudeUsageFromPaseo([entries()[0]]), { ok: false, reason: "Paseo reports no Claude usage" });
  // A window without numbers is skipped, not the whole reading.
  const empty = entries();
  (empty[1]!.report.windows as Array<Record<string, unknown>>)[0] = { id: "five_hour", label: "Session", usedPct: null, resetsAt: null };
  (empty[1]!.report.windows as Array<Record<string, unknown>>)[2] = { id: "weekly_model_fable", usedPct: 0, resetsAt: null };
  const weekOnly = claudeUsageFromPaseo(empty);
  ok(weekOnly.ok && !weekOnly.usage.fiveHour && weekOnly.usage.sevenDay?.percent === 40);
  // Another config directory's login, with Paseo's own expired: never the default account.
  const otherOnly = entries();
  otherOnly[1] = { ...otherOnly[1]!, report: { status: "unavailable", problem: { kind: "expired" } } } as never;
  otherOnly[2] = { ...entries()[1]!, id: "u5", providerInstances: [{ id: "pi", label: "Pi" }] } as never;
  deepStrictEqual(claudeUsageFromPaseo(otherOnly), { ok: false, reason: "Paseo reports no Claude usage" });
  // Waiting out a backoff, Paseo gives the last reading that worked: dated when it was read.
  const deferred = entries();
  deferred[1] = { ...deferred[1]!, fetchedAt: new Date(at + 30 * 60_000).toISOString(), successfulAt: new Date(at).toISOString(), refreshDeferred: true } as never;
  const old = claudeUsageFromPaseo(deferred);
  ok(old.ok && old.usage.observedAt === at);
  strictEqual(claudeUsageFromPaseo([{ nothing: true }]).ok, false, "a changed shape");
});

test("the loader runs `paseo usage --json`; a failure names no login", async () => {
  const { chmod, mkdtemp, writeFile } = await import("node:fs/promises");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const { paseoUsageLoader } = await import("../src/limits/paseo-usage.ts");
  const dir = await mkdtemp(join(tmpdir(), "leftoff-usage-bin-"));
  const bin = join(dir, "paseo");
  await writeFile(bin, `#!/bin/sh\n[ "$1 $4" = "usage --json" ] || exit 9\ncat <<'J'\n${JSON.stringify(entries(12, 34))}\nJ\n`, "utf8");
  await chmod(bin, 0o755);
  process.env.LEFTOFF_PASEO_BIN = bin;
  try {
    const read = await readPaseoClaudeUsage();
    ok(read.ok && read.usage.fiveHour?.percent === 12 && read.usage.sevenDay?.percent === 34);
    await writeFile(bin, "#!/bin/sh\necho 'login ada@example.com expired' >&2\nexit 4\n", "utf8");
    deepStrictEqual(await readPaseoClaudeUsage(), { ok: false, reason: "Paseo's daemon could not be asked for usage: paseo usage failed (exit 4)" });
    await writeFile(bin, "#!/bin/sh\necho 'not json, ada@example.com'\n", "utf8");
    deepStrictEqual(await readPaseoClaudeUsage(), { ok: false, reason: "Paseo's daemon could not be asked for usage: paseo usage did not answer in JSON" });
  } finally {
    process.env.LEFTOFF_PASEO_BIN = "/bin/false";
  }
});
