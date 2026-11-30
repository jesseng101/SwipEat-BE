// Epic 4 staging smoke (E4-T22): direct result, Force Finish 2/3, rematch. Usage: node scripts/epic4-staging-smoke.mjs [1|2|3] (BE=<url> to override).
// Staging smoke for E4-T22. Uses only public API routes; rooms are ordinary rooms that expire on their own.
const B = process.env.BE || 'https://swipeat-be-staging.onrender.com';
const api = (p) => `${B}/api/v1${p}`;
const log = [];
const say = (m) => {
  console.log(m);
  log.push(m);
};
async function call(method, path, token, body) {
  const res = await fetch(api(path), {
    method,
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let json = null;
  try {
    json = await res.json();
  } catch {
    json = null;
  }
  return { status: res.status, body: json };
}
const must = (r, ok, what) => {
  if (!ok.includes(r.status))
    throw new Error(`${what}: HTTP ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
  return r.body;
};
const OPEN = {
  radiusKm: 5,
  budget: 'NO_PREFERENCE',
  cuisines: ['NO_PREFERENCE'],
  dietary: [],
  allergies: [],
};

async function newRoom(tag) {
  const c = must(
    await call('POST', '/rooms', null, {
      nickname: `Smoke${tag}H`,
      referencePoint: { lat: 10.7725, lng: 106.658, label: 'HCMUT - 268 Ly Thuong Kiet' },
    }),
    [201],
    'create',
  );
  const code = c.room.roomCode;
  const members = [
    {
      name: 'H',
      id: c.participant.participantId,
      token: c.participantToken ?? c.token ?? c.participant.participantToken,
    },
  ];
  for (const n of ['A', 'B']) {
    const j = must(
      await call('POST', `/rooms/${code}/participants`, null, { nickname: `Smoke${tag}${n}` }),
      [201],
      'join',
    );
    members.push({
      name: n,
      id: j.participant.participantId,
      token: j.participantToken ?? j.token ?? j.participant.participantToken,
    });
  }
  if (members.some((m) => !m.token))
    throw new Error('no token in session response: ' + JSON.stringify(Object.keys(c)));
  return { code, members, host: members[0] };
}
async function toDeck(room) {
  must(await call('POST', `/rooms/${room.code}/context/start`, room.host.token), [201], 'start');
  for (const m of room.members)
    must(
      await call('POST', `/rooms/${room.code}/context/criteria/me/submit`, m.token, OPEN),
      [200],
      'criteria',
    );
  const g = must(
    await call('POST', `/rooms/${room.code}/deck/generate`, room.host.token, {}),
    [201, 200],
    'generate',
  );
  const deck = (await call('GET', `/rooms/${room.code}/deck`, room.host.token)).body.deck ?? g.deck;
  const v = await call('GET', `/rooms/${room.code}/voting`, room.host.token);
  const meta = v.body?.voting ?? v.body ?? {};
  return {
    ...deck,
    roundId: meta.roundId ?? meta.round?.roundId ?? meta.deck?.roundId,
    deckId: meta.deckId ?? meta.deck?.deckId,
    version: meta.deckVersion ?? meta.deck?.version ?? deck.version,
    _raw: undefined,
  };
}
const ballot = (deck, likes, roundId) => ({
  roundId: roundId ?? deck.roundId,
  deckId: deck.deckId ?? deck.id,
  deckVersion: deck.version,
  choices: deck.places.map((p, i) => ({
    placeId: p.placeId,
    decision: likes.includes(i) ? 'LIKE' : 'PASS',
  })),
  superLikePlaceId: null,
});
const vote = (room, who, deck, likes) =>
  call('POST', `/rooms/${room.code}/voting/ballot`, room.members[who].token, ballot(deck, likes));
const result = (room, who) =>
  call('GET', `/rooms/${room.code}/round/result`, room.members[who].token);

const only = process.argv[2];
const ts = Date.now().toString(36).slice(-4).toUpperCase();
const out = {};
try {
  if (!only || only === '1' || only === '3') {
    say('== Smoke 1: direct result (3 members, auto-finalize)');
    const room = await newRoom(ts + 'a');
    const deck = await toDeck(room);
    say(`room ${room.code}, deck ${deck.places.length} places`);
    const b0 = await vote(room, 0, deck, [0, 1]);
    say(`ballot 1: ${b0.status}, ballot 2: ${(await vote(room, 1, deck, [0])).status}`);
    const mid = await result(room, 2);
    say(
      `before last ballot: HTTP ${mid.status}, phase ${mid.body?.phase}, keys ${Object.keys(mid.body ?? {}).length}`,
    );
    say(`last ballot: ${(await vote(room, 2, deck, [0, 2])).status}`);
    const rs = await Promise.all([0, 1, 2].map((i) => result(room, i)));
    const w = rs.map((r) => r.body.winnerPlaceId);
    say(
      `results: ${rs.map((r) => r.status + '/' + r.body.phase + '/' + r.body.trigger + '/' + r.body.method + '/keys=' + Object.keys(r.body).length).join(' | ')}`,
    );
    say(
      `same winner on all 3: ${new Set(w).size === 1} (${w[0] === deck.places[0].placeId ? 'top-scored place 0' : 'other'})`,
    );
    out.s1 = { room, deck, resultBody: rs[0].body };
    if (only === '3' || !only) {
      say('== Smoke 3: rematch excluding the previous deck');
      const rm = await call('POST', `/rooms/${room.code}/rematch/start`, room.host.token, {
        confirm: true,
      });
      say(
        `rematch start: ${rm.status} ${rm.status === 201 ? 'round ' + rm.body?.round?.roundNo + ' ' + rm.body?.round?.phase : JSON.stringify(rm.body).slice(0, 200)}`,
      );
      if (rm.status === 201) {
        const copyOffer = await call(
          'GET',
          `/rooms/${room.code}/context/criteria/me`,
          room.members[1].token,
        );
        say(`criteria/me: canCopyPreviousCriteria=${copyOffer.body.canCopyPreviousCriteria}`);
        const cp = await call(
          'POST',
          `/rooms/${room.code}/context/criteria/me/copy-previous`,
          room.members[1].token,
        );
        say(`copy-previous: ${cp.status} status=${cp.body?.criteria?.status}`);
        must(
          await call(
            'POST',
            `/rooms/${room.code}/context/criteria/me/submit`,
            room.members[1].token,
            OPEN,
          ),
          [200],
          'resubmit copy',
        );
        for (const i of [0, 2])
          must(
            await call(
              'POST',
              `/rooms/${room.code}/context/criteria/me/submit`,
              room.members[i].token,
              OPEN,
            ),
            [200],
            'criteria2',
          );
        const g2 = await call('POST', `/rooms/${room.code}/deck/generate`, room.host.token, {});
        say(
          `generate 2: ${g2.status} ${g2.status === 201 ? '' : JSON.stringify(g2.body).slice(0, 200)}`,
        );
        const deck2 = (await call('GET', `/rooms/${room.code}/deck`, room.host.token)).body.deck;
        if (deck2) {
          const old = new Set(deck.places.map((p) => p.placeId));
          const overlap = deck2.places.filter((p) => old.has(p.placeId)).length;
          say(`new deck ${deck2.places.length} places, overlap with previous deck: ${overlap}`);
        }
      }
    }
  }
  if (!only || only === '2') {
    say('== Smoke 2: Force Finish 2/3');
    const room = await newRoom(ts + 'b');
    const deck = await toDeck(room);
    say(`room ${room.code}, deck ${deck.places.length} places`);
    say(
      `ballots: ${(await vote(room, 0, deck, [1])).status}, ${(await vote(room, 1, deck, [1, 2])).status}`,
    );
    const noConfirm = await call(
      'POST',
      `/rooms/${room.code}/round/force-finish`,
      room.host.token,
      {},
    );
    say(`force-finish without confirm: ${noConfirm.status} ${noConfirm.body?.error?.code}`);
    const guest = await call(
      'POST',
      `/rooms/${room.code}/round/force-finish`,
      room.members[1].token,
      { confirm: true },
    );
    say(`force-finish by a guest: ${guest.status} ${guest.body?.error?.code}`);
    const ff = await call('POST', `/rooms/${room.code}/round/force-finish`, room.host.token, {
      confirm: true,
    });
    say(
      `force-finish by Host: ${ff.status} phase=${ff.body?.phase} trigger=${ff.body?.trigger} accepted=${ff.body?.acceptedVoterCount}/${ff.body?.includedVoterCount}`,
    );
    const again = await call('POST', `/rooms/${room.code}/round/force-finish`, room.host.token, {
      confirm: true,
    });
    say(`force-finish repeat (idempotent): ${again.status}`);
    const late = await vote(room, 2, deck, [0]);
    say(`pending voter ballot after cutoff: ${late.status} ${late.body?.error?.code}`);
    const r = await result(room, 2);
    say(
      `pending member reads result: ${r.status} ${r.body.phase}/${r.body.trigger}/${r.body.method}, keys=${Object.keys(r.body).length}`,
    );
  }
} catch (e) {
  say('FAILED: ' + e.message);
  process.exitCode = 1;
}
