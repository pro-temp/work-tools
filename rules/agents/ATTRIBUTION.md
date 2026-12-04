# Source Attribution and Upstream License

This file holds source attribution and license text moved out of [AGENTS.md](./AGENTS.md) so the global instructions loaded into every agent session stay concise.

## Maintained Sources

- Edit `rules/agents/AGENTS.md` in this repository. `scripts/install.ps1` links `~/.agents/AGENTS.md` to `rules/agents/AGENTS.md` and `~/.agents/ATTRIBUTION.md` to `rules/agents/ATTRIBUTION.md`.
  - Codex: `~/.codex/AGENTS.md` (symlink -> `~/.agents/AGENTS.md`)
  - Gemini / Antigravity: `~/.gemini/config/GEMINI.md` (symlink -> `~/.agents/AGENTS.md`)
  - Claude Code: `~/.claude/CLAUDE.md` (`@../.agents/AGENTS.md`)

## Upstream Sources

- The deliverable, initiative, and verification guidance in [AGENTS.md](./AGENTS.md) draws on [OpenAI's GPT-6 Astra guide](https://developers.openai.com/api/docs/guides/latest-model?model=gpt-6-astra#prompting-best-practices), consulted on 2026-11-18.
- Earlier revisions of `AGENTS.md` also included TypeScript code-style rules adapted from [anomalyco/opencode AGENTS.md, commit b79dce4ce30954a437344beaa9fa7fe4b965f28b](https://github.com/anomalyco/opencode/blob/b79dce4ce30954a437344beaa9fa7fe4b965f28b/AGENTS.md#style-guide) and frontend defensive guidelines; those prose sections were pruned after blinded ablation testing in favor of project-level lints and tests. The upstream MIT license notice is retained below for historical attribution.

## Upstream MIT License

Upstream [MIT license at the same commit](https://github.com/anomalyco/opencode/blob/b79dce4ce30954a437344beaa9fa7fe4b965f28b/LICENSE):

```text
MIT License

Copyright (c) 2025 opencode

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
