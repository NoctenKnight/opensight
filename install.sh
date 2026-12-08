#!/usr/bin/env bash
set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BIN_SRC="$REPO_DIR/bin/opensight.mjs"

chmod +x "$BIN_SRC"

# Install CLI binary
if [ -w /usr/local/bin ]; then
  ln -sf "$BIN_SRC" /usr/local/bin/opensight
  echo "Installed CLI: /usr/local/bin/opensight"
else
  mkdir -p "$HOME/.local/bin"
  ln -sf "$BIN_SRC" "$HOME/.local/bin/opensight"
  echo "Installed CLI: $HOME/.local/bin/opensight"
fi

# Install Agent Skill (Antigravity, Claude Code, Codex, Cursor, OpenCode, generic .agents)
for SKILL_BASE in \
  "$HOME/.gemini/config/skills" \
  "$HOME/.claude/skills" \
  "$HOME/.codex/skills" \
  "$HOME/.cursor/skills" \
  "$HOME/.config/opencode/skills" \
  "$HOME/.agents/skills"; do
  mkdir -p "$SKILL_BASE/opensight"
  cp "$REPO_DIR/SKILL.md" "$SKILL_BASE/opensight/SKILL.md"
  echo "Installed skill: $SKILL_BASE/opensight/SKILL.md"
done

echo "Done! Run 'opensight doctor' to verify your environment."
