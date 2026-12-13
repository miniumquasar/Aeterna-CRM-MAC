# AETERNA CRM for Mac

This repository holds the **Mac version** of AETERNA CRM, for Apple-silicon Macs (M1 and later). The Windows version stays in its own repository.

It is a copy of the combined Mac test build of 13 December 2026. That build has:
- the Mac app (block 9G);
- Touch ID sign-back-in;
- the key and temporary-file fix (OD-141);
- every Mac enhancement of block 9I, with its guides.

The Mac app is ad hoc signed, not notarised. `docs/INSTALLING.md` says how to open it the first time.

What to know before relying on this copy:
- Its project history starts at the snapshot commit `0cc1c7e`, on top of the owner's first commit (the LICENSE and this README); it holds none of the Windows repository's build history and no recovered material from the earlier build. *(13 Dec 2026, pass 366, review F7: was "no history before its first commit".)*
- This is now the home of the Mac version (the owner's decision of 13 December 2026, OD-144): every Mac task, the Close and the Mac test builds happen here. A fix that applies to both platforms is built in the Windows repository and ported here. The main line is `main`.
- The planning records in `docs/` (06_Plan, PASSES, HANDOVER and the rest) were reconciled on 13 December 2026 (pass 366): each decision, task and pass appears once. `docs/HANDOVER.md`, *This repository: the Mac version*, says where things stand.
- The size check (`tests/repo/size-ratchet.test.ts`, P4.17) passes on `fix/mac-close-prep`: P9.77c to P9.77nb split, trim or wrap the 11 files the combined Mac work made longer than allowed and the 9 that gained a line over 250 characters, and the limit is not relaxed. *(13 Dec 2026, pass 367)* Was: it "fails on 11 files […] and on 9 […]. P9.77c to P9.77nb split, trim or wrap them before the Close".
- The secret scan's allow-list names only `src/main/import/core/report.ts`, because the recovered folder is not in this copy.
- Still open before the Mac version is done: merging `fix/mac-close-prep` (the splits, P9.77o, P9.77b, P9.77oa to P9.77od and P9.77oe, pass 367 and its review; *(13 Dec 2026, pass 367, review)* was "and P9.77oa to P9.77od, pass 367") into `main`, the *Full check* (it now fails only on the dependency audits, and waits for a fixed exceljs, OD-134) and P9.69 (the hand check on a Mac). *(13 Dec 2026, pass 367)* Was: "those splits, P9.77o (the plan runner's main line), P9.77b (*Remove from this Mac* leaves the HMRC device id's note behind), the *Full check* […] and P9.69".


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
