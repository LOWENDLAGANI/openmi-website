# Contributing to Openmi Website

Thank you for contributing to `LOWENDLAGANI/openmi-website`!

Openmi is a single open-source project (GPL-3.0) split across three repositories:
- **Web & Admin (this repo):** [LOWENDLAGANI/openmi-website](https://github.com/LOWENDLAGANI/openmi-website)
- **Desktop & Terminal CLI:** [LOWENDLAGANI/Openmi-cli](https://github.com/LOWENDLAGANI/Openmi-cli)
- **Android App:** [LOWENDLAGANI/Openmi-Android](https://github.com/LOWENDLAGANI/Openmi-Android)

## Local Development

### Prerequisites
- Node.js 22+ and npm

### Web Builder (`builder/`)
```bash
cd builder
npm ci
npm test        # Run Vitest unit tests
npm run build   # Type-check (tsc --noEmit) + Vite production build
```

### Full Site Assembly (`dist/`)
From the repository root (after building `builder/`):
```bash
node scripts/assemble-dist.mjs
```
Set `SKIP_GITHUB_VERSION_FETCH=true` if building offline without GitHub API access.

### Admin Panel (`admin-panel/`)
`admin-panel/` is a zero-dependency Node.js/Vercel serverless app. Verify syntax with:
```bash
node --check admin-panel/api/*.js
```

## Security & Backend Guidelines

When modifying `supabase/`:
1. **JWT Verification:** New Edge Functions in `supabase/config.toml` MUST default to `verify_jwt = true`. Only set `verify_jwt = false` if the function explicitly serves an unauthenticated route and calls `verifyAuthenticatedUser()` on all authenticated routes.
2. **CORS:** Use `getCorsHeaders(req)`, `jsonResponse(...)`, and `optionsResponse(req)` from `supabase/functions/_shared/cors.ts`. Never use `Access-Control-Allow-Origin: *`.
3. **Fail-Closed:** Do not weaken fail-closed behavior in `_shared/turnstile.ts` or `_shared/rate_limit.ts`.
4. **Cross-Repo Compatibility:** Changes to shared Supabase migrations, auth, payments, or admin endpoints must stay compatible with `Openmi-cli` and `Openmi-Android`.

## Pull Requests

1. Fork the repository and create a descriptive branch off `main`.
2. Ensure `npm test`, `npm run build` in `builder/`, and `node scripts/assemble-dist.mjs` pass cleanly.
3. Keep changes focused and well-documented.
4. For security-sensitive issues, follow [`SECURITY.md`](./SECURITY.md) instead of opening a public PR or issue.

## License

By contributing, you agree that your contributions will be licensed under the **GNU General Public License v3.0** (`LICENSE`).
