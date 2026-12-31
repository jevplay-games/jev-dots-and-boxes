# Google Analytics

The live site counts visits and games with Google Analytics 4, loaded through Google Tag Manager. This is separate from the match analytics in [ANALYTICS.md](ANALYTICS.md), which stay in this application.

| | |
|---|---|
| Container | `GTM-PK3C7KPB`, shared by jevplay.games and its games. The only place it is set here is `CONTAINER_ID` in `public/site-tags.js` |
| GA4 stream | `G-19T2RGVVGZ`, set in the container |
| Runs on | `dots-and-boxes.jevplay.games` only. Localhost, other hostnames and the Discord Activity (`frame_id` in the address) load nothing. When the site moves, change the hostname in `site-tags.js` and in the container |
| Host policy | `src/common.js` adds the Google hosts to the Content-Security-Policy of pages, except pages opened with `frame_id` and API answers |

## Privacy

- Consent defaults are set before the container loads. Advertising signals are denied everywhere. `analytics_storage` is denied in the 27 EU states, Iceland, Liechtenstein, Norway, the UK and Switzerland, and granted elsewhere. There is no consent banner.
- The page address is reported as origin, path and `utm_*` parameters. Launch links carry a one-time token in the query, so nothing else is kept. The referrer is reduced to its origin, or to origin and path when it is this site.
- Never send names, Discord or community IDs, match or session IDs, moves, prompts or tokens. Push events only through `public/track.js`.
- There is no `<noscript>` frame: the game needs JavaScript, and the frame would skip the hostname, Discord and address rules.

## Events

Every push sets every parameter key, `undefined` where unused, because data layer values persist between pushes. `game_name` is always `dots-and-boxes`.

| Event | When | Parameters |
|---|---|---|
| `page_view` | Page load, sent once by the Google tag | |
| `game_start` | The player's first line is confirmed. Opening the page starts a match by itself, so that is not counted | `game_name`, `opponent`, `difficulty`, `ranked` |
| `game_finish` | The match ends after the player has drawn a line | the same and `result` |
| `login` | Discord sign-in completed after the player pressed Sign in in this tab | `game_name`, `method` = `Discord` |
| `select_content` | The player opens Reports, another report tab, a match log or a replay | `game_name`, `content_type` = `report`, `content_id` = `record`, `players`, `matches`, `leaderboard`, `log`, `overview`, `candidates`, `timeline` or `replay` |
| `export_data` | A file is handed to the browser | `game_name`, `export_format` = `json`, `jsonl` or `csv` |

`opponent` is `jev` or `local`. `difficulty` is `easy`, `normal`, `hard` or `jev`. `ranked` is a boolean. `result` is `win`, `loss`, `draw`, `resigned`, `expired` or `no_contest`, from the player's side.

`opponent` and `ranked` are those the match was opened with, so a start and its finish always agree. A Jev match that continues against the local opponent because Jev was unavailable still finishes as `jev`.

A match is only a baseline when a page first sees it, so a reload repeats neither event. A match resumed after a reload reports its finish only. Not counted: a match left or conceded before the first line, one that ended while no page was watching, and a first or last line whose answer was lost to a reload. The browser notes the last match it reported (`dots-counted` in local storage, never sent), so a second tab does not repeat it.

`tests/site-tags.test.mjs` covers the loader, the policy and the events without contacting Google.

## Live Worker and rollback

The live Worker is `jev-dots-and-boxes`, on the custom domain `dots-and-boxes.jevplay.games`. The committed `wrangler.jsonc` describes the planned rename: its Worker `jev-box-score` and domain `box-score.jevplay.games` do not exist yet, so do not deploy it before the cutover. Use `wrangler.live.jsonc` as described in [Deployment](DEPLOYMENT.md#provisioning).

The version before Google Analytics is `cc1ba5ab-8e96-4c0e-8c82-6c7453d48465` (built from `7f77ee8`). To go back:

```sh
npx wrangler rollback cc1ba5ab-8e96-4c0e-8c82-6c7453d48465 --name jev-dots-and-boxes
```

To stop only the analytics, remove the `site-tags.js` line from `public/index.html` and deploy.
