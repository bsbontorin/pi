---
name: interactive-testing
description: Test and debug pi's interactive mode in a controlled tmux terminal.
---

# Testing pi Interactive Mode with tmux

Run the TUI in a controlled terminal (from the repo root, two directories above this skill):

```bash
tmux new-session -d -s pi-test -x 80 -y 24
tmux send-keys -t pi-test "./pi-test.sh" Enter
sleep 3 && tmux capture-pane -t pi-test -p     # capture after startup
tmux send-keys -t pi-test "your prompt here" Enter
tmux send-keys -t pi-test Escape               # special keys (also C-o for ctrl+o, etc.)
tmux kill-session -t pi-test
```

For an end-to-end interactive smoke test, submit a prompt and wait for the model reply; startup alone does not exercise a model request. This requires a configured provider.
