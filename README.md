# SwipEat – Backend

**Decide where to eat, together.** SwipEat lets a group open a room, share their dining constraints privately, swipe on the same shortlist of restaurants and get one agreed place to eat.

This repository contains the REST API, the realtime layer and the database schema. The web client lives in [SwipEat-FE](https://github.com/jesseng101/SwipEat-FE).

[![CI](https://github.com/jesseng101/SwipEat-BE/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/jesseng101/SwipEat-BE/actions/workflows/ci.yml)
![Node.js 24](https://img.shields.io/badge/Node.js-24_LTS-339933?logo=nodedotjs&logoColor=white)
![TypeScript 6](https://img.shields.io/badge/TypeScript-6-3178C6?logo=typescript&logoColor=white)
![Express 5](https://img.shields.io/badge/Express-5-000000?logo=express&logoColor=white)
![Socket.IO 4](https://img.shields.io/badge/Socket.IO-4-010101?logo=socketdotio&logoColor=white)
![PostgreSQL 15](https://img.shields.io/badge/PostgreSQL-15-4169E1?logo=postgresql&logoColor=white)
![Prisma 6](https://img.shields.io/badge/Prisma-6-2D3748?logo=prisma&logoColor=white)

## Live

| Environment | Branch | Web app                                                          | API health check                                                                                       |
| ----------- | ------ | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| Production  | `main` | **[swipeat-dusky.vercel.app](https://swipeat-dusky.vercel.app)** | [swipeat-be.onrender.com/api/v1/health](https://swipeat-be.onrender.com/api/v1/health)                 |
| Staging     | `dev`  | [swipeat-staging.vercel.app](https://swipeat-staging.vercel.app) | [swipeat-be-staging.onrender.com/api/v1/health](https://swipeat-be-staging.onrender.com/api/v1/health) |

> The APIs run on Render's free plan and sleep when idle. The first request can take 45–90 seconds; open the health check first and wait for `{"status":"ok"}`.

## Features

- **Rooms without accounts.** A host creates a room around a reference location and shares a 6-character code or link. Guests join with a nickname. Up to 10 participants, 24-hour lifetime.
- **Realtime presence.** Membership, host transfer and disconnects are pushed over Socket.IO. A disconnected participant keeps their seat for a 60-second grace period.
- **Private criteria.** Each participant submits radius, budget, cuisines, dietary needs and allergies. Other participants see completion status only, never the values.
- **Deterministic deck generation.** Radius, dietary needs and allergies are hard constraints that are never relaxed. Budget and cuisine rank the candidates. The result is a locked deck of at most 20 places, identical for everyone.
- **Secret ballots.** Every participant likes or passes each place and may give one Super Like. Submission is idempotent and safe to retry.
- **Atomic results.** A round is scored once all ballots are in or when the host force-finishes it. Ties are broken by a server-side random draw.
- **Rematch.** Guests can request another round; the host starts it with the previous deck's places excluded and criteria available to copy.

## Architecture

```mermaid
flowchart LR
    subgraph Client["SwipEat-FE · Vercel"]
        UI["React SPA"]
    end
    subgraph Server["SwipEat-BE · Render"]
        REST["Express 5<br/>REST /api/v1"]
        WS["Socket.IO 4"]
        MOD["Domain modules<br/>room · lobby · context · deck<br/>voting · consensus · result · rematch"]
    end
    DB[("PostgreSQL<br/>Neon / Docker")]

    UI -- "HTTPS + Bearer token" --> REST
    UI <-- "WebSocket events" --> WS
    REST --> MOD
    WS --> MOD
    MOD -- "Prisma 6" --> DB
```

REST is the source of truth. Socket events notify clients of changes, and clients recover full state over REST after a reconnect.

### Round lifecycle

```mermaid
stateDiagram-v2
    [*] --> COLLECTING: host starts (3+ participants)
    COLLECTING --> GENERATING: host generates (3+ submissions)
    GENERATING --> NO_MATCH: no place satisfies the hard constraints
    NO_MATCH --> COLLECTING: criteria revised
    GENERATING --> DECK_READY: deck locked
    DECK_READY --> VOTING
    VOTING --> FINALIZING: all ballots in / force finish
    FINALIZING --> RESOLVED: single top score
    FINALIZING --> TIE_ROULETTE: tied top score
    TIE_ROULETTE --> RESOLVED: random draw
    FINALIZING --> NO_POSITIVE: nothing was liked
    COLLECTING --> CANCELLED: host cancels
    VOTING --> CANCELLED: host abandons
    RESOLVED --> COLLECTING: rematch (new round)
    NO_POSITIVE --> COLLECTING: rematch (new round)
```

### How the winner is chosen

1. Only ballots accepted before the cutoff are counted. At least 2 are required.
2. A place scores **+1 per Like** and **+1 more per Super Like**. A Pass scores 0.
3. The place with the highest positive score wins.
4. If several places share the top score, one is drawn with `crypto.randomInt` on the server.
5. If no place received a Like, the round ends as `NO_POSITIVE`.

The cutoff, the scoring and the result are committed in one database transaction. Per-place scores are never exposed to participants.

## Tech stack

| Area         | Technology                                |
| ------------ | ----------------------------------------- |
| Runtime      | Node.js 24, TypeScript 6 (ESM)            |
| HTTP         | Express 5, CORS                           |
| Realtime     | Socket.IO 4                               |
| Database     | PostgreSQL 15, Prisma 6 (with migrations) |
| Validation   | Zod 4                                     |
| Testing      | Vitest 4, Supertest, V8 coverage          |
| Code quality | ESLint 10, Prettier 3, GitHub Actions     |
| Hosting      | Render (API), Neon (PostgreSQL)           |

## Getting started

### Prerequisites

- Node.js 24 LTS and npm (the repository ships an `.nvmrc`)
- Docker Desktop, or Docker Engine with Compose v2

### Run locally

```bash
npm ci
cp .env.example .env        # PowerShell: Copy-Item .env.example .env
npm run db:up               # PostgreSQL on :5432, Adminer on :8080
npm run db:deploy           # apply the migrations
npm run db:seed             # load the demo places
npm run dev                 # API on http://localhost:4000
```

Verify with `curl http://localhost:4000/api/v1/health`, which returns `{"status":"ok"}`.

Adminer is available at <http://localhost:8080> (System `PostgreSQL`, Server `postgres`, User / Password / Database `swipeat`).

### Environment variables

| Name                   | Required | Local value                                           | Description                                                    |
| ---------------------- | -------- | ----------------------------------------------------- | -------------------------------------------------------------- |
| `DATABASE_URL`         | Yes      | `postgresql://swipeat:swipeat@localhost:5432/swipeat` | PostgreSQL connection string                                   |
| `FRONTEND_URL`         | Yes      | `http://localhost:5173`                               | The only origin allowed by CORS; also the base of invite links |
| `PORT`                 | No       | `4000`                                                | HTTP and Socket.IO port                                        |
| `GRACE_PERIOD_SECONDS` | No       | `60`                                                  | How long a disconnected participant keeps their seat           |
| `NODE_ENV`             | No       | `development`                                         | `development`, `test` or `production`                          |

The server validates these on startup and refuses to start if a value is missing or invalid. Never commit `.env`.

## API

All routes are served under `/api/v1`. Room-scoped routes marked 🔒 require the participant token returned on create or join, sent as `Authorization: Bearer <token>`. Errors always have the shape `{ "error": { "code", "message", "details?" } }`; clients switch on `code`.

### REST endpoints

| Method   | Path                                                 | Auth | Description                                |
| -------- | ---------------------------------------------------- | :--: | ------------------------------------------ |
| `GET`    | `/health`                                            |      | Health check                               |
| `POST`   | `/rooms`                                             |      | Create a room and its host                 |
| `GET`    | `/rooms/:roomCode`                                   |      | Public room preview                        |
| `POST`   | `/rooms/:roomCode/participants`                      |      | Join a room                                |
| `GET`    | `/rooms/:roomCode/lobby`                             |  🔒  | Lobby snapshot                             |
| `DELETE` | `/rooms/:roomCode/participants/me`                   |  🔒  | Leave, with host transfer if needed        |
| `GET`    | `/context/options`                                   |      | Supported criteria values                  |
| `POST`   | `/rooms/:roomCode/context/start`                     |  🔒  | Host: start a round                        |
| `POST`   | `/rooms/:roomCode/context/cancel`                    |  🔒  | Host: cancel the round                     |
| `GET`    | `/rooms/:roomCode/context/criteria/me`               |  🔒  | Read your own criteria                     |
| `PUT`    | `/rooms/:roomCode/context/criteria/me`               |  🔒  | Save your criteria draft                   |
| `POST`   | `/rooms/:roomCode/context/criteria/me/submit`        |  🔒  | Submit your criteria                       |
| `POST`   | `/rooms/:roomCode/context/criteria/me/copy-previous` |  🔒  | Copy your criteria from the previous round |
| `GET`    | `/rooms/:roomCode/context/status`                    |  🔒  | Who has submitted                          |
| `GET`    | `/rooms/:roomCode/context/state`                     |  🔒  | Round state for recovery                   |
| `POST`   | `/rooms/:roomCode/deck/generate`                     |  🔒  | Host: generate the deck                    |
| `GET`    | `/rooms/:roomCode/deck`                              |  🔒  | Read the locked deck                       |
| `GET`    | `/rooms/:roomCode/voting`                            |  🔒  | Enter voting                               |
| `GET`    | `/rooms/:roomCode/voting/status`                     |  🔒  | Who has voted                              |
| `POST`   | `/rooms/:roomCode/voting/ballot`                     |  🔒  | Submit your ballot                         |
| `GET`    | `/rooms/:roomCode/voting/ballot/me`                  |  🔒  | Read your submitted ballot                 |
| `POST`   | `/rooms/:roomCode/round/force-finish`                |  🔒  | Host: close voting and compute now         |
| `POST`   | `/rooms/:roomCode/round/abandon`                     |  🔒  | Host: end voting without a result          |
| `GET`    | `/rooms/:roomCode/round/result`                      |  🔒  | Read the round result                      |
| `POST`   | `/rooms/:roomCode/rematch/request`                   |  🔒  | Guest: ask for a rematch                   |
| `POST`   | `/rooms/:roomCode/rematch/request/decline`           |  🔒  | Host: decline a rematch request            |
| `POST`   | `/rooms/:roomCode/rematch/start`                     |  🔒  | Host: start the rematch                    |

### Socket.IO events

Clients authenticate with the participant token in the handshake.

| Domain  | Events                                                                       |
| ------- | ---------------------------------------------------------------------------- |
| Lobby   | `lobby:state`, `lobby:sync` (client request with acknowledgement)            |
| Session | `session:ended`, `room:closed`, `room:expired`                               |
| Context | `context:started`, `context:status-changed`, `context:cancelled`             |
| Deck    | `deck:generating`, `deck:ready`, `deck:no-match`, `deck:failed`              |
| Voting  | `vote:status-changed`, `voting:terminated`                                   |
| Result  | `round:resolved`, `round:abandoned`, `rematch:requested`, `rematch:declined` |

## Scripts

| Command                    | Description                                 |
| -------------------------- | ------------------------------------------- |
| `npm run dev`              | Start the API with auto-reload              |
| `npm run build`            | Compile TypeScript to `dist/`               |
| `npm start`                | Run the compiled server                     |
| `npm run lint`             | Run ESLint                                  |
| `npm run format`           | Format with Prettier                        |
| `npm run format:check`     | Check formatting                            |
| `npm run typecheck`        | Type-check without emitting                 |
| `npm test`                 | Run all tests once                          |
| `npm run test:watch`       | Run tests in watch mode                     |
| `npm run test:coverage`    | Run tests with coverage (what CI runs)      |
| `npm run db:up`            | Start PostgreSQL and Adminer                |
| `npm run db:down`          | Stop them (data is kept in a Docker volume) |
| `npm run db:migrate`       | Create and apply a migration in development |
| `npm run db:deploy`        | Apply existing migrations                   |
| `npm run db:seed`          | Load the demo place catalog (idempotent)    |
| `npm run db:seed:fixtures` | Load development fixtures for ballot work   |

## Testing

Unit tests sit next to the code as `*.test.ts`; HTTP, database, concurrency and privacy tests live in `tests/`. Integration tests use a separate database, created once:

```bash
docker compose exec postgres createdb -U swipeat swipeat_test
DATABASE_URL=postgresql://swipeat:swipeat@localhost:5432/swipeat_test npm run db:deploy
npm test
```

In PowerShell, set the variable first: `$env:DATABASE_URL = '...'`, run `npm run db:deploy`, then `Remove-Item Env:DATABASE_URL`.

## Restaurant data

The deck is built only from the `places` table; the server never calls a third-party place API at runtime. There are two ways to fill it:

- **Demo catalog** (`npm run db:seed`): for local development, demos and QA. Its dietary and allergen tags are invented, so it must never be loaded into production.
- **Real catalog** (`npx tsx scripts/places/import-real.ts`): upserts Ho Chi Minh City restaurants prepared by the offline tooling in `scripts/places/` (ShopeeFood data, with dietary tags from OpenStreetMap). The generated input files are not committed.

With an empty table, deck generation cannot return any place.

## Project structure

```
├── prisma/               Schema, migrations, seed
├── scripts/places/       Offline tooling for the restaurant catalog
├── src/
│   ├── app.ts            Express app (no listen, importable by tests)
│   ├── server.ts         HTTP server with Socket.IO attached
│   ├── config/           Environment validation, domain constants
│   ├── common/           Errors and error handling
│   ├── lib/              Prisma client, crypto helpers
│   └── modules/
│       ├── health/       Health check
│       ├── room/         Create, preview, join
│       ├── lobby/        Presence, grace timers, host transfer, expiry job
│       ├── context/      Rounds and private criteria
│       ├── place/        Place catalog access
│       ├── deck/         Master Deck engine
│       ├── voting/       Voting entry, ballot submission, vote status
│       ├── ballot/       Ballot persistence
│       ├── consensus/    Scoring, tie-break, atomic finalization
│       ├── result/       Round result
│       ├── round/        Force finish, abandon
│       └── rematch/      Rematch requests and new rounds
├── tests/                Integration tests
└── docs/                 API contracts, architecture notes, Postman collections
```

## Deployment

The API is a standard Node.js web service backed by PostgreSQL.

| Setting       | Value                            |
| ------------- | -------------------------------- |
| Build command | `npm ci && npm run build`        |
| Start command | `npm run db:deploy && npm start` |
| Required env  | `DATABASE_URL`, `FRONTEND_URL`   |
| Health check  | `/api/v1/health`                 |

Production deploys from `main` and staging from `dev`, each with its own database. `FRONTEND_URL` must be the exact origin of the matching web app.

## Security and privacy

- Participant tokens are stored only as SHA-256 hashes and are never logged.
- Criteria values and individual ballots are not included in payloads sent to other participants.
- Error responses never contain stack traces, SQL or Prisma messages.
- Secrets are provided through environment variables and are never committed.

## Contributing

1. Branch from an up-to-date `dev`: `git switch -c feature/<short-name>`.
2. Use Conventional Commits with the Azure Boards work item: `feat(room): create room API AB#123`.
3. Run `npm run lint && npm run build && npm test` before pushing.
4. Open a pull request into `dev`. It needs green CI and one approval. A change to an API shape or socket event updates the contract in `docs/` in the same PR.
5. Releases are merged from `dev` into `main`.

## Troubleshooting

| Problem                         | Fix                                                                                           |
| ------------------------------- | --------------------------------------------------------------------------------------------- |
| `Invalid environment variables` | Compare `.env` with `.env.example`; the error names the variable.                             |
| Port 4000 already in use        | Change `PORT` in `.env`, and `VITE_API_URL` in the frontend.                                  |
| CORS error in the browser       | `FRONTEND_URL` must match the browser origin exactly, including the port.                     |
| PostgreSQL is not healthy       | `docker compose logs postgres`, then `docker compose restart postgres`. `down -v` wipes data. |
| Deck generation finds no places | Run `npm run db:seed` locally, or check that the real catalog was imported.                   |
