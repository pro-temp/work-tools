---
name: next
description: >-
  Inspect the current conversation progress and workspace state, then present
  up to 3 concrete, context-aware Chinese next-step suggestions as a native
  clickable ask_question card. Use when the user invokes /next or asks for
  interactive next-step options to choose from.
---

# 交互式下一步建议

1. 从本轮交付、变更和未决事项取材。若当前是 Git 工作区且本轮尚无状态，可读一次 `git status --short`，大输出只取前约 30 行。冷启动且工作树干净时可看 `git log -n 3 --oneline`。命令不可用或失败时沿用对话上下文。
2. 没有具体任务、变更或待决事项时，用一句中文询问用户想做什么。有依据时，按收益列出 1–3 个当前可执行的中文选项，每项一行，指明文件、命令或待决点。
3. 调用 `ask_question` 展示一次「接下来想先做哪一步？」：首项以 `(Recommended)` 开头，选项不加编号且不手写 `Other`（由 UI 自动添加）。工具不可用或失败时，改用[常驻规则](../../rules/AGENTS.md)的数字纯文本格式。
4. 用户取消或表示暂缓时简短回应。选定后直接执行；涉及破坏性、不可逆、外部副作用或缺少必要输入时先确认。
