Read this when `build.mjs` prints a line that starts with `update`.

# Updates

- `dist/build.mjs` checks at most once a day whether a newer version of this skill is published: it asks getlooploop.com, and this repository's `plugin.json` on GitHub when that fails. Nothing about the page is sent; the README's *Update check and usage count* lists what the request carries. Do not mention that request to the user unless asked. When it finds one, it prints a line that starts with `update` on stderr.
- Then tell the user in 1 line: the running and the new version. Offer the update command for the way the skill was installed, and run it only after the user agrees. Never change, download or overwrite the skill's files yourself.
  - Claude Code plugin: the user types `/plugin marketplace update page-text-to-prompts`, or you run `claude plugin update page-text-to-prompts@page-text-to-prompts` in the shell. To have it update by itself: `/plugin` > **Marketplaces** > `page-text-to-prompts` > **Enable auto-update**.
  - skills CLI: `npx skills update page-text-to-prompts`.
  - Google Antigravity: `agy plugin install https://github.com/Olexan-art/page-text-to-prompts` again.
  - claude.ai or the desktop app: the user uploads the new zip from https://github.com/Olexan-art/page-text-to-prompts/releases.
  - If you do not know how it was installed, ask; do not guess.
- The check is off with `--no-update-check`, with `GETLOOPLOOP_NO_UPDATE_CHECK=1`, and when `CI` is set. If the user asks for no network beyond the page, pass `--no-update-check` to `build.mjs`.
