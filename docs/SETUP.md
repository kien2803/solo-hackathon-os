# Setup Guide — Hướng dẫn cấu hình

How to take Solo Hackathon OS from honest **Demo Mode** to fully real
engines — LLM reasoning, Devin cloud sessions, Orca local workers, and
optional web research. Every step here was validated against a live
deployment; the Troubleshooting section lists the failures actually
observed and how they were resolved.

Cách đưa Solo Hackathon OS từ **Demo Mode** (chế độ mô phỏng trung thực)
sang các engine thật — LLM cho khối suy luận, Devin session trên cloud,
Orca worker chạy local, và web research tùy chọn. Mọi bước dưới đây đã
được kiểm chứng trên một bản chạy thật; phần Troubleshooting liệt kê đúng
những lỗi đã gặp và cách xử lý.

---

## 0. The engine map · Bản đồ engine

Two independent subsystems consume credentials. Configuring one does
**not** affect the other — this is the most common confusion.

Hai hệ thống độc lập dùng credentials. Cấu hình một bên **không** ảnh
hưởng bên kia — đây là điểm dễ nhầm nhất.

```mermaid
flowchart LR
    subgraph LLM["LLMProvider — chat/completions endpoint"]
        C[Agent Chat]
        O[Orchestrator decompose]
        R[Team Reporter]
        T1[In-process task runs · engine 'llm']
    end
    subgraph EXEC["ExecutionBridge — external coding sessions"]
        T2[Task runs · engine 'orca' / 'devin']
        D[Devin v3 sessions]
        W[Orca workers]
        T2 --> D
        T2 --> W
    end
    C & O & R & T1 -->|SHOS_LLM_* unset → DemoProvider| DEMO[(Demo Mode<br/>labelled output)]
    DEMO -.->|SHOS_LLM_* set| P[OpenAI-compatible<br/>endpoint]
```

| Surface / Chức năng | Engine | Cần credential |
|---|---|---|
| Agent Chat, Orchestrator, Team Reporter | LLMProvider | `SHOS_LLM_*` or Settings → AI provider |
| Task run with `engine:'llm'` (default in-process) | LLMProvider | `SHOS_LLM_*` |
| Task run with `engine:'devin'` | DevinBridge | Devin API key + Org ID |
| Task run with `engine:'orca'` | OrcaBridge | Orca CLI + funded claude/codex |
| `research.fetch` web search | ResearchProvider | `SHOS_SEARCH_*` (Brave) |
| None configured / Không cấu hình | — | Everything still works, clearly labelled `[DEMO]` |

---

## 1. Configuration precedence · Thứ tự ưu tiên cấu hình

```
Environment variable  >  data/settings.json (DPAPI-encrypted)  >  demo default
```

- **Environment** — set real env vars or fill `<repoRoot>/.env`
  (gitignored; a tiny loader reads `KEY=VALUE`, `#` comments, optional
  quotes — no interpolation). A real env var always wins.
- **Settings UI** — Settings page writes encrypted values into
  `data/settings.json` (Windows DPAPI). Applies live, no restart, and
  keys are never echoed back to the browser. When a group is
  env-managed the UI refuses edits.
- Restart rule: `.env` changes need a server restart; Settings changes
  do not.

---

**Biến môi trường > `data/settings.json` (mã hóa DPAPI) > mặc định demo.**

- **Env** — export biến thật hoặc điền `<repoRoot>/.env` (đã gitignore;
  loader đơn giản đọc `KEY=VALUE`, `#` comment, nháy tùy chọn — không
  nội suy). Env thật luôn thắng.
- **Settings UI** — trang Settings ghi giá trị mã hóa vào
  `data/settings.json` (DPAPI trên Windows). Có hiệu lực ngay, không cần
  restart, key không bao giờ trả về browser. Nhóm nào do env quản lý thì
  UI từ chối sửa.
- Quy tắc restart: sửa `.env` phải restart server; sửa Settings thì không.

---

## 2. `.env` reference · Tham chiếu `.env`

