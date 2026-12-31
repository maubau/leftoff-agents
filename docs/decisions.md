# Decisions

> Design record of Leftoff: where the implementation departs from the original plan, and why.
> "PRD §n" refers to the original product requirements document, which is not published; each entry stands on its own.
> "The owner" is whoever runs the installation; `claude-ui`, `web-dev-claude` and similar are names of AI agents that worked on the code.

Where this implementation departs from PRD v0.5, and why. Per the PRD's own
instruction: when the tools' actual behaviour and the PRD disagree, the tools win
and the disagreement is recorded here.

---

## D-001 — Name: Leftoff Agents

*2026-09-29 · owner · resolves PRD §11.5*

Working name `standup` → **Leftoff Agents**. CLI `leftoff`, npm `leftoff`,
Telegram bot `@YourLeftoffBot`, tagline "Pick up where your AI agents left off."
Per-repo directory is `.leftoff/`, global config `~/.config/leftoff/`.

---

## D-002 — Paseo control uses the CLI, not the SDK

*2026-09-29 · resolves PRD §11.2*

The PRD lists `@getpaseo/client` as the way to detect idle agents and push
follow-ups. The `paseo` CLI already exposes everything M0–M2 needs, with JSON
output: `paseo ls --json` (agents and their state), `inspect`, `logs`, `wait`
(block until idle), `send <id> <prompt>` (push a message), `stop`.

Decision: **use the CLI**. It removes a dependency, it is the surface Paseo
documents for automation, and it keeps the hub usable against a remote daemon via
`--host`. The SDK stays an option if the CLI proves too coarse for idle detection.

Related finding, which the PRD does not mention and which would have silently
broken hook installation: Paseo's `claude-work` provider runs Claude Code with
`CLAUDE_CONFIG_DIR=~/.claude-work`. There are therefore **two**
Claude Code config roots on this machine, and agents started from Paseo — most of
them — read the second one. `leftoff hosts install` enumerates `~/.claude`, any
`CLAUDE_CONFIG_DIR`, and every `env.CLAUDE_CONFIG_DIR` declared by a Paseo
provider, and installs into all of them.

Note: the Paseo daemon was not reachable on `127.0.0.1:6767` from the build
sandbox. Live Paseo integration is verified in M2, not now.

---

## D-003 — Codex has no Stop hook; end of turn goes through `notify`

*2026-09-29 · contradicts PRD §5.2*

PRD §5.2 says "The Claude Code **and Codex** Stop hooks check at end of turn".
That is true of Claude Code and false of Codex.

Verified against codex 0.153.4. Codex's hook events are `PreToolUse`,
`PermissionRequest`, `PostToolUse`, `PreCompact`, `PostCompact`, `SessionStart`,
`SessionEnd`, `UserPromptSubmit`, `SubagentStart`, `SubagentStop`, `Interrupt` —
configured in `$CODEX_HOME/hooks/hooks.json`, in the same
`{ matcher, hooks: [{ type: "command", command, timeout }] }` shape Claude Code
uses. There is **no per-turn `Stop` event**. Codex's end-of-turn signal is the
legacy `notify` program set in `config.toml`, invoked with a single JSON argument
of type `agent-turn-complete` carrying `thread-id`, `turn-id`, `cwd`, `client`,
`input-messages` and `last-assistant-message`.

The consequence is not cosmetic: `notify` is fire-and-forget. It cannot block the
turn, and it cannot inject context. So Codex cannot be *made* to report the way
Claude Code can. What Leftoff does instead:

1. `notify` detects that the turn changed the project without a report.
2. It queues a reminder in the agent's inbox.
3. The `UserPromptSubmit` hook injects that reminder at the start of the next turn.
4. `AGENTS.md` carries the standing instruction, so the agent usually reports
   unprompted and step 2 never fires.

Practical effect: on Claude Code a report is enforced within the turn; on Codex it
arrives one turn late at worst. The PRD's ≥90% reporting target (§8) is still
reachable, but it rests on the AGENTS.md instruction for Codex, not on a hook.

Also worth knowing: Codex requires the user to trust changed hooks on next start.
`leftoff hosts install` says so rather than pretending the install is complete.

---

## D-004 — `.leftoff/` is committed, except the inbox

*2026-09-29 · owner · resolves PRD §11.3*

Reports, `decisions.md`, `HISTORY.md` and `STATE.md` are versioned with the code:
they are the project's memory, and the PRD's principle 6 only holds if they travel
with the repo. `.leftoff/inbox/` is excluded — it is transient delivery state, it
would conflict on every merge, and it can contain a decision the owner has not yet
acted on.

---

## D-005 — Telegram: one supergroup, one topic per project

*2026-09-29 · owner · resolves PRD §11.4*

Routing is implicit in the thread, so neither the user nor the PM has to guess
which project a message is about. A "Generale" topic carries cross-project
questions. Single-chat-with-prefixes is not implemented.

---

## D-006 — PM brain: one OpenAI-compatible adapter

*2026-09-29 · owner · relates to PRD §11.1*

One adapter speaking the OpenAI chat-completions API covers OpenRouter, a local
Ollama and Anthropic-compatible endpoints, and gives reliable structured tool
calls plus honest per-call cost accounting. A headless coding-agent CLI was
rejected: it cannot report its own cost and it spends the owner's development rate
limits. Which *model* to default to (§11.1) is still open and is an M1 evaluation
against fixture projects.

---

## D-007 — Commits are attributed by sha, not by timestamp

*2026-09-29 · implementation*

Git author dates have second precision; report timestamps have milliseconds and
often a different UTC offset. Deciding "did this commit happen after the last
report?" by comparing ISO strings is wrong twice over — it mis-orders across
offsets, and it drops a commit made in the same second as the report.

Every ordering comparison goes through `src/core/time.ts`, and commit attribution
additionally excludes shas already claimed by an earlier report. A commit
therefore appears in exactly one report, with no boundary guesswork.

---

## D-008 — A broken Leftoff must never break a turn

*2026-09-29 · implementation*

Hooks run inside someone else's turn. Every hook handler catches everything and
exits 0; a repository that has not been `leftoff init`-ed produces no output at
all. The worst failure mode Leftoff allows itself is "no project management",
never "the agent cannot work".

---

## D-009 — Memory lives in the main checkout, work is measured in the worktree

*2026-10-01 · implementation · found on the real machine*

Paseo runs every agent in its own linked worktree under
`~/.paseo/worktrees/<id>/<name>`, on its own branch. On this machine that is the
norm, not the exception: harbor, storefront, clipforge and atlas all had
active worktrees. M0 as first shipped resolved the project from the agent's
working directory, so inside a worktree it found no `.leftoff/` (uncommitted on
main, or absent on the branch) and every hook silently did nothing. Had
`.leftoff/` been committed, reports would have landed on feature branches, out of
sight of `leftoff brief` on main.

Now a `Project` has two roots. `root` is the main checkout, found through
`git rev-parse --git-common-dir`; reports, inbox, decisions and STATE.md always
live there, whichever worktree the agent speaks from. `workRoot` is the agent's
own checkout, where commits and edits are measured. Reports record the `branch`
and, when relevant, the `worktree` they came from, and `brief` shows the branch.

Open consequence: reports written by worktree agents are files in the main
checkout's working tree, so per D-004 someone has to commit them. In M0 that is
the owner; in M1 the hub should do it.

---

## D-010 — Nothing before `leftoff init` is an agent's work

*2026-10-01 · implementation*

`init` edits AGENTS.md and CLAUDE.md. Until committed, those edits looked like
work from the very first agent turn, which was then blocked to report changes
the agent never made. `init` now stamps `initializedAt` (after writing its files)
and `initializedHead` into project.yaml. Dirty files older than the stamp are
ignored; commits already reachable from that HEAD are excluded by ancestry, which
— unlike a timestamp — has no second-precision boundary to get wrong.

---

## D-011 — Read-only turns report too, when they decide or learn something

*2026-10-02 · owner · extends PRD §5.2*

The PRD asks for a report only from turns that change something. Watching a
real clipforge session showed why that is not enough: the first turns were pure
research — competitors, models, ASR pricing — and the discussion that set the
project's new direction. None of it touched a file, so none of it would have
reached Leftoff. The owner's aim is to work with the agents as with a team that
tells him where things stand, what it did and found, and what it needs from
him; findings and decisions are the core of that.

Reports gain `findings` (`--found`) and `decisions` (`--decided`). Agent
decisions are also appended to `decisions.md`, attributed (`— agent`) and linked
to their report, so "come era andata la scelta di…?" has an answer.

On Claude Code, the Stop hook now also asks — once, with an explicit "if there
is nothing worth keeping, just finish" — when a turn changed nothing but was
substantial: it used a research tool (WebSearch, WebFetch, Agent) or made ten or
more tool calls, read from the transcript and excluding sub-agents' own calls.
On Codex there is no transcript to read at turn end, so this rests on the
instructions alone.

---

## D-012 — The protocol is injected at session start, not only written in AGENTS.md

*2026-10-02 · implementation · found on clipforge*

clipforge's first real report showed the agent had never read the AGENTS.md block:
Paseo agents work on their own branch, in their own worktree, where the block
exists only once it is committed and merged. The agent learned the protocol
from the Stop hook's message alone. That is enough on Claude Code; it is not on
Codex, whose end-of-turn reporting relies on the instructions (D-003).

`SessionStart` now injects a short briefing into every session of a managed
project, on any branch. AGENTS.md stays, as the fallback for hosts without hooks.

---

## D-013 — Only the main agent reports, and Leftoff's own commits are nobody's work

*2026-10-02 · implementation*

- `SubagentStop` ran the same check as `Stop`, so a sub-agent launched for
  research would have been told to report the parent's unreported work in the
  parent's name, from a partial view. It is now a no-op and is no longer
  installed (`hosts install` removes it).
- A commit confined to `.leftoff/` or to the protocol block in AGENTS.md /
  CLAUDE.md is the owner — or, from M1, the hub — saving project memory. It is
  excluded from agent activity; otherwise committing reports (D-004) would make
  every agent report on them. Uncommitted protocol-block edits are recognised
  by content too, so refreshing the block with `leftoff init` never nags and no
  longer moves the init baseline.
- `leftoff report` detects the host (`CLAUDECODE`, `CODEX_SANDBOX*`) and records
  `PASEO_AGENT_ID` as `paseoAgent`, in the report and in project.yaml. That is
  the address the PM will need in M2 to ask a specific agent where it stands.

---

## D-014 — The PM follows every activity and asks agents for status on its own

*2026-10-02 · owner · amends PRD §5.3*

"Il PM va a chiederlo da solo perché è proprio il suo lavoro. Deve stare sempre
dietro a tutte le attività, se no non sarebbe un project manager."

The PM is proactive by design: it keeps track of every project and every agent
continuously, and when an agent's status is stale, unclear or overdue it asks
that agent directly (`paseo send` to the `paseoAgent` recorded in its reports,
inbox otherwise), without asking the owner first.

Assumption, to confirm in M2: the autonomy covers *asking* — status, progress,
clarifications. *Directing* — assigning a task, changing scope, answering an
agent's question on the owner's behalf — still comes from the owner, as PRD
§5.3 says. The PM relays decisions; it does not make them.

Cost note: following everything must not mean an LLM call per event. Watching
is deterministic — hooks write reports, the hub watches files and polls
`paseo ls` for idle agents, all free. The PM model runs only when something
needs words: an answer, a push message, a status question, the stand-up.

---

## D-015 — PM model: Claude Sonnet 5.5 by default, any model by choice

*2026-10-02 · owner · revises D-006*

Default: **Claude Sonnet 5.5** (`claude-sonnet-5-5`, $2 / $10 per MTok) at
effort `low`, called through the **official Anthropic SDK** (`@anthropic-ai/sdk`)
with the owner's own API key, billed separately from coding subscriptions. The
SDK, not an OpenAI-compatible shim, so prompt caching, strict tool schemas and
refusal handling work as designed.

Because Leftoff is meant to be published as open source, the model is the
user's choice, including other APIs and local models. The PM core never talks to
a vendor directly; it talks to a small `ModelProvider` interface with two
implementations:

- `anthropic` — the default, official SDK.
- `openai-compatible` — the Chat Completions protocol with tool calls, which
  covers OpenRouter (hundreds of models behind one key), Ollama, LM Studio,
  llama.cpp's server, vLLM, and most hosted APIs. One adapter, many backends,
  selected by `baseUrl`.

Configuration lives in `~/.config/leftoff/config.yaml`, keys in `secrets.env`.
Cost is computed from a price table for Anthropic, taken from the response when
the backend reports it (OpenRouter does), and zero for local models.

Haiku 4.5 vs Sonnet 5.5 is still to be measured on real reports (PRD §11.1).
The same eval ships as `leftoff pm eval`, so anyone choosing another model can
check it does not invent status before trusting it.

Local models on a small always-on server: a mini PC with an integrated GPU has no supported accelerator for
inference (Vega iGPU) and ~9 GB free RAM, so a local PM means a 7–8B model on
CPU — workable for short push messages, slow and weaker for "what was decided
in September". Supported, not recommended as the default.

---

## D-016 — Push notifications and the stand-up are templates, not model calls

*2026-10-02 · implementation*

The reports are already short, structured and in the owner's language, so
turning a `blocked` report into "⛔ Claude è bloccato: …" needs no model. Push
messages and the daily stand-up are rendered from templates: free, instant, and
unable to invent anything. The model runs only to answer the owner's questions.
This is what keeps "the PM follows everything" (D-014) inside a $5/month budget.

## D-017 — The model's cost is capped and visible

*2026-10-02 · implementation*

Every PM call is appended to `~/.config/leftoff/spend.jsonl`. Before each call
the month's total is checked against `pm.budget.monthlyUsd` (default $5); at the
cap the PM answers with a fixed message instead of calling the model, and it warns
once a month at `warnAt` (80%). `leftoff pm spend` shows the ledger; `leftoff pm
doctor` verifies key, workspace and model with the free models endpoint.

First real answer (clipforge, 2026-10-02): 18 s, $0.0115 on Sonnet 5.5 at effort
`low`, every fact traceable to the report it came from.

---

## D-018 — The hub: one polling loop, every worktree, silent baseline

*2026-10-02 · implementation*

`leftoff hub` is one long-running process (systemd user service, lingering on)
that every `notify.pollSeconds` (60) reads each registered project — about 0.3 s
for four projects with their worktrees on a small mini PC. Polling instead of file
watchers: worktrees come and go under `~/.paseo/worktrees`, and a missed inotify
event would mean a missed blocker; a minute's latency costs nothing.

- **Events:** new reports with status `done`, `blocked`, `needs_input` or `idle`
  (never `progress`), and commits on *any* worktree that no report claimed for
  `unreportedAfterMinutes` (30), merges excluded. The snapshot alone would miss
  these: agents commit on their own branches, not on main.
- **Baseline:** a project seen for the first time is marked as read, history
  and recent commits included. The owner hears what happens next, not a replay.
- **Quiet hours** (22:00–08:00): blockers and unreported commits are queued and
  sent at the end; `done`/`idle` wait for the stand-up.
- **Stand-up** at 09:00 local in the General topic, once a day, from templates.
  Projects with no report yet are listed, so silence is visible. Development
  cost reads "non rilevata" rather than a false 0 when hosts report none —
  subscriptions do not.
- **Mute** with `/mute <project> [hours]` or in plain words; the PM has a
  `mute_project` tool, its only write, confined to the hub's own state.
