# V1 quality sprint

## A · Holdout H1

The first commit e39a93e froze [the cases](holdout.json) and [policy](HOLDOUT.md). Run `npm.cmd run holdout` from the project root. It checks the canonical manifest digest and existing prompt snapshots, dispatches the entire matrix through startEval, inspects the provider-bound messages for label leakage and joins all receipts to responses. Inspect .local/holdout.json for the input, output, missed review flag, language and category slices, per-case latency, tokens, reference INR and request ID.

**Offline diagnostic only.** On the initial run all 96 synthetic calls had one attempt, no cache hits and no fallback. The rule-based fixture returned 10/24 correct for v1 per route, with all 12 review cases missed. The fixture only recognizes a system instruction starting with “Classify” and returned invalid text for 24/24 v3 cases per route. The scorer rejected all of them. The fixture is shared across routes and these figures say nothing about either real model. No changes to prompts or fixture were made after seeing results.

Live H1 skipped. No current remaining quota was verifiable for the full matrix of 48 calls per provider, and it exceeds the local 8/10 free-batch guard. No provider traffic, cap increase or new billing. The four older real comparison inputs remain development data. A future authorized run needs sufficient confirmed headroom and a separately bounded live batch. Do not substitute historical results for H1.

## B · Cache safety

Run `npm.cmd run cache:safety`. The labeled [pairs](cache-pairs.json) drive 88 authenticated HTTP completions through a disposable loopback Hono listener with real SQLite and the same embedding index. Each pair starts with a new team. A unique controlled upstream response per dispatch lets the harness verify reuse independently against dispatch counts, cache headers, usage and traces. Inspect .local/cache-safety.json by pair number for seed disposition, threshold, similarity, reason and trace IDs.

The first pass accidentally applied a routing change to a positive return-policy pair. The harness now checks the setup and requires every negative seed to be cacheable. On rerun 14 of 16 safe paraphrases hit (87.5%). There were 0 unsafe hits in 28 safety pairs. Overall the 44 second requests produced 14 hits, 15 misses, 14 bypasses and one policy denial. Payment-method phrasing and a support-contact question were conservatively bypassed at seeding (pairs 12 and 15). No production thresholds or aliases were tuned. This hand-authored set does not establish general retrieval accuracy.

Inspect pairs 35–37 to see the tenant boundary, a policy update through the authenticated control API, and real TTL expiry. Pair 40 raises the similarity requirement to 1. Pair 44 blocks an already-cached topic after a policy change. The gate fails on any unsafe reuse or under 12/16 positive hits.

## C · Failure, budget and privacy checks

Run `npm.cmd run reliability`. Twelve scenarios passed over 54 authenticated HTTP completions. Inspect .local/reliability.json. Each entry contains the observations, response status in the trace and complete attempt sequence. The local listener is the product Hono application with temporary SQLite and controlled upstream behavior. Only synthetic fixtures are used. These checks do not contact model providers.

- The first route returned 429 then 503 before fallback. A third qualifying failure opened the breaker. After waiting the full 30 seconds without altering its clock, the test held a single recovery probe open, observed five peers skip the primary and verified primary use resumed on success. Separate tests exercised a short 80 ms timeout twice and total upstream unavailability.
- The interrupted stream returned an initial HTTP 200 followed by a terminal stream error, trace status 502 and no second provider. A finished stream with missing usage retained a reservation, as did the interrupted stream without usage. Neither hold was counted as measured usage. Manual reconciliation remains necessary.
- In each of the token and INR races, the fixture held the first upstream request while 11 competitors across two keys received 429 before dispatch. One completion settled 10 reported tokens and the matching reference amount. A separate test demonstrated different keys on one team have independent RPM windows.
- Eight synthetic privacy cases covered phone, Aadhaar, PAN and email, Hindi digits, Hinglish, a zero-width separator and tool metadata. The test checked redaction at the adapter and absence of the original marker in stored traces. Three blocked-topic variants yielded zero dispatches. Malformed JSON followed by a valid repair succeeded. A malformed second reply yielded 422. In each branch exactly two metered completions settled, with the repair prompt masked.

Each report is regenerated under ignored .local. The commands rerun the assertions before reporting success. An older file on disk is not proof of a new run.
