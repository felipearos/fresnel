/**
 * "Copy for agent": one prompt per step of the install guide, for the reader to paste into a coding agent
 * that then does the step with them. Each is written for a reader that has not seen the page: it says what
 * Fresnel is, what the step is for, the commands, how to tell it worked, and where to stop and ask.
 *
 * They restate `README.md` and `docs/operations.md`, like the page itself (`docs.tsx`): a change to a
 * command there changes the prompt here too.
 */

const DOCS = "https://fresnel-factory.vercel.app/docs";
const MANUAL = "https://github.com/felipearos/fresnel/blob/main/docs/operations.md";

const CONTEXT = `I'm setting up Fresnel, a software factory: a harness (called Ralph) that runs AI coding agents unattended against a project's GitHub backlog. The harness is one shared checkout, conventionally at ~/ralph, that runs against any project. If mine lives somewhere else, use that path in every command below.

Install guide: ${DOCS}
Operations manual, for anything this prompt doesn't cover: ${MANUAL}`;

function prompt(step: string, body: string): string {
  return `${CONTEXT}\n\nThe step I want your help with: ${step}\n\n${body.trim()}\n`;
}

/** Keyed by the section ids in `docs.tsx`. A section with no entry has no button. */
export const AGENT_PROMPTS: Record<string, string> = {
  requirements: prompt(
    "check that this machine has what Fresnel needs.",
    `
Check each of these and give me a short report: present (with its version) or missing (with the install command you would suggest). Don't install or change anything; I'll decide what to install.

To look around (the preview dashboard and the demo):
- Linux
- Bun 1.4 or newer (\`bun --version\`)
- git

To run real loops, also:
- The \`gh\` CLI, signed in with access to the project's repository (\`gh auth status\`)
- The Claude Code CLI (\`claude\`) or Codex (\`codex\`) on PATH. Being on PATH doesn't prove it is signed in, and a loop's first iteration fails if it isn't, so ask me to confirm that rather than guessing.
- A git checkout of the project the loops will work on. Ask me where it is if you can't tell.
`,
  ),

  install: prompt(
    "install the harness.",
    `
Run:

\`\`\`bash
git clone https://github.com/felipearos/fresnel.git ~/ralph
cd ~/ralph
bun install --frozen-lockfile
\`\`\`

If ~/ralph already exists, don't overwrite or delete it. Tell me what it is (its git remote and whether it is behind origin/main) and ask what I want to do.

It worked when \`bun install\` exits cleanly and \`bun run typecheck\` passes in ~/ralph. Bun must be 1.4 or newer; if the install fails on the Bun version, tell me instead of working around it.

Nothing in this step touches my own projects.
`,
  ),

  "look-around": prompt(
    "show me the operator dashboard before anything real is running.",
    `
From ~/ralph, start the preview in the background and give me the address it prints:

\`\`\`bash
bun run dashboard:preview   # http://127.0.0.1:8792 by default
\`\`\`

It serves the real operator dashboard over canned projects with fake loops. It needs no token and touches nothing, so it is safe to leave running. Tell me how to stop it.

If I ask for the simulated factory instead, that is \`bun run dashboard:demo\` (http://127.0.0.1:8795 by default).

Don't run the harness's test suite (\`bun run test\`) unless I ask: it takes several minutes. \`bun run typecheck\` and \`bun run lint\` are quick if I want a sanity check.
`,
  ),

  project: prompt(
    "opt my project in by adding its .ralph/ directory.",
    `
Work in my project's checkout. That is the current directory unless I say otherwise; confirm with \`git rev-parse --show-toplevel\`. If it already has a .ralph/ directory, stop and show me what is there.

1. Copy the example:

\`\`\`bash
cp -r ~/ralph/examples/.ralph .ralph
cat .ralph/gitignore >> .gitignore && rm .ralph/gitignore
cp ~/ralph/examples/plan.md .ralph/plan.md
\`\`\`

2. Fill in .ralph/config.json from the project itself, not from the placeholders:
- \`repo\`: \`gh repo view --json nameWithOwner -q .nameWithOwner\`
- \`owner\`: the GitHub login that claims get assigned to. Default to \`gh api user -q .login\` and tell me which login you used.
- \`baseBranch\`: the repository's default branch.
- \`displayName\`: the project's name. It appears in journal commit subjects.
- \`gates\`: the project's real test and typecheck commands, and \`build\` if it has one. Read package.json, the Makefile or the CI config to find them, and run each once to check it works.
- \`requiredChecks\`: the CI checks a pull request must pass before merging. Read them from branch protection or from the checks on a recent merged PR. If you can't tell, leave \`[]\` and say so.
- \`secrets\`: keep \`{ "runner": "none", "withhold": [] }\` unless the project needs environment variables to run its gates. If it does, ask me: the options are Doppler, 1Password or a dotenv file on the host, and the manual's "Environment" section describes all three.
- \`journal.dir\`: \`journal/<a-short-name-for-the-project>\`.
- \`loops\`: keep \`["ralph"]\`. One coder is enough for a first run.

Leave every other key as the example has it. Unknown keys are refused, not ignored.

3. Rewrite .ralph/prompt.md and .ralph/coder.md for this project. Keep each \`<!-- ralph:section NAME -->\` marker exactly as the example has it, because a section the harness doesn't place is refused. Replace the npm commands under them with the project's real ones, and point at the project's own AGENTS.md or CLAUDE.md for conventions.

4. In .ralph/plan.md, the issue numbers are examples. Remove them, then ask me whether any issues must never be picked by an agent.

5. Validate, and fix whatever it reports:

\`\`\`bash
bun ~/ralph/loop/project-config.ts --json
\`\`\`

Don't commit. Show me the diff and what you were unsure about; I'll tell you when to commit it to the base branch.
`,
  ),

  preflight: prompt(
    "create the labels a loop needs and pass preflight.",
    `
Run this from my project's checkout, which already has a committed .ralph/ directory. The loop is named \`ralph\`; if \`loops\` in .ralph/config.json names a different one, use that name instead.

\`\`\`bash
mkdir -p .ralph/logs
gh label list --limit 1000 --json name -q '.[].name' > /tmp/have
RALPH_LOOP_NAME=ralph bun ~/ralph/loop/preflight.ts --labels |
  while read -r label; do grep -qix "$label" /tmp/have || gh label create "$label"; done
RALPH_LOOP_NAME=ralph bun ~/ralph/loop/preflight.ts
\`\`\`

\`preflight.ts --labels\` only prints the labels the loop needs; the loop above creates the missing ones and leaves existing labels alone. Creating those labels is this step, so go ahead without asking, and tell me which ones you created. The last command is the real check.

Report every check preflight ran and its result. For a failing check, explain what it means and propose the fix. Apply a fix yourself only when it stays inside this checkout (a missing directory, for example). Ask me before anything else that changes the repository on GitHub, my credentials or files outside the checkout. A file named in \`refuseFiles\` (often .env.local) refuses startup on purpose: tell me it is there, don't delete or rename it.

Preflight confirms \`claude\` (or \`codex\`) is on PATH, not that it is signed in. Remind me to check that before starting a loop.
`,
  ),

  "first-ticket": prompt(
    "file a good first ticket for a loop to take.",
    `
A loop takes an unassigned issue once it carries the \`ready-for-agent\` label. A first ticket should be small, self-contained and easy for me to judge when the pull request arrives.

1. Look through my project and propose two or three candidates: a small bug, a missing test, a narrow cleanup. For each, give a title and acceptance criteria written as things a reviewer can check.
2. Wait for me to pick one or to give you my own. Don't file anything before I do.
3. File it with \`gh issue create\`, with the acceptance criteria in the body and the \`ready-for-agent\` label.
4. From the project checkout, ask whether a loop would take it. This claims nothing:

\`\`\`bash
bun ~/ralph/frontier/frontier-gate.ts --once
\`\`\`

Tell me its verdict in plain words. If it would not take the ticket, tell me why (an assignee, a missing label, an exclusion in .ralph/plan.md) and what would change that.
`,
  ),

  run: prompt(
    "run my first loop iteration and tell me what it did.",
    `
Before you start anything, confirm with me. A real iteration spends model usage, pushes a branch and can open and merge a pull request on my repository.

Check first that preflight passes and that there is work to take, from the project checkout:

\`\`\`bash
RALPH_LOOP_NAME=ralph bun ~/ralph/loop/preflight.ts
bun ~/ralph/frontier/frontier-gate.ts --once
\`\`\`

Then, once I say go, run one watched iteration:

\`\`\`bash
~/ralph/ralph-once.sh
\`\`\`

One iteration works one ticket: claim, plan, code and tests, three self-reviews, the project's gates, a pull request, CI, code review, merge. It can run for a long time; let it finish rather than interrupting it.

Afterwards, tell me what happened using the loop's own records, not a guess:

\`\`\`bash
~/ralph/status.sh
bun ~/ralph/loop/timeline.ts
\`\`\`

Say which ticket it took, how far it got, the pull request's link, and anything it handed to me (a \`ralph-blocked\` label means the loop needs a person). Logs are under .ralph/logs/ in the checkout.

If I then ask for an unattended loop, that is \`~/ralph/start.sh\` (background, survives closing the terminal, safe to run twice), and the dashboard to watch it is \`bun ~/ralph/dashboard/server.ts\` at http://127.0.0.1:8791.
`,
  ),

  operate: prompt(
    "tell me what my loops are doing, and stop, pause or update them safely.",
    `
Start by reading the state, from the project checkout a loop runs in:

\`\`\`bash
~/ralph/status.sh
bun ~/ralph/loop/controls.ts status --json
\`\`\`

Then ask me what I want: pause, resume, stop, sleep the whole project, or update the harness.

- Pause, resume and stop are commands a loop reads from its inbox, between iterations. They never interrupt a model turn. The loop's page in the dashboard (\`bun ~/ralph/dashboard/server.ts\`) sends them. To send one by hand, follow "Controlling a loop" in the operations manual: one JSON file written atomically into .ralph/control/inbox/. Check the recorded outcome afterwards; a command that was written is not a stop that was confirmed.
- Never use \`pkill\` or a pattern-matched \`kill\`. Every loop on the machine runs the same ralph.sh, so a pattern match hits all of them. For an emergency, the dashboard's Stop now is the tool, and I should be the one to press it.
- To hold a whole project. Sleep is a soft hold: each loop finishes the iteration it is in, the pull request it is shipping included, then waits. If I need work to cease at once, that is Stop now, not sleep.

\`\`\`bash
bun ~/ralph/loop/project-sleep.ts sleep --why "<the reason>"
bun ~/ralph/loop/project-sleep.ts status
bun ~/ralph/loop/project-sleep.ts wake
\`\`\`

- To update the harness, first confirm no loop is mid-iteration, then:

\`\`\`bash
git -C ~/ralph pull --ff-only
\`\`\`

A stopped iteration can leave commits, uncommitted files and a claim behind. Don't reset, clean or delete anything in a loop's checkout; show me what is there and point me to "Stop it and recover work" in the manual.
`,
  ),

  crew: prompt(
    "add another loop to my project's roster.",
    `
Read ~/ralph/docs/adding-an-agent.md first and follow it. It is the step-by-step guide, and it says what breaks when a step is skipped. What follows is the outline, so you know what to ask me.

1. Ask me for the loop's role and name. The roles are coder, triager, ci-doctor, pr-medic, sentinel, verifier, reviewer and clerk. A name is one lowercase word, unique in the project. A second coder only helps when the backlog has an independent group of ready tickets; check with \`bun ~/ralph/frontier/next.ts -- --dry-run\` and tell me what you see.
2. The roster is \`loops\` in the project's .ralph/config.json, and a change to it lands through a reviewed pull request. This prints the edited file, validated and ready to commit:

\`\`\`bash
bun ~/ralph/loop/project-config.ts --add-loop <name> [--role <role>]
\`\`\`

Open the pull request and stop there until I have merged it. Some roles (verifier, sentinel, pr-medic, clerk) also need their own config block; the guide says which.
3. After the merge, each loop gets its own git worktree, its own .ralph/loop-name and its own labels. Never check the base branch out in a loop's worktree. The guide has the commands.
4. Run preflight and the frontier gate for the new loop before starting it:

\`\`\`bash
RALPH_LOOP_NAME=<name> bun ~/ralph/loop/preflight.ts
RALPH_LOOP_NAME=<name> bun ~/ralph/frontier/frontier-gate.ts --once
\`\`\`

Which model and runner each stage uses is in ~/ralph/models/models.json. Don't change it unless I ask; \`bun ~/ralph/lineup/server.ts <project>\` serves the editor for it on http://127.0.0.1:8796. <project> is the project's id, as the dashboard shows it in the address of the project's page (/p/<project>): RALPH_PROJECT_ID when it is set, else usually the directory name of the repo's main checkout, in lowercase.
`,
  ),
};
