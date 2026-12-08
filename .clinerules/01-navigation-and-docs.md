# Codebase Navigation & Documentation Maintenance

## 1. Navigation Protocol (Read First)
- Before searching the repository with grep or listing directories, read `docs/ARCHITECTURE.md` to locate the relevant subsystem and entry points.
- Only read deeper domain docs (e.g., `docs/data-layer.md`, `docs/api.md`) if your task directly modifies those subsystems.
- Never scan `node_modules/`, build artifacts, or lockfiles unless explicitly instructed.

## 2. Documentation Sync Protocol (Write Last)
Before concluding any task in Act mode, check if your changes altered any of the following:
- Directory structure, module boundaries, or key file paths
- Database schemas, API contracts, or state management flows
- Build/test commands, environment variables, or core dependencies

**If YES:** Update the affected section in `docs/ARCHITECTURE.md` (or the relevant `docs/*.md` file) as part of the same task.
- Keep entries concise: record *file paths, responsibilities, data flow, and non-obvious constraints*.
- Do NOT write line-by-line summaries of functions or duplicate code logic.
- Keep `docs/ARCHITECTURE.md` under 250 lines; split out a dedicated `docs/<domain>.md` file and link to it if a section grows too large.

**If NO (e.g., bug fixes, UI tweaks, internal refactors with unchanged interfaces):** Do not touch the docs.