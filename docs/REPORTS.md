# Reports

The page has two top-level views. **Play** holds the board, controls and the Decision Observatory. **Reports** hides the board and shows results, players and every recorded opponent decision. Switching only shows and hides the views: the running match is not reloaded, conceded or moved, and a line can be drawn only in Play. The address keeps the view (`#reports/log`), Back returns to the last one, and a link to Reports still starts or resumes the match underneath.

Reports reads what the game already recorded. It adds no table, column, model call, tracking or new stored data.

## Views

| Tab | Shows | Source |
|---|---|---|
| Record | Matches, win rate with its 95% interval, averages, streaks, results over time, breakdowns by difficulty, opponent version, starting seat and ending, and how the opponent decided | `matches` |
| Players | One row per player with a breakdown and the latest 10 verified matches | `matches`, verified ranked only |
| Matches | Match explorer: period, difficulty, Jev version, opponent, type and result filters, five sort orders, 25 a page | `matches` |
| Leaderboards | The existing verified leaderboards with their own difficulty filter | `matches` |
| Jev log | Every opponent turn of one match, with filters, sorting and a detail view | The match journal |
| Match analytics, Candidates, Event timeline, Replay | The existing panels, for the match in Play or any of your own matches | The match journal |

Opening one of your other matches shows it in Reports only. The match in Play stays on its board.

## Scopes and access

The server enforces these rules in `src/reports.js`; the page only mirrors them.

- **My record** is every match owned by the caller's session or Discord account, practice included.
- **World, Server and Channel** hold verified ranked results only. Server and Channel need the caller's own live, signed launch context, as the leaderboard does. A filter cannot widen them.
- Community rows carry the leaderboard display name and match totals. They carry no user, match, server or channel ID and no moves. A match ID appears only on the caller's own rows.
- Record, Players and Matches hold results only while their tab is on screen. Every load, scope change, refusal and tab change empties all three, hidden ones included, and an answer that arrives late is dropped.
- A turn log, turn detail or evidence file is served to the match owner only. Anyone else gets the same 404 as for a match that does not exist.
- Limits: 600 report requests and 3,000 log requests per session per hour.
- The leaderboard's `nextCursor` holds a shortened hash of the board and a position. It used to hold the last player's Discord user ID and the server or channel ID in base64. Because it is now a position, a result that lands between two page loads can move a row across the page break. A cursor from another board, or an old one, gets a 400.

## Definitions

- **Win rate** is wins divided by matches with a result (wins, losses and draws). A conceded match, or one left past its 24-hour limit, is a loss, as on the leaderboard. Matches still open or voided are counted as unfinished and are not in the denominator. The interval is a 95% Wilson interval.
- Matches are dated by their start. Days and weeks are UTC, and weeks start on Monday.
- Up to the newest 200 matches in the chosen period are read, because each stored match holds its whole journal (about 600 KB when complete). The page says so when there are more.
- **How the opponent decided** covers the newest 20 of those matches. The page states how many turns and matches that was.
- **Boxes given up** is the best search margin among the legal lines minus the margin of the line played. It is exact only when the position was solved to the end, and otherwise a hint, not proof of a mistake. Margins within a billionth of each other count as a match. Easy matches have no search, and turns with one legal line have no alternative, so neither is measured.
- Quality, confidence and decision time use turns whose recorded source is `jev`. Solved, forced, local and fallback turns are counted by source and never judged as Jev.
- **Share of requests** divides an error count by the requests sent to Jev in the sampled turns.

## The Jev log

A turn is one line drawn by the opponent. A capture gives another turn. A decision that is still pending, or was lost before a line was drawn, is listed as having no move, with its errors.

Each detail view gives the board before and after the line, the legal lines in fixed order (by line number) with their features and search result, the question and options Jev was given, its choice, confidence and probabilities, model, rules, search and prompt versions, request timing, retries and errors, the outcome, and a link to the replay. Anything an older journal did not record is listed under "Not recorded for this turn".

**Jev favored** is Jev's own choice. When the game had solved the position and offered Jev only the equally good lines, the detail says so and marks the lines Jev was not shown. No reasoning is shown, because Jev returns none.

## Jagged evidence

On a turn Jev decided, the player can name a better legal line, say why, review the exact JSON and save it. This is started by the player every time. Nothing is uploaded: the flag stays in this browser's storage and the file goes to the device. Turns decided by search, by local code or with one line left, and browser practice, cannot be reported.

`GET /api/reports/matches/:id/turns/:key/evidence` builds the file from an allowlist (`buildEvidence` in `public/report-model.js`), and the page adds the player's line and reason (`flagEvidence` in `public/report-core.js`).

| In the file | Left out |
|---|---|
| Board before the line, score, legal lines with features and search results | The raw provider reply and any field not on the allowlist |
| Question, options, choice, confidence, probabilities | State and request hashes |
| Proposal, line played, search comparison | Match, account, session, Discord user, server and channel IDs, names, credentials |
| Model, rules, search and prompt versions, timing, tries, error codes, token counts | Exact times |
| Decision time to the minute | |

Free text, including the player's reason, has links, email addresses, mentions, long numbers and token-like strings replaced with `[removed]`. This is pattern matching: it cannot recognize a plain name, which is why the page asks the player to leave names out and to read the file first.

## Endpoints

All are `GET`, need a session, and answer `Cache-Control: no-store`.

| Endpoint | Returns |
|---|---|
| `/api/reports/overview` | Headline figures, trend, breakdowns, decision sections |
| `/api/reports/players` | Players in a community scope |
| `/api/reports/matches` | Match explorer page |
| `/api/reports/matches/:id/turns?after=N` | Every compact turn (a match has at most 40 lines, so `nextAfter` is always null) |
| `/api/reports/matches/:id/turns/:key` | One turn in full |
| `/api/reports/matches/:id/turns/:key/evidence` | Sanitized evidence, or 422 when Jev did not choose the line |

Query parameters for the first three: `scope` (`mine`, `world`, `server`, `channel`), `period` (`7d`, `30d`, `90d`, `all`), `difficulty`, `model`, `opponent`, `ranked`, `outcome`, `sort` (`newest`, `oldest`, `best`, `margin`, `closest`), `offset`. Unknown values get a 400.

`public/report-core.js`, `public/reports.js` and `public/reports.css` are byte-identical in Slide Score and Box Score. Change them in both.
