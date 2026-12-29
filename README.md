# While You Slept

**A personal night desk that lives on a Fly.io Sprite. It checks, through Sprites connectors, what started waiting on you while you were away, tells you where to start, and remembers what you promised to handle.**

Built for [Fly.io Hack-mas 2026](https://fly.io/hackmas/).

**Live demo:** [https://while-you-slept-caqi3.sprites.app](https://while-you-slept-caqi3.sprites.app) · [Live connector proof](https://while-you-slept-caqi3.sprites.app/api/prove)

![While You Slept dashboard](demo/desktop.png)

## What it does

Most of what waits on a developer arrives while they are away: a review request, an issue assigned overnight, a contract updated in Box. While You Slept keeps that list for you.

1. **Sweep.** It asks GitHub, through the Sprites connector, who you are and what is waiting on you: pull requests where your review is requested, issues and pull requests assigned to you, mentions, and open pull requests from other people in your recently pushed repositories. If Box is connected, it adds files changed in the last seven days.
2. **Rank.** Plain code scores each item: a review someone is blocked on ranks above a mention, older waits rank higher, drafts rank lower. A model never decides priority.
3. **Compare.** Every sweep is saved to SQLite on the Sprite's disk. The next sweep marks each item as *new* or *still waiting*, and lists what got *cleared* since last time.
4. **Promises.** Press **I'll handle it** on an item. The agent records the promise with a 24-hour due time and, on later sweeps, checks GitHub to see whether you reviewed or closed it. Kept and overdue promises stay on the desk.
5. **Remember choices.** *Later* and *Dismiss* are stored on disk, so a dismissed item does not come back next morning.
6. **Morning note (optional).** If the OpenRouter connector is available, a model writes a two-sentence note from the facts already computed. Without it, the brief is still complete.
7. **Prove it.** **Prove the connectors** makes one live call per connected provider and shows latency and what came back. The Evidence panel lists every gateway call with its HTTP status and timing, so anyone can check that the data came through the connectors.

## Why a Sprite

- The Sprite's disk survives sleep and restarts, so the history of sweeps, promises and decisions is still there in the morning.
- Sprites connectors hold the GitHub, Box and OpenRouter credentials in the gateway. The Sprite only knows each connector's gateway URL, and sends no token of its own.
- The service is registered with the Sprite supervisor, so it comes back when the Sprite wakes on a request.

## Connectors

| Connector | Used for | Required |
|---|---|---|
| GitHub | identity, review requests, assignments, mentions, pull requests in your repos, promise checks | yes |
| Box | files changed in the last 7 days (partner prize) | optional |
| OpenRouter | optional two-sentence morning note | optional |

The gateway URL includes the connection id, as documented by Fly.io:

- Sprites 2: `http://sprite.internal/v1/gateway/<provider>/<connection_id>/<path>`
- Sprites 1: `https://api.sprites.dev/v1/gateway/<provider>/<connection_id>/<path>`

The agent finds it by running `sprite-env connectors find <provider>` inside the Sprite, or from `WYS_GITHUB_GATEWAY`, `WYS_BOX_GATEWAY` and `WYS_OPENROUTER_GATEWAY` if you set them. If a connector is not granted, the page says **not connected**. In live mode it never substitutes sample data.

## Run it on a Sprite

Inside the Sprite:

```bash
git clone https://github.com/serafin829-lgtm/while-you-slept.git ~/while-you-slept
cd ~/while-you-slept
bash scripts/deploy-on-sprite.sh
```

The script checks the Node version, prints the connectors this Sprite can see, registers the `http` service on port 8080 with the database on the Sprite disk, and calls `/api/health`, `/api/connectors` and `/api/prove`. Then run `sprite url update --auth public` from your own machine and open the URL.

## Public demo and private installation

Standalone live servers and the deployment script enable public demo mode by default. In this mode the app:

- reads only repositories verified as public on GitHub, and checks their visibility again before showing saved results;
- does not read Box files or call OpenRouter;
- uses a separate database, so nothing saved by a private installation is served publicly;
- rejects anonymous decisions and promises, and limits sweeps to one per minute; repeated requests return the latest saved sweep;
- reuses connector proofs for 10 seconds and retains only the latest 200 sweeps.

For a private installation that reads your private repositories and Box files, keep the Sprite URL private and deploy with `WYS_PUBLIC_DEMO=0 bash scripts/deploy-on-sprite.sh`. Only that private mode supports saved decisions and promises.

Grant the GitHub connector (and Box / OpenRouter if you want them) to the Sprite in the Fly.io dashboard under Sprites → Connectors.

## Run locally

```bash
npm test        # 15 checks against local stand-ins of the gateway
WYS_MODE=demo PORT=8080 node src/server.mjs
```

Locally there is no Sprite, so no connector is reachable. `WYS_MODE=demo` shows clearly labelled sample data. The default `live` mode shows that nothing is connected.

## Nightly sweeps, honestly

A Sprite sleeps when idle, and a timer inside a sleeping process does not run. So the nightly sweep works like this: while the process is awake it sweeps every 12 hours (`WYS_SWEEP_EVERY_HOURS`), and when the Sprite wakes up and the last sweep is older than that, it runs a catch-up sweep. Each sweep records whether it was manual, scheduled or catch-up.

## Key audit, honestly

The audit scans environment variable names and values, and text files in the app folder, `~/.config` and `/data`, for provider token shapes. It reports what it checked. It does not inspect other processes or remote storage.

## Ugly sweater mode

The **Ugly sweater** button turns the desk into diagonal red-and-green wrapping paper, yellow Comic Neue headlines with a red shadow, a pom-pom garland and dotted pink notes. It is our entry for the Ugliest Sweater Award.

## API

| Endpoint | What it returns |
|---|---|
| `GET /api/health` | runtime, boot time, sweeps stored, persistence, schedule |
| `GET /api/connectors` | which connectors this Sprite can reach, and how they were found |
| `POST /api/sweep` | runs a sweep and returns the brief |
| `GET /api/latest` | last sweep, history, promises, events |
| `GET /api/prove` | one live call per connected provider, with latency |
| `POST /api/decide` | private installation only: `later`, `dismissed`, `done`, `clear` |
| `POST /api/promise` | private installation only: record "I'll handle it" for a repo issue or pull request |

## Stack

Node.js standard library only (including `node:sqlite`). No dependencies, no build step. Fonts are bundled.

## License

MIT. Fonts: Fraunces, Inter, Geist Mono and Comic Neue, SIL Open Font License.