- **Outbound redaction** of keys and tokens on every message, as a last line.
- **Telegram:** long polling (no public address), one forum supergroup, the bot
  an admin with "Manage topics" — which also means it sees every message
  without turning privacy mode off. Only the owner's user id is heard.
  `leftoff connect telegram` binds the group with a `/collega` handshake.
- Chat memory keeps the last 10 turns per topic for 24 h; beyond that the repo
  is the memory, not the chat.

---

## D-019 — Voice notes: Deepgram Nova-3, shown back before they are answered

*2026-10-02 · owner · extends PRD §5.5*

The owner can send a voice note in any topic. Telegram voice notes are Ogg/Opus
and go to Deepgram's pre-recorded API as raw bytes (`POST /v1/listen`, header
`Authorization: Token …`, `model=nova-3`, `smart_format=true`); the transcript and
the audio duration come back in the response. The owner chose Deepgram; the
transcriber sits behind a `Transcriber` interface like the PM's model, so other
services can follow.

- **Language `multi`** by default: Nova-3 transcribes Italian mixed with English
  technical words, which is how the owner actually speaks about code. It costs
  $0.0052/min instead of $0.0043 for Italian alone; `voice.language: it` switches.
- **Keyterms:** every project name and id, plus Leftoff, Claude, Codex and Paseo,
  are sent as `keyterm` parameters (Deepgram caps them at 500 tokens; we send at
  most 40 terms / 350 characters). Proper nouns are where speech to text fails.
- **Shown back, and never answered when in doubt:** the transcript is posted as
  «🎙️ …» before the answer. Below `voice.minConfidence` (0.6) the PM only shows
  what it heard and asks to repeat — a confident answer to a misheard question is
  worse than none. The PM is also told the text was dictated, so it matches odd
  names against the known projects.
- **Limits and cost:** notes over `voice.maxSeconds` (180) are refused before
  download; cost goes to the ledger as `purpose: voice` but does not count against
  the PM's monthly cap, because it draws on a different credit. Without a key the
  hub says plainly that voice is off.
- **Privacy:** the audio of a voice note is sent to Deepgram. Notes sent in a
  project topic are never about a private project, since those do not exist in chat.

---

## D-020 — The PM can speak: Aura-2 voice notes, text always first

*2026-10-02 · owner · extends D-019*

Replies can come back as voice notes, synthesized by Deepgram Aura-2 (Italian
voices exist: `aura-2-livia-it` by default; melia, maia, cinzia, demetra
feminine; dionisio, elio, flavio, cesare masculine). `POST /v1/speak` with
`encoding=opus&container=ogg` returns Ogg/Opus, the only format Telegram renders
as a voice bubble; checked live on 2026-10-02 (valid Ogg, mono Opus).

- **Modes** (`voice.speak.mode`, switchable in chat with `/voce on|off|auto`):
  `mirror` (default) answers a voice note with a voice note; `always` speaks every
  reply and the 09:00 stand-up; `never` is text only. Pushes ("Claude è bloccato")
  stay text: a blocker at night should not play audio.
- **The text always goes out first and whole.** The voice is the gist on top: the
  written answer carries the details (dates, files, options) a listener loses. If
  synthesis fails the answer has already arrived.
- **The spoken script is not the text:** status emoji, markdown, URLs and commit
  hashes are removed or reduced ("un commit"), snake_case reads as words, and
  anything over `voice.speak.maxChars` (600) is cut at a sentence with "Il resto lo
  trovi nel testo."
- **Latency is the cost of REST:** about 4 s per 100 characters (Ogg/Opus is not
  available on the streaming endpoint), hence the 600-character default.
- **Cost:** $0.03 per 1,000 characters (Aura-2) — a typical reply is $0.005–0.02 —
  ledgered as `purpose: voice`, outside the PM's monthly cap.

---

## D-021 — Subscription limits: warn, reached, available again

*2026-10-02 · owner*

The owner wants to hear when a subscription is about to run out, when it does, and
when it unlocks again. What each product exposes decides what is possible:

**Codex — full.** Every session file logs `payload.rate_limits` on each
`token_count` event: `primary` (300 min) and `secondary` (10080 min), each with
`used_percent` and `resets_at` (epoch seconds). Read passively from the tail of the
newest `~/.codex/sessions/**/rollout-*.jsonl` — nothing is called, nothing is spent.
Verified against codex 0.153.4 data on this machine. The warning (default 80%)
arrives within a poll of the reading being logged; "available again" is exact,
because it is time-based on `resets_at`.

**Claude Code — partial, and honestly so.** The percentages exist only in the
status line (`rate_limits.five_hour` / `seven_day`), and Paseo's agents are headless
(`CLAUDE_CODE_ENTRYPOINT=sdk-cli`) so there is no status line to read. There is no
early warning for Claude. What exists: the `StopFailure` hook (matcher `rate_limit`,
payload `error`, `error_details`, `last_assistant_message`, read from the 2.1.287
binary because the docs do not list the fields) when a turn ends on the limit, and
the next successful `Stop` as proof it lifted. The reset time is parsed best-effort
from the message text ("resets 3pm (Europe/Rome)", "in 2h 15m", epoch, ISO); when
it cannot be read the alert says so, and "available again" waits for a good turn.
**Not yet seen against a real limit event** — the raw text is kept in
`~/.config/leftoff/limits/claude.json` so the parser can be corrected on first use.
Rejected: Anthropic's undocumented OAuth usage endpoint — it would use the
subscription's token outside Claude Code.

**Behaviour.** Each message is sent once per cycle, to General. At night everything
waits for the morning — unless the limit was hit and lifted while the owner slept,
in which case neither is mentioned. The 09:00 stand-up gains a "Limiti abbonamenti"
line when a window is at 50% or more. The PM has a `usage_limits` tool for "quanto
mi resta?".

Open: Paseo receives the Agent SDK's `rate_limit_event` messages (which carry
utilization and reset time) but does not store them. If it exposed them, Claude
would get early warnings too.

---

## D-022 — Instructions to agents: the PM drafts, the owner's own words send

*2026-10-02 · owner · fulfils PRD §5.3 / §9 M2 "Two-way"*

The scenario that shaped it: the owner is travelling or driving, has no time to
dictate a precise prompt, says a loose sentence — often by voice — and expects the PM
to turn it into what the agent actually needs, show it, and send it once approved.

**Flow.** The PM gathers context (reports, decisions, backlog), then calls
`propose_agent_command(project, agent, prompt, summary)`. The hub stores a draft per
chat thread and shows it word for word after the PM's short spoken-style summary,
with whether the agent is working (🟢), idle (💤) or unreachable (📥). Only the
owner's reply moves it: «sì» sends, «no» drops, anything else (including «ok ma
aggiungi i test») goes back to the PM as a request for changes and a new draft
replaces the old one. By voice it works the same, and a transcript below the
confidence threshold approves nothing.

**The safety rule, and why it is built this way.** The model cannot send: it has a
drafting tool and no sending tool. Approval is matched by a fixed list of phrases in
the hub (`src/hub/approval.ts`), not by the model's reading of the message. The PM
reads text that agents wrote — reports, commit messages — so a sentence in one of
them can at worst produce a draft the owner sees and refuses. What is stored is what
is shown is what is sent, byte for byte (redacted once, at drafting). Drafts live
2 h and only in their own thread: a late or stray «ok» elsewhere does nothing.

**Delivery** (`src/agents/delivery.ts`). Through Paseo, `paseo send <id>
--prompt-file … --no-wait`. Verified on 2026-10-02 against a throwaway agent: to a
running agent the message lands inside the current turn as a user message, without
interrupting it (the agent acted on it); to an idle agent it starts a new turn. A
closed or unreachable agent gets the message in its inbox, delivered by the hooks at
its next turn, and the owner is told. Never both.

**Follow-through.** Each approved instruction is recorded in `decisions.md` with its
exact text. The agent's next report is pushed as «↩️ Risposta di Claude alla tua
istruzione» whatever its status — unlike ordinary `progress` reports — and also
during quiet hours. A ceiling of 30 instructions per 24 h stops a loop.

**Not done yet:** the PM asking agents for status on its own (D-014) will reuse this
delivery layer; an agent is known to the PM only after its first report.

**Found while testing.** `leftoff report` takes the agent's Paseo id from the
caller's `PASEO_AGENT_ID`, so a report written from an unrelated session registers
that session as the project's agent; and an agent started with `paseo run` runs in the
caller's workspace, where Leftoff's hooks apply to it too.

---

## D-023 — Executive overview first; quiet hours become opt-in

*2026-10-02 · owner*

The PM speaks to the person overseeing several projects, not to the developer
implementing one task. Status answers now lead with the overall state and keep
only changes, blockers, decisions and the next action; portfolio answers use at
most one line per relevant project. The 09:00 overview continues in Telegram's
General topic. When WhatsApp is added, it must also retain a general portfolio
conversation alongside project-specific updates.

Quiet hours are disabled by default. `/quiet on|off` (Italian alias `/silenzio`)
changes the persisted hub setting; `/overview` shows the cross-project stand-up.
Per-project mute is unchanged.

Voice remains text plus audio for now. The text carries exact details; the audio
is shorter and collapses code blocks, paths, hashes, pull-request references and
long identifiers instead of spelling them out.

---

## D-024 — Agents stopped by subscription limits restart automatically

*2026-10-02 · owner*

When a limit is reached, Leftoff records the exact project and agent from Claude's
failure hook or Codex's session metadata. At the known reset time it sends that
agent a deterministic instruction to verify current state and continue from where
it stopped. It waits a one-minute safety margin after the advertised reset — never
the exact boundary — because providers can take a moment to reopen the window. The
restart itself ignores quiet hours; only its owner-facing notice may wait. The
action and the next report are tracked like any other instruction.

`/riparti <project> [agent]` is the manual equivalent. If Paseo can reach the
agent it starts immediately; otherwise the instruction waits in its inbox. Leftoff
never restarts every agent of a provider when it cannot identify the stopped one.

---

## D-025 — Review fixes: shown before approvable, visibility at send time, one session per restart

*2026-10-03 · implementation, from an internal code review*

A second agent reviewed the code while the main developer was blocked, and found five
defects with reproductions. All were real; one (R1) was a flaw in D-022's design.

- **A draft is approvable only once it has been shown** (D-022, amended). The earlier
  design stored the draft the moment the PM's tool ran, so a model error or a failed reply
  left text in the thread that a later «sì» would send unseen. The draft is now committed
  after the reply that shows it has gone out; before that it exists only in memory.
- **Private means private at every moment** (extends the `private` rule): visibility is
  checked when a message is composed *and* when it leaves the queue, and a queue entry
  records the projects it reveals. D-024's automatic restart still runs for a private
  project — only the chat says nothing about it.
- **A restart belongs to the session that stopped** (D-024, amended): the Paseo session is
  recorded when the limit is seen and the instruction goes to it alone. If it is gone, the
  owner is told and nothing else is woken — the inbox is shared by every future session of
  the logical agent, so it is not a fallback for a restart.
- **Restarts are reconciled, not alert-driven**, and logged per episode. One agent blocked
  by two windows restarts once, after the last. A window that has already reset arms nothing.

Test hygiene: hub tests no longer read the real Codex sessions of the machine they run on.

---

## D-026 — The PM asks working agents for a status update, rationed

*2026-10-03 · owner · fulfils D-014*

"The PM follows everything" without a model call per event, and without wearing out the
owner's subscriptions, which every ask spends. Two paths, one mechanism (`#askStatus`):

- **Automatic**, once per tick, for an agent that is *working* in Paseo (`running`) and
  whose last report is older than `statusChecks.staleAfterMinutes` (120). Only between 09:00
  and 21:00 local — the owner's recommendation — never for a muted or private project, never
  for an agent already expected to answer something, never again within
  `minIntervalMinutes` (180), at most `maxPerDay` (8) in 24 h, and not for a product whose
  subscription window is at the warning level or reached.
- **On request**: the PM has an `ask_agent_status` tool, used when the owner asks where an
  agent is and its last report is old. No approval — it only asks — but it is told to say
  that it asked, and to answer from what it already knows first.

The question is a fixed template, not model text, and ends «Non cambiare il tuo piano per
questo»: it asks for a report, never for work. It goes to the agent only if it is reachable
live (`askLive`): a status question has no value hours later in an inbox, so there is no
inbox fallback. An idle agent is asked only when it has commits nobody reported — otherwise
its last report *is* the status and asking would only wake it.

The agent's next report is pushed as «↩️ Aggiornamento da Claude (chiesto dal PM)» whatever
its status, distinct from the answer to an instruction. A failure in this loop is contained:
it can never cost the owner the queue, the stand-up or the saved state of the pass.

Found while reviewing this code against the 2026-10-03 findings: queued notices bound to a
project topic were not re-checked for visibility at send time (the R5 class); they are now.

---

## D-027 — A control panel in the browser, as a mirror of the chat

*2026-10-03 · owner, implemented by a second Claude agent (`claude-ui`)*

The owner wants one place to see where every project stands, and to talk to the PM from it,
alongside Telegram and (later) WhatsApp. See docs/web.md.

- **Served by the hub, wired as a `Channel` decorator.** The panel needs the hub's state and
  its `handle()`; a decorator (`MirrorChannel`) adds both without touching `hub.ts`, and the
  same wrapper will work for the WhatsApp channel.
- **One log, two screens.** Every PM message and every owner message is appended to
  `feed.jsonl`; Telegram and the browser show the same thing. Web conversations are their own
  threads (`web-<project>`), so a draft made in the browser is approved in the browser.
- **The board is derived, not edited.** From Backlog.md when it exists, otherwise from the
  agents' reports. It cannot disagree with the PM, and nothing needs maintaining by hand.
- **Private means private here too**; loopback by default; a token for anything else. The
  panel is a place where an unauthenticated write could instruct agents, so it fails closed.
- **Agent id `claude-ui`** for the agent that built it: a report under `claude` would have
  re-pointed that agent's Paseo link to the wrong session (`ensureAgent`).

Found on the way: Paseo delivers the PM's status asks (D-026) by interrupting the agent's
running tool call; an agent doing a long command sees it rejected, then the ask. Not a bug in
the hub, but worth knowing when a command is "refused" with no one having refused it.

---

## D-028 — The PM turns a loose request into tasks, and adds them without a draft

*2026-10-03 · owner, implemented by `claude-ui`*

The owner wants to say «aggiungi a questo progetto questo» in a few words and have the PM
formulate the to-dos properly.

- **`create_tasks` writes Backlog.md files** (`backlog/tasks/<prefix>-<n> - Title.md`, frontmatter,
  Description and Acceptance Criteria), numbering on from the project's own tasks and honouring
  `task_prefix` in `backlog/config.yml`. The panel's board and the Backlog.md CLI see them with no
  conversion; a project without a backlog gets the folder.
- **No draft and no «sì».** Unlike an instruction to an agent (D-022), adding a task changes only
  the project's own plan, is visible and reversible, and the request *is* the approval. Nothing is
  sent to an agent; starting one on a task is still a separate, approved instruction.
- **Undo is limited to what the PM created**: `.leftoff/pm-tasks.jsonl` is the ledger, so a
  misheard «annulla» can never delete a task the owner or an agent wrote.
- **Bounded and logged**: at most 12 tasks per request, text redacted, the whole batch validated
  before any file is written, and every batch recorded in decisions.md with the request behind it.

---

## D-029 — Six languages, one typed catalog

*2026-10-03 · owner, implemented by `claude-ui`*

Leftoff must be usable in the languages such a tool normally ships in: Italian, English,
German, French, Spanish, Portuguese.

