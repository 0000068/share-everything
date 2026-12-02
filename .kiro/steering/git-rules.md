---
inclusion: always
---

# Git Release Rules

- Read the release version from `package.json`. Use `vMAJOR.MINOR` for a patch-zero release and the full semver for other releases. Documentation may refer to a specific historical version.
- Keep release commits linear and chronological on `main`; the newest version should sit directly above the previous version.
- When packaging a release, avoid leaving intermediate `fix:`, `docs:`, or `chore:` commits above the version commit unless the user explicitly asks for split commits.
