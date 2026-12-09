/**
 * The lineup resolver's rules as data, for the browser-only demo (#105).
 *
 * `models.ts` cannot run in a visitor's browser (it reads files and the
 * environment), so the demo's lineup editor answers from this copy instead.
 * Copied, not derived: `lineup.test.ts` pins every entry here to the live
 * `schemaJson(role)` and `BUILT_IN_STAGES`, so an edit to models.ts that is
 * not repeated here fails that test rather than drifting silently.
 *
 * Browser-safe: it imports only erased types.
 */
import type { LoopRole } from "../contracts";
import type { RuntimeSchema } from "../../lineup/contracts";

/** `schemaJson(role)` in models.ts, for every role. */
export const LINEUP_SCHEMAS: Readonly<Record<LoopRole, RuntimeSchema>> = {
  "coder": {
    "role": "coder",
    "stages": ["orchestrator", "executor", "mapper", "review.standards", "review.spec", "review.correctness"],
    "runners": ["claude", "opencode", "codex"],
    "runnersFor": {
      "orchestrator": ["claude", "codex"],
      "executor": ["opencode", "claude", "codex"],
      "mapper": ["claude", "opencode", "codex"],
      "review.standards": ["claude", "opencode", "codex"],
      "review.spec": ["claude", "opencode", "codex"],
      "review.correctness": ["claude", "opencode", "codex"]
    },
    "effortRunnersFor": {
      "orchestrator": ["claude", "codex"],
      "executor": ["codex"],
      "mapper": ["claude", "codex"],
      "review.standards": ["claude", "codex"],
      "review.spec": ["claude", "codex"],
      "review.correctness": ["claude", "codex"]
    },
    "agentToolStages": ["mapper", "review.standards", "review.spec", "review.correctness"],
    "agentNames": {
      "mapper": "ralph-mapper",
      "review.standards": "ralph-review-standards",
      "review.spec": "ralph-review-spec",
      "review.correctness": "ralph-review-correctness"
    },
    "claudeIdPrefix": "claude-",
    "aliases": ["opus", "sonnet", "haiku", "fable"],
    "aliasTargets": {
      "opus": "claude-opus-5-5",
      "sonnet": "claude-sonnet-5-5",
      "haiku": "claude-haiku-5-5",
      "fable": "claude-fable-5-2"
    },
    "defaultFallback": "opus",
    "defaultFallbacks": ["opus"],
    "modelId": {
      "pattern": "^[A-Za-z0-9._:/@[\\]-]+$",
      "providerPrefix": {
        "claude": "optional",
        "opencode": "required",
        "codex": "forbidden"
      }
    }
  },
  "triager": {
    "role": "triager",
    "stages": ["orchestrator", "mapper", "review.spec"],
    "runners": ["claude", "opencode", "codex"],
    "runnersFor": {
      "orchestrator": ["claude", "codex"],
      "mapper": ["claude", "opencode", "codex"],
      "review.spec": ["claude", "opencode", "codex"]
    },
    "effortRunnersFor": {
      "orchestrator": ["claude", "codex"],
      "mapper": ["claude", "codex"],
      "review.spec": ["claude", "codex"]
    },
    "agentToolStages": ["mapper", "review.spec"],
    "agentNames": {
      "mapper": "ralph-mapper",
      "review.standards": "ralph-review-standards",
      "review.spec": "ralph-review-spec",
      "review.correctness": "ralph-review-correctness"
    },
    "claudeIdPrefix": "claude-",
    "aliases": ["opus", "sonnet", "haiku", "fable"],
    "aliasTargets": {
      "opus": "claude-opus-5-5",
      "sonnet": "claude-sonnet-5-5",
      "haiku": "claude-haiku-5-5",
      "fable": "claude-fable-5-2"
    },
    "defaultFallback": "opus",
    "defaultFallbacks": ["opus"],
    "modelId": {
      "pattern": "^[A-Za-z0-9._:/@[\\]-]+$",
      "providerPrefix": {
        "claude": "optional",
        "opencode": "required",
        "codex": "forbidden"
      }
    }
  },
  "ci-doctor": {
    "role": "ci-doctor",
    "stages": ["orchestrator", "executor", "mapper", "review.standards", "review.spec", "review.correctness"],
    "runners": ["claude", "opencode", "codex"],
    "runnersFor": {
      "orchestrator": ["claude", "codex"],
      "executor": ["opencode", "claude", "codex"],
      "mapper": ["claude", "opencode", "codex"],
      "review.standards": ["claude", "opencode", "codex"],
      "review.spec": ["claude", "opencode", "codex"],
      "review.correctness": ["claude", "opencode", "codex"]
    },
    "effortRunnersFor": {
      "orchestrator": ["claude", "codex"],
      "executor": ["codex"],
      "mapper": ["claude", "codex"],
      "review.standards": ["claude", "codex"],
      "review.spec": ["claude", "codex"],
      "review.correctness": ["claude", "codex"]
    },
    "agentToolStages": ["mapper", "review.standards", "review.spec", "review.correctness"],
    "agentNames": {
      "mapper": "ralph-mapper",
      "review.standards": "ralph-review-standards",
      "review.spec": "ralph-review-spec",
      "review.correctness": "ralph-review-correctness"
    },
    "claudeIdPrefix": "claude-",
    "aliases": ["opus", "sonnet", "haiku", "fable"],
    "aliasTargets": {
      "opus": "claude-opus-5-5",
      "sonnet": "claude-sonnet-5-5",
      "haiku": "claude-haiku-5-5",
      "fable": "claude-fable-5-2"
    },
    "defaultFallback": "opus",
    "defaultFallbacks": ["opus"],
    "modelId": {
      "pattern": "^[A-Za-z0-9._:/@[\\]-]+$",
      "providerPrefix": {
        "claude": "optional",
        "opencode": "required",
        "codex": "forbidden"
      }
    }
  },
  "pr-medic": {
    "role": "pr-medic",
    "stages": ["orchestrator", "executor", "mapper", "review.standards", "review.spec", "review.correctness"],
    "runners": ["claude", "opencode", "codex"],
    "runnersFor": {
      "orchestrator": ["claude", "codex"],
      "executor": ["opencode", "claude", "codex"],
      "mapper": ["claude", "opencode", "codex"],
      "review.standards": ["claude", "opencode", "codex"],
      "review.spec": ["claude", "opencode", "codex"],
      "review.correctness": ["claude", "opencode", "codex"]
    },
    "effortRunnersFor": {
      "orchestrator": ["claude", "codex"],
      "executor": ["codex"],
      "mapper": ["claude", "codex"],
      "review.standards": ["claude", "codex"],
      "review.spec": ["claude", "codex"],
      "review.correctness": ["claude", "codex"]
    },
    "agentToolStages": ["mapper", "review.standards", "review.spec", "review.correctness"],
    "agentNames": {
      "mapper": "ralph-mapper",
      "review.standards": "ralph-review-standards",
      "review.spec": "ralph-review-spec",
      "review.correctness": "ralph-review-correctness"
    },
    "claudeIdPrefix": "claude-",
    "aliases": ["opus", "sonnet", "haiku", "fable"],
    "aliasTargets": {
      "opus": "claude-opus-5-5",
      "sonnet": "claude-sonnet-5-5",
      "haiku": "claude-haiku-5-5",
      "fable": "claude-fable-5-2"
    },
    "defaultFallback": "opus",
    "defaultFallbacks": ["opus"],
    "modelId": {
      "pattern": "^[A-Za-z0-9._:/@[\\]-]+$",
      "providerPrefix": {
        "claude": "optional",
        "opencode": "required",
        "codex": "forbidden"
      }
    }
  },
  "clerk": {
    "role": "clerk",
    "stages": ["orchestrator", "code-context"],
    "runners": ["claude", "opencode", "codex"],
    "runnersFor": {
      "orchestrator": ["claude", "codex"],
      "code-context": ["claude"]
    },
    "effortRunnersFor": {
      "orchestrator": ["claude", "codex"],
      "code-context": ["claude"]
    },
    "agentToolStages": [],
    "agentNames": {
      "mapper": "ralph-mapper",
      "review.standards": "ralph-review-standards",
      "review.spec": "ralph-review-spec",
      "review.correctness": "ralph-review-correctness"
    },
    "claudeIdPrefix": "claude-",
    "aliases": ["opus", "sonnet", "haiku", "fable"],
    "aliasTargets": {
      "opus": "claude-opus-5-5",
      "sonnet": "claude-sonnet-5-5",
      "haiku": "claude-haiku-5-5",
      "fable": "claude-fable-5-2"
    },
    "defaultFallback": "opus",
    "defaultFallbacks": ["opus"],
    "modelId": {
      "pattern": "^[A-Za-z0-9._:/@[\\]-]+$",
      "providerPrefix": {
        "claude": "optional",
        "opencode": "required",
        "codex": "forbidden"
      }
    }
  },
  "verifier": {
    "role": "verifier",
    "stages": ["orchestrator"],
    "runners": ["claude", "opencode", "codex"],
    "runnersFor": {
      "orchestrator": ["claude", "codex"]
    },
    "effortRunnersFor": {
      "orchestrator": ["claude", "codex"]
    },
    "agentToolStages": [],
    "agentNames": {
      "mapper": "ralph-mapper",
      "review.standards": "ralph-review-standards",
      "review.spec": "ralph-review-spec",
      "review.correctness": "ralph-review-correctness"
    },
    "claudeIdPrefix": "claude-",
    "aliases": ["opus", "sonnet", "haiku", "fable"],
    "aliasTargets": {
      "opus": "claude-opus-5-5",
      "sonnet": "claude-sonnet-5-5",
      "haiku": "claude-haiku-5-5",
      "fable": "claude-fable-5-2"
    },
    "defaultFallback": "opus",
    "defaultFallbacks": ["opus"],
    "modelId": {
      "pattern": "^[A-Za-z0-9._:/@[\\]-]+$",
      "providerPrefix": {
        "claude": "optional",
        "opencode": "required",
        "codex": "forbidden"
      }
    }
  },
  "sentinel": {
    "role": "sentinel",
    "stages": ["orchestrator"],
    "runners": ["claude", "opencode", "codex"],
    "runnersFor": {
      "orchestrator": ["claude", "codex"]
    },
    "effortRunnersFor": {
      "orchestrator": ["claude", "codex"]
    },
    "agentToolStages": [],
    "agentNames": {
      "mapper": "ralph-mapper",
      "review.standards": "ralph-review-standards",
      "review.spec": "ralph-review-spec",
      "review.correctness": "ralph-review-correctness"
    },
    "claudeIdPrefix": "claude-",
    "aliases": ["opus", "sonnet", "haiku", "fable"],
    "aliasTargets": {
      "opus": "claude-opus-5-5",
      "sonnet": "claude-sonnet-5-5",
      "haiku": "claude-haiku-5-5",
      "fable": "claude-fable-5-2"
    },
    "defaultFallback": "opus",
    "defaultFallbacks": ["opus"],
    "modelId": {
      "pattern": "^[A-Za-z0-9._:/@[\\]-]+$",
      "providerPrefix": {
        "claude": "optional",
        "opencode": "required",
        "codex": "forbidden"
      }
    }
  },
  "reviewer": {
    "role": "reviewer",
    "stages": ["orchestrator"],
    "runners": ["claude", "opencode", "codex"],
    "runnersFor": {
      "orchestrator": ["claude", "codex"]
    },
    "effortRunnersFor": {
      "orchestrator": ["claude", "codex"]
    },
    "agentToolStages": [],
    "agentNames": {
      "mapper": "ralph-mapper",
      "review.standards": "ralph-review-standards",
      "review.spec": "ralph-review-spec",
      "review.correctness": "ralph-review-correctness"
    },
    "claudeIdPrefix": "claude-",
    "aliases": ["opus", "sonnet", "haiku", "fable"],
    "aliasTargets": {
      "opus": "claude-opus-5-5",
      "sonnet": "claude-sonnet-5-5",
      "haiku": "claude-haiku-5-5",
      "fable": "claude-fable-5-2"
    },
    "defaultFallback": "opus",
    "defaultFallbacks": ["opus"],
    "modelId": {
      "pattern": "^[A-Za-z0-9._:/@[\\]-]+$",
      "providerPrefix": {
        "claude": "optional",
        "opencode": "required",
        "codex": "forbidden"
      }
    }
  }
};

