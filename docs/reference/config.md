---
description: 'Directory layout, `dek.toml`, frontmatter, `voice.toml`, tokens, layouts.'
---

# Configuration

There are three places to configure dek: the project's `dek.toml`, the frontmatter of each deck's `script.md`, and the optional `voice/` files inside a deck.

## Directory layout

```
my-talks/
├── dek.toml
├── .gitignore
├── .rumdl.toml
├── theme.css
├── tsconfig.json
├── AGENTS.md
├── assets/
├── refs/                          # gitignored; fetched again from [refs]
│   ├── owner/repo/deck/
│   └── file/deck/                 # a pack's, unpacked again from packs/
├── packs/                         # committed: the packs dekc ref pinned
├── plugins/                       # optional: plugins of the project's own
│   └── my-plugin/
│       └── plugin.json
├── decks/
│   └── 2026-04-vite/
│       ├── script.md
│       ├── theme.css
│       ├── voice/                 # optional
│       │   ├── voice.toml
│       │   ├── dict.toml
│       │   └── pin/
│       ├── slides/
│       ├── assets/
│       ├── dist/
│       │   ├── 2026-04-vite.html
│       │   ├── 2026-04-vite.png
│       │   ├── 2026-04-vite.pdf
│       │   ├── 2026-04-vite.pptx
│       │   ├── 2026-04-vite.mp4
│       │   ├── 2026-04-vite.vtt
│       │   ├── 2026-04-vite.chapters.txt
│       │   └── 2026-04-vite.credits.txt
│       └── .cache/
│           ├── voice/
│           ├── video/
│           ├── shots/
│           └── pptx/              # dekc pptx spec: deck.pptx.json, spec.json, parts
└── .dek/
    ├── schema.json
    ├── slide.d.ts
    ├── renames.json               # committed: the ids dekc mv renamed
    ├── marks.json                 # gitignored: the beats marked while rehearsing
    ├── annotations.json           # gitignored: the notes written in annotate mode
    ├── server.json                # while a dev server for the project runs
    └── servers/                   # ignores itself: dek writes a .gitignore into it
        └── 2026-04-vite.json      # while a dev server for that deck alone runs
```

The boundary between project and deck is explained in [Projects and Decks](/guide/structure).

## `dek.toml`

```toml
# dek project
url = "https://example.com/talks/"
max_classes = 40
cjk_per_minute = 300
latin_per_minute = 130

[voice]
engine = "voicevox"
speaker = "ずんだもん/ノーマル"
speed = 1.0

[pack]
license = "CC0-1.0"

[refs]
"hajimism/dek/why-dek" = "89fbd5a0c1d2e3f4a5b6c7d8e9f0a1b2c3d4e5f6"

[plugins.study]
```

