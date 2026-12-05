# jarvis-pc

The Jarvis tray app for Adam's Windows PC (doc 15). Stage 2, milestone 1:

- **Tray icon + status window**: six lights (brain, link, gateway, sorter, backups, fallback). Only brain and link are live so far; the rest arrive with later Stage 2 steps.
- **PC link**: long-polls jarvis-core (`/pc/api/jobs/next`, held ~24 s), runs the job, posts the answer. Plain HTTPS, no open ports.
- **Brain**: each job runs through the Claude Agent SDK on **Adam's Claude plan login** (the same login as `claude.cmd`), never an API key. It gets no built-in tools (no shell, files or web), only the Jarvis tools through a local proxy on `127.0.0.1:47821`. Haiku-level by default; the bigger model for money, machining maths or "think about it".
- First users: typed messages in the app's Talk chat (Settings → "v1.1 brain (beta)") and notification replies that aren't plain commands.

Everything it keeps lives in `%LOCALAPPDATA%\Jarvis`: `device.json` (this PC's key, encrypted with Windows DPAPI), `sessions.json`, `config.json` (optional) and `logs\` (14 days).

## Setup (PowerShell)

```powershell
cd $HOME\Projects
git clone https://github.com/aKaReTr0/jarvis-pc.git
cd jarvis-pc
npm.cmd install
npm.cmd run build
npm.cmd run pair          # passphrase once (same as pairing a phone)
npm.cmd start             # tray icon appears by the clock; Ctrl+C or tray → Quit to stop
npm.cmd run startup:on    # optional: start with Windows (no console window)
```

Update later: `git pull`, `npm.cmd install`, `npm.cmd run build`, then restart it (tray → Quit, then `npm.cmd start`).

## Optional `config.json`

```json
{ "model": "haiku", "bigModel": "sonnet", "maxTurns": 16, "warm": true, "spare": true }
```

- `warm`: each Talk conversation keeps one Claude Code process open, so follow-ups skip start-up (0.2.0). `false` = a fresh process per message, like 0.1.0.
- `spare`: one extra process waits ready (only while the brain switch is on and the tray isn't paused), so the first message of a new chat or voice call is quick too. Idle processes use no Claude credit.
- Every answer is logged with its timings: `answered in 6s (warm, start - ms, first words 2100 ms, 1 tool calls, 2 turns)`.

## Development

No Windows in Claude's cloud workspace, so the **Check** workflow (`windows-latest`: install, `tsc`, `node --test`, tray script parse) is the compiler. Never push to `main`; PRs only.
