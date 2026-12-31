# forever-parse

Compare your World of Warcraft: Forever raid parses with top parses from [Warcraft Logs](https://forever.warcraftlogs.com).

Enter a character name to see their latest parses, then pick a boss. The app reads your log and a top parse of the same class and spec, explains the biggest differences, and compares buffs, consumables, gear and the timing of every cast.

## Run it

Needs Node.js 20.12 or newer. There is nothing to install.

```sh
npm run demo   # sample data, no API key needed
```

For real logs you need a free Warcraft Logs API key:

1. Create a client at <https://forever.warcraftlogs.com/api/clients/>. Leave "Public Client" unticked. Any redirect URL works, for example `http://localhost`.
2. Keys created before 29 September 2026 must be opted in to the new API limits at <https://forever.warcraftlogs.com/profile>. Newer keys already are.
3. Copy `.env.example` to `.env` and fill in the client ID and secret.
   New keys can take a few minutes to start working.
4. Run `npm run check` to test the key. It also prints the raids and rulesets Warcraft Logs reports.
5. Run `npm start` and open <http://localhost:3000>.

The secret stays on the server and is never sent to the browser.

## Put it online

`render.yaml` sets the app up on [Render](https://render.com)'s free plan. In the Render dashboard choose New, then Blueprint, pick this repository, and enter the client ID and secret when asked.

### Let visitors sign in

Warcraft Logs limits requests per internet address, and Render's free servers share theirs with other customers, so lookups from the server are often refused. To avoid that, visitors can sign in to Warcraft Logs and their own browsers do the lookups:

1. Create a second client at <https://forever.warcraftlogs.com/api/clients/>. Set the redirect URL to your site's address followed by `/login`, for example `https://forever-parse.onrender.com/login`, and tick "Public Client".
2. Set `WCL_PUBLIC_CLIENT_ID` to its client ID in Render's Environment page. It is not a secret.

The sign-in is kept in the visitor's browser and never reaches this server. Without `WCL_PUBLIC_CLIENT_ID` the server does the lookups with its own key.

The free plan sleeps after 15 minutes without visitors, and the next visit takes about a minute to load. Each visitor can make 150 requests an hour (`REQUESTS_PER_HOUR`).

## How the advice works

The advice comes from fixed rules in `src/analyze.js`, not from an AI model. They compare deaths, casts per minute, long pauses, ability use, consumables, buff uptime, overhealing and enchants. The five biggest differences are shown.

- Your latest kill is compared with the three highest parses of the same class and spec whose kill time is within 10 seconds of yours. You can pick another kill or other parses.
- If no parse is that close, the app says so and uses the closest kill times it finds in the top 500.
- Each tip says how many of the compared parses it applies to.
- Attribute totals are taken at the pull, so they include buffs, food and elixirs.
- World buffs are listed if they appear in a log but never recommended, because Forever removes them in raids.
- Buffs are recognised by spell ID, then by name. To add one the app misses, edit `src/consumables.js`.

## Gear

Item stats come from Wowhead's tooltips, read when needed and kept in `.cache/` for a week. Each slot shows what the other player's item has over yours, such as "+7 Strength, −3 Agility".

Slots are ranked with [Swing Timer's stat weights](https://swingtimer.com/wow-forever/stat-weights/) of 28 December 2026, copied into `src/weights.js`. Update that file when new weights come out. Enchants, weapon damage, set bonuses, procs and on-use effects are not scored.

## Limits

- Only public logs with ranked kills can be compared.
- API points are shared by everyone using the server. In testing a free key (1,000 points and 250 database points an hour) covered only about 8 to 10 players an hour. To save points, fights are remembered for a day, leaderboards for 6 hours and everything else for 10 minutes. This memory is cleared whenever the server restarts or sleeps.

## Tests

```sh
npm test
```