| Key | Default | Purpose |
| --- | --- | --- |
| `url` | none | The absolute http(s) URL `dist/` is served from. With it, `dekc build` writes `og:url` and a first-slide `og:image`; `--url` overrides it. See [On the web](/guide/present#on-the-web) |
| `max_classes` | none | Seed for a new deck's `max_classes`; see [Frontmatter](#frontmatter) |
| `cjk_per_minute` | none | Seed for a new deck's `cjk_per_minute` |
| `latin_per_minute` | none | Seed for a new deck's `latin_per_minute` |
| `voice.engine` | `"voicevox"` | Engine name (`voicevox`, `aivis`, `coeiroink`, `sharevox`), a name and a local port (`voicevox:50021`), or a base URL |
| `voice.speaker` | required when `[voice]` is present | Speaker, as `name/style` |
| `voice.speed` | `1.0` | Speaking speed |
| `pack.license` | none; `dekc init` writes `"CC0-1.0"` | The license `dekc pack` hands a deck over under: `"CC0-1.0"`, which lets the reader reuse the deck freely, with no credit owed, as a template is meant to be used, or `"CC-BY-4.0"`, which asks for credit. The pack carries its legal code as `LICENSE`, in place of the project's own LICENSE file. Without it, the pack carries the project's LICENSE file, or none, and `dekc pack` warns. Nothing else reads it: a ref on GitHub reads the repository's LICENSE file |
| `refs` | none | Each ref and what it is pinned to: `owner/repo/deck` to a 40-character commit sha, a pack's `file/<deck>` to the 64-character sha256 of its files. A ref's deck name is up to 64 letters, digits, dots, dashes, and underscores of any script, and 200 bytes at most; it does not start with a dash, holds no character a person cannot see, and writes each accented letter as one character (NFC). A key that is no such name stops dek.toml from loading, with an error that gives its line and never repeats it: delete the line, and for a pack its `packs/<deck>.tgz` and `refs/file/<deck>`, then pin the deck again. `dekc ref` writes it; see [Refs](/reference/cli#refs) |
| `plugins` | none | A table per [plugin](/reference/plugins) the project uses, `[plugins.<name>]`, for the `dek-<name>` the user installed. The name is a lowercase letter, then lowercase letters, digits, and hyphens, at most 40; `dek` and `md` are taken. A table takes no key yet, and one there is `DEK008`: a project chooses a plugin, never a path or a program to run. `dekc sync` pins each in `plugins/<name>/plugin.json` |

dek ignores keys it does not know, and lint names each one as `DEK008`, with the key it most likely meant.

`max_classes`, `cjk_per_minute`, `latin_per_minute`, and `[voice]` are seeds: `dekc new` copies the first three into the new deck's frontmatter and `[voice]` into `voice/voice.toml`, and from then on the deck reads only its own copy. Changing them in `dek.toml` leaves the decks already made as they were. A deck that leaves out a key `dek.toml` sets to something other than the default is a `DEK008` warning whose hint names the line to add.

## Frontmatter

The schema is defined with Zod and written to `.dek/schema.json` on every sync. The `$schema` comment on the first line lets yaml-language-server validate as you type.

```yaml
---
# yaml-language-server: $schema=../../.dek/schema.json
title: How I Built an HTML Slide Tool
description: What a build system for talks looks like, and why the script comes first.
event: Tokyo Frontend Meetup #42
date: 2026-04-18
duration: 20m
ratio: 16:9
lang: en
---
```

| Key | Required | Value |
| --- | --- | --- |
| `title` | yes | String. Used as the heading of the first skeleton slide when its `##` heading is only an id |
| `description` | no | String. The description a shared link shows; without it, `event` and `date` stand in |
| `event` | no | String. Shown by `dekc ls`; not placed on any slide |
| `date` | no | `YYYY-MM-DD` |
| `duration` | no | `<n>m`, such as `20m`. The talk's budget |
| `ratio` | no | `16:9` (default, 1280 × 720) or `4:3` (1024 × 768) |
| `lang` | no | BCP 47 tag. Becomes `<html lang>` in the player, screenshots, and PDF. Omit it and dek reads the script: kana means `ja`, then Hangul `ko`, then Han `zh`, and anything else `en` |
| `max_classes` | no | The most classes `theme.css` may define (`DEK013`). Default `40` |
| `cjk_per_minute` | no | Speaking rate for CJK text, in characters a minute. Default `300` |
| `latin_per_minute` | no | Speaking rate for other text, in words a minute. Default `130` |
| `pub` | no | The deck's ID on [dek.pub](/guide/publish), `d_` and 10 to 32 lowercase letters and digits. `dekc pub publish` writes it on the first publish; commit it, so a publish from any checkout updates the same deck. Without it, publish makes a new deck, at the slug `--slug` names or the folder's name; a slug the account already has is refused, so a deck copied from another, or one whose line was deleted, needs `--slug` |

Any other key is ignored, and lint names it as `DEK008`.

Section and beat ids match `[a-z0-9-]+` and contain at least one letter. Digits-only ids would collide with numeric `data-step` values.

## `voice/voice.toml`

```toml
engine  = "voicevox"
speaker = "ずんだもん/ノーマル"
speed   = 1
pause   = { sentence = 350, beat = 700 }
```

| Key | Purpose |
| --- | --- |
| `engine` | Engine name or base URL. Default `voicevox`. `DEK_VOICE_URL` overrides it |
| `speaker` | `name/style`. `dekc voice speakers` lists what the engine offers |
| `speed` | Speaking speed. Default 1 |
| `pause.sentence` | Silence between sentences, in milliseconds. Default 350 |
| `pause.beat` | Silence at a beat boundary, in milliseconds. Default 700 |
| `lead` | How far each screen change leads its first word, in milliseconds. Default 300 |
| `beats."<key>".lead` | `lead` into one slide's arrival (`slug`, `slug/0`) or into one beat (`slug/beat-id`, `slug/2`) |
| `beats."<key>".pause` | Silence after that beat, or after a slide's last beat, replacing `pause.beat` |

## `voice/dict.toml`

Readings for words the engine would otherwise mispronounce. Keys are matched as whole ASCII words, longest first.

```toml
[dek]
kana = "デック"

["script.md"]
kana = "スクリプトエムディー"
```

`dekc voice dict add <word> <kana>` adds an entry and writes the file sorted by key, by character code rather than any language's alphabet, so it comes out the same on every machine. A word not in the dictionary is `DEK040`.

## Theme tokens

Custom properties every theme publishes on `.slide`. Never on `:root`.

| Token | Role |
| --- | --- |
| `--fg` `--bg` `--accent` `--muted` | Color |
| `--font-title` `--font-body` | Type |
| `--size-title` `--size-body` `--size-caption` | Size |
| `--gap` `--pad` | Space |
| `--radius` | Corners |
| `--step-transition` | Motion |

## Bundled layouts

Values of `data-layout` in the bundled theme.

| Value | Use |
| --- | --- |
| `title` | A title with no beats |
| `default` | The default for slides with beats. Top-aligned, so the heading stays put as elements appear |
| `two-col` | Two columns |
| `full-bleed` | Edge to edge, no padding |
| `quote` | A quotation |

Skeletons use `title` for a section without beats and `default` otherwise.
