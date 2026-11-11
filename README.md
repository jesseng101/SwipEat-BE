# SwipEat – Backend

REST API and realtime lobby (Socket.IO) for SwipEat, built with Express + TypeScript, PostgreSQL and Prisma.

## Requirements

- Node.js 24 LTS and npm
- Docker Desktop or Docker Engine with Compose v2

If you have several Node versions installed, switch to 24 with nvm / fnm / Volta (the repo has an `.nvmrc`).

## Run locally

```bash
npm ci
cp .env.example .env        # PowerShell: Copy-Item .env.example .env
npm run db:up               # Postgres 15 on :5432 + Adminer on :8080
npm run db:migrate          # create / update the tables from prisma/schema.prisma
npm run dev                 # API on http://localhost:4000, reloads on save
```

Check it works:

```bash
curl http://localhost:4000/api/v1/health
# {"status":"ok"}
```

Browse the database with Adminer at <http://localhost:8080>: System `PostgreSQL`, Server `postgres`, User / Password `swipeat`, Database `swipeat`.

Tables are created only through Prisma migrations: after changing `prisma/schema.prisma`, run `npm run db:migrate -- --name <change>` and commit the new folder in `prisma/migrations/`. Never create tables by hand.

Tests use a separate database, `swipeat_test`. Create it once and apply the migrations to it:

```bash
docker compose exec postgres createdb -U swipeat swipeat_test
DATABASE_URL=postgresql://swipeat:swipeat@localhost:5432/swipeat_test npm run db:deploy
```

## Environment variables

| Name                   | Local value                                           | Notes                                                                                                                |
| ---------------------- | ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `PORT`                 | `4000`                                                | HTTP + Socket.IO port                                                                                                |
| `DATABASE_URL`         | `postgresql://swipeat:swipeat@localhost:5432/swipeat` | Required. Matches the Docker Compose database                                                                        |
| `FRONTEND_URL`         | `http://localhost:5173`                               | Required. The only origin allowed by CORS; share links are `FRONTEND_URL/join/<ROOMCODE>`. A trailing `/` is ignored |
| `GRACE_PERIOD_SECONDS` | `60`                                                  | How long a disconnected participant keeps their place                                                                |

The server refuses to start and lists the problem if a variable is missing or invalid. Never commit `.env`.

## Scripts

| Script                              | What it does                                                         |
| ----------------------------------- | -------------------------------------------------------------------- |
| `npm run dev`                       | Start the API with auto-reload                                       |
| `npm run build`                     | Compile TypeScript to `dist/`                                        |
| `npm start`                         | Run the compiled build                                               |
| `npm run lint`                      | ESLint                                                               |
| `npm run format`                    | Format everything with Prettier                                      |
| `npm run typecheck`                 | Type-check source and tests without building                         |
| `npm test`                          | Run all tests once (Vitest + Supertest)                              |
| `npm run test:watch`                | Tests in watch mode                                                  |
| `npm run db:up` / `npm run db:down` | Start / stop Postgres + Adminer. Data is kept in a Docker volume     |
| `npm run db:migrate`                | Create and apply a migration in development (`prisma migrate dev`)   |
| `npm run db:deploy`                 | Apply existing migrations only (`prisma migrate deploy`, used by CI) |
| `npm run db:seed`                   | Load the demo place catalog into `places` (safe to run repeatedly)   |

Before opening a PR run `npm run lint && npm run build && npm test` – CI runs the same steps (install → lint → build → test) on every PR into `dev` and `main`.

## Project layout

```
src/
  app.ts          Express app without listen() – tests import it directly
  server.ts       HTTP server + listen(); Socket.IO attaches to this server
  config/         Environment validation and domain constants
  modules/        One folder per feature (health, room, lobby, context, deck, place). The room expiry job lives in modules/lobby
  common/         Shared middleware and error handling
  lib/            Shared helpers (Prisma client, crypto, …)
prisma/           Database schema and migrations
tests/            HTTP-level tests with Supertest
docs/             API contract shared with the frontend
```

Unit tests for a module sit next to it as `*.test.ts`.

## Deploying (Render or any host)

`npm start` only runs the compiled server: it does **not** apply migrations or load data. On a new database, run once (and again after every schema change), from the service shell, a pre-deploy command or a one-off job, with `DATABASE_URL` pointing at that database:

```bash
npm run db:deploy   # create / update tables
npm run db:seed     # load the demo places
```

Without the seed the `places` table is empty and `POST /rooms/:roomCode/deck/generate` answers `422 NO_MATCHING_PLACES`. The seed uses invented dietary and allergen tags: use it for demo, dev and QA only (see `docs/place-data-decision.md`). The service must deploy the `dev` (or `main`) branch and set `FRONTEND_URL` to the real frontend origin.

## Conventions

- **API:** every route lives under `/api/v1`. Request/response shapes, error codes and socket events are fixed by the API contract agreed with the FE. Changing a shape means updating the contract in the same PR and telling the FE.
- **Errors:** every non-2xx response is `{ "error": { "code", "message", "details?" } }`. Clients switch on `code`. Never put stack traces, SQL or Prisma messages in a response.
- **Imports:** the project is ESM – relative imports end in `.js` (e.g. `import { env } from './config/env.js'`) even though the file is `.ts`.
- **Secrets:** participant tokens are stored only as a SHA-256 hash. Never log tokens.

## Git workflow

```bash
git switch dev
git pull --ff-only
git switch -c feature/epic1-<short-name>
```

- Commit messages follow Conventional Commits with the Azure Boards id: `feat(room): create room API AB#123`.
- Open a PR into `dev`. It needs green CI and 1 approval. Keep PRs small (one or two steps).
- `dev` is merged into `main` and tagged at the end of each sprint.

## Troubleshooting

- **`Invalid environment variables` on start** – `.env` is missing or a value is wrong; the error lists which one. Copy `.env.example` again.
- **Port already in use** – change `PORT` in `.env` (and `VITE_API_URL` on the frontend). For 5432 / 8080, change the port mapping in `docker-compose.yml` and `DATABASE_URL`.
- **CORS error in the browser** – `FRONTEND_URL` must match the browser origin exactly, including the port.
- **Postgres not healthy** – `docker compose logs postgres`, then `docker compose restart postgres`. Don't run `docker compose down -v` unless you want to wipe local data.