```bash
# LLM provider (agent chat, decompose, reporter, in-process runs)
SHOS_LLM_BASE_URL=https://api.openai.com/v1
SHOS_LLM_API_KEY=
SHOS_LLM_MODEL=gpt-4o-mini

# Execution backend — demo (default) | orca | devin | disabled
SHOS_EXEC_BACKEND=demo

# Orca workers
SHOS_EXEC_ORCA_BIN=C:/path/to/orca.exe
SHOS_EXEC_ORCA_AGENT=claude            # claude | codex
SHOS_EXEC_ORCA_REPO=                   # default: this repo

# Devin v3
SHOS_EXEC_DEVIN_API_KEY=
SHOS_EXEC_DEVIN_ORG_ID=
SHOS_EXEC_DEVIN_BASE_URL=https://api.devin.ai
SHOS_EXEC_DEVIN_MAX_ACU=               # per-session ACU cap; blank = uncapped

# Timing / verify
SHOS_EXEC_POLL_TIMEOUT_MS=15000
SHOS_EXEC_RUN_TIMEOUT_MS=1800000
SHOS_VERIFY_CMDS=npm test,npm run typecheck,npm run build

# Optional research + misc
SHOS_SEARCH_PROVIDER=brave
SHOS_SEARCH_API_KEY=
SHOS_PORT=3210
SHOS_DATA_DIR=./data
SHOS_SKILLS_DIR=./skills
```

---

## 3. LLM provider · Provider LLM

Powers Agent Chat, Orchestrator decompose, Team Reporter, and
`engine:'llm'` task runs. **Any OpenAI-compatible `chat/completions`
endpoint works.**

Chạy Agent Chat, Orchestrator decompose, Team Reporter và các task run
`engine:'llm'`. **Bất kỳ endpoint `chat/completions` tương thích OpenAI
nào cũng dùng được.**

| Provider | `SHOS_LLM_BASE_URL` | Example model / Model gợi ý |
|---|---|---|
| OpenAI | `https://api.openai.com/v1` | `gpt-4o-mini` |
| OpenRouter | `https://openrouter.ai/api/v1` | many, incl. free tiers / nhiều model, có free |
| Google Gemini | `https://generativelanguage.googleapis.com/v1beta/openai` | `gemini-2.0-flash` |
| Groq | `https://api.groq.com/openai/v1` | `llama-3.3-70b-versatile` |
| Ollama / LM Studio | `http://localhost:11434/v1` etc. | local models / model local |

Configure via **Settings → AI reasoning provider** (Base URL + API Key +
Model → **Test connection** → **Save & connect**) or the API:

Cấu hình qua **Settings → AI reasoning provider** hoặc qua API:

```bash
curl -X PUT http://127.0.0.1:3210/api/settings/llm \
  -H "Content-Type: application/json" \
  -d '{"baseUrl":"https://api.openai.com/v1","apiKey":"sk-…","model":"gpt-4o-mini"}'

curl -X POST http://127.0.0.1:3210/api/settings/llm/test   # probe without saving
curl http://127.0.0.1:3210/api/runtime/provider            # → isDemo:false
```

Verify: `GET /api/settings` → `llm.configured:true`, `source:"app"` (or
`"env"`). Chat replies then carry real `metricSource:'actual'` token rows
in the usage ledger instead of `(DEMO)`.

Kiểm tra: `GET /api/settings` → `llm.configured:true`. Các reply sau đó
ghi usage ledger với `metricSource:'actual'` thay vì `(DEMO)`.

---

## 4. Devin execution backend · Backend Devin

Real cloud coding sessions, billed in **ACU**. Verified end-to-end:
dispatch → live session URL → poll → collect → artifact → human review
gate → ACU settle in the ledger.

Session code thật trên cloud, tính phí theo **ACU**. Đã kiểm chứng đầy
đủ: dispatch → URL session → poll → collect → artifact → review gate
của con người → chốt ACU vào ledger.

### 4.1 Credentials · Thông tin xác thực

Settings → **Devin execution provider**: API Key + Organization ID
(`org-…`) + optional default session cap (ACU) → **Test** → **Save**.

```bash
curl -X PUT http://127.0.0.1:3210/api/settings/devin \
  -H "Content-Type: application/json" \
  -d '{"apiKey":"cog_…","orgId":"org-…","maxAcu":5}'

curl -X PUT http://127.0.0.1:3210/api/settings/exec-backend \
  -H "Content-Type: application/json" -d '{"backend":"devin"}'
```

### 4.2 Repository requirement · Yêu cầu repository

Devin clones a **remote** repo — `local_path` registrations are rejected
at dispatch. Register a `git_remote` repo on the project:

Devin clone repo **remote** — đăng ký `local_path` sẽ bị từ chối lúc
dispatch. Phải đăng ký repo kiểu `git_remote` cho project:

