undefined
## Runtime and scope

- Keep simulation and live testing separated. Local browser typing cannot send private content to a provider. The real transport uses the documented OpenAI REST paths with explicit model selection and no redirects. Gemini, shadow requests and A/B traffic stay out of the initial free window.
- Prefer SQLite Durable Objects for the single local coordination domain and Queues with D1 for the edge trace rehearsal. This avoids a remote dependency for admission. The Workers setup is a local emulator exercise. Hosted free-plan capacity, CPU budget and retention are unverified. See [Durable Objects pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/), [Queues pricing](https://developers.cloudflare.com/queues/platform/pricing/) and [Workers limits](https://developers.cloudflare.com/workers/platform/limits/).
- Keep a small, interpretable domain embedding and exact intent gate for approved FAQs. An optional hosted Vectorize index would require separately authorized resources. A miss is preferred whenever intent is uncertain.
- Use an interpreted schema validator because workerd rejects dynamic compilation. Reject unsafe schema keywords before calling any provider.
- Keep tool execution deterministic. After the Cloudflare 400, summary input became a text-only record of the authorized outcome. This avoids dependence on each provider's tool-message replay format. The exact upstream cause was not established.
- Browser fixtures are offline, including self-hosted fonts. The production bundle emits nonfatal use-client directive warnings from Lucide. Browser smoke tests check the actual rendered controls.

## Release-candidate changes

- Replace hand-weighted concept vectors with a local 100-dimensional GloVe subset. Keep hard subject and intent boundaries and explain misses. This preserves safety without passing every query to an external embedding provider.
- Retain a deterministic, isolated judge profile. Authenticate the operator with a local random file and an expiring, revocable session. Separate the real profile, its request reservations and its synthetic allowlist from the normal console.
- Store RPM events and budget reservations transactionally in SQLite. Keep unresolved stream usage separate from measured spend. Keep the live call journal in an ignored per-batch database. No automatic quota replenishment.
- Preserve actual failed labels and replay currency mismatch. Never trust a model-authored amount. The local evidence view is read-only and uses sanitized synthetic records. The candidate score is a regression check, not a general benchmark.
- No public deployment, real load generation, publication, unapproved resources or V2 changes.

## A–D quality sprint

- Freeze H1 before scoring and keep the development cases separate. No tuning the simulator to improve an offline score. A real comparison remains contingent on sufficient verified free quota.
- Verify HTTP behavior with disposable SQLite, production routes and controlled upstreams. Link examples to traces and independently observe calls and writes where possible. Keep generated reports in .local and preserve the earlier provider record.
- Keep the original Studio entry point and owner boundary. Add no new dashboard sections or hosted infrastructure. See WALKTHROUGH.md for the timed plan and technical questions.

## Release rehearsal

- Preserve the default local profiles. Generate a separate release configuration with one exact HTTPS origin and D1 UUID. Keep the public contract available without provider secrets and declare simulation on the wire.
- Share the Studio scenario across Node and workerd. Give guests isolated expiring objects. Separate the fixed private provider test from browser and evaluator traffic. Persist dispatch counts before egress and recheck the deadline on every attempt.
- Review a source-only snapshot before publication. Exclude the laptop's Git history and all generated configuration. A local pass does not authorize hosting or guarantee account headroom.