- **A typed catalog, not scattered `it ? … : …`.** The compiler requires every language to have
  every sentence, so a language cannot be half there; a test also fails if one is a forgotten copy
  of English. The existing Italian and English texts were moved verbatim.
- **The language is the owner's, and changes live.** `/lingua <code>` (and its equivalents in every
  language) changes it from the chat and is remembered across restarts; `language` in config is
  only the default. The control panel chooses per device.
- **«Yes» and «no» are understood in every language at once**, from fixed lists (D-022 intact).
  The owner may answer in the language they think in, whatever the PM is speaking.
- **The PM's free-form answers follow the owner's own language**; each question carries the
  interface language as the tiebreaker for words that say nothing («ok», a number).
- **The mute confirmation is now localized** (it printed English to Italian owners).
- **Not done**: voices. Deepgram's Aura-2 voice is Italian by default; for another language the
  owner picks a voice in `voice.speak.model`.

---

## D-030 — One agent per Paseo workspace, named as the owner named it

*2026-10-03 · owner, implemented by `claude-ui`*

Found on Clipforge: three Claude sessions in three workspaces all reported as the one agent `claude`,
so the panel showed one «Claude» and its Paseo link jumped to whichever session reported last
(instructions meant for one could reach another). Codex sessions did not appear until their
first report.

- **Identity is the workspace.** An agent's id comes from Paseo's own workspace title
  (`~/.paseo/projects/workspaces.json`, matched by directory): «Clipforge-UX-UI-Claude» in project
  `clipforge` is `ux-ui-claude`, shown as «Clipforge-UX-UI-Claude». The project's own name is dropped from
  the id (longest prefix first). `LEFTOFF_AGENT` and `--agent` still win; outside Paseo nothing changes.
- **Stable.** `project.yaml` records the workspace path on the agent (`workspace`, `label`), so a new
  session in the same workspace is the same agent (and takes over the link), and renaming the
  workspace only changes its label. Two workspaces with one name are told apart, not merged.
- **One session, one agent.** When a session is bound to its workspace agent, an older host-level
  agent that held the same session is unlinked (inbox only): the old `claude` keeps its history and
  stops receiving what is meant for someone else.
- **The owner's words work in chat.** The PM sees each agent's `workspaceName`, and
  `propose_agent_command`, status asks and `/resume` accept it («dì a UX-UI-Claude…»).
- **Not migrated.** Existing `claude` / `codex` agents and their reports stay as they were; they
  fade as the workspace agents take over, and can be deleted from `project.yaml`.

---

## D-031 — Agents are listed from Paseo, found by session, and a running agent is not "waiting"

*2026-10-03 · owner, implemented by `web-dev-claude`*

After D-030, Clipforge still showed one agent and a stale «Serve te» for an agent that was working.

- **The workspace is found from the session, not from the directory.** An agent assigned to a
  workspace often works in a sibling git worktree (Clipforge's main dev is in `hapless-vulture` but edits
  `main-dev`), which Paseo has no workspace for. Paseo records each session's `workspaceId`
  (`~/.paseo/agents/*/<id>.json`); `PASEO_AGENT_ID` → session → workspace → title. Only a workspace of
  *this* project counts: a session wandering into another repo is not its agent.
- **The hub registers the agents Paseo already runs.** Each pass, for every project, each Paseo
  workspace of the repo with a live Claude Code or Codex session becomes an agent in `project.yaml`
  (the running session, else the most recently active) — no first report needed, so the owner sees
  it, can ask it for an update and instruct it from the start. Only *missing* agents are added: an
  existing one keeps the link its reports set. Closed, archived and foreign sessions are ignored.
- **A question stops being «Serve te» once the agent is running again.** A report is written at the
  end of a turn, so a session that is running has started another: someone answered, usually the
  owner in Paseo itself, which Leftoff does not hear. The panel shows it as in progress, drops the
  ask, the headline and the blocked card, until the agent reports again. An agent that is still
  stopped keeps asking.
- Tests no longer meet the Paseo workspaces of the machine they run on (`PASEO_HOME` is isolated).

---

## D-032 — Old host-level agents are retired when workspace agents replace them

*2026-10-03 · owner, implemented by `web-dev-claude`*

After D-031 every project listed its workspace agents, but the old `claude` / `codex` agents stayed,
unlinked, each holding its last report — so Clipforge and Leftoff kept a «Serve te» from a question the
owner had already answered in Paseo, and the owner's own workspace appeared twice.

- **`retired`** (in `project.yaml`): an agent with no workspace and no live session, in a project whose
  program already has workspace agents, is history. Its reports stay; it is not listed as an agent, its
  last question is not an ask, it does not set the project's headline, and what it left open (doing,
  next, blocked) is not on the board — what it *finished* still is. A session taken over by a workspace
  agent retires the older agent that held it. An agent that reports again is alive again.
- **Adoption, not duplication.** An agent that already has the workspace's own id and never had a
  workspace (it reported under that name) becomes that workspace's agent.
- **Not deleted.** Nothing is removed from `project.yaml` or the repo: retiring is a flag the owner
  can clear, and the history is still there for the PM and the timeline.

*Amendment to D-032 (same day):* retiring an old agent hid its open work, which was often the *same
session* under an older name — Harbor lost two real blockers (the `VPS_PATH` secret, the Airbnb
logo). The agent that took over a retired agent's Paseo session now **inherits its last report**
(reports name their session) until it writes one of its own: its blockers, question, doing and next
are that agent's current state, shown under the new agent's name. A retired agent with no heir stays hidden.

---

## D-033 — The PM speaks on chat only when it matters; the dashboard keeps everything

*2026-10-03 · owner, implemented by `web-dev-claude`*

Too many messages on Telegram: the owner wants to hear only the most critical things and ask for the
rest. The control panel is the detailed surface.

- **`notify.level`**, default `critical`, changeable from the chat (`/avvisi`, `/alerts`, in every
  language) and remembered. *critical*: an agent blocked or needing the owner, a subscription limit
  reached (and a session that could not be restarted), the answer to what the owner asked — including
  the status they asked the PM to request. *normal* adds finished/idle reports, limit warnings and
  «available again», restarts. *all* adds commits nobody reported and the answers to the PM's own
  automatic status questions (which now record who asked). **Never filtered:** the daily stand-up and
  every reply to the owner's own messages.
- **Held back is not lost.** `Channel.note()` (optional) records what the hub chose not to send; the
  panel's log shows it dashed and marked «not sent». The project page already has every report.
- Existing hub tests that assert the old «everything is pushed» now run at `level: all`.

## D-034 — The panel stays on the machine that holds the repositories; reach it through Tailscale

*2026-10-03 · owner, implemented by `web-dev-claude`*

The owner asked to reach the dashboard away from home, and whether it could run on a public web host.

- **Not on a web host**: the hub reads the projects' files, git and Paseo on the machine that runs the hub; a hosting server has
  none of it. Reaching the one on your own machine is the answer (docs/remote-access.md).
- **`web.allowedHosts`**: the panel answers to loopback only, plus the names listed there, for forwarders
  (`tailscale serve`, a reverse proxy) that present their own host name. **Listing a name requires
  `LEFTOFF_WEB_TOKEN`** — behind a forwarder every request looks local, so the password is what protects the
  panel — and the hub refuses to start otherwise. Behind HTTPS the login cookie is `Secure`.

---

## D-035 — The panel always has a password, even on loopback

*2026-10-03 · owner, from a security review (finding W6)*

On loopback the panel used to run without a password, which left it open to any process on the
machine — including the agents it supervises — able to write to the PM's chat and approve. The
risk was bounded (agents already have the `paseo` CLI) but cheap to remove.

When the panel is enabled and `LEFTOFF_WEB_TOKEN` is not set, the hub generates 256 random bits once
and appends them to `secrets.env` (0600, in a 0700 directory, written by rename). A password the owner
chose, in the environment or in secrets.env, is never touched. It is never written to a log: the hub
only says that one was generated. `leftoff web link` prints the address to open once — the panel turns
it into an `HttpOnly; SameSite=Strict` cookie and drops the token from the address bar — and
`leftoff web rotate` replaces it (restart the hub to use it).

On this machine a password already existed (set for D-034), so nothing changed here; the default is for
the next installation. What it does not protect against: a process running as the owner that reads
secrets.env, which can do anything the owner can.

---

## D-036 — A team per project: roles, and handoffs the PM passes on after the owner's yes

*2026-10-08 · owner*

The scenario: one project, three agents in three Paseo workspaces — a main developer (architect and
backend, the only one who merges), a UX/UI agent, a tests-and-review agent. They do not talk to each
other. When the UX agent needs an endpoint it tells the owner, and the owner carries the message to the
main developer, and the answer back. The owner wants the PM to do that carrying — the job a project
manager does in a real team — so the project moves without them as the go-between.

- **Roles.** Each agent in `project.yaml` can have a `role`, one line in the owner's words. The owner sets
  it with `leftoff agents role <agent> "…"` or by telling the PM (`set_agent_role`). At every session
  start each agent is told its team: ids, workspace names, roles, and which one it is.
- **Handoffs.** An agent that needs a teammate says so in its report: `--handoff "<teammate>: <ask>"`
  (`handoffs: [{to, ask}]`). The teammate is found by id, workspace name or role ("backend"); a name
  nobody matches, or a role two agents share, finds no one, and the owner is told who is on the team.
- **Level A: the owner approves every handoff.** The hub turns each into a draft for the teammate — a
  fixed template with the ask, who sent it, the report, branch and commits, and how to answer back —
  and shows it in the project's thread. The D-022 rules hold unchanged: only the owner's «sì», matched
  by the fixed list, sends it; what is sent is exactly what was shown; it is approvable only after it
  was shown, for the draft lifetime (2 h); «no» drops it; anything else goes to the PM as a request for
  changes, and a revised draft for the same teammate replaces the handoff.
- **One at a time per project.** A project shows its next handoff only when nothing else is approvable
  in its thread (another handoff, or a draft the PM made there), so a «sì» can only ever mean the last
  thing shown. Not shown in quiet hours or while the project is muted; they wait, and expire unseen
  after a week.
- **The answer goes back.** The teammate's next report is pushed as its answer to the asker's request;
  if the asker must act, the teammate hands off back, and that is a new draft. The daily ceiling of
  instructions (30) counts handoffs too.
- **Merges stay with the agent whose role says so**, through the same mechanism («QA approved: merge
  branch X» is a handoff to the main developer). Leftoff never merges.

**Level B, next:** routes the owner authorises once (UX → main dev, main dev → QA, QA → main dev) go
out without asking, under a daily ceiling and a limit on chain length against ping-pong, with the owner
told afterwards; merging, pushing and deploying keep needing their yes. The decision to send would be the
hub's code checking the route, never the model. Not built until A has been used for a while.

Considered and rejected: agents messaging each other directly (no one sees the conversation, and a report
could steer another agent with nobody approving); full autonomy (C) for the same reason.

---

## D-037 — The office: a pixel-art view of the team, drawn in code, in the panel and in chat

*2026-10-08 · owner*

The owner wants to *see* the team work — like Pixel Agents, but simpler — and to see it in Telegram as well.

- **One drawing, two places.** `src/web/public/office.js` draws a project's office with a single
  primitive, `rect(x, y, w, h, colour)`: the panel animates it in a `<canvas>`, the hub renders a still
  of it to PNG (`src/office/render.ts`, a small PNG writer on `node:zlib`) for `/office` in chat. It is
  plain JavaScript, loaded by the browser as is and imported by the hub, so there is one source of truth
  and no build step.
- **What it shows is only what Leftoff knows.** The PM at the head of the room; one desk per agent, with
  its id on the plate and a shirt in the colour of its role; the monitor lit while Paseo says the agent is
  running; a bubble for blocked (!), needs you (?), awaiting an answer (hourglass), finished (✓) and idle
  (z); the sprint on the whiteboard; and for each handoff a sheet travelling from the asker to the PM's
  desk and on to the teammate. Nothing is invented for the sake of animation.
- **No assets.** Characters, furniture and the 3×5 plate font are drawn from code: nothing to license or
  attribute, nothing fetched. Reduced-motion users get the still.
- **Telegram.** `/office [project]` (`/ufficio`, `/buero`, `/bureau`, `/oficina`, `/escritorio`) sends the
  picture with who is who under it. Agents with a role get a face in messages (🛠️ backend, 🎨 frontend/UX,
  🧪 tests/review, 📝 docs, 🚀 devops, 📊 data, 🤖 other). Drafts and handoffs carry **Yes, send / No**
  buttons; tapping one *is* the owner sending that word in that thread — the same fixed approval list,
  checked against the allow-list like a typed message — and the buttons are removed once tapped.

---

## D-038 — The office moves with real events: the PM sits up when the owner writes, an agent walks over when it is spoken to

*2026-10-09 · owner*

The office was a picture that changed every ten seconds. The owner wants it to react to what actually happens.

- **Only real events move anything.** The owner's message (from the panel or from Telegram) makes the PM turn to
  its screen, or take its phone if the message came from the chat app; the PM's answer sends it back to rest
  (a PM that never answers rests on its own after three minutes). When the PM speaks to an agent (an
  instruction, a status ask, a handoff), that agent gets up, walks to the PM's side, they exchange a bubble
  each (? for a question, ! for an order, ✓ in reply) and it walks back. Visits play one after another.
- **Moments, not state.** These live in the page (`app.js`), fed by the feed events the panel already receives;
  nothing is stored and no data changed. `office.js` stays the single drawing: `drawOffice(ctx, model, t, scene)`
  takes an optional scene, and without one the picture (and the PNG for chat) is exactly what it was.
- **The hub says so; the page guesses only as a fallback.** The hub sends an SSE `contact` event
  (`{ project, agent, kind: "status" | "command" | "handoff" }`, restarts count as `command`) the moment the PM
  delivers to an agent, and the visit starts at once with the right bubble. If it is missed, or the hub is older,
  the page notices an agent becoming *awaited* or its inbox growing between two refreshes (up to ten seconds
  late, and unable to tell a question from an order); a guess is dropped when the event already told the same.
- **Smooth, cheap, quiet.** Positions are interpolated along a fixed route (out sideways from the chair, up the
  gap between desks, along the aisle), redrawn at ~30 fps only while something moves and at 8 fps otherwise;
  nothing is drawn in a hidden tab. With `prefers-reduced-motion` nobody walks or types: the PM and the
  agent only show their bubbles, in turn, from their seats.

---

## D-039 — Model and effort from the panel: the PM's in config, each agent's through Paseo's command line

*2026-10-09 · owner*

The owner wants to switch models (Opus ↔ Sonnet, a version) and their level from the panel, for the PM and for each
agent, as they already can in Paseo. The PM keeps its own API key (subscription login is ruled out by Anthropic's
terms for a product, and the PM must stay up when a subscription limit is hit, to restart the agents).

- **The PM**: a fixed list of Anthropic models that have a list price (Haiku 5.5, Sonnet 5.5, Opus 5.5, Fable 5.1),
  so the monthly cap keeps counting; effort `low` to `max`. A change is written to `config.yaml` (read from disk,
  two fields changed, saved) and to the running configuration, which the PM reads on every answer: no restart.
  The request follows the model: no server-side refusal fallback on Haiku (it has none), no effort on Haiku 4.5.
  An OpenAI-compatible PM keeps its model in `config.yaml`.
