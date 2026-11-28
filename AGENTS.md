# Agent instructions

Read `CLAUDE.md` for the project's architecture, conventions, and commands.

## End-of-turn commits

- Before the final reply of every turn that changes repository files, commit
  the completed work with a clear, descriptive message. This is standing
  authorization to commit; do not ask for confirmation each turn.
- Run the checks appropriate to the changes before committing and report any
  failures in the final reply.
- Preserve unrelated work. Include pre-existing changes when the user asks to
  commit all uncommitted work; otherwise commit only the turn's changes.
- If there are no changes to commit, do not create an empty commit.
- Mention the commit hash and any remaining uncommitted work in the final reply.
- Do not push or add a remote unless the user explicitly requests it.
