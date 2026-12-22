# Third-party notices

G-Chat itself is licensed under `AGPL-3.0-only` (see [LICENSE](LICENSE)). The project also depends on third-party npm packages, which remain under their own licenses. This file summarizes the license-relevant dependencies and project assets/data, and the metadata gaps found in the checked-in `backend/package-lock.json` and `frontend/package-lock.json` lockfiles (lockfile version 3). It is a notice, not legal advice; review the upstream package metadata and license texts before redistributing.

## Notice-relevant dependencies

| Package | Version | License | Where used | Local license file |
|---|---|---|---|---|
| `web-push` | `3.6.7` | MPL-2.0 | Backend runtime | `backend/node_modules/web-push/LICENSE` (copyright 2015 Marco Castelluccio) |
| `lightningcss` and its platform-specific optional `lightningcss-*` packages | `1.32.0` | MPL-2.0 | Frontend build tooling / dependency tree | `frontend/node_modules/lightningcss/LICENSE` for the installed root package; platform packages may not be installed on this host |
| `caniuse-lite` | `1.0.30001835` | CC-BY-4.0 | Frontend build tooling / dependency tree | `frontend/node_modules/caniuse-lite/LICENSE` |
| `argparse` | `2.0.1` | Python-2.0 | Frontend build tooling / dependency tree | `frontend/node_modules/argparse/LICENSE` |

### Attribution and source notices

- **`web-push`** (`web-push-libs/web-push`): Copyright 2015 Marco Castelluccio. Licensed under the Mozilla Public License, v. 2.0 (`MPL-2.0`). The full license text ships in `backend/node_modules/web-push/LICENSE` and is also available at <https://mozilla.org/MPL/2.0/>.
- **`lightningcss`** (`parcel-bundler/lightningcss`): Licensed under the Mozilla Public License, v. 2.0 (`MPL-2.0`). The full license text ships in `frontend/node_modules/lightningcss/LICENSE`. The frontend lockfile also contains platform-specific optional `lightningcss-*` packages under the same license; many are not installed on this Windows host.
- **`caniuse-lite`** (`browserslist/caniuse-lite`): Data by Ben Briggs and contributors, licensed under Creative Commons Attribution 4.0 International (`CC-BY-4.0`). The full license text ships in `frontend/node_modules/caniuse-lite/LICENSE` and is available at <https://creativecommons.org/licenses/by/4.0/>.
- **`argparse`** (`nodeca/argparse`): Licensed under the Python Software Foundation License Version 2 (`Python-2.0`). The full license text ships in `frontend/node_modules/argparse/LICENSE`.

## Other npm dependencies

Except for the metadata gaps listed below, all other package entries in the two lockfiles declare permissive licenses: MIT, ISC, Apache-2.0, BSD-2-Clause, BSD-3-Clause, or 0BSD. License texts are generally included in each installed package's directory under `node_modules` when shipped by the package; preserve those notices when redistributing.

Lockfile metadata counts at the time of this audit:

- `backend/package-lock.json` (191 package entries): MIT 157, ISC 8, Apache-2.0 19, BSD-2-Clause 2, BSD-3-Clause 2, 0BSD 1, MPL-2.0 1, missing license field 1.
- `frontend/package-lock.json` (253 package entries): MIT 204, ISC 12, Apache-2.0 14, BSD-2-Clause 6, BSD-3-Clause 2, CC-BY-4.0 1, Python-2.0 1, MPL-2.0 12, missing license field 1.

## Metadata gaps and missing local license files

- **`@getbrevo/brevo@6.0.3`** (backend runtime): no `license` field in the lockfile entry or installed `package.json`, and no `LICENSE` file in the installed package directory. The package's npm README displays an MIT badge, but the license text was not present locally; confirm the license with the upstream package before redistributing. The package's `package.json` repository is `getbrevo/brevo-node`.
- **`xmlhttprequest-ssl@2.1.2`** (frontend dependency tree): no `license` field in the lockfile entry or installed `package.json`, but `package.json` has a `licenses` field declaring MIT and the installed `LICENSE` file contains the MIT text (Copyright (c) 2010 passive.ly LLC).

The following installed packages declare a permissive license in package metadata but had no root `LICENSE`, `LICENSE.md`, `COPYING`, or similar file in their installed directory during this audit:

- Backend: `cookie-signature@1.0.6` (MIT), `data-uri-to-buffer@4.0.1` (MIT), `glin-profanity@3.3.0` (ISC), `http_ece@1.2.0` (MIT). `sift@17.1.4` (MIT) includes its license text as `MIT-LICENSE.txt`.
- Frontend: `@esbuild/win32-x64@0.28.2` (MIT), `@humanfs/types@0.15.0` (Apache-2.0), `esrecurse@4.3.0` (BSD-2-Clause), `imurmurhash@0.1.4` (MIT), `keyv@4.5.4` (MIT), `natural-compare@1.4.0` (MIT).

Many platform-specific optional packages (for example non-Windows native binaries) were not installed on the audit host and were not locally inspected. Check their package metadata and shipped license files on your target platform if you distribute them.

## Assets and data

| Asset or data | Source and license |
|---|---|
| Logo, favicon, and icon files under `frontend/public` | Project branding; not licensed for reuse. See [BRANDING.md](BRANDING.md). |
| Avatars | DiceBear `adventurer` style by Lisa Wischofsky; licensed under CC BY 4.0 (see attribution below). |
| Notification sound | Mixkit "Modern technology select", used under the Mixkit Sound Effects Free License (https://mixkit.co/license/). |
| Fonts: Sora and Inter | Google Fonts; SIL Open Font License 1.1 (`OFL-1.1`). Sora: Copyright 2019 The Sora Project Authors. Inter: Copyright 2020 The Inter Project Authors. |
| Emoji picker: `@emoji-mart/data` 1.2.1 and `@emoji-mart/react` 1.1.1 | MIT (from installed package metadata; `missive/emoji-mart`). |
| Icon library: `lucide-react` 1.21.0 | ISC (from installed package metadata; `lucide-icons/lucide`). |
| Word lists and bot data files (`backend/src/data/manglish-profanity.json`, `backend/src/data/botBlockedPhrases.json`, `backend/src/data/botClosingReplies.json`, `backend/src/data/botCrisisTerms.json`, `backend/src/data/botFallbackReplies.json`) | Written for this project, covered by the project license (AGPL-3.0). |
| Question game questions (`backend/src/data/questions.json`) | Written for this project, covered by the project license (AGPL-3.0). |
| Bot system prompt (`backend/src/bot/umeshSystemPrompt.txt`) | Written for this project, covered by the project license (AGPL-3.0). |

Avatars: 'Adventurer' by Lisa Wischofsky, licensed under CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/), rendered with DiceBear (https://www.dicebear.com)
