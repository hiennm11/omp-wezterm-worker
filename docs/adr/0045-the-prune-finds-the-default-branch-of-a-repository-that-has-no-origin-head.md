# The prune finds the default branch of a repository that has no origin/HEAD

Status: accepted. The owner approved this design on 2026-12-06.

## Context

The tool `wezterm_worker_prune` kept every worker of a repository with the
message "the repository has no default branch. Pass into to name the branch
that must hold the work." The repository had a remote default branch.

Measured on 2026-12-06 with `D:\repos\habit-tracker`:

- The command `git symbolic-ref --short refs/remotes/origin/HEAD` failed with
  "ref refs/remotes/origin/HEAD is not a symbolic ref".
- The command `git branch -r` listed `origin/main`.
- The prune read the right repository. The field `worktreeOrigin` held
  `D:\repos\habit-tracker`.
- Eleven workers of that repository stayed unpruned: `wz-mx3hg8d8-2`,
  `wz-mx3hg8dy-3`, `wz-mx6f1mjl-2`, `wz-mx6fqyqa-4`, `wz-mx87e7at-2`,
  `wz-mx8dax5r-7`, `wz-mx8hsn9n-b`, `wz-mx8n0cy4-h`, `wz-mx8zicta-i`,
  `wz-mx95ou2v-j` and `wz-mx95v6ve-k`.

The repository `omp-wezterm-worker` holds the ref `origin/HEAD -> origin/master`,
so its workers prune.

The cause is the function `defaultTargetBranch` in `extensions/lib/prune.ts`.
It read only the ref `refs/remotes/origin/HEAD`. A clone that a user made
without `git clone`, and a remote that a user added later, hold no such ref.

ADR 0031 names that ref as the default target branch of the repository. This
ADR extends that rule. It does not change the rule of the patches.

## The decision

The function `defaultTargetBranch` looks for the default branch in two steps.

### The ref of the repository

The function reads the ref `refs/remotes/origin/HEAD` with the command
`git symbolic-ref --short refs/remotes/origin/HEAD`. A repository that holds
that ref has the default branch at once. The name comes from the ref alone,
so the first step never asks the network.

### The answer of the remote

A repository without that ref asks the remote with the command
`git ls-remote --symref origin HEAD`. The command prints the branch that
HEAD points at, in the form `ref: refs/heads/main	HEAD`. The function reads
that name and returns it in the form `origin/main`.

A command that fails gives null. A remote that names no branch gives null.
The function never guesses a branch.

### The refusal stays

A repository that neither source names keeps its workers. The message stays
the same: "the repository has no default branch. Pass into to name the branch
that must hold the work."

### The patches still decide

The rule of ADR 0031 does not change. The prune removes a worker only when
every patch of its branch is in the target branch. The command `git cherry`
makes that decision. The new lookup only names the target branch.

### One answer per repository per call

The tool keeps the answer of a repository in a map that lives for one prune
call. The workers of one repository share that answer, so the tool asks the
remote once per call. The map holds a null answer too. The tool never keeps
the answer between two calls.

## Consequences

A repository with a remote and no `origin/HEAD` now prunes its workers. The
prune asks the remote once per call of the tool, and not once per worker of
that repository.

The lookup reaches the network. A remote that is offline, or that the user
cannot read, gives null, and the workers of that repository stay. The prune
never fails because of the lookup.

The name of the target branch changes from `main` to `origin/main` for a
repository that uses the second step. The command `git cherry` accepts both
names, and the message of the report names the branch that the prune used.

The first step comes first. A repository that holds the ref
`refs/remotes/origin/HEAD` never asks the remote, so the lookup adds no
network traffic to the common case.
