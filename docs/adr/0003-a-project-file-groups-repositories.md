# A project file groups repositories, and each keeps its own supervisor

A project could only be one checkout of one repository. A product split into a
backend, a web app and a mobile app then needs three projects, three tracker
connections and three crews. So a project may hold several repositories, with
one tracker, one backlog and one crew.

The group is a file on the host, `~/.config/ralph/projects/<id>.json`, and a
marker in each member clone's git common directory. The file holds what belongs
to no single repository: the name, the repositories, the tracker, the roster and
the cap on open pull requests. Each repository's committed `.ralph/` stays the
authority on its base branch, gates, prompts, merge rule and secrets. A checkout
with no marker reads neither file, so a project of one repository needs no edit.

A loop has one supervisor in each repository, and only one of them works at a
time. A supervisor belongs to one checkout for its whole life, as before.

## Considered options

- **One supervisor that changes worktree between tickets.** Rejected: it reads
  its config, prompt, permission rails and secrets once at startup, and Start,
  Stop and status find it by its working directory. The likely bug is one
  repository's gates or secrets used in another. The price of not doing it is a
  waiting supervisor per loop and extra repository, about 60 MB each.
- **The repositories in the dashboard's registry, `projects.json`.** Rejected: a
  dashboard from before this rewrites that file from the keys it knows, so a
  rollback would lose them.
- **A project file committed in one of the repositories.** Rejected: every new
  repository or agent would need a pull request there, and the others would read
  it through a clone that lags.

## Consequences

A project has one tracker, so a ticket number means one ticket in it and
tickets stay plain numbers everywhere. The first repository is the home
repository: the project keeps its id, its credentials and its shared state where
they already were.

A marked checkout whose project file is missing, malformed or does not list it
is not treated as a project of its own. That would be a guess, and it would
claim its siblings' tickets. Its gate waits, says why, and asks again.

The file is on the host, so its history is not in git, and a second host would
need its own.
