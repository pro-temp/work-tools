---
name: instruction-audit
description: Review or revise persistent instructions in files such as AGENTS.md, CLAUDE.md, and SKILL.md. Identify rules that can lead an agent to take the wrong action, ask for approval repeatedly, stop early, or produce formulaic writing.
---

# Reviewing persistent instructions

## Evidence and scope

- Start with the file or directory the user named. Follow inheritance, imports, links, and trigger conditions to find the relevant rules. When several tools share instructions, locate the maintained source and check what each tool actually loads. Assess conflicts among rules that apply to the same scenario.
- Use the wording, project facts, and the user's authorization to determine how a rule affects a task. Consult model-specific documentation or observed behavior only when a finding depends on that model. If the model or source cannot be verified, qualify that finding and continue reviewing what the local evidence supports. To trace an earlier model-specific recommendation, consult the [source notes](references/sources.md).

## Trace the decision

For each finding, cite the clause, identify the decision it changes in a reachable task, and describe the consequence. For duplicates, show both sources and where they load together.

- Trace a stall to the instruction that turned a preference into a prerequisite. Identify the input the action actually requires.
- Check broad triggers, unconditional reads, and fixed quotas for searches, tests, or delegation against the tasks that pay their cost.
- For formulaic writing, connect the repeated phrase or structure to the instruction that elicits it.
- Before merging rules, identify the business fact, permission boundary, compatibility constraint, or release condition each protects.

Review requests end with findings. When edits are authorized, revise the responsible source within scope; report findings only for out-of-scope shared sources. Check the affected routes and references, then replay the triggering scenario against the revised wording. Report token savings only when measured.