```bash
curl -X POST http://127.0.0.1:3210/api/projects/<projectId>/repos \
  -H "Content-Type: application/json" \
  -d '{"kind":"git_remote","url":"https://github.com/<owner>/<repo>"}'
```

### 4.3 Gates that will block you · Các cửa sẽ chặn bạn

```mermaid
flowchart TD
    RUN["POST /api/tasks/:id/run<br/>engine:'devin'"] --> CONF{confirmed:true?}
    CONF -->|no / không| REJ1[BUDGET / confirm required]
    CONF -->|yes / có| POL{budget policy<br/>agent acus cap}
    POL -->|over cap / vượt cap| REJ2[BUDGET_EXCEEDED]
    POL -->|ok| DISP[Devin session created<br/>ACU cap reserved]
    DISP --> POLL[refresh() polls status]
    POLL --> DONE[done → awaiting_collection<br/>settle ACU actual]
    DONE --> COLL[collect → artifact<br/>implementation/exec/]
    COLL --> GATE[human review gate]
```

- **`confirmed:true`** is mandatory for billed backends — refused
  otherwise. / Bắt buộc cho backend tính phí.
- **Budget policies** reserve the session cap per agent. A `builder`
  `acus` policy of 1 will block a `maxAcu:5` dispatch — raise it:
  / Policy `acus` của `builder` = 1 sẽ chặn dispatch `maxAcu:5` — nâng lên:

  ```bash
  curl -X POST http://127.0.0.1:3210/api/usage/policies \
    -H "Content-Type: application/json" \
    -d '{"scope":"agent","scopeId":"builder","metric":"acus","maxValue":5}'
  ```
- **Reserved vs used**: the cap is *held* while running and *settled* to
  `acus_consumed` when the session ends. `GET /api/usage/devin` +
  `GET /api/projects/:id/usage` show both — `kind:'devin_acu'` rows with
  `metricSource:'actual'`.
  / Cap được *giữ* khi chạy và *chốt* theo `acus_consumed` khi session
  kết thúc. Ledger ghi `devin_acu` với `metricSource:'actual'`.

### 4.4 Session status semantics · Ngữ nghĩa trạng thái session

- `'running' + status_detail 'finished'` = done (the real signal —
  `'exit'` appears only when the session process ends).
- `'suspended'`: `inactivity` / `user_request` / missing detail →
  treated as **done** (collectable — Devin pauses idle sessions even
  after producing work; the review gate judges the artifact). Quota /
  credit / limit suspends → **failed**. Failed sessions still settle
  consumed ACU.

- `'running' + 'finished'` = xong (tín hiệu thật — `'exit'` chỉ xuất
  hiện khi process kết thúc).
- `'suspended'`: `inactivity` / `user_request` / thiếu detail → coi như
  **done** (Devin tạm dừng session idle kể cả khi đã xong việc; review
  gate sẽ chấm chất lượng). Suspend do quota / credit / limit →
  **failed**. Session failed vẫn chốt ACU đã tiêu.

---

## 5. Orca execution backend · Backend Orca

Local worker worktrees driving a coding CLI (`claude` or `codex`).

Worker worktree chạy local điều khiển CLI (`claude` hoặc `codex`).

### 5.1 `.env`

```bash
SHOS_EXEC_BACKEND=orca
SHOS_EXEC_ORCA_BIN=C:/Users/<you>/AppData/Local/Programs/orca/resources/bin/orca.exe
SHOS_EXEC_ORCA_AGENT=claude
```

> **`ORCA_BIN` must point at the `.exe`.** Bare `orca` resolves to
> `orca.cmd`, which `execFile` spawns with **no stdout** →
> `orca returned no JSON payload`. Observed live.

> **`ORCA_BIN` phải trỏ file `.exe`.** Ghi `orca` trần sẽ resolve sang
> `orca.cmd`, `execFile` spawn không có stdout → lỗi
> `orca returned no JSON payload`. Đã gặp thật.

### 5.2 Repo registration — both sides · Đăng ký repo — cả hai phía

Orca needs its **own** catalog entry, not just the project's:

Orca cần đăng ký trong catalog **của nó**, không chỉ trong project:

```bash
orca repo add --path C:/path/to/repo        # else worker-start fails: repo_not_found
curl -X POST .../api/projects/<id>/repos -d '{"kind":"local_path","path":"…","isDefault":true}'
```

### 5.3 Agent credit · Credit của agent

