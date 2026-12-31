import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { z } from "zod";
import { paseoHome } from "../core/paths.ts";
import type { ClaudeUsage } from "./claude-usage.ts";

/**
 * Claude's usage as Paseo's daemon already collects it for its own app (D-060): the 5-hour and the weekly window, so
 * the panel has them for agents run by Paseo too, which have no status line. Read-only, on the owner's machine, through
 * Paseo's public command, `paseo usage --json` (0.23); before, its internal client modules, which 0.23 no longer ships.
 * When it cannot be reached or its answer changes shape, this says why and the status line's readings are kept. Only
 * the numbers are read: the logins and addresses in the answer are never kept, logged or said.
 *
 * Only Paseo's own Claude login is reported (`~/.claude`): an account in another config directory (a provider with
 * CLAUDE_CONFIG_DIR) is not, so it keeps the status line as its only source.
 */

// Paseo leaves a window's numbers out (null) when it has none — no session in the last five hours, a model's window
// with no reset yet: that window is skipped, never the whole reading.
const Window = z.object({ id: z.string(), usedPct: z.number().nullish(), resetsAt: z.string().nullish() });
const Provider = z.object({ providerId: z.string(), status: z.string(), windows: z.array(Window), error: z.string().nullable().optional() });
/** The daemon's own answer, as Paseo's client modules gave it before 0.23. */
const Answer = z.object({ fetchedAt: z.string(), providers: z.array(Provider) });
/** `paseo usage --json` (0.23): one entry per login, its report inside, when it was read beside it. */
const Entry = z.object({
  sourceId: z.string(),
  fetchedAt: z.string(),
  // The last reading that worked: while Paseo waits out a provider's backoff it gives that one, with a newer fetchedAt.
  successfulAt: z.string().nullish(),
  report: z.object({ status: z.string(), windows: z.array(Window).optional() }),
  providerInstances: z.array(z.object({ id: z.string() })).optional(),
});
const Entries = z.array(z.unknown());

/** The new answer in the old one's terms: what is not a Claude login, or not of that shape, is left out. */
function fromEntries(raw: unknown[]): { fetchedAt: string; providers: Array<z.infer<typeof Provider> & { own?: boolean }> } | undefined {
  const entries = raw.flatMap((e) => {
    const parsed = Entry.safeParse(e);
    return parsed.success ? [parsed.data] : [];
  });
  if (!entries.length && raw.length) return undefined;
  const providers = entries.map((e) => ({
    providerId: e.sourceId,
    status: e.report.status,
    windows: e.report.windows ?? [],
    fetchedAt: e.successfulAt ?? e.fetchedAt,
    // Paseo's own Claude login (~/.claude): the one this reports, when there are several.
    own: e.providerInstances?.some((i) => i.id === e.sourceId) ?? false,
    // A login Paseo names for another provider instance only (a CLAUDE_CONFIG_DIR, Pi): never the default account.
    other: (e.providerInstances?.length ?? 0) > 0 && !e.providerInstances!.some((i) => i.id === e.sourceId),
  }));
  const claude = providers.find((p) => p.providerId === "claude" && p.status === "available");
  return { fetchedAt: claude?.fetchedAt ?? entries[0]?.fetchedAt ?? "", providers };
}

export type PaseoUsage = { ok: true; usage: ClaudeUsage } | { ok: false; reason: string };

/** What talks to the daemon: returns its raw answer to `provider.usage.list`. Tests give their own. */
export type UsageLoader = () => Promise<unknown>;

/** Paseo's answer as the default account's usage, or why it cannot be. */
export function claudeUsageFromPaseo(raw: unknown): PaseoUsage {
  const list = Entries.safeParse(raw);
  const answer: { fetchedAt: string; providers: Array<z.infer<typeof Provider> & { own?: boolean; other?: boolean; fetchedAt?: string }> } | undefined = list.success
    ? fromEntries(list.data)
    : Answer.safeParse(raw).data;
  if (!answer) return { ok: false, reason: "Paseo's usage answer has an unknown shape" };
  let claude = answer.providers.filter((p) => p.providerId === "claude" && p.status === "available" && !p.other && p.windows.length > 0);
  if (claude.length > 1 && claude.filter((p) => p.own).length === 1) claude = claude.filter((p) => p.own);
  if (claude.length === 0) return { ok: false, reason: "Paseo reports no Claude usage" };
  if (claude.length > 1) return { ok: false, reason: "Paseo reports several Claude logins: which is which is unknown" };
  const window = (id: string) => {
    const w = claude[0]!.windows.find((x) => x.id === id);
    const resetsAt = w?.resetsAt ? Date.parse(w.resetsAt) : Number.NaN;
    return w && typeof w.usedPct === "number" && Number.isFinite(resetsAt) ? { percent: Math.max(0, Math.min(100, w.usedPct)), resetsAt } : undefined;
  };
  const fiveHour = window("five_hour");
  const sevenDay = window("weekly");
  const observedAt = Date.parse(claude[0]!.fetchedAt ?? answer.fetchedAt);
  if ((!fiveHour && !sevenDay) || !Number.isFinite(observedAt)) return { ok: false, reason: "Paseo's Claude usage has no session or weekly window" };
  return { ok: true, usage: { ...(fiveHour ? { fiveHour } : {}), ...(sevenDay ? { sevenDay } : {}), observedAt } };
}

const exec = promisify(execFile);

/**
 * The default loader: `paseo usage --json`, Paseo's own cached reading (no `--refresh`: Paseo decides when to ask the
 * providers), against its home. LEFTOFF_PASEO_BIN is the command when set (tests set a fake). Its error output is not
 * passed on: it could name a login.
 */
export const paseoUsageLoader: UsageLoader = async () => {
  let stdout: string;
  try {
    // Longer than Paseo's own 20 s to ask a provider when its cache is old.
    ({ stdout } = await exec(process.env.LEFTOFF_PASEO_BIN || "paseo", ["usage", "--home", paseoHome(), "--json"], { timeout: 25_000, killSignal: "SIGKILL", maxBuffer: 4 * 1024 * 1024 }));
  } catch (error) {
    const e = error as NodeJS.ErrnoException & { code?: unknown; killed?: boolean };
    const reason =
      e.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" ? "paseo usage answered too much" : e.killed ? "paseo usage timed out" : e.code === "ENOENT" ? "paseo is not on the PATH" : `paseo usage failed${typeof e.code === "number" ? ` (exit ${e.code})` : ""}`;
    throw new Error(reason);
  }
  try {
    return JSON.parse(stdout) as unknown;
  } catch {
    // The parser's message quotes what it read: never passed on.
    throw new Error("paseo usage did not answer in JSON");
  }
};

/** One reading, never throwing: a loader that fails is a reason, like an answer of the wrong shape. */
export async function readPaseoClaudeUsage(load: UsageLoader = paseoUsageLoader): Promise<PaseoUsage> {
  try {
    return claudeUsageFromPaseo(await load());
  } catch (error) {
    return { ok: false, reason: `Paseo's daemon could not be asked for usage: ${String((error as Error).message ?? error).slice(0, 160)}` };
  }
}
