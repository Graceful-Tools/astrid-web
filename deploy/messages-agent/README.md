# Your own agent behind Messages

An example service that answers the assistant's Messages for everyone on your own
deployment. It runs in a container beside the app. Copy it, or run it as it is.

- **It answers with the Copilot SDK**, or with any agent you write one file for.
- **It has no access of its own.** Each message brings a token that acts for the person who
  wrote it and stops when the answer is posted.
- **The agent gets task tools and nothing else:** no files, no commands, no web.

You need a [self-hosted stack](../../docs/deployment/SELF_HOSTING.md) of your own brand
and an admin account. Allow about 30 minutes, plus the time your organization takes to approve
a GitHub App. Run every command in `deploy/self-host`.

## 1. Let the service in (10 minutes)

1. In `.env`, set `ASTRID_RUNTIME_BINDING_SINGLE_BUSINESS=true`, then restart the app:

   ```bash
   docker compose up -d app
   ```

2. Signed in as an admin, open **Settings → Agents & Connections → API**, and create an
   application with the one scope `messages:answer` and no redirect address. Keep its client
   ID and secret.
3. Open `/admin/runtime-bindings` and enroll a binding:

   | Field | Value |
   |---|---|
   | Runtime kind | `business-machine` |
   | Runtime ID | the client ID from step 2 |
   | Allowed agents | `astrid` (the assistant's internal name, whatever your brand calls it) |
   | Credential reference, Payer reference | names your own records use, such as `cred:messages` and `payer:it`. Never a secret |
   | Answers Messages for everyone | ticked |

   Leave the rest empty. Then press **Verify**, **Approve** and **Activate**.
4. In the same browser, open `/api/v1/admin/runtime-bindings` and copy the binding's `id`. Set
   `ASTRID_MESSAGES_SERVICE_BINDING` to it in `.env`, and run the command of step 1 again.

From now on nothing else answers Messages, so go straight on to the next step.

## 2. Get a first answer, without a model (5 minutes)

```bash
cp messages.env.example messages.env
# Fill in SERVICE_CLIENT_ID and SERVICE_CLIENT_SECRET. Leave AGENT=tasks.
export COMPOSE_FILE=docker-compose.yml:docker-compose.messages.yml
docker compose up -d --build --no-deps messages
```

The commands below need that `COMPOSE_FILE` too. If you added compose files of your own, name
them in it.

Send the assistant a message. It answers with a list of your open tasks. If it does not, see
[When there is no answer](#when-there-is-no-answer).

## 3. Answer with Copilot (15 minutes)

**On your organization's Copilot plan.** GitHub supports this for a service without a
signed-in user, through a GitHub App
([its guide](https://docs.github.com/en/copilot/how-tos/copilot-sdk/auth/server-to-server-tokens)).
The organization is billed.

1. Create a GitHub App in the organization that pays, with one permission: organization
   permission **Copilot Requests**, read-only. It needs no webhook.
2. Generate a private key, and install the App on the organization. The number at the end of the
   installation page's address is the installation ID.
3. The organization must allow Copilot requests from GitHub App installations. If it does not,
   GitHub answers 403 and says so.
4. In `messages.env`, set `AGENT=copilot`, `GITHUB_APP_ID`, `GITHUB_APP_INSTALLATION_ID` and
   `GITHUB_APP_PRIVATE_KEY_BASE64` (`base64 < private-key.pem | tr -d '\n'`).

**Do not use one person's GitHub token.** GitHub's terms say that a login may not be shared by
several people, and every answer would count against that person's seat. The service has no
setting for one. Check your own agreement with GitHub or Microsoft too: this page
describes GitHub's public documentation, not your contract.

**Or with a model you pay for elsewhere.** Set `AGENT=copilot`, `MODEL_BASE_URL`, `MODEL_API_KEY`
and `MODEL` for any OpenAI-compatible API. That needs no Copilot plan.

Try it on made-up tasks first, then start it:

```bash
docker compose run --rm --no-deps messages node check/reply.ts
docker compose up -d --no-deps messages
```

## Use another agent

[`src/agent.ts`](./src/agent.ts) is the whole interface: a question goes in, and the text of the
reply comes out. Write one file in `src/agents/`, such as `mine.ts`, and set `AGENT=mine`:

```ts
import type { CreateAgent } from '../agent.ts'

const createAgent: CreateAgent = env => ({
  async answer({ text, person, tools, signal }) {
    const response = await fetch(env.MY_GATEWAY_URL!, {
      method: 'POST', body: JSON.stringify({ text, name: person.name }), signal,
    })
    return response.text()
  },
})

export default createAgent
```

Its settings go in `messages.env`. Rebuild with `docker compose up -d --build --no-deps messages`.

[`src/agents/tasks.ts`](./src/agents/tasks.ts) is the smallest complete one. An agent that uses a
language model can take its wording from [`src/instructions.ts`](./src/instructions.ts). To
offer more or fewer tools, change [`src/task-tools.ts`](./src/task-tools.ts). Everything a
message contains is untrusted, so think about who could write to a tool before you add it.

The files run as they are, with Node 22.18 or newer: there is no build step.

## Suspend it

- **At once:** `/admin/runtime-bindings`, **Suspend**. New claims, replies and message tokens are
  refused from that moment. The container keeps asking, and works again within
  seconds when you press **Activate**.
- **To stop the container:** `docker compose stop messages`.
  It hands back what it has not finished.

Either way, messages wait and people see that the assistant isn't answering right now. To let
people use their own models again, unset `ASTRID_MESSAGES_SERVICE_BINDING` and restart the app.

## When there is no answer

Look at `docker compose logs messages`. It has one line for each event, with the message's ID and never its words. The container
is *healthy* only while the app lets it in, so watch that: nothing else answers when it is down.

| Log line | Meaning |
|---|---|
| `check-in-failed`, `the app refused the login` | Wrong `SERVICE_CLIENT_ID` or `SERVICE_CLIENT_SECRET` |
| `refused`, status 404 | `ASTRID_MESSAGES_SERVICE_BINDING` is not set, or the app was not restarted |
| `refused`, `binding-not-active` | Suspended, or not activated yet |
| `refused`, `service-client-too-broad` | The application has another scope as well. Create a new one |
| `answer-failed` | The agent failed; the reason follows. After two failures, or one that had already changed a task, the person gets an apology |
| `reply-not-delivered` | The app could not be reached with the answer. The message was given back, and is answered again |

What the service promises about a message, and what it does when a step fails, is in
[the lifecycle contract](../../docs/specs/MESSAGES_RUNNER_LIFECYCLE.md).

## Settings

| Setting | Default | |
|---|---|---|
| `APP_URL` | set by compose | Where the app is |
| `SERVICE_CLIENT_ID`, `SERVICE_CLIENT_SECRET` | | The service's login |
| `AGENT` | `copilot` | The file in `src/agents` that answers |
| `ANSWERS_AT_ONCE` | 4 | Messages answered side by side. Each Copilot answer runs a process of its own |
| `ANSWER_SECONDS` | 240 | When to give up on one answer (540 at most) |
| `WORKER_ID` | the host's name | Names this process in the audit trail |
| `MODEL` | Copilot's choice | The model |
| `GITHUB_APP_ID`, `GITHUB_APP_INSTALLATION_ID`, `GITHUB_APP_PRIVATE_KEY_BASE64` | | Copilot on your organization's plan |
| `GITHUB_API_URL` | `https://api.github.com` | Where to ask for the App's token, if your organization has its own GitHub API address (not tested) |
| `MODEL_BASE_URL`, `MODEL_API_KEY`, `MODEL_WIRE_API` | | A model of your own instead |

## What is checked

`npm ci && npm run check:copilot` runs the real Copilot SDK, with no key, against a stand-in
model that asks for a file, a command and a web page. It fails if the model is offered
anything but the task tools or gets anything from this machine. CI runs it in this image, then runs
the service with `AGENT=tasks` on the self-hosted stack: two people each get an answer about their
own tasks only, and nothing once it is suspended.

The protocol, for a service in another language:
[API_CONTRACT.md](../../docs/API_CONTRACT.md) (search "ADEV-1377").
