# Working agreements

## Session protocol

1. **Start:** read `STATUS.md` before anything else — it says what's done
   and what's next.
2. **During work:** keep `STATUS.md` roughly current; update it at least
   whenever the user pauses or the session ends — what changed, evidence
   (tests/build), the next checklist, open questions.
3. **Commits:** one milestone per commit; run `npm test` +
   `npm run typecheck` + `npm run build` before committing.

## Engineering rules (from the master prompt)

- Inspect before coding; understand existing architecture before modifying.
- Small verifiable increments; domain logic separated from UI; typed
  interfaces; validated inputs.
- Never fake an execution result — task completion is approval-gated,
  artifacts are real files, Demo Mode labels itself.
- Every important action emits an event (audit trail is not optional).
- No agent shell execution — allowlisted typed tools only.
- Keep `README.md` and `docs/` synchronized with the implementation.

## Commands

```bash
npm test           # shared + server test suites
npm run typecheck  # tsc across all packages
npm run build      # vite production build
npm run dev:server # API :3210
npm run dev:web    # UI :5173 (proxies /api)
```
