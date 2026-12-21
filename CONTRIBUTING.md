# Contributing to G-Chat

Issues and pull requests are welcome. Keep changes focused, follow the existing structure, and avoid including secrets, real user data, or production credentials anywhere in the repository.

## Development setup

1. Install a current Node.js LTS release and have a MongoDB database available.
2. Clone the repository and install dependencies in each package:

   ```bash
   cd backend
   npm install

   cd ../frontend
   npm install
   ```

3. Create local environment files from the examples:

   ```bash
   cd backend
   cp .env.example .env

   cd ../frontend
   cp .env.example .env
   ```

4. Fill in `backend/.env` and `frontend/.env`. See [README.md](README.md) for the full variable list, required and optional settings, and secret/VAPID generation commands. The real `.env` files are gitignored and must never be committed.
5. Start the backend with `npm run dev` in `backend` and the frontend with `npm run dev` in `frontend`.

## Branch naming

Create a topic branch from `main` using a short descriptive name, for example:

- `feature/<short-description>`
- `fix/<short-description>`
- `docs/<short-description>`
- `chore/<short-description>`

Keep one logical change per branch.

## Tests and checks

Before opening a pull request:

- For backend changes, run `cd backend && npm test`.
- For frontend changes, run `cd frontend && npm run lint` and `cd frontend && npm run build`.
- The frontend does not currently have a test script; include manual verification notes for UI changes.
- Add or update backend tests when you change backend behavior.

## Coding style

- Match the structure and formatting of the surrounding code. Keep unrelated formatting changes out of your pull request.
- Both packages use ES modules. Use clear names, small focused functions, and comments only where they add real context.
- Backend: keep environment reads and validation centralized, preserve the route/controller/service separation, validate inputs, and keep secrets server-side.
- Frontend: use function components and hooks, follow the existing Tailwind styling patterns, and only expose non-secret values through `import.meta.env` (`VITE_*`).
- Update documentation, `.env.example` files, and tests when behavior or configuration changes.

## Pull request process

1. Open a pull request against `main` with a short title and a description of what changed and why.
2. Link any related issue.
3. Describe the checks you ran (tests, lint, build, and manual verification).
4. Include screenshots for UI changes only after removing personal or private information.
5. Keep the pull request focused; split unrelated changes into separate pull requests.
6. Do not include secrets, real credentials, real user data, or private production details.

By submitting a contribution, you agree that it is provided under the project's license, GNU Affero General Public License v3.0 only (`AGPL-3.0-only`); see [LICENSE](LICENSE). Only submit work you have the right to license under those terms.

## Areas where help is welcome

- Bug fixes and reliability improvements in chat, matchmaking, friends, notifications, and admin flows
- Backend tests using the Node.js test runner and `mongodb-memory-server`
- Frontend accessibility, responsive layout, and UI polish
- Documentation improvements for setup, deployment, privacy, and third-party notices
- Security and privacy review; report vulnerabilities privately as described in [SECURITY.md](SECURITY.md)
