# The Messages runner lifecycle

**Status:** in force (ADEV-1474). Two programs answer Messages for Astrid:

- **A person's own computer:** `astrid-agent chat` (`packages/astrid-sdk/src/chat.ts`).
- **A deployment's service:** `deploy/messages-agent` (`src/service.ts`).

They are released separately and share no code. They share this contract and the tests that hold them
to it. The requests and answers are in [API_CONTRACT.md](../API_CONTRACT.md); this file says what each
side promises and what a runner does when a step fails.

## Each step

| Step | The server promises | The runner promises | When it fails |
|---|---|---|---|
| **Check in** | Lists messages nobody holds | Asks at least every `checkInSeconds` | Asks again at the next check-in |
| **Claim** | Exactly one caller gets a message, for 60 seconds | Never starts its agent without a claim | 409 or 404: leaves the message alone |
| **Heartbeat** | Each one gives another 60 seconds | Sends one every `renewSeconds` while its agent works | No answer or a 5xx: goes on and tries again. 401, 403, 404 or 409: stops its agent and says nothing |
| **Reply** | Saves one reply for each message. The same claim sending it again gets the first one back | Sends the same answer again when it cannot tell whether it arrived, without asking its agent twice | No answer or a 5xx: after five tries, or one while shutting down, releases the message. 409: the claim was lost, so there is nothing to send |
| **Release** | The message waits again at once, and the old claim is refused | Releases on shutdown and after a first failed answer, unless its agent may have changed something | Nothing more to do: the claim runs out within a minute |

And in every case:

- **A failed answer that changed nothing is tried once more.** After the second failure the person gets a plain message, never the raw error.
- **An answer that failed after its agent may have changed something is not tried again** (ADEV-1485), not
  even in a new conversation or after a shutdown. The person is told to check their tasks. A crash is the
  exception: nobody is left to say so, and the next runner starts from the top.
- **A withdrawn message is not answered,** whether it was withdrawn before the claim or while the agent works.
- **A crash needs no cleanup.** The claim runs out, another runner takes the message, and anything the first one still sends is refused.

## Differences that are meant

Do not make these match. Each has a test that fails if it changes.

| | Own computer | Service | Why |
|---|---|---|---|
| **Authentication** | Uses the person's own key throughout | Each claim brings the message's words and a token for that one person | The service answers for everyone, so it may only ever act for whoever asked |
| **A claim that ran out** | May still be renewed or answered, if nobody else took the message | Is over for good, and the runner stops when it cannot renew in time | A laptop that slept should still deliver its answer. The service's token ended with the claim |
| **Longest claim** | No limit on the server; the runner stops its agent after ten minutes | Ten minutes, however often it is renewed | It limits how long one token can work |
| **After losing the claim** | A late reply is answered with the reply that was posted | A late reply is refused | The answer belongs to the computer's owner, but not to a worker that lost the claim |
| **Audit** | None | Every claim, release and reply is recorded, never the words | Only the service acts for other people |
| **Trying again** | After a minute | At its next check-in, about five seconds | The service is always on and shared; a computer's agent often fails for a reason that takes a while to pass |
| **An answer that takes too long** | Says so at once | Counts as a failed answer, so it is tried once more | The computer already waited ten minutes; the service waits `answerSeconds` |
| **How it knows its agent changed a task** | From the names of the tools its agent used. Any that is not `get_…` or `list_…` counts, whether or not it worked | It runs the tools itself, so it sees each change it sends | The computer's agent calls Astrid directly |
| **An answer it could not deliver** | Kept while the runner runs, and sent the next time | The agent is asked again | The next runner to take the service's message may be another process. A task or comment asked for again in the same words is made once, by its `clientRequestId` |

## The tests

- `tests/support/messages-lifecycle/runner-cases.ts`: what every runner must do.
- `tests/support/messages-lifecycle/server-cases.ts`: what the server must do, for both callers.
- `tests/scripts/messages-runner-lifecycle-adev-1474.test.ts`: runs both runners against an in-memory
  server, runs the server cases against that server, and covers the runners' own differences.
- `tests/integration/postgres/messages-lifecycle-adev-1474.test.ts`: runs the same server cases, and
  the audit, against the real claim code. So the in-memory server cannot drift from it.
- How each agent on a computer shows what it changed is in `packages/astrid-sdk/src/chat.test.ts` (Claude
  Code) and `packages/astrid-sdk/src/chat-copilot.test.ts`; the service's own test of it is in
  `tests/scripts/messages-agent-adev-1379.test.ts`.

**A new runner** needs one adapter: a `RunnerKit` that starts it with a scripted agent.
**To change a promise,** change the shared case first, then both runners, then this file.