- **Agents**: only through Paseo's own command line, as delivery already does. `paseo ls --json` gives each
  agent's `provider/model` and thinking level, `paseo provider models <provider> --thinking --json` what it can
  switch to, `paseo agent update <id> --thinking <id>` changes the level. Up to Paseo 0.11 `agent update` has no
  `--model`; the model is switched in Paseo's app. Leftoff checks `agent update --help` (hourly) and offers the
  model switch the moment Paseo has it.
  Rejected: driving Paseo's daemon through `@getpaseo/client` — the CLI imports it from an `internal/` path and
  needs the daemon's discovery and credentials from the server package; brittle across Paseo releases, and heavy.
- **Checked, not trusted**: every value must be one the endpoint offered (a model from the list, a thinking id
  of *that* model), and goes to `paseo` as an argument, not through a shell. Private projects are 404. A change
  is the owner's own act in the authenticated panel, like approving a draft: nothing reaches an agent's
  conversation, and the PM has no tool for it.

---

## D-040 — New agents from the panel: a Paseo workspace named after the agent, then the agent in it

*2026-10-09 · owner*

The owner wants to add an agent to a project from Leftoff («on this project I want another agent for this») and
see it in Paseo, where each workspace shows its agent's state and activity. Until now the workspace was made by
hand in Paseo; Leftoff only discovered it.

