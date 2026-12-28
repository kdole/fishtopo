# Security rules

What must stay true. Each rule names what guards it; **by hand** means nothing does, so look at it in review. Why: the ADR. Change a rule only with a new ADR.

## The page
| Rule | Guarded by |
|---|---|
| The live site never takes a data address or region from the URL (ADR-071) | `check-build.mjs` (gates the deploy), `smoke:security` |
| The page runs only its own scripts: no `unsafe` in `script-src`, the one inline script allowed by its hash (ADR-071) | `check-build.mjs`, `smoke:security` |
| It connects only to the hosts in `connect-src` (`app/public/_headers`); adding one is a decision (ADR-071). `blob:` there is the page's own data (ADR-087) | `smoke:security` |
| Links that come from map data are `https:` only (ADR-071) | `mpa.test.ts` |
| Text from users, files, links or map data goes in as text, never as HTML (`ui/dom.ts`); `innerHTML` only for our own fixed SVG | by hand: `grep -rn innerHTML app/src` |
| Links and GPX files are checked when read; what makes no sense is ignored | `viewlink.test.ts`, `live.test.ts`, `smoke:tools` (GPX files) |

## Live location sharing
| Rule | Guarded by |
|---|---|
| Names and positions are encrypted on the device; the key's secret stays after the `#` and reaches no server (ADR-082) | `live.test.ts` for the encryption; what is sent: by hand |
| Nothing connects or is shared before the user says so (ADR-082) | by hand |
| The relay gives positions only to members who have sent one (ADR-083) | `smoke:live` |
| Nobody can act as another member: the public number comes from a secret token (ADR-083) | `limits.test.ts`, `smoke:live` |
| Only our own site may connect; groups end within 24 h, 20 members at most (ADR-082) | `smoke:live` |
| Floods and malformed messages end the connection (ADR-083) | `limits.test.ts`, `smoke:live` |
| The relay logs nothing (ADR-082) | by hand: `observability` off in `app/wrangler.jsonc`, no `console` in `app/worker/` |

## Deploying and publishing
| Rule | Guarded by |
|---|---|
| A deploy needs Krishna's approval; secrets only in the `production` environment, main only (ADR-075) | GitHub settings |
| The job that runs the app's packages has no secrets; the deploy job installs only wrangler, locked, without install scripts (ADR-075) | by hand: `deploy-app.yml` |
| GitHub actions are pinned to commits; workflows get `contents: read` (ADR-075) | by hand |
| Main can't be deleted or force-pushed (ADR-075) | GitHub ruleset `protect main` |
| New data is checked against the live build and charted soundings before it is published (ADR-077) | `fishtopo publish`, `test_check.py` |
| Deleting on R2 is a separate, explicit step that keeps the live build and the one before it (ADR-085) | `test_prune.py` |
| Each token can do one job only; expiry dates are in PROGRESS | by hand |
| No secret is printed, logged or committed. They live in the Keychain and in GitHub's `production` environment | `.gitignore` for `.env` files; the rest by hand |

The repo is public: anything committed can be read by anyone.
