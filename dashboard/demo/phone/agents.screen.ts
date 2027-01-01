/** What the phone suite opens and measures of a project's Agents page. Its tests: `agents.e2e.test.ts` and `agents-support.e2e.test.ts`. */
import { ofProject, press, type Screen } from "./screen";

const screen: Screen = {
  pages: [ofProject("/")],
  budget: {
    "/": 2.5,
  },
  sheets: [
    { sheet: "add agent", path: ofProject("/"), open: [press(/Add agent/)], save: /^Create agent$/ },
    { sheet: "add agent, manual steps", path: ofProject("/"), open: [press(/Add agent/), press(/Manual steps/)], save: null },
    // The agent held for a decision has the most in its sheet; the failed one has every notice.
    { sheet: "agent held for a decision", path: ofProject("/"), open: [press(/^gus Decision/)], save: null },
    { sheet: "agent that failed", path: ofProject("/"), open: [press(/^ivy Failed/)], save: null },
    // One of each kind of row the support agents' folds hold (#998), the fullest there is.
    { sheet: "followed watch", path: ofProject("/"), open: [press(/^Following/), press(/^#4098/)], save: null },
    { sheet: "judged watch", path: ofProject("/"), open: [press(/^Following/), press(/^Finished/), press("Show all 9"), press(/^#4081/)], save: null },
    { sheet: "action held back", path: ofProject("/"), open: [press(/^Following/), press(/^Would have acted/), press(/^#4081/)], save: null },
    { sheet: "criterion not verifiable", path: ofProject("/"), open: [press(/^Following/), press(/^Not verifiable live/), press(/^The sort order/)], save: null },
    { sheet: "sentinel issue", path: ofProject("/"), open: [press(/^Sentinel/), press(/^Filed/), press(/^Login redirect loop/)], save: null },
    { sheet: "reviewed pull request", path: ofProject("/"), open: [press(/^Reviewer/), press("Show all 9"), press(/^Move the billing job/)], save: null },
  ],
};

export default screen;