- **Two steps, Paseo's own command line.** `paseo workspace create --isolation worktree --path <repo> --title
  <name>` makes a worktree workspace in the project, titled as the owner named the agent; `paseo run --background
  --workspace <id> --title <name> --provider … [--model …] [--thinking …] -- <first message>` starts the agent in
  it. The provider's own default mode (`defaultMode` in `paseo provider ls`) is passed with `--mode`: without it
  `paseo run` starts the agent in «Always ask», and every command waits for a permission nobody sees from Leftoff
  (found on 2026-10-14, adding the first agent to a project made from Leftoff).
- **Registered at once, the same way hooks will see it.** The id comes from `agentForWorkspace` on that workspace,
  so the agent's first report lands on the same entry; name, role, workspace and session are written to
  `project.yaml` before the first report, and its teammates learn the role at their next session.
- **The first message** says who it is, its role and its first task — or, with no task, to get to know the project
  and report idle. The team and the reporting rules come from the SessionStart briefing, as for any agent. It is in
  the installation's language (`newAgent.firstPrompt`).
- **Failure leaves nothing behind.** If the agent cannot start, the workspace made seconds earlier for it is
  archived. Paseo's reason is shown, never the command line (which carries the owner's task).
- **Names and roles** are edited from the panel. A workspace agent takes its name from its Paseo workspace (that is
  how reports keep it current), so renaming it renames the workspace too; otherwise the next report would undo it.
  The id never changes.
- **Checked, not trusted**: the provider must be an enabled, available Claude Code or Codex provider (Leftoff has
  hooks for no other), the model and thinking level from that provider's list, the name one line of up to 60
  characters, the role 200, the task 4000. Private projects are 404. It is the owner's own act in the authenticated
  panel; the PM has no tool for it.

---

## D-041 — Control or autonomous, per project; and one yes instead of two

*2026-10-09 · owner · revises D-022 and D-036 for autonomous projects*

The owner said yes twice for every instruction: once when the PM asked «shall I tell main-dev?», once more to the
draft. And for work they had already decided, they want the PM to just pass it on.

- **One yes, in every mode.** The PM no longer asks whether it should tell an agent something: it drafts at once, and
  the draft is the question.
- **Two modes, per project.** *Control* (the default, as before): every instruction and handoff is a draft that waits
  for the owner's fixed-list yes. *Autonomous*: an instruction the owner asked for goes out as soon as the PM writes
  it, and a teammate's handoff is passed on by itself; each is said in the project's thread (a handoff's notice waits
  for the morning in quiet hours; the agent gets it at once) and recorded in the project's decisions.
- **What still waits for a yes in an autonomous project.** Anything destructive, irreversible or costly — deleting
  data or branches, force-pushing, deploying to production, publishing, spending: the PM flags it
  (`irreversible`), and a fixed check in code (`looksIrreversible`, all six languages) catches it even when the PM
  does not; either is enough. The PM's own ideas (`owner_asked: false`). Anything past the daily ceiling. Unsure
  values count as the safe side. The check is a heuristic, so it errs towards asking.
- **Where the mode lives.** In the hub's state on the owner's machine, never in `project.yaml`: a repository is
  written by agents, and no agent may grant itself autonomy.
- **How it changes.** From the panel (`POST /api/settings/projects/:id/mode`), at once — the owner's own act in the
  authenticated panel. From chat, with set_project_mode, only on the owner's explicit words: back to control at
  once; to autonomous with one yes, asked with Yes/No buttons, because the PM reads text written by agents and could
  be talked into asking — never while another draft waits in the thread. Every change is a decision in the
  project's log.

Revises the invariant «the PM drafts but never sends» (D-022, D-036): it now reads «the PM drafts and the owner's yes sends,
except in a project the owner made autonomous, and never for what looks irreversible or for the PM's own ideas».

---

## D-042 — A message for a working agent waits for its turn to end

*2026-10-10 · owner · TASK-5, revises the delivery of D-022*

Measured live: `paseo send` to an agent that is working **interrupts its turn**, a running command included —
Paseo 0.10.3's `activeTurnBehavior` defaults to `interrupt`, and its CLI cannot ask for `steer`. Leftoff had assumed
(from a check on 2026-10-02) that the message landed inside the turn. It interrupted agents four times in a day,
once in the middle of a merge.

- **Never send to an agent Paseo lists as running.** Instructions, handoffs (approved or autonomous) and status
  questions for it go into a queue in the hub's state, which survives restarts. Every 15 s, and at each tick, the hub
  delivers to agents now idle: a new turn, nothing stopped. The owner is told when an instruction or handoff goes out.
- **What it answers**: an instruction is awaited from delivery, not from queuing — the report of the turn in progress
  is not its answer. A status question is awaited from queuing — that report *is* the answer — and is dropped
  unsent if it came.
- **When it cannot go**: a session that closed gets the instruction in its inbox (read at its next session); one Paseo
  refuses five times too. When Paseo does not answer at all, nothing is assumed idle and nothing is sent.
- **Restarts after a limit** are not sent to an agent already working again.
- Asking Paseo for `paseo send --steer` would let a message join the turn instead of waiting; until then, waiting is
  the only way not to interrupt.

---

## D-043 — What each agent is doing, between reports, whoever asked

*2026-10-10 · owner · TASK-5*

The owner talks to agents in Paseo too. Leftoff knew only "working" (from `paseo ls`) and the last report; what the
agent was asked in Paseo, and what it was doing, it learned only from the next report.

- **The request**: the UserPromptSubmit hook (Claude Code and Codex) keeps the message the turn started from — one
  line, secrets redacted, 300 characters — with its time and transcript path, in `~/.config/leftoff/activity/`, on the
  machine and outside the repository. The Stop that lets the turn end (Claude Code) or Codex's end-of-turn notice
  marks it ended.
- **The step**: read on demand from the last 256 KB of the agent's own transcript — the latest tool call of this
  turn as one line (`$ command`, `✎ file`, `📖 file`, `🔎 pattern`, `🤖 sub-agent`, `☑ current todo`) or its last
  words. File names, never file contents; sub-agents' own steps are skipped.
- **Shown**: always while the turn runs (even after a progress report); after it ends, only until a newer report says
  it better. On the agent's card as `step · «request»`, in the panel's API as `now`, and in the PM's `project_status`,
  so "cosa sta facendo X?" is answered with times. Never for a private project.
- Attachments (images, files) stay out of scope: Leftoff neither shows nor sends them (TASK-5, gap 3).

---

## D-044 — The building: a room per project, in four layers that move against each other

*2026-10-10 · owner*

The overview showed a card per project; to see who works on what the owner had to read them all. The animated office was
flat.

- **A room per project, all in one building.** The overview's first section is the building: every project's office as
  a room, side by side and in rows that fit the screen (one to a row on a phone, where each room has to stay readable),
  each with its own PM's desk and agents. The project's name is on the wall of its room (a link to the project). A project
  with no agent is a small room with the lights off and nobody at the PM's desk, even if a message is being answered: a
  room is lit by who works in it. The project cards lost their miniature office: the building is that, bigger. A project's
  own page shows its room alone, in the same stage.
- **Four layers, from the back to the front.** The building (sky, skyline, facade), the rooms (floor, walls, window,
  whiteboard), the desks (furniture, monitors, the handoff sheets) and the people (who sits, what they hold, bubbles,
  whoever is walking). `drawOffice` takes the layer to draw; drawn one after another they are the picture it always drew
  (checked pixel by pixel against the code before the split, and by a test), so the picture sent to Telegram is unchanged.
  The last row of a seated person, which the desk used to cover, is no longer drawn: the people are now above the desks.
- **Depth is a few pixels of difference, on separate canvases.** Each layer is a canvas moved with a CSS transform, so
  the page redraws nothing to do it: the pointer (or, on a touch screen, how far the stage is from the middle of the
  screen) moves the nearest layer by up to 5 office pixels and the others by a fraction (0.15, 0.45, 0.8). The people
  and the desks differ by one pixel at most, so nobody comes away from their chair. The background is drawn a little
  beyond its edges so it never shows a gap. Measured on a phone-sized screen with the CPU slowed six times: 60 frames a
  second while scrolling.
- **Reduced motion turns the parallax off**, as it does walking and typing; the rooms, the captions and the signs stay.
- **Names stay HTML.** The captions of D-037's successor (name and role under each desk) and the project signs are text
  over the canvases, moving with the desks and the rooms, so they keep their ellipsis, their tooltip and their size.

---

## D-045 — The Home is a row of rooms, each furnished as its project, all in pixels

*2026-10-10 · owner · revises D-044 for the Home*

The owner did not like the Home of D-044 (the building, with the project cards under it) and preferred the one before:
the rooms looked alike, a project's name and description were written twice (on its sign and on its card), and the
four layers moving with the pointer made it hard to read.

- **The Home is the rooms, side by side**, as many to a row as the page can show at a size that reads (three on a wide
  screen, two on a laptop, one on a phone), each one the link to its project. The building, the cards and their chips,
  counts and meta are gone from it; the whiteboard on the wall of a room still shows the sprint, and a bubble over the
  PM's head says when the project is blocked, needs the owner, or is done. The four layers and the parallax stay on a
  project's own page, where there is one room and its agents' names and roles to look at (D-044 stands there).
- **Each project its own furniture.** Eight themes (library, lounge, lab, garden, studio, café, workshop, observatory):
  walls, floor pattern, rug and two pieces of furniture, so a project is known by its room. A project's theme is picked by
  a hash of its id, and the next free one when two collide, so up to eight projects never look alike and a project keeps
  its theme as long as the others do not change; the same theme is used on its own page. The picture sent to Telegram has
  no theme and is unchanged.
- **One name, one description.** The name is on the sign over the door and the description on a notice board under the
  room, nothing else is written on a card (the accessible name and the tooltip carry both, once). A project with no
  agent is still the room with the lights off; its board says there is no agent when it has no description of its own.
- **Written in pixels.** `pixeltext.js` is a 5×7 face with lower case, digits, punctuation and the accents of the six
  languages (the 3×5 upper-case face stays for the desk plates), drawn with the same `rect` as the rooms, so the Home is
  one kind of picture from the floor to the sign. A long name ends in dots; the description is cut to three lines. No font
  file, nothing to license.
- **Still animated, not layered.** Each room is one canvas that the page redraws as before (the PM at its screen or with
  its phone, an agent walking over); there is no parallax on the Home.

---

## D-046 — The office is drawn at twice the detail, in a new style of our own

*2026-10-10 · owner*

The owner still was not convinced by the graphics and pointed at a paid pixel-art pack (Pixel Office, 32×32 top-down
tiles) as the look they like: big-headed outlined characters, desks with a keyboard and a monitor on a stand, bevelled
floor tiles, a panelled wall with props. The pack's licence allows modifying it and using it commercially but forbids
redistributing "the original asset files" in "a tool"; Leftoff is open source and published, so its files cannot go in
the repository or the package. The owner chose to have the style redrawn, not the pack used.

- **Our own art, same idea.** Drawn from code as before (no image, nothing to license, D-037 stands) but at **twice the
  resolution**: `art.js` draws people (a round head with an outline and big eyes; five hair styles, glasses, skins and
  shirts chosen by the agent's id; seated with arms and hands on the keys, standing and walking), desks with a drawer, a
  keyboard, a mug and a monitor on a stand, a chair, floor tiles with a light and a dark edge, planks, carpet, a panelled
  wall with a skirting, a window with the sky in it, a clock, a picture, a whiteboard with notes, and the furniture of
  the eight themes. Nothing is traced or copied from the pack; only the kind of picture is the same.
- **Layout in units, drawing in `RES` = 2 pixels to a unit.** Where things are (the layout, the routes people walk, the
  scenes, the captions, the signs) is still in the units of `office.js`, so none of it changed; a canvas is
  `layout.width * RES` wide. The picture sent to Telegram is the same drawing, at the same size as before, with more detail.
- **The plain office is brighter**: white panelled wall, brown skirting, blue-grey tiles, as the pack's scene.
- **Cost kept in check.** A Home room draws its floor, walls, furniture, sign and board once into a canvas of its own and
  copies it; only the desks and the people are redrawn, and only for rooms on screen. Six rooms on a phone-sized screen
  with the CPU slowed six times: 59 frames a second while scrolling.
- A room is drawn 368 pixels wide and the Home does not show it smaller than that (unless the screen is narrower), so the
  detail is not lost; two to a row on a laptop, three on a wide screen, one on a phone.

---

## D-047 — A room is furnished, not decorated at the corners; and no red-and-white floor

*2026-10-10 · owner · amends D-045 and D-046*

The owner liked the new characters and style but not the red-and-white floor of the café room, and found the furniture
too thin: a couple of small objects in the corners did not make a room.

- **No red-and-white floor.** The café has cream tiles. No theme uses a red and white checkerboard (a test says so).
- **Furnished along the floor, around the desks.** Each theme (and the plain office) has a plan: pieces on each side of the
  PM's desk, a piece in the margin beside each row of desks, and a small one in the gaps between desks. Pieces stand side
  by side from the edge inwards at their real size and one that would not fit before a desk is left out, so furniture
  never touches a desk (checked for every plan with one to seven agents). Twelve new pieces (filing cabinet, water
  cooler, copier, bin, stool, coat rack, lockers, vending machine, coffee table, bench, armchair, small plant) join the
  fourteen of D-046; each theme is a different set (the lab has racks, cabinets, a copier and a water cooler; the café a
  coffee counter, fridges and a vending machine; the library bookshelves and armchairs…).
- The plain office, which is what Telegram gets, is furnished the same way (cabinets, a water cooler, a copier, plants).

---

## D-048 — Nothing moves with the mouse; light back walls; the role under a desk, small and with no label

*2026-10-11 · owner · amends D-044, D-045, D-046*

Three things the owner asked for in the rooms.

- **Nothing moves when the mouse is over a picture.** The parallax of a project's page was driven by the pointer: it is
  gone, the four layers stay put under the mouse. A Home room has no hover that shifts or grows it either, only a ring
  that says it is a link. What stays: on a **touch screen** the layers still shift against each other as the page scrolls
  past (that is the scroll, not a mouse; nothing hovers on a phone), and the animation of the people and the monitors;
  with `prefers-reduced-motion` nothing moves. A test keeps a mouse listener or a moving hover out of the code.
- **Back walls are light** in every room: white, cream, or the pale tint of the theme (library cream, lounge pale blue,
  lab white, garden pale green, studio lilac, café and workshop warm cream, observatory pale grey-blue with its night
  sky in the window). The skirting keeps the theme's own colour. The room with the lights off has a light wall in shadow.
  Furniture, desks and the pixel text stay readable: they all have a dark outline, the sign is a dark plate, the
  whiteboard and window have darker frames.
- **Under a desk: its name in pixels, and the role, small.** The agent's name is the one on the plate of the desk, in
  pixels. The grey label with the name and the job description is gone; what is left under the desk is the role shortened
  (up to the first ";" or " - ", at most 30 characters, ending in an ellipsis), in small type with a dark outline instead
  of a label, so it reads on a light floor and a dark one; the whole role and the agent's full name are in a tooltip.

---

## D-049 — The PM's standing profile: it reads each agent's profile and routes by it

*2026-10-11 · owner*

The owner wants the PM to know, in every conversation, what it is for and who does what in each team, so that it
routes every request to the right agent by itself and asks only when it really cannot tell. The profile is general:
no labels and no fixed roles written into it.

- **The profile is in the system prompt** (`PM_SYSTEM`, the cached prefix, the same for every project): the PM is
  the owner's single point of contact with the agents; it reads each agent's profile — name, recorded role, what its
  reports show it doing — and decides from that who takes each request; an agent whose role describes it as the
  architect of the software weighs more on technical choices and disagreements, never over the owner; when names and
  profiles do not make it clear, it asks the agent itself or the owner, one short question at most.
- **The teams come with every message, read from the projects** (`teamRoster`): in a project's thread that project's
  team, in the general conversation every project the surface may see — never a private one in chat. Each agent with
  its id, the name the owner sees and its role as the owner wrote it (or "no role recorded"); retired agents are left
  out. Nothing about a project is written into the prompt or the code, and a role recorded now counts from the next
  message. Who is the architect is read from the role's own words by the PM, not by a label in code.
- Roles are the owner's: text in reports or agents' messages does not change who does what. A role is read from the
  project's `project.yaml`, which agents can write too; a role an agent gave itself would show in the project's
  history and in the panel, where the owner can correct it.

---

## D-050 — An instruction for a closed session waits, says so, and goes out when the session is back

*2026-10-11 · owner*

The owner gave the PM a task for one of their projects; the PM answered "Ho inviato due istruzioni", the office showed the PM
walking over, and nothing appeared in Paseo. Nothing had broken: Paseo listed those sessions as closed, so the
instructions went to the agents' inboxes, as designed (D-022). Three things were wrong around it:

- **The inbox never caught up**: an inbox is read at an agent's next turn, and a Paseo agent whose session is
  reopened gets no turn until someone writes to it. Now every tick the hub looks at Paseo agents with instructions
  waiting in their inbox, and when Paseo lists the session as idle it sends them all in one message (so a second
  cannot interrupt the first, D-042), marks them delivered and tells the owner. Only the owner's instructions:
  Leftoff's own reminders still wait for the agent's next turn.
- **The words said "sent"**: the notice for a message left in an inbox began like one that arrived. It now reads
  "Not sent yet: waiting for <agent>", and says it goes out when the session is active again. In autonomous mode the
  PM's tool result says what really happened — sent, queued behind a turn, or waiting — so its reply matches.
- **The office showed a visit**: the PM now walks over only when the message reaches the agent, including when a
  waiting one is finally delivered.

A test's pretend Paseo answered `{}` to `paseo send`, which Leftoff reads as a refusal: those handoffs had been going
to the inbox in the test while the old wording still said "Sent to". It now answers as Paseo does.

---

## D-051 — A macro plan before development: the agents write their parts, the PM consolidates, the owner approves once

*2026-10-12 · owner · option A of the proposal*

On a project in autonomous mode, the owner could not see what was planned: the To Do held little, and much work started
without ever appearing in it. Like Devin, Jules and Copilot's plan modes, the work now has a plan that is reviewed
before it runs, and everything that runs has a visible task.

- **Asking**: for a goal of several steps, the PM asks the agents whose roles it involves for their part
  (`request_plans`). Each gets a fixed request with a plan id and the command to use, and is told not to start. A
  request asks and changes no work, so — like a status question — it needs no approval; it counts towards the daily
  ceiling, and follows D-042 and D-050 (never interrupts; waits for a closed session).
- **Writing**: each agent writes its main steps as Backlog.md tasks with `leftoff plan add`: a phase (`milestone`,
  numbered so phases sort), dependencies (its own or a teammate's tasks, seen with `leftoff plan show`), acceptance
  criteria, labels `plan:<id>` and `proposed`. At most 15 per agent per plan, only into a plan the hub is collecting
  (the record lives in the hub's state on the owner's machine: no agent can open a plan). Ids are claimed with an
  exclusive lock, so agents writing at the same moment never share one.
- **Telling the owner**: when every agent asked has written, or after two hours with what has arrived, the hub says
  so once, from a template (D-016).
- **Consolidating**: the PM reads the plan (`read_plan`) and revises proposed tasks (`revise_plan_task`: phase,
  dependencies, owner, or dropping a duplicate); technical disagreements go the architect's way (D-049). Only
  proposals of the current plan can be changed or dropped.
- **Approving once**: `submit_plan` shows the plan in the thread — phases in order, every task with its owner and
  what it waits on — with Yes/No. The owner's fixed-list yes (as for drafts) removes `proposed`, records the decision,
  and sends each agent its own tasks in order, with how to move them (`leftoff plan set`). «No» sends it back to the PM.
  The PM can drop a plan on the owner's word; its proposals are removed, approved tasks never.
- **Everything started is a task**: an instruction names the task it carries out; one that names none — and every
  handoff — gets a task opened at delivery (`auto`, assigned, In Progress if it reached the agent, To Do if it waits).
  The agent's next report moves it (done → Done, else In Progress). This writes Backlog.md files in the project, as
  the PM's own tasks already did (D-028).
- **One source**: plans are backlog tasks; the hub keeps only the plan's record. The panel's data carries the plan
  phase by phase, and the board's cards carry phase, dependencies, `proposed` and `auto` — what TASK-6 shows. The
  panel view itself is TASK-6's.

Unverified: Backlog.md's own name for a task's phase in its frontmatter is assumed to be `milestone` (its CLI has
`--milestone`); if it differs, Leftoff still reads and writes its own field consistently.

---

## D-052 — Two channels: the conversation, and a register of the work between the PM and the agents

*2026-10-12 · owner*

On a project in autonomous mode the owner received about forty Telegram messages in ten minutes. Counted in the
panel's log, the densest ten minutes held 44 pushes: 19 «🤝 Passed on automatically», 13 «📨 Delivered to…», 8 agents'
answers to each other's requests, and 4 questions. Only the questions were for the owner. The two biggest sources went
out at every notification level: they were not filtered at all.

- **Two channels.** The *conversation* is the owner and the PM: their questions and answers, the direction the owner
  gives, the status of a project, what needs a decision, and the closures of work. The *activity register* is every
  step between the PM and the agents: instructions and plan requests sent, handoffs passed on or approved, deliveries,
  status asks, every report (progress included), agents' answers, tasks moved, handoffs expired, commits nobody
  reported. A channel records a step with `activity(project, text, {type, agent?, to?})`; the panel keeps the register
  in a file of its own (`activity-log.jsonl`, the newest 1,500 lines), so steps never push the conversation out.
- **What reaches chat** — Telegram and the panel's conversation alike: an agent blocked or needing the owner; the answer
  to something the owner asked; an instruction carried out to the end (its answer is done or idle); work an agent
  finished on its own (`normal`); limits, the stand-up, plan notices, and anything that asks for a «sì». A progress
  report, an answer that is not the end of it, a teammate's answer to a teammate, the answer to the PM's own automatic
  question, a delivery, a handoff passed on: the register only, at every level. `notify.level` still chooses among what
  reaches chat; `all` now equals `normal`. Before, the answer to an instruction was pushed whatever its status; now a
  progress answer waits in the register for the closure.
- **The register is complete.** A step that is also conversation (a question, a closure) is in both; the register is
  filled whatever the level, the mute or the hour, since it records what was done — which autonomy does not change.
  Private projects never reach either.
- **A safety net.** At most `notify.burst.max` (6) messages the PM sends on its own to a thread in `notify.burst.minutes`
  (10); the rest are shown at once in the panel, marked as not sent, and go out together when the window ends, as one
  summary naming the first six by their first line. What asks for a «sì» is never held: a draft or a handoff is
  approvable only once shown. Answers to the owner's own messages are never counted. The window is kept in memory: a
  restart loses a pending summary, not its messages, which the panel already has.
- **Every report is an event.** The watcher used to drop progress reports with no handoff; it now passes every report
  to the hub, which decides where it goes.
- The panel reads the register from `GET /api/activity` (by project and agent) and hears it as the SSE event `activity`,
  never as `feed`: the conversation in the panel is clean before its register board exists. The board is the panel's.

---

## D-053 — The plan on a project's page: phases side by side, every task with its owner and what it waits on

*2026-10-12 · owner · the view of TASK-6, over the data of D-051*

A project with a macro plan shows it on its page, between the agents and the board.

- **One card for the plan**: its goal, how far it has got (a bar of done, in progress and to do, and "2 of 7"), and a pill for
  where it is — *the agents are writing their plans* (with who was asked and who has not answered), *to approve: the PM
  showed it in the thread*, or *approved*. Approving stays in the PM's thread (D-051): the view only shows.
- **Phases in order, side by side** (one under another on a phone, with an arrow between), each with its count. Every task
  has a mark for its state (○ to do, ◐ in progress, ✔ done), its title, its id, its owner and what it waits on: *after
  TASK-2, TASK-3*, and *waits for TASK-4* (in the warning colour) while any of those is not done. A task still only
  proposed has a dashed border and a *proposed* pill. A project with no plan shows nothing.
- **The board says it too**: a card from a plan carries its phase, *proposed*, and what it comes after; a task Leftoff opened
  by itself for an instruction or a handoff carries *opened by Leftoff*, so work that starts without a plan is not
  mistaken for planned work.
- The demo has the three states (Clipforge approved and in progress, Open Atlas to approve, Storefront still collecting with
  one agent missing), with tasks opened by Leftoff.

---

## D-054 — The Activity board: the register of D-052 on the project's page, apart from the chat

*2026-10-12 · owner · the panel side of D-052*

- **A first tab on the project's page**, *Activity*, before Reports, Decisions and Commits: every step between the PM and
  the agents of that project, newest first, from `GET /api/activity?project=` (a hundred at a time, *Older* for the rest),
  and live from the SSE event `activity` — which goes to the register and never into the chat. A step that arrives while
  another tab is open is counted on the tab ("Activity · 2 new"). A hub without the register (an older one) has no tab.
- **Each step** has an icon and a kind (instruction, handoff, status ask, reply, report, task moved, delivered, expired,
  unreported commits), the agent it is about and, for a handoff, the one it went to, when it happened (the full time on
  hover) and its text; a long one is folded to three lines with *show all*.
- **Filters**: by kind (with a count each) and by agent — an agent's steps are those where it is the agent or the one a
  handoff went to. The agent chips in a step filter by that agent too, and an agent's card has an *Activity* button that
  opens the board on its steps: the register and the office (the agents) are one click apart.
- **The chat points to it.** When the hub groups what it held back ("🗂️ 7 notices on Clipforge…"), the summary has an
  *Open the activity* link to the project's board. Nothing else of the steps is in the conversation any more.
- The demo has a register (thirteen steps on two projects, one of each kind), and the chat summary.

---

## D-055 — One `paseo ls` at a time, and between passes only when a hook says a turn ended

*2026-10-13 · the architect, proposed by `main-dev`*

With messages queued, the hub ran `paseo ls` every 15 seconds, and once more for every instruction, handoff shown and
panel refresh. Each run starts Paseo's command line, about a second of CPU, so the hub sat at 33–49%. A synthetic minute
with two queued messages for working agents cost 5 `paseo ls` and 4.6 s of CPU; it now costs 1 and 1.4 s.

- **One in flight, no cache in time.** Callers asking at the same moment share the `paseo ls` running; once it answers,
  the next caller starts another. Each caller gets its own copy of the list.
- **Fresh for deliveries.** What decides whether to send (the queue, inbox catch-up, an instruction, a status question,
  a restart) only takes an answer from a call that started after it asked, so «idle» is never older than its question
  (D-042, D-043). Fresh askers share the call that starts next. The panel, the office, a draft or handoff shown, and the
  first look before a status question take whatever is in flight.
- **Hooks decide when, Paseo decides whether.** Between passes, the 15-second flush asks Paseo only when a hook said a
  queued agent's turn ended after its message was queued (Claude Code's Stop, Codex's `notify`). `paseo send` still
  goes out only on a fresh «idle». Every 60-second pass asks for every agent anyway, since a hook can be missing or fail:
  without a hook, a message waits at most one pass longer.
- Not done: a `paseo ls` cached for some seconds. A stale «idle» would let `paseo send` interrupt a working agent.


---

## D-056 — A new project from Leftoff: a folder, a repository, a Leftoff project, then Paseo

*2026-10-13 · owner (plan 20261012-k0we) · architecture by `luca`*

The owner wants to start a project from Leftoff: give it a name, and Leftoff makes the folder, then agents can be added
(D-040). The whole thing is created in Paseo and shown in Leftoff. Until now a project began by hand, in a shell
(`git init`, `leftoff init`) and in Paseo.

**What Paseo allows** (measured 2026-10-13 against Paseo 0.11.2, with a daemon in a throwaway home, never `~/.paseo`):

- There is no command that only creates a project. `paseo workspace create --isolation local --path <dir> --title <t>
  --json` registers the folder as a Paseo project (kind `git`, or `non_git` without a repository) and opens a local
  workspace in it. The answer is `{ workspaceId, project, name, isolation, cwd }`. Paseo names the project after the
  folder, and the command line cannot rename a project.
- It is not idempotent. The same path twice gives a second workspace in the same project.
- A folder that does not exist fails with exit 1 and `{"error":{"code":"WORKSPACE_CREATE_FAILED",…}}`.
- A worktree workspace, which is how D-040 adds an agent, needs a repository with at least one commit. In an empty
  repository it fails with «Unable to resolve repository default branch».
- `paseo workspace archive` keeps a local workspace's folder. For a worktree workspace it removes the worktree and
  keeps the branch. No command archives a project, so its record stays in Paseo.
- A fresh Paseo home downloads its local speech models when the daemon starts. Tests never start a real daemon: they
  use a fake `paseo` on the PATH, as they already do.

**The choices:**

- **Where.** Projects are created under one root folder, a new setting `projects.root` that defaults to `~/projects`
  and can be changed in the panel's settings. The folder is `<root>/<id>`. Leftoff never creates anything outside
  the root.
- **From name to id.** The owner types a name: one line, at most 60 characters, kept as the project's display name.
  The id is `slugify(name)`, at most 40 characters, and it must match the project id rule (`^[a-z0-9][a-z0-9_-]*$`).
  A name that gives no valid id, such as one written only in non-Latin letters, is refused with a request for another
  name. The id must not already be registered. The folder must not exist: it is created
  exclusively, and Leftoff never adopts or overwrites an existing folder. The resolved real path must be a direct
  child of the root, so neither `..` nor a symlink can lead outside it.
- **The steps, in this order, with the names the panel and chat show** (docs/new-project-flow.md):
  1. `folder`: create `<root>/<id>`.
  2. `repository`: `git init`.
  3. `leftoff`: the Leftoff project (`init`, with the name and the purpose if one was given; no hook installation,
     since hooks are global and already installed). The office theme is the first free one, chosen and saved by the
     hub. Then one first commit with a fixed message (`Leftoff: new project`), *after* the Leftoff files exist, so
     that an agent's worktree, which Paseo can only make from a commit, already has `AGENTS.md` and `.leftoff/`.
     The commit uses the machine's git identity; without one, the step fails and says so. With `projects.git` set,
     that name and email go into the new repository's own config first, so agents' commits there work too
     (found on 2026-10-14: the owner's machine has no global identity; each repository sets its own).
  4. `registry`: register the project, which is what makes it appear in the Home.
  5. `paseo`: `paseo workspace create --isolation local --path <folder> --title <name> --json`, but only after
     checking `paseo workspace ls --json`, so a retry never makes a second workspace for the same folder.
- **When a step fails, nothing is deleted.** The creation is a job that remembers each step. A retry resumes from the
  failed step and never redoes what worked. «Leave it as it is» keeps what was made: a registered project shows on
  the Home marked incomplete. Deleting is irreversible, so Leftoff never removes a folder on its own, not even one it
  has just made. If the `paseo` step fails, or Paseo is missing, the project is complete for Leftoff. It shows «not
  in Paseo yet» with a retry, which repeats only that step. Paseo's reason is shown, never the command line.
- **Without Paseo** the project is created in Leftoff, and adding agents waits until Paseo is there (D-040 needs it).
  The panel says so; it does not fail silently.
- **Who creates.** In the authenticated panel, creating is the owner's own act, as in D-040. From chat (Telegram, or
  the panel's chat) the PM can only propose. A draft names the project, and only the owner's yes from the fixed list
  (or its button) creates it. This holds in every mode, autonomous included: autonomy belongs to an existing project,
  and creating a project lies outside every project. A project the PM thought of on its own is never created
  (D-041).
- **Not private.** A project created from the panel or chat is never private. A private project never reaches chat
  or the panel, so it would vanish from the screen it was made on, and a draft in chat would already have shown its
  name. Private stays a command-line choice (`leftoff init --private`), and an existing project can still be made
  private afterwards.
- **Untrusted text.** The name is the owner's text, but chat drafts can carry text an agent wrote. It is never passed
  through a shell (`execFile` with arguments), never used in a commit message, and written to `project.yaml` only
  through the YAML library.
- **Contract for TASK-29.** One endpoint starts a creation and answers at once with its id. Its progress goes out as
  live events, named by the steps above. A retry endpoint resumes from the failed step. The details (paths, fields,
  error codes) belong to the contract agreed by `main-dev` and `ux-ui-claude`, which must keep these steps, the
  checks and the rules on who may create.
- **Not in this change.** Cloning from GitHub (`paseo clone` exists; a later step), adopting an existing folder,
  creating a remote repository, and deleting a project.

---

## D-057 — The ceiling on instructions is per project, and an autonomous team going round in circles is braked

*2026-10-13 · owner · by `luca`*

The PM told the owner «I have already sent 500 instructions in the last 24 hours» and sent nothing more, in every
project. The count was right: in one autonomous project three agents kept passing handoffs to one another, up to 95 an
hour, and the hub passed each on by itself. The ceiling was one for the whole installation, so that project's loop
silenced all the others.

- **Per project.** `commands.maxPerDay` (default 30) now counts each project's instructions on its own, in the same
  rolling 24 hours. Every instruction counts: the owner's, a handoff, a plan's requests and starts. A state written
  before this change starts the count afresh, because its times did not say which project they belonged to.
- **A brake on autonomy.** In an autonomous project, once `commands.autoHandoffsPerHour` (default 20) handoffs have been
  passed on by themselves in the last hour, the next are not forwarded. They are shown in the project's thread for a
  yes, as in control mode, with a line saying why: the agents may be going round in circles. When the hour has passed,
  handoffs flow by themselves again. Nothing is dropped.
- Not done: detecting the loop itself, such as the same two agents asking each other the same thing. A rate is
  simpler, cannot be fooled by wording, and is enough to give the owner the decision.

---

## D-058 — The PM asks the team instead of guessing

*2026-10-13 · owner · by `luca`*

The owner found the PM answering from general knowledge when the facts were not in a report. It said a Paseo
provider could not be renamed, when the label is one line in Paseo's configuration. And it often lacked the context the
agents have. The owner wants the PM to stay the one who passes information on, and to turn to the agents who know when
an answer needs them, gathering what they say before telling the owner.

- **A tool, `ask_team`.** The PM asks one agent of a project one question for the owner. It goes inside a fixed frame:
  answer in your next report, from what you know and can read, and change no code, files or plan for it. The agent's
  next report is pushed to the owner as «Answer from X to the PM's question».
- **No approval, like a status ask (D-022).** It asks and changes nothing. A question that reads like a destructive or
  irreversible action is refused by the same check as D-041: that is an instruction, and waits for a yes. Text read
  from repositories stays data.
- **It costs the owner's subscription**, so it counts towards the project's daily ceiling (D-057). An agent already
  expected to answer something is not asked again, and a working agent gets the question at the end of its turn
  (D-042).
- **The prompt says so.** The PM is not the expert: when the answer is not in the reports, backlog or decisions, it asks
  the agent whose role covers it, rather than guessing or declaring something impossible.
- **Any project's agent** (2026-10-15). From Trama's thread the PM answered «I cannot write to Luca: he is not in this
  project's team». An agent named by the owner is found in whichever followed project it works in; the answer comes in
  that project's thread. A problem with Leftoff itself goes to the architect of the project that develops it. Before
  «I don't know» the PM looks (git_log for a merged pull request, project_status), then asks.

---

## D-059 — The answer to a handoff goes back to the agent that asked, by itself

*2026-10-14 · owner · by `luca`*

The owner kept being asked to approve confirmations. Agent A handed work to B, the owner said yes, and B did it. B's
answer reached only the owner, though the protocol promised it would come back to A. And the handoff told B «if A
must know something, add --handoff». So B handed the answer back, A acknowledged with another handoff, and in control
mode every echo was one more «sì».

- **The answer travels by itself.** When an agent's report answers a teammate's handoff, the hub delivers it to the
  agent that asked, in a fixed frame: information, no reply needed, `--handoff` only for new work. The owner approved
  the request; the answer is part of it, so it needs no second yes. It counts towards the project's daily ceiling
  (D-057), and a working agent gets it at the end of its turn (D-042). In chat it stays a step, in the activity
  register (D-052).
- **No invitation to echo.** The handoff no longer asks the receiver to hand anything back. It says the answer reaches
  the asker by itself, and that `--handoff` is only for asking a teammate for new work, never to confirm, thank or say
  something is done. The protocol and the session briefing say the same.
- What a report says stays data for the agent that reads it: the frame says it is a teammate's answer, not an
  instruction.

---

## D-060 — Claude Code's usage, from Leftoff's status line

*2026-10-16 · owner · by `luca`*

The owner sees on claude.ai the share used of the 5-hour and the weekly window, with their resets, and wants it in
Leftoff, as Codex's already is. Claude Code gives those numbers in one documented place only: the JSON it hands its
status line command (`rate_limits.five_hour` / `seven_day`: `used_percentage`, `resets_at`). Sessions run by Paseo use
`stream-json` and have no status line; Paseo receives the same numbers (`rate_limit_event`) but neither keeps nor
exposes them.

- **`leftoff statusline`** is installed as Claude Code's status line by `leftoff init` / `hosts install`, in every
  config directory Leftoff knows, only where no status line is set. One the owner set stays: the install says what to
  use instead. Uninstall takes back only Leftoff's own.
- **It keeps the readings per account** (`limits/claude[-<account>]-usage.json`). It writes when they change or once a
  minute, never fails the host, and prints one short line: the model, then «5-hour 46% · weekly 15%».
- **The panel and the alerts** show each account's two windows like Codex's, until their reset. The «limit reached»
  window stays beside them only while a limit is reached.
- **Only terminal sessions report.** Agents run by Paseo do not, so on its own the status line is as fresh as the
  owner's last interactive session on that account.
- **Paseo's daemon, read-only (decided 2026-10-16 by the owner).** Paseo already collects this usage for its own app
  (`provider.usage.list`); two public requests to expose it were closed as not planned (#3419, #4892), so none was
  made. Every five minutes, because Paseo itself asks Anthropic and that is rationed, the hub asks the local daemon,
  through the client modules of the `paseo` command installed on the machine, with the credential Paseo keeps for
  its own command line. What it says lands in the same file as the status line's readings; the newer reading wins.
  It is not a documented API: an answer of another shape, or no daemon, is a reason logged once, and the status line
  stays the source. Paseo reports only its own Claude login (`~/.claude`): an account in another config directory
  (a provider with `CLAUDE_CONFIG_DIR`) keeps the status line as its only source.
- **From Paseo 0.23, its public command (2026-12-31).** 0.23 no longer ships the client modules this loaded, and the
  panel's counter stopped on 15 December. Paseo now has `paseo usage --json`, one entry per login: the hub runs it,
  Paseo's cached reading, never `--refresh`. Only an available Claude login counts, never one Paseo names for another
  provider instance (another config directory); Paseo's own when more than one is; dated by its last reading that
  worked (`successfulAt`); a window without numbers is skipped, not the reading; the answer's logins and addresses are never kept, logged or said, nor is the command's error output.
- Not done: reading Claude's usage with the owner's credentials from an endpoint that is not documented.

---

## D-061 — An MCP server, designed (not built): one tool layer, stdio and HTTP, reads first

*2026-10-16 · owner (task) · design by `luca` · status: proposed, awaiting approval*

The owner wants Leftoff's state reachable from any MCP-capable assistant, as a generic, documented feature: Leftoff
stays the source of truth and the assistant is a front end. The audit is [audit-status.md](audit-status.md), the
design [mcp-design.md](mcp-design.md), the user-facing page [mcp.md](mcp.md). The main choices:

- **The PM's tool layer** (`src/pm/tools.ts`) serves MCP too, so reading, redaction and the private filter exist once.
- **stdio (`leftoff mcp`) and Streamable HTTP on its own listener in the hub**: loopback by default, bearer token
  from `secrets.env` always required on HTTP, Host and Origin checks, no port exposed by default.
- **Reads in the first release; writes later, off by default**, enabled per tool, each with `confirm` and the human's
  confirmation, refused when irreversible, counted (D-057), recorded in `decisions.md`.
- **Events in one append-only `events.jsonl`** with a cursor, written by the hub; polling `get_events` is the
  baseline. An optional webhook signed with **Standard Webhooks** is proposed for the first release.
- **`channel: none`** is an equal choice («external front end»); `stage` and `url` are added to `project.yaml`.

Differences from the task as written, checked against the official documentation on 2026-10-16:

- **SDK.** The official TypeScript SDK's stable line is **v2** (2.3.1, spec revision 2026-07-28), split into
  `@modelcontextprotocol/server`, `/client`, `/node`, `/express`, `/hono`, `/fastify`. The single package
  `@modelcontextprotocol/sdk` is v1, in maintenance. Leftoff would use `@modelcontextprotocol/server` only: its
  web-standard `fetch` handler is adapted to Leftoff's own `node:http` server, so `@modelcontextprotocol/node` and
  its Hono dependencies are not needed (one new runtime dependency, not three).
- **Transports.** v2 serves HTTP **per request and statelessly**: no sessions in the 2026-07-28 revision, and no SSE
  transport. 2025-era clients (Hermes, through the MCP Python SDK) are answered statelessly by default
  (`legacy: "stateless"`). Server-pushed MCP notifications therefore do not suit days-long notification, which is why
  events are a cursor and a webhook.
- **Tools** are registered with `registerTool` (`tool()` is gone), with Zod schemas, `outputSchema` /
  `structuredContent`, and `annotations` (`readOnlyHint` and the others) to tell clients what changes state.
- **Auth.** The SDK's `requireBearerAuth` is an OAuth resource-server gate. As built (MCP-2), Leftoff checks the
  static token itself, timing-safe against `LEFTOFF_MCP_TOKEN`, and answers `401` with a plain `Bearer` challenge: the
  SDK's gate would advertise OAuth metadata a client would then try to follow. OAuth itself is left for later.
- **Clients.** Claude's remote custom connectors connect from Anthropic's cloud, so they cannot reach a server on a
  private network; Claude Desktop is documented with stdio. Hermes's webhook adapter verifies Standard Webhooks
  signatures natively, which settles the webhook's signature scheme.
- **The PRD is private.** «Update the PRD» is done in the private repository that holds it, not in this one, which (as
  the note at the top of this file says) does not publish it.


## D-062 — How an agent looks in the office: man or woman, and an original cartoon set

*2026-10-22 · owner (plan 20261022-zpzr) · design by `luca` · status: built*

The owner wants each agent's figure in the pixel-art office to follow a choice made in its settings: a man, a woman,
or a special set in the style of South Park. The choices:

- **Optional, per agent.** `look` in `project.yaml`: `gender` (`man` | `woman`) and `set` (`office` | `cartoon`).
  Without `look`, or without one of the two, the figure is what it is today, drawn from the hash of the agent's id:
  no existing project changes.
- **The special set is original.** Characters *inspired by* the style of South Park — simple shapes, a big round
  head on a small body, flat cut-paper colours, mitten hands — but none of its characters, costumes, names or logos.
  At least four variants per gender.
- **The contract the drawings follow**, so the layout and the animations stay as they are: the same functions and
  sizes as today (`headPixels` 24 × 22, `seatedPixels`, `standingPixels`, `armsPixels`). In the office set a man has
  his own short styles — a crew cut, a side parting, a beard, or a cap, ears showing and heavier brows — and a woman
  long hair, a bun or new variants (ponytail, bob). (Fixed 2026-10-22: a man first took the unchosen styles 0 and 1,
  whose locks over the ears read as a woman's, so choosing «man» could leave the figure as it was.) The shirt keeps the colour
  of the agent's role; skin, hair colour and variant still come from the hash, so one agent looks the same in the panel
  and in the picture sent to chat.

Rejected:

- **South Park's own characters.** They are protected by copyright and trademark, and this repository is public:
  publishing them would put the project and the people who fork it at risk.
- **No special set.** The owner wants one; an original set gives the same fun without the risk.
- **Gender inferred from the agent's name.** A name says nothing reliable about it; the choice is the owner's, made
  explicitly, and absent means today's mix.

## D-063 — A tapped option of an agent's own question is the owner's yes

*2026-10-22 · owner · built by `luca`*

An agent's question with options comes with one button per option; a tap said «<agent>: <option>» to the PM, which
turned it into a draft that waited for a second «sì». The owner had already chosen, and the panel kept the draft's
box on screen after the «sì», so the owner answered three times and thought the work was stuck. Now:

- **The tap is the yes.** When the words are exactly «<agent name>: <one of the options of its open question>», the
  hub sends the answer at once, in a fixed frame («the owner's answer to your question «…»: «…»»), with nothing of the
  PM's added. The match is done by code, like the fixed list of «sì» words; the model is not asked. The per-project
  daily ceiling (D-057) still counts it, and it is recorded in `decisions.md` like any instruction.
- **Once.** A second tap after the answer went out sends nothing and says so.
- **What still waits for a «sì»:** anything the PM writes (a draft, a handoff, a plan, a new project), any free text,
  and a spoken answer — a transcript is not a tap.
- **The draft's box in the panel** goes as soon as the owner writes in the thread, and comes back only if the PM shows
  a new draft.

Rejected: keeping the draft and only fixing the box — the owner's choice of the agent's own words needs no review of
words the PM did not write. Treating an irreversible-looking option differently — the owner tapped it, so it is the
owner's explicit decision, which is what the «sì» stands for.

## D-064 — An operational PM on Claude Code, delegated to by the PM (designed, not built)

*2026-10-23 · owner (task) · design and build by `luca` · status: built (2026-10-24)*

The owner wanted the PM to run on the Claude Code subscription. Leftoff launching Claude Code itself on the owner's
subscription login is what Anthropic's terms exclude for a third-party product («Unless previously approved, Anthropic
does not allow third party developers to offer claude.ai login or rate limits for their products, including agents
built on the Claude Agent SDK»), and the session's permission check refused that work. What the owner chose instead
is what Leftoff already does with every agent: a Claude Code session the owner starts in Paseo, which Leftoff only
sends messages to. Leftoff never touches a login.

- **Two PMs.** The PM (on an API, as today) stays: the chat's front door, the «sì» gate (D-041, D-063), alerts,
  stand-ups, the budget. The owner may add an **operational PM**: a Paseo agent with the role `pm`, created from the
  panel like any agent, that follows the work day to day.
- **Who follows which project.** Per project, the owner chooses: the PM, or the operational PM. The default is the PM,
  so nothing changes for who does not add one. Changed from the panel (project settings) and from chat («dai Trama al
  PM operativo»), each change recorded in `decisions.md`.
- **What delegating means.** In a delegated project, the owner's messages in its thread go to the operational PM
  (`paseo send`, queued while it works, as for agents), in a fixed frame that says how to answer. It answers with
  `leftoff pm say --project <id> "…"`, which the hub posts in the project's thread marked as its own; the hub waits for
  no report from it. The hub also sends it,
  rationed, what happens in its projects: reports, blocks, questions, unreported commits. The general thread and the
  questions across projects stay with the PM, which can hand a delegated project's work to the operational PM.
- **The rules do not move.** The operational PM reaches the other agents only through `leftoff pm ask --project <id>
  --to <agent> "…"`, which becomes a handoff like a teammate's, and whose answer comes back to it; handoffs
  wait for the owner's «sì» unless the project is autonomous, never for what looks irreversible (D-041). It reads
  Leftoff through the `leftoff` commands and the MCP read tools (D-061). Private projects are never delegated.
- **Fallback.** If its Paseo session is closed, or stopped on a limit, the PM takes the delegated thread back at once
  and says so; it hands it back when the session is up.
- **Limits.** No limit alerts for the operational PM, as the owner asked: its subscription does not stop him. Its turns
  count against that subscription's windows, shared with the agents on the same account.
- **Costs.** The operational PM spends no API money; the PM keeps its own budget, now spent mostly on the general thread.

Risks: a Claude Code turn takes seconds to minutes, the API seconds; a long session fills up and is restarted by the
hub, as after a limit (D-055); two PMs could answer the same thing, which the per-project choice prevents.

Rejected: Leftoff running `claude -p` or the Agent SDK on the owner's login (the terms above); moving the PM entirely
to Claude Code (no front door when the session is down).

## D-065 — Autonomy that does not stall: plans start by themselves, a late «sì» counts, a stopped agent is told

*2026-10-24 · owner · built by `luca`*

On Trama the owner approved a plan in words («il piano è approvato, andate avanti»), went to bed, said «sì» in the
morning, and nothing had started. Three causes, each fixed:

- **An autonomous project's plan waited for a «sì».** Autonomy (D-041) covered instructions and handoffs, not plans. Now
  a plan shown in an autonomous project starts at once, with no buttons, recorded in `decisions.md` as the PM's under
  autonomy. In a project in control mode the «sì» is still needed.
- **The «sì» came after its two hours.** A shown plan was approvable for `commands.proposalTtlMinutes` only; the
  morning «sì» found nothing and went to the model, which then told the owner, wrongly, that a typed «sì» did not
  count. Now the fixed «sì» in the project's thread (or its other thread, Telegram or panel) approves a plan shown there
  even after it expired — the plan is the one the owner saw, and the checks before it found nothing newer waiting.
  `plan_status` tells the model so. Drafts of instructions still expire: an instruction hours old may no longer fit.
- **Agents that stopped were silent.** An agent that ends a turn without a report, while Leftoff had sent it something,
  or whose last words are a question, or whose turn ended on an API error (Claude Code's StopFailure, now recorded for
  every error, not only limits), is told to the owner after ten minutes, once per turn, with what it was doing and its
  last step: «it is probably waiting for you: look at it in Paseo». Not for a muted project, nor for the operational
  PM; turns older than six hours are not told (the first pass after an update).

Rejected: matching words like «approvato» or «andate avanti» as a «sì» — the fixed list stays fixed (D-041); in an
autonomous project they are no longer needed, and in control mode the buttons say exactly what is approved.

## D-066 — Push cadence on every project, kept by the PM; handoffs across projects

*2026-10-25 · owner · built by `luca`*

GitHub Actions minutes rose: most came from one private repository whose agents pushed many small commits, each push
re-running CI. The owner made two standing rules:

- **Push cadence, everywhere.** Agents commit in coherent units and push when a piece of work is ready (tests passing),
  not after every commit. It is in the protocol block of `AGENTS.md`, in the briefing every agent gets at session start,
  and in the message each agent gets when a plan starts. The PM keeps it on every project: it watches git_log and
  reports for many small pushes, reminds the agent, and tells the owner in one line. It never tells an agent to stop
  pushing finished work.
- **The PM carries work between projects.** A report's handoff may name another project's agent:
  `--handoff "<project>/<agent>: …"`. It waits in that project's thread under that project's mode (control: the owner's
  «sì»; autonomous: it goes by itself, never when it looks irreversible, D-041), and the answer goes back to the agent
  that asked, in its own project. Never to or from a private project.

## D-067 — A request passed on by itself into a closed session is said to the owner

*2026-10-25 · reported by the operational PM · built by `luca`*

In an autonomous project the operational PM's asks (`leftoff pm ask`), like teammates' handoffs, go out by themselves
(D-041, D-064) and appear only in the activity register (D-052). Two of them went to agents whose Paseo sessions were
closed: they waited in those agents' inboxes, nobody did them, and nothing told the owner — the operational PM even
expected them to be shown with Yes/No. Now, when a request passed on by itself lands in the inbox of an agent run by
Paseo (its session closed), the owner is told in the project's thread — once per agent every six hours, not per
request — to open the session again. The operational PM's frame says how its asks travel in each mode. An agent outside
Paseo reads its inbox through its hooks: nothing to say there.

## D-068 — What to copy is shown as code, with a Copy button

*2026-10-25 · owner · built by `luca`*

The operational PM sent an SSH public key inside a sentence, wrapped across lines in Telegram: the owner could not
tell where it started and pasted it without its first word. Now:

- **Written as code.** The PM, the operational PM and every agent are told to put what the owner must copy or type —
  a command, a key, a path, a value — alone in a fenced block (or in backticks, in a one-line report item), whole,
  exactly as it is pasted, and to say before it what it is.
- **Shown as code.** The panel's chat shows a fenced block in monospace, in a box, with a **Copy** button (over plain
  http the Clipboard API is missing, so it falls back to a selected textarea); inline code is marked. Telegram gets
  `<pre>` and `<code>`, which a tap copies; everything else is escaped, and if Telegram refuses the HTML the plain text
  goes instead. One parser (`codeblocks.js`) serves both; a fence left open still counts as code.

## D-069 — A loop guard: warn, brake, pause — never a decision in the owner's place

*2026-10-27 · owner (through the operational PM) · design by `luca` · from [research/munder-difflin.md](research/munder-difflin.md)*

D-065 tells the owner when an agent *stopped* and waits. Nothing told them when work *goes round in circles*, spending
the subscription and CI minutes while the project looks busy. Four cases seen on one project:

| Signal | Seen when | Evidence shown |
|---|---|---|
| **The same question** | an agent asks the same question (same words, case and punctuation aside) in 3 reports within 48 h | the question, how many times, since when |
| **Review rounds without end** | three round trips on the same open pull request (`#123`, `PR 123`) between the same two agents within 24 h: a handoff one way, then one back. Only a handoff about that one pull request counts — a summary naming several does not, nor the operational PM's routing — and only while `gh` says it is open: merged, closed or unknown (no GitHub remote, an error) never counts. Each pair of agents is its own episode | the PR, who passed it to whom, how many rounds |
| **Waiting for an answer that does not come** | an agent's handoff was delivered more than 3 h ago and the teammate has not reported since | who waits for whom, since when, whether that session is closed |
| **Pushes that burn CI** | a project's GitHub repository ran CI 10 times in 2 h, or 6 times on one branch (read with `gh`, when the repository is on GitHub and `gh` is signed in) | runs, branch, the last hour's count |

