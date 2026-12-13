# AETERNA CRM for Mac

This repository holds the **Mac version** of AETERNA CRM, for Apple-silicon Macs (M1 and later). The Windows version stays in its own repository.

It is a copy of the combined Mac test build of 13 December 2026. That build has:
- the Mac app (block 9G);
- Touch ID sign-back-in;
- the key and temporary-file fix (OD-141);
- every Mac enhancement of block 9I, with its guides.

The Mac app is ad hoc signed, not notarised. `docs/INSTALLING.md` says how to open it the first time.

What to know before relying on this copy:
- It has no history and no recovered material from the earlier build.
- The merge into the main line (the Close) has not happened yet. So the planning records in `docs/` (06_Plan, PASSES, HANDOVER) still hold both sides of each merge, side by side, and are not yet reconciled.
- The size check (`tests/repo/size-ratchet.test.ts`, P4.17) fails on 11 files that the combined Mac work made longer than allowed, for example `src/shared/contracts/comms.ts` and `tests/main/comms/documents.test.ts`. They must be split before the Close. The limit is not relaxed.
- The secret scan's allow-list names only `src/main/import/core/report.ts`, because the recovered folder is not in this copy.
- Two tasks are open: P9.77b (*Remove from this Mac* leaves the HMRC device id's note behind) and P9.69 (the hand check on a Mac).


An offline Electron desktop app for UK accounting practices: clients, Companies House and
HMRC compliance, deadlines, AML, work and billing, communications, references and a
credential vault, with a per-firm yearly licence. Everything stays on the PC.

- `docs/ARCHITECTURE.md` — the contract every part is built against.
- `docs/DOMAINS.md` — who owns what, and what each part must do.

## Working on it

Node 22 or later.

| Command | Does |
| --- | --- |
| `npm install` | installs, builds the native SQLite module for Electron, and in a git checkout turns on the pre-commit hook (`.githooks/pre-commit`: the secret scan, typecheck and lint) |
| `npm run dev` | runs the app with hot reload |
| `npm run typecheck` · `npm run lint` · `npm test` | the checks (tests run under Electron's own Node) |
| `npm run build` | all the checks, then the production bundles in `out/` |
| `npm run smoke` | drives the built app through first run and every screen, in Day and Night |
| `npm run dist:win` | the Windows installer (on Windows or a Windows runner) |

`AETERNA_DATA_DIR=/some/folder npm run dev` keeps a development copy's data away from the
real data folder (`%APPDATA%\AETERNA CRM` on Windows).

Never commit the master workbook, `database-key.json`, a licence signing key
(`~/.aeterna-licensing`) or a printed recovery sheet. This repository is private, but treat it as if it were public.

## Documents

- [Installing, upgrading and uninstalling](docs/INSTALLING.md)
- [User guide](docs/USER-GUIDE.md) · [Admin guide](docs/ADMIN-GUIDE.md)
- [Releasing](docs/RELEASING.md) · [EULA (draft)](docs/legal/EULA.md) · [Privacy notice (draft)](docs/legal/PRIVACY-NOTICE.md)