The worker shells out to `claude`/`codex` — they need a funded account
or subscription. `Credit balance is too low` stalls the run at
`agent_prompt_stalled`. Check with `orca account list` / `claude login`.

Worker gọi `claude`/`codex` — cần tài khoản có credit hoặc subscription.
Lỗi `Credit balance is too low` làm run kẹt ở `agent_prompt_stalled`.

---

## 6. Brave research provider · Provider research Brave

Optional: real web fetches for `research.fetch` instead of labelled
demo pages.

Tùy chọn: fetch web thật cho `research.fetch` thay vì trang demo.

```bash
SHOS_SEARCH_PROVIDER=brave
SHOS_SEARCH_API_KEY=<key>
# SHOS_SEARCH_ALLOW_PRIVATE=1   # only for local corpora — disables the SSRF guard
```

---

## 7. First real run checklist · Checklist lần chạy thật đầu tiên

- [ ] `GET /api/settings` → `llm.configured` and/or `devin.configured` = true
- [ ] `GET /api/runtime/provider` → `isDemo:false` (LLM path / đường LLM)
- [ ] Project has a `git_remote` repo (Devin) or `local_path` + `orca repo add` (Orca)
- [ ] `POST /api/usage/policies` — agent `acus` cap ≥ session `maxAcu`
- [ ] `POST /api/tasks/:id/run {"engine":"devin","confirmed":true,"repoId":"…"}`
- [ ] Session → `awaiting_collection` → `POST /api/executions/:id/collect`
- [ ] Artifact at `implementation/exec/<sessionId>.md`; task → `review`
- [ ] Approve `POST /api/approvals/:id/decide {"decision":"approved"}` → task `completed`
- [ ] `GET /api/projects/:id/usage` → `devin_acu` row, `metricSource:'actual'`

---

## 8. Troubleshooting · Xử lý sự cố

| Symptom / Triệu chứng | Cause / Nguyên nhân | Fix / Cách sửa |
|---|---|---|
| Config "restarts" do nothing / Restart xong config không đổi | Killed npm shell leaves an orphan node bound to :3210 → `EADDRINUSE`; tiến trình node mồ côi giữ port | `netstat -ano \| findstr :3210` → kill the real PID before restarting |
| `orca returned no JSON payload` | `ORCA_BIN` resolved to `orca.cmd` (no stdout under execFile) | Point it at `orca.exe` |
| Worker stalls at `agent_prompt_stalled` | Local `claude` out of credit (`Credit balance is too low`) | `claude login` / funded account, or switch `ORCA_AGENT=codex` |
| `repo_not_found` at worker-start | Repo registered on the project but not in Orca's catalog | `orca repo add --path …` |
| Dispatch rejected: repo invalid | `local_path` repo given to Devin | Register `kind:"git_remote"` |
| `BUDGET_EXCEEDED` on dispatch | Agent `acus` policy below session `maxAcu` | Upsert the policy (§4.3) |
| Session `suspended` right after producing a PR | Devin idle-suspend — normal | Collect it; resumable suspends map to `done` |
| Stray `nul` file appears in repo | `2>nul` redirects in Git Bash create a file literally named `nul` | Delete it; use `2>/dev/null` |
| Agent says Demo Mode / `[DEMO]` labels | No `SHOS_LLM_*` — expected, honest default | §3 |

---

## 9. Security notes · Ghi chú bảo mật

- Keys saved via Settings are DPAPI-encrypted in `data/settings.json`
  and masked in every response; they never return to the browser.
- `.env` is gitignored — never commit it. A real env var overrides
  stored settings (and locks the UI group).
- Billed Devin sessions always require `confirmed:true`; per-session
  `max_acu_limit` plus agent/project `acus` policies bound the spend.
- `research.fetch` refuses private/local addresses unless
  `SHOS_SEARCH_ALLOW_PRIVATE=1`.

- Key lưu qua Settings được mã hóa DPAPI trong `data/settings.json`,
  mask trong mọi response; không bao giờ trả về browser.
- `.env` đã gitignore — tuyệt đối không commit. Env thật ghi đè settings
  đã lưu (và khóa nhóm đó trong UI).
- Session Devin tính phí luôn cần `confirmed:true`; `max_acu_limit` mỗi
  session cùng policy `acus` theo agent/project giới hạn chi tiêu.
- `research.fetch` từ chối địa chỉ private/local trừ khi
  `SHOS_SEARCH_ALLOW_PRIVATE=1`.