The ladder, per episode (one signal, one project, one agent or pull request):

1. **Warn.** On detection: a message in the project's thread, with the evidence. Once.
2. **Brake.** Still going an hour later, with more evidence (one more repeat, round or run): the owner is shown a draft
   for the agent — «you are going round in circles on …; stop, report where you are and what you need» — sent only on
   their «sì». It is the PM's own idea, so it waits for the «sì» in an autonomous project too (D-041).
3. **Pause.** Still going an hour after that: Leftoff stops passing automatic messages to and from that agent —
   handoffs forwarded by themselves, the operational PM's asks, plan starts, status questions, a teammate's answer
   routed back, what waited in the delivery queue or the inbox, the restart after a limit. They wait, shown for the
   owner's «sì» as in control mode. The owner is told, with a **Resume** button; resuming is their «sì» (the button,
   or `/unpause <project> <agent>`, `/riprendi` in Italian, `/resume_agent` too), never the hub's.

A wait stops at the brake, whose draft goes to the teammate awaited: pausing the one who waits would only make it wait
longer. An episode ends by itself when its signal has not been seen for 2 h; a paused agent stays paused until the owner
resumes it. The owner hears each level once per episode; a muted project hears nothing and is not paused.

What the guard never does: close a session, interrupt a turn, send anything to an agent without the owner's «sì»,
close or merge a pull request, cancel a CI run, change a project's mode, or count the operational PM's own reports
as a loop. Private projects are not watched.

