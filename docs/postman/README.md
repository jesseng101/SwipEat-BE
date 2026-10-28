# API tests (Postman / newman)

Two collections check the REST API of the backend. They are smoke and contract tests: they create their own rooms, so they can be run again and again without cleanup.

| File                                         | Contract                                      | Folders                              |
| -------------------------------------------- | --------------------------------------------- | ------------------------------------ |
| `SwipEat_Epic1_API.postman_collection.json`  | [`api-contract.md`](../api-contract.md)       | 00–05, 07, 08 + manual 06            |
| `SwipEat_Epic2_API.postman_collection.json`  | [`api-contract-epic2.md`](../api-contract-epic2.md) (v0.5.1, Spec v1.1) | 00–11 + manual 99 |

Request names carry the requirement ids of Spec v1.1 and the id of the matching test case in the test plan (`TC_EP2_xx`), e.g. `(AC-06.8, VE-15; TC_EP2_92)`.

## Run it

1. Start the stack: `npm run db:up`, `npx prisma migrate deploy`, **`npm run db:seed`** (the deck scenarios need the 160 demo places), `npm run dev`.
2. Import a collection into Postman and set the variable `baseUrl` (default `http://localhost:4000`).
3. Run the folders **in order, once**, with the Collection Runner.

With newman (against a local or a staging backend):

```bash
npx newman run docs/postman/SwipEat_Epic2_API.postman_collection.json --env-var baseUrl=http://localhost:4000
```

A staging backend on a free Render plan sleeps when idle: call `GET /api/v1/health` first (the first request can take about a minute), or add `--timeout-request 60000`.

## Manual folders

Epic 1 folder 06 and Epic 2 folder 99 test a closed or an expired room, which needs a database edit. Their requests are **skipped** unless the collection variable `runManual` is `true`, so a plain run stays green.

To run them: set `rooms.expires_at` of the room to the past in Adminer (`http://localhost:8080`), set `runManual` to `true`, then run only that folder. Closed rooms: set `rooms.status = 'CLOSED'`.

## Not covered here

Socket.IO events, truly parallel requests, grace-period and reconnect timing, the UI. Those cases are in the test plan and in the end-to-end tests.
