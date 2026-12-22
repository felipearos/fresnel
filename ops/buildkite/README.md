# Local Buildkite agent

Fresnel's CI runs on GitHub Actions (`.github/workflows/ci.yml`, required check
`test`). This agent and the Buildkite pipeline
[`felipe-aros/software-factory`](https://buildkite.com/felipe-aros/software-factory)
(steps in [`.buildkite/pipeline.yml`](../../.buildkite/pipeline.yml)) are the
fallback. To go back to them: start the agent, turn the pipeline's GitHub
builds on, and make `buildkite/software-factory` the required check in the `main`
ruleset, `.mergify.yml` and `.ralph/config.json`.

## Install

```sh
# The binary is static; any release >= 3.103 works. One way: copy it out of
# the official image.
c=$(docker create buildkite/agent:3)
docker cp "$c:/usr/local/bin/buildkite-agent" ~/.local/bin/buildkite-agent; docker rm "$c"

# An agent token of the cluster the pipeline is in.
mkdir -p ~/.config/software-factory-buildkite
( umask 077; printf 'BUILDKITE_AGENT_TOKEN=%s\n' "<token>" \
    > ~/.config/software-factory-buildkite/env )

ln -sf "$PWD/ops/buildkite/software-factory-buildkite-agent.service" ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now software-factory-buildkite-agent
journalctl --user -u software-factory-buildkite-agent -f
```

To change the service, copy the new unit over the installed one (it may be a
copy, not the link above), then `systemctl --user daemon-reload` and restart
the service between builds: a restart cancels the job running on it.

Linger must be on (`loginctl enable-linger`) for the agent to start at boot.

## Buildkite settings that matter

- The cluster has a queue named `software-factory`; without it the agent
  cannot register.
- GitHub settings: **Build pull requests from third-party forked repositories
  is OFF.** The repository is public and jobs run with the operator's home.
- Skip and cancel superseded builds on every branch, `main` included: the
  merge queue (`.mergify.yml`) already tested each batch, so `main` only
  needs its newest commit checked.
- A tree that passed typecheck, lint and the full suite is marked in
  `~/.cache/fresnel-ci/green-trees` (`.buildkite/green-tree.sh`; journal and
  learnings left out of the key), and a later build of the same tree uploads
  no steps and passes in seconds. That is the push to `main` after every
  merge, whose tree the merge queue's build tested minutes before. Marks last
  a week. To test a tree again, press Rebuild: a rebuilt build always runs, and a build that fails takes the mark away.
  To forget every mark, delete the directory.
- Steps (Pipeline Settings → Steps) are a single upload step. It runs
  `.buildkite/upload.sh` when the branch has it, and otherwise uploads the
  branch's `pipeline.yml`, or main's for a branch cut before that existed:

  ```yaml
  steps:
    - label: ":pipeline: Upload"
      command: |
        if [ -x .buildkite/upload.sh ]; then
          .buildkite/upload.sh
        elif [ -f .buildkite/pipeline.yml ]; then
          buildkite-agent pipeline upload
        else
          git fetch -q origin main
          git show FETCH_HEAD:.buildkite/pipeline.yml | buildkite-agent pipeline upload
        fi
      agents:
        queue: software-factory
      retry:
        automatic:
          - exit_status: "*"
            limit: 2
  ```