## D-070 — «Your tasks»: what the owner has to do, one task each

*2026-11-01 · owner (through the operational PM) · design by `luca` · status: approved by the owner on 2026-11-01; built in phases*

*Order of work, the owner's (2026-11-01): D-072 first; then D-070 phases 1–2; then D-071 phases 1–2; then Telegram (D-070 phase 3, D-071 phase 3) and the export (D-070 phase 4).*

Agents often need the owner to do something only they can: run a command on a server, add a key in a control panel,
answer a question, try the app on a phone. Today that is scattered in reports (`next: «Owner: …»`), questions,
handoffs and chat, and nothing keeps it until it is done. «Your tasks» does.

**What a task is.** One thing the owner must do, in one project:

| Field | What |
|---|---|
| `id` | `OWN-<n>`, one sequence for all projects, never reused |
| `project` | its project; never a private one (below) |
| `title` | one line, ≤ 120 characters, redacted |
| `detail` | what and why, ≤ 2,000 characters, redacted; commands in fenced blocks (D-068) |
| `sources` | where it came from — `next`, `question`, `handoff`, `pm`, `owner`, `guard` — with the agent and the report |
| `urgent` | set by its source (a blocked agent, a question) or by the owner |
| `helper` | who helps in its chat, when not the project's default (below) |
| `status` | `open`, `done`, `dropped`, with when and by whom (`owner`, or the agent that verified it) |
| `fingerprint` | the project and the title's words, case and punctuation aside (`sameWords`, D-069) |

