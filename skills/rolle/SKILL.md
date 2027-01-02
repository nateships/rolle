---
name: rolle
description: Get AWS, Azure, or Google Cloud credentials from the rolle CLI and keep them working through a long task. Use when a command needs cloud access on a machine that has rolle, when the user names rolle or a rolle session, when `~/.aws/config` has a `credential_process` that runs rolle, or when a cloud call fails with expired or missing credentials there.
metadata:
  kind: rolle-pointer
---

# rolle

rolle is a desktop app and a CLI that gives short-lived cloud credentials to other tools. This file only points to the instructions. Before you use rolle, print them and follow them:

```sh
rolle skill
```

They come from the installed version of rolle, so they match its commands. The command reads no credentials and changes nothing.

- If `rolle` is not found, ask the user to choose **Settings → General → Install command** in the rolle app.
- If rolle does not know the command `skill`, it is an older version. Ask the user to update it, and until then read https://rolle.nateships.dev/docs/agents.

Ask rolle for a profile name, never for keys. Do not run `rolle creds` or `rolle token`, and do not print the output of `rolle env`: they put secrets in your transcript.