/**
 * `BUILT_IN_STAGES` in models.ts: what a block that leaves out one of these
 * stages runs, because the stage came after the blocks were written.
 */
export const BUILT_IN_STAGES: Readonly<Record<string, { model: string; runner: string; effort?: string }>> = {
  "review.correctness": { runner: "claude", model: "claude-opus-5-5", effort: "high" },
  "code-context": { runner: "claude", model: "claude-opus-5-5", effort: "high" },
};

/** Every stage the resolver knows, in `STAGES` order (roles.ts). */
export const ALL_STAGES = [
  "orchestrator",
  "executor",
  "mapper",
  "review.standards",
  "review.spec",
  "review.correctness",
  "code-context",
] as const;

/** `RUNNERS_FOR` / `EFFORT_RUNNERS_FOR` over every stage, as the default block is read as a coder's but a stray stage may be any. */
export const RUNNERS_FOR_ALL: Readonly<Record<string, readonly string[]>> = {
  ...LINEUP_SCHEMAS.coder.runnersFor,
  ...LINEUP_SCHEMAS.clerk.runnersFor,
};
export const EFFORT_RUNNERS_FOR_ALL: Readonly<Record<string, readonly string[]>> = {
  ...LINEUP_SCHEMAS.coder.effortRunnersFor,
  ...LINEUP_SCHEMAS.clerk.effortRunnersFor,
};

/** The role a loop key is judged as when the roster does not name it (`DEFAULT_ROLE`). */
export const DEFAULT_ROLE: LoopRole = "coder";

/** `PROJECT_ID` in project-id.ts. */
export const PROJECT_ID = /^[a-z0-9][a-z0-9._-]*$/;

/** `LEGACY_PROJECT` in project-id.ts: where a pre-project file's loop blocks moved. */
export const LEGACY_PROJECT = "loggd";
