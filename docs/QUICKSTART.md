# Solo Hackathon OS — Founder Quick-Start

Five minutes from download to a working AI team. No terminal knowledge needed.

## 1. Install Node.js (one time)

Download the **LTS** release from <https://nodejs.org> and run the
installer. Solo Hackathon OS needs **Node.js 22.5 or newer**. Nothing
else is required — no Docker, no database server, no admin rights.

## 2. Start the app

Double-click **`Start-Solo-Hackathon-OS.bat`** in the project folder.

The launcher checks Node.js, installs dependencies **on first launch
only**, builds the interface, starts the server, waits until it's
healthy, and opens your browser at the workspace. A window stays open —
it *is* the app; closing it stops everything.

Already running? Launching again just reopens the browser — it never
starts a second server.

## 3. You're in Demo Mode — explore freely

The app opens into **My Workspace**, a project created for you. Demo
Mode means the team produces *clearly labelled sample output* — no real
AI calls, no spending. Everything works: create tasks, chat with agents,
watch the workflow, review deliverables.

An unobtrusive **Demo Mode** banner reminds you on every page.

## 4. Connect a real AI provider (when ready)

Open **Settings** (bottom of the sidebar) → **AI reasoning provider**:

- **API Base URL** — e.g. `https://api.openai.com/v1` (OpenAI, OpenRouter,
  Ollama, LM Studio — any OpenAI-compatible endpoint).
- **API Key** and **Model** — e.g. `gpt-4o-mini`.

Press **Test connection**, then **Save & connect**. It takes effect
immediately — no restart. Keys are stored encrypted on your machine
(Windows DPAPI); they never reach the browser again.

## 5. Connect Devin (for real code execution)

Settings → **Devin execution provider**:

- **Devin API Key** + **Organization ID** from your Devin dashboard.
- **Default session cap (ACU)** — the most one session may consume.

Then, on the **Dashboard**: register a **GitHub repository**
(`owner/repo`) the agents will work on — Devin needs access to that repo.
On the **Usage** page: give agents a budget, or set a global limit.
Every real session still asks for your confirmation before spending.

## 6. The daily loop

1. **Command** → describe what you want to build → the Chief of Staff
   proposes a plan.
2. **My Decisions** → approve the plan (nothing runs without you).
3. Agents pick up tasks; **Team Chat** reports progress in plain language.
4. Real coding tasks run through Devin sessions — watch them in **Studio**.
5. Review deliverables, approve or send back — every claim is backed by
   real artifacts in **Files**.

## Stopping & restarting

- **`Stop-Solo-Hackathon-OS.bat`** — graceful shutdown (or just close the
  launcher window).
- Next day, double-click Start again — your projects, conversations and
  budgets are all still there. Nothing is re-installed or reset.
- **`Create-Desktop-Shortcut.bat`** — optional desktop icon.
- Trouble starting? Read the launcher window — it says exactly what's
  wrong (missing Node.js, port in use, failed health check). Logs:
  `data/logs/server.log`.

## Safety notes

- Your data lives in `data/` inside the project folder — never deleted
  by updates or restarts. **Settings → Open folder** shows it.
- API keys are stored encrypted locally and masked in every view.
- Real spend is opt-in twice: Devin credentials **and** a per-session
  confirmation, guarded by the budgets you set.
