# forever-parse

Compare your World of Warcraft: Forever raid parses with top parses from [Warcraft Logs](https://forever.warcraftlogs.com).

Enter a character name, then pick a boss. The app reads your log and a top parse of the same class and spec, explains the biggest differences, and compares buffs, consumables, gear and the timing of every cast.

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

Each visitor's own browser looks up the logs, because Warcraft Logs limits requests per internet address and Render's free servers share theirs with other customers. The server gives the browser a read-only access token for that. The client secret stays on the server, but a visitor could copy the token and use up your hourly points. Deleting the client on Warcraft Logs ends the token.

The free plan sleeps after 15 minutes without visitors, and the next visit takes about a minute to load. Each visitor can make 150 requests an hour (`REQUESTS_PER_HOUR`).

## How the advice works

The advice comes from fixed rules in `src/analyze.js`, not from an AI model. They compare deaths, casts per minute, long pauses, ability use, consumables, buff uptime, overhealing and enchants. The five biggest differences are shown.

- Your latest kill is only ever compared with better parses of the same class and spec. Rank 5 meets ranks 1 to 4. You can pick another kill or other parses.
- **By rank**: one parse ranked 1 to 5 and one ranked 20 to 30, within 30 seconds of your kill time. If nobody at those ranks fits, the nearest ranks that do are used and the app says so.
- **Same kill time**: the three best parses within 10 seconds of your kill time.
- If no better parse in the top 500 is that close, the app says so and uses the closest kill times.
- Each tip says how many of the compared parses it applies to.
- Attribute totals are taken at the pull, so they include buffs, food and elixirs.
- World buffs are listed if they appear in a log but never recommended, because Forever removes them in raids.
- Buffs are recognised by spell ID, then by name. To add one the app misses, edit `src/consumables.js`.

## Talents

Logs hold each talent's ID and rank. Names and descriptions come from Wowhead's WoW Forever talent calculator, which the server reads once a day. Your talent trees are drawn beside one other player's at a time, laid out as in the game.

## Raid buffs

Logs do not record Windfury Totem as a buff, so its uptime is worked out from the extra attacks it gives the raid: ten seconds without one counts as down. Other totems cannot be timed, because Totemic Call does not say which totems it placed.

## Debuffs on the boss

Uptime of the debuffs that help the whole raid, yours against theirs. Only bosses count, not adds. In fights with several bosses, the boss that had the debuff longest is used. The list is in `src/debuffs.js`.

## Cast timeline

The chart shows the boss's casts, both players' pauses, their cooldowns and items, and their main abilities. Boss casts come from each player's own log. Repeats within 4 seconds are drawn as one, and abilities that run for more than 40% of the fight are left out as normal attacks. Fights with many abilities show the 8 rarest. Because two kills never run on the same clock, "each boss ability" matches the first use with the first, the second with the second, and so on. Click a boss ability to step through its uses. "Adds" shows when up to three kinds of add were casting, so an add that never casts does not appear. Spell icons load from Wowhead.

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