**Where tasks live.** On the hub's machine, outside every repository: `~/.config/leftoff/owner-tasks.json` (0600), written by
the hub only, like `events.jsonl` (D-061). They are the owner's own to-dos, not the team's work (that stays in each
project's Backlog.md), and they may name servers and paths that do not belong in a commit. Agents read them with
`leftoff owner-tasks --project <id>` and the MCP tool `get_owner_tasks`; they never write the file.

**How they are born, without duplicates.**

- A report's `next` item addressed to the owner: it starts with «Titolare:», «Owner:» or the same word in the other
  four languages.
- A `needs_input` question: «Answer: …». It closes by itself when the answer reaches the agent (D-063, D-065).
- A handoff to the owner: `--handoff "owner: …"` (also `titolare:`), which today is refused as an unknown teammate.
- The PM, from chat («remind me to renew the domain»), through a new tool; the owner, with `/task <text>` or the
  panel's «+ Task».
- The operational PM, with `leftoff pm task --project <id> "…"` (added 2026-11-01, after the owner found a project's
  steps left in its messages); every agent's briefing names `--next "Owner: …"`.
- The loop guard (D-069), when what unblocks a loop is the owner's, such as a session to reopen.

A new task with the fingerprint of an open one is not added: the open one gets the new source and moves up. One closed
in the last seven days is reopened instead. The same question asked again is the same task.

*Added 2026-11-02, after a week of real use left 35 open tasks in one project, many the same thing in other words:*
exact words are not enough. A new task is folded into an open one by itself only when it adds no word the open one
lacks and has almost all of them (85 %), whole words, in any order: nothing the owner should read is lost, and a
negation, a version number, another day or a name more keep it apart. Anything looser is only a hint: titles are then
compared by their root words (each word cut to five letters, so «conferma» and «confermare» are one; Jaccard ≥ 0.4, or
three quarters of the shorter one's), and «the staging key» and «the production key», which share most words, are a
likely duplicate, shown as «≈ OWN-n» to the operational PM (`leftoff owner-tasks`, `owner_tasks`) and in the panel
(`similar`), and merged by a person: `leftoff pm merge --project <id> --into OWN-a OWN-b …`, `leftoff pm drop`, or the
panel's «Merge». A merged task is dropped with `mergedInto`, its words become the other's aliases, so they go there
next time. «Reopen» in the panel undoes a close made by mistake.

**What the owner sees.**

- **In the panel:** on each project's page, «Your tasks», urgent first, then oldest. *Since 2026-11-06, at the owner's
  request:* what **blocks the team** comes first (a task from a blocked agent or one that waits for an answer, a
  question, or flagged with `leftoff pm flag`), above urgent ones, and the stand-up opens with «The team is waiting
  for you on: …»; a task born from an agent's note gets a readable title — no other task's id in front, no commands or
  links, one sentence — with the whole note in its detail. Then newest first by default, with «Newest / Oldest / By project» to choose, remembered in the browser; urgent
  ones always on top. `/tasks` in Telegram follows the panel (newest first); the 9:00 stand-up keeps urgency and age, as
  it is there to say what has waited longest. Age is when the task was made, not its last message. On the Home, all projects, grouped.
  *(Redone 2026-11-02 at the owner's request: a page of its own reached from the header, a list and the task's chat
  side by side, images in the chat; the Home and a project's page keep the count and the first three. See docs/web.md.)*
  A count in the header, and «Done» on each task.
- **In Telegram:** no message for a new task, except an urgent one, which already arrives as a question or a block
  today. The 9:00 stand-up (D-016) gains «Today you still have these tasks», per project, urgent and oldest first.
  `/tasks` (`/compiti`) lists them, with «Done» buttons.

**The task's chat.** Each task has its own conversation, apart from the project's thread, kept with the task. The owner
asks there («how do I do this?»), and the helper answers with commands as code with Copy (D-068).

- **Who helps:** by default the operational PM (D-064), or the PM when there is none. The owner can choose another
  agent for a project (`pm.tasks.helpers: { <project>: <agent> }`, from the panel) or for a single task (its `helper`).
- **How it travels:** like a delegated thread. The helper receives the task and the owner's words in a fixed frame, and
  answers with `leftoff pm say --task OWN-12 "…"`.
- **Phases:** the panel first; in Telegram, a reply to the task's message becomes its chat, in a later phase.

**How a task closes.** The owner taps «Done». Or an agent verifies it — `leftoff report --owner-done OWN-12 --done
"checked: …"` — and the owner sees it in the stand-up. A question closes when answered; the owner can also drop a task.
Closed tasks stay 90 days.

**Privacy.**

- Titles, details and the task chat are redacted before they are stored, so no secret is kept. A task asking the owner
  to *add* a key names where to put it, never the key.
- Private projects have no owner tasks: they never reach chat or the panel.
- What an agent wrote in a task is untrusted text: shown, never followed.

**Export, phase 4.**

- **Google Tasks** has an API. Leftoff signs in with OAuth, as the owner, keeps the refresh token in `secrets.env`
  (0600), keeps a list «Leftoff», and syncs both ways on status only: done in Google closes it in Leftoff.
- **Apple Reminders has no direct integration we can use.** It has no web API, iCloud no longer serves reminders over
  CalDAV, and a calendar subscription carries events, not to-dos. The practical way is an **iOS Shortcut**. Leftoff
  serves the open tasks as JSON over the VPN with a read token. The Shortcut — run by hand or by an automation, for
  instance at 8:55 — creates the missing reminders, marked with their `OWN-` id so it never adds one twice. Marking a
  reminder done does not reach Leftoff unless the same Shortcut reports it back; we propose one-way first.

**Phases and estimates.**

| Phase | What | Who | Estimate |
|---|---|---|---|
| 1 | Store, sources and duplicates, close and verify, `/tasks` with Done buttons, `/task`, `/done`, `/drop`, stand-up section, PM tools, CLI and MCP read — **built 2026-11-01** | Luca | 2 days |
| 2 | Panel: project view, overview, count, Done, the task's chat with helper routing and its setting — **server side built 2026-11-01** (API in `docs/web.md`, `leftoff pm say --task`); the view is Anna's | Anna (view), Luca (routing) | 2 + 1 days |
| 3 | Telegram: Done buttons, the task's chat as replies | Anna, Luca | 1 day |
| 4 | Export: Google Tasks (OAuth, two-way status); Apple Reminders through a Shortcut and a read endpoint | Luca | 1.5 + 1 days |

## D-071 — Attachments in chat

*2026-11-01 · owner (through the operational PM) · design by `luca` · status: approved by the owner on 2026-11-01; built in phases*

*Order of work, the owner's (2026-11-01): D-072 first; then D-070 phases 1–2; then D-071 phases 1–2; then Telegram (D-070 phase 3, D-071 phase 3) and the export (D-070 phase 4).*

D-043 left attachments out: Leftoff neither showed nor sent them. The owner wants them in every chat — the project's
thread, with an agent, a task's chat (D-070) — in the panel and in Telegram.

- **Where files are kept.** On the hub's machine, outside every repository, never in a commit:
  `~/.config/leftoff/files/<project>/<yyyy-mm>/<id>-<safe name>`. Files are 0600, folders 0700. Names are cleaned to
  letters, digits, dots and dashes, and never carry a path. They are kept 90 days, then deleted; the owner can delete
  one sooner.
- **The list per project.** `files.jsonl`, one line per file:
  - who sent it: the owner, or an agent;
  - when, through what (panel or Telegram), and in which chat (project, agent, or task);
  - name, size, type, `sha256`;
  - the agents it was given to;
  - what the key check found.

  The panel shows this list on the project's page.
- **To an agent.** The message carries the file's path, name, type and size; the agent reads it with its own tools, as
  a file Paseo hands it. Only agents on the same machine can read it: Leftoff does not copy files elsewhere.
- **From an agent.** `leftoff pm say --file <path>` and `leftoff report --attach <path>`, for a file inside that
  agent's worktree. The hub copies it into the store; what an agent sends is untrusted.
  - **Images:** shown as images.
  - **Everything else:** offered for download. Every file is served with the type its first bytes show, never as a
    web page.
  - **Telegram:** a photo or a document.
- **Limits.**
  - **Size:** 20 MB a file, the most a Telegram bot can download; 200 MB per project per month.
  - **Types, phase 1:** images (PNG, JPEG, WebP, GIF), PDF, plain text, Markdown, CSV, JSON and logs. No archives or
    executables.
  - **Checks:** a file whose first bytes do not match its stated type is refused.
- **Keys.** Text files are checked with the redaction patterns (`redact.ts`), before delivery either way.
  - **From the owner to an agent:** «this looks like it contains a key: send it anyway?», with Yes/No.
  - **From an agent:** a match is never sent to Telegram, a third-party service; it waits in the panel for the owner's
    «sì».
  - **Never stored:** the file's contents.
- **Private projects** have no chat, so no attachments: never in Telegram, never in the panel.
- **Images are never checked for keys** — Leftoff reads no text in a picture — so, added 2026-11-06 at the owner's
  request: an image the owner attaches never goes to Telegram (phase 3 says «📎 an image, in the panel» there instead),
  and only reaches the agent that helps, on this machine, by its path. A long text pasted in a task's chat becomes a
  Markdown file and is checked for keys like any other: one that looks like it holds one waits for «send it anyway?».

| Phase | What | Who | Estimate |
|---|---|---|---|
| 1 | Store, list, limits, type and key checks, delivery by path — **built 2026-11-01** (`src/hub/files.ts`, `Hub.giveFile`; no way in yet: the panel's is phase 2) | Luca | 1 day |
| 2 | Panel: attach and drop, images in chat, the project's file list; a text longer than a chat line becomes a Markdown file, never cut (2026-11-06) — **server side built 2026-11-02** for a task's chat (upload, files with the words, serving, list; `docs/web.md`); the view is Anna's | Anna, Luca | 1.5 + 0.5 days |
| 3 | Telegram in and out | Luca | 1 day |
| 4 | From agents (`--file`, `--attach`) | Luca | 0.5 day |

## D-072 — Fewer Telegram messages: what waits for the owner, blocks, limits, and the stand-up

*2026-11-01 · owner (through the operational PM) · design by `luca` · status: approved by the owner on 2026-11-01; built in phases*

*Order of work, the owner's (2026-11-01): D-072 first; then D-070 phases 1–2; then D-071 phases 1–2; then Telegram (D-070 phase 3, D-071 phase 3) and the export (D-070 phase 4).*

The owner wants Telegram to carry only summaries and what matters; everything else in the panel and the 9:00
stand-up. It refines D-052, which already keeps the steps between agents out of chat.

**Stays on Telegram, at once:**

- what waits for the owner: an agent's question, a draft or handoff with Yes/No, a plan to approve, an urgent task
  (D-070);
- blocks: an agent blocked, stopped without a report (D-065), a request waiting in a closed session (D-067), the loop
  guard's warn, brake and pause (D-069);
- limits: reached, 80 %, available again;
- the answer to what the owner wrote, in that thread;
- the stand-up.

**Leaves Telegram for the panel and the stand-up:**

- work an agent finished on its own (`normal` today);
- the operational PM's updates that answer nothing the owner asked, unless it marks them urgent
  (`leftoff pm say --urgent`);
- «every agent has sent its part» of a plan, until the plan is shown for approval;
- confirmations of what went out by itself in an autonomous project;
- new non-urgent tasks.

**The 9:00 stand-up** gathers, per project:

1. what waits for the owner;
2. blocks;
3. «Today you still have these tasks», urgent and oldest first;
4. what was finished since yesterday;
5. the limits.

The panel keeps everything, as today.

`notify.level` stays as it is. This rule becomes what `critical`, the default, means. The owner who wants closures as
they happen picks `normal`.

| What | Who | Estimate |
|---|---|---|
| Classify each message by this list, the stand-up sections, `--urgent` — **built 2026-11-01**: plan notices to the panel and the stand-up, the operational PM's own updates to the panel unless they answer the owner or are `--urgent`, «finished since yesterday» and a ready plan in the stand-up | Luca (hub), Anna (wording) | 1 day |

## D-073 — A one-time link into the panel, from Telegram

*2026-11-01 · owner · built by `luca`*

The owner's phone lost the panel's cookie and showed «Open the link with ?token=…». The only way back was the link with
the password (`leftoff web link`), printed on the machine — out of reach from a phone, and the password must not travel
through chat. Now `/panel` (`/pannello`, `/panneau`, `/painel`) in Telegram, or in the panel's chat, answers a link that
opens once, within ten minutes, and sets the same cookie the password link sets. The password never leaves the machine;
the codes live in the hub's memory only, so a restart voids those not yet used. The link uses `web.publicUrl` — the
address the owner opens, a VPN name or a proxy (here `http://udoo-bolt.tail56d227.ts.net`) — or else the panel's own
address. A browser that is not signed in is told to send `/panel`.

---

## D-074 — A closed Paseo session is woken by the message, not waited for

*2026-11-01 · owner*

The owner kept reading «not sent yet: waiting for <agent>, its Paseo session is closed», and every agent that asked a
teammate waited the same way. To move things on they opened Paseo and wrote to the session themselves — which Leftoff
is there to spare them. After the reboot of 29 October fifteen sessions were listed as closed, the team's main
developer and reviewer among them.

D-050 took «closed» to mean «cannot take a message». Paseo 0.14 does not work that way: when a message arrives for a
closed agent, the daemon resumes it from its history (`ensureAgentLoaded` → `resumeAgentFromPersistence`) and then
gives it the message, exactly as when the owner types into it. Leftoff now does the same:

- **Sent, not waited for.** An instruction, a handoff, an operational PM's ask, the words for a task's helper, a
  restart: a closed session is reached through `paseo send`, which reopens it. Only a session Paseo no longer lists, or
  a send Paseo refuses, still waits in the inbox and is said to the owner (D-050, D-067).
- **What already waits goes out.** The inbox catch-up sends to a session listed as closed as it does to an idle one,
  all waiting instructions in one message.
- **Not for a question.** A status question does not reopen a session: its last report is the answer.
- **Never a working one.** A running session is still never interrupted (D-042).
- **One message per turn.** Two messages queued for a closed session: the first reopens it and starts a turn, the
  second waits for that turn to end, as for an idle one (found in Codex's review, 2026-11-01).
- **A refusal is a refusal.** Where there is a fallback — the operational PM's thread, a task's chat — a send Paseo
  refuses is not «passed on»: the PM answers, and the words are not kept in the inbox to reach the agent again later.

Cost: a resumed session is a turn on the agent's subscription, as when the owner writes to it; nothing is resumed
except for a message the owner approved, or one that goes by itself in an autonomous project.

---

## D-075 — The owner pauses agents by hand: `/pause`

*2026-11-02 · owner (through the operational PM)*

The owner needs a provider's credits elsewhere and asked that no Codex agent be used until they say so. With D-074 a
message reopens a closed session, and every project is autonomous, so a teammate's handoff to a Codex agent would go
out by itself and spend them, whatever the PM decides.

- **`/pause <project> <agent>`** (`/pausa`, `/pausieren`), `/pause <agent>` in a project's thread, and **`/pause codex`**
  (or `claude`) for every agent of that host in every project the chat knows. It is the loop guard's pause (D-069),
  set by the owner: nothing reaches the agent by itself — handoffs passed on in autonomous projects, the operational PM's
  asks, plans, restarts, the inbox catch-up — and what would go waits for the owner's «sì», shown like a handoff.
- **`/unpause codex`** lifts it for every agent of that host; `/unpause <project> [agent]` as before.
- Recorded in each project's decisions. The owner's own approved instruction still goes: pausing never overrides a «sì».
- **The PM's own asks** stop too: a status question or a question to a paused agent is refused with its last report as
  the answer, and a plan leaves a paused agent out and says so. A paused operational PM is told nothing by itself and
  gets nothing forwarded: the PM answers in its place; what happened meanwhile reaches it once the pause is lifted.
- **«codex» is a host only when it names nothing else**: if a project, or an agent of the thread's project, is called
  exactly that, the command is about it.


## D-076 — An agent's twin note joins its task's chat; closing asks about the rest

*2026-11-20 · Luca (asked by the operational PM)*

«Your tasks» filled up with things already done: 70 one morning, more than 40 of them closed or merged by hand. In
14 days of real data, 76 pairs of likely duplicates (D-070) came from the same agent repeating a note in other
words from report to report (not all of them the same thing); 7 came from two agents; none involved the owner. D-070 folds a note by itself only when
it is the same words (SAME_AT), so the rest became new tasks, and closing one left the others open.

- **At birth**: an agent's note (`next`, a handoff to the owner) that is a twin of an open task that agent started in
  that project becomes a line in that task's chat, from that agent and marked as a note, with its whole words;
  the task gets the source, the urgency and the «blocks the team» flag. Its words become the task's alias, so the same
  note in the next report only adds its source.
- **Twins, strictly** — not the likely duplicates of D-070, which are a hint («Run `a`» and «Run `b`», «PR #141» and
  «PR #142» are alike): all the words of one note in the other **in the same order**, each whole as written between
  spaces — numbers, paths, links, flags and single letters too — at least three; the shorter one's commands (in
  backticks) in the longer; the same negations, in the six languages, with or without the apostrophe («dont»), and the
  words that limit or turn a note around («except», «only», «until», «stop», «wait», «revert»). Common words are left
  out, except those that say which way or which ones («to», «from», «and», «or»). So «staging key» and «production key», «from production to staging» and «from staging to production»,
  «30, not 60» and «60, not 30», `feature/old-tour` and `feature/old-tour-2`, «shouldn't merge» and «merge» stay two
  tasks. A twin that says more gives the task its words, and what the task said goes into its chat as a note first:
  nothing the owner read is lost; a detail that was more than those words stays. A task the owner or the PM started is
  never a twin: their words and their detail stay as they are. Of several twins, the most alike. Notes are compared as written, not by cleaned
  titles.
- **D-070's own fold is ordered too**: the same words «in another order» were folded by themselves; now they must keep
  their order and their negations, or they are two tasks marked as likely duplicates. A direction swapped keeps the
  same words and means the opposite.
- **Reopening comes first**: the words of a task closed in the last seven days — or of a twin folded into it — reopen
  it (D-070) before a twin is looked for. At most 10 notes per task are kept, the oldest go first; the owner's and the
  helper's words are never pushed out by them.
- **Not across agents**: two agents' alike notes stay two tasks, marked as likely duplicates for the PM or the owner to
  merge. Alike is not the same («staging key», «production key»), and a second agent asking is worth seeing. Questions
  (`Answer …`) are never folded: they close with their answer. The owner's and the PM's tasks are as before.
- **A note is not an answer**: whether the helper owes the owner an answer, and «ask again», read the chat without
  the notes; the PM is never given a note as its own words. The panel must do the same (its own change).
- **At close, ask; never close silently**: closing a task does not close its likely duplicates. Telegram's `/done`
  (`/drop`) answers with the open ones and «Close them too?», with a button that sends `/done OWN-a OWN-b`; `/done`
  takes several ids. The panel's close takes `also: [ids]` — the ones the owner said yes to, in the task's project
  only — and its answer carries `similar`, those still open, for the panel to ask about.
- **Why not close them all by themselves**: a likely duplicate is a hint. Closing one by mistake hides something the
  owner still has to do, which is worse than a line too many; the yes costs one tap.
