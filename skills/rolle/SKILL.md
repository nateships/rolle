---
name: rolle
description: Get AWS, Azure, or Google Cloud credentials from the rolle CLI and keep them working through a long task. Use when a command needs cloud access on a machine that has rolle, when the user names rolle or a rolle session, when `~/.aws/config` has a `credential_process` that runs rolle, or when a cloud call fails with expired or missing credentials there.
---

# rolle

rolle is a desktop app and a CLI that gives short-lived cloud credentials to other tools. A **session** is one role, subscription, or project. An **integration** is the sign-in behind a group of sessions. The app and the CLI share both, so a session you start or stop changes what the user sees and uses.

Ask rolle for a profile name, never for keys. Do not run `rolle creds` or `rolle token`, and do not print the output of `rolle env`: they put secrets in your transcript.

## Start a session

1. List the sessions. This changes no session that still works.

   ```sh
   rolle session list --json
   ```

   Each has `name`, `kind`, `cloud`, `status`, and, for AWS, `profile`, `accountId`, and `roleName`. Add `--all` to include hidden sessions. If more than one fits the task, ask the user which one. Prefer the least privilege that does the job.

2. If the session is `active`, use it. If not, check two things before you start it:
   - **Another active AWS session has the same `profile`.** Starting yours stops that one, and most sessions share `default`. Ask the user first, or offer to give yours its own profile with `rolle session profile "<name>" <profile>`.
   - **The `kind` is `aws-login`.** Starting it can open a browser and wait up to 10 minutes for approval. Ask the user to be there, or to run it.

3. Start it. The reply is the session, with its `profile`.

   ```sh
   rolle start "Acme/Admin" --json
   ```

## Run commands

**AWS.** Set the profile on each command. Exports are often lost between your tool calls.

```sh
AWS_PROFILE=<profile> aws sts get-caller-identity
AWS_PROFILE=<profile> terraform plan
```

Compare the account with `accountId` before you change anything. If it differs, look for `AWS_ACCESS_KEY_ID` in the environment: it wins over `AWS_PROFILE`. Run the command with `env -u AWS_ACCESS_KEY_ID -u AWS_SECRET_ACCESS_KEY -u AWS_SESSION_TOKEN`.

**Azure and Google Cloud.** These have no profile. Load the variables and run the tool in the same shell command:

```sh
vars="$(rolle env "my-project")" && eval "$vars" && gcloud storage ls
```

Keep this form. With `eval "$(rolle env ...)"`, a failure in rolle is lost and the tool runs with whatever credentials it finds next. The `az` CLI does not read these variables. It needs its own `az login`.

## Keep a session alive

**AWS renews itself.** The profile calls rolle through `credential_process`, and rolle gets new credentials when the old ones are about to expire. This works without the desktop app. Do not write a refresh loop, restart the session on a timer, or copy keys into the environment: copied keys do not renew. `expires` is the end of the current credentials, not of the session.

**Azure and Google Cloud tokens do not renew inside a running command.** A token lasts about an hour and can have as little as five minutes left when you get it. Run `rolle env` again for each command, and split long work into steps.

Renewal stops when the sign-in behind the session ends. Before long work, and after any credential error, run:

```sh
rolle status --json
```

It renews what it can and lists the sessions that are still active. If yours is missing, run `rolle start` again and follow the exit code. These cases always need the user:

| `kind` | Renews until |
| --- | --- |
| `aws-sso-role` | the Identity Center sign-in ends |
| `aws-login` | 12 hours after the sign-in |
| `aws-iam-user` with MFA | the credentials expire. Each start needs a new code: `rolle start "<name>" --mfa-code <code>` |
| `aws-assume-role` | its source session stops. Keep the source active too |
| `azure`, `gcp` | the tenant or `gcloud` sign-in ends |

## When a command fails

rolle writes the reason to stderr. Use the exit code:

| Code | Meaning | Do |
| --- | --- | --- |
| `3` | Sign-in needed | Stop and ask the user to sign in, then retry. Do not retry before that |
| `4` | No such session or integration | Pick a name from `rolle session list --all --json` |
| `1` | Any other error | Read the message. See below |

Give the user the command to sign in:

- AWS Identity Center and Azure: `rolle integration login <integration>`, with the session's `integration` value
- AWS console login: `rolle start "<name>"`
- Google Cloud: `gcloud auth application-default login`

The first two open a browser. With `--no-browser` they work over SSH.

Common messages with code `1`:

- `session is not started`: start it. For an assume-role session, the message names the source session. Start that one first.
- `both write AWS profile`: a role and its source need different profiles. Set one with `rolle session profile`.
- `invalid_grant` on a Google Cloud session: the `gcloud` sign-in ended. Treat it as code `3`, even if the session still shows as `active`.
- `MFA code required`: ask the user for a current code.
- A message that suggests `rolle session fix-profile`: static keys or another tool hold the profile. The fix deletes those lines and rolle cannot restore them. Ask the user, or use another profile name.
- A keychain or `dbus` error: your process cannot reach the OS keychain, often because of a sandbox. Ask the user to allow it or to run the command.

If `rolle` is not found, the app may be installed without its command: ask the user to choose **Settings → General → Install command** in rolle.

## Leave alone

- Stop only sessions that you started: `rolle stop "<name>"`.
- Ask before `rolle reset`, `rolle cleanup <profile>`, `rolle session fix-profile`, or any `remove` or `logout`. They delete the user's setup.
- `rolle integration sync` can open a browser sign-in, and `rolle shell` and `rolle console` open windows. Do not use them to check access.

Use `rolle <command> --help` for anything else, or read https://rolle.nateships.dev/docs/cli.
