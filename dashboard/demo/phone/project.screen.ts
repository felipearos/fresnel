/** What the phone suite opens and measures of the Project page, and of the agents' rules it opens. Its tests: `project.e2e.test.ts`. */
import { fromRules, ofProject, press, rulesOf, type Screen } from "./screen";

const PROJECT = ofProject("/project");

const screen: Screen = {
  pages: [PROJECT],
  budget: {
    "/project": 1.3,
    "/project sheet difficulty routing": 2.5,
    "/project sheet verifier": 2.5,
  },
  sheets: [
    { sheet: "agent rules", path: PROJECT, open: [rulesOf], save: null },
    { sheet: "difficulty routing", path: PROJECT, open: [fromRules("Difficulty routing")], save: /^Save routing$/ },
    { sheet: "verifier", path: PROJECT, open: [fromRules("Verifier"), press("Advanced")], save: /^Propose rules$/ },
    { sheet: "sentinel", path: PROJECT, open: [fromRules("Sentinel"), press("Advanced")], save: /^Propose rules$/ },
    { sheet: "reviewer", path: PROJECT, open: [fromRules("Reviewer")], save: /^Propose rules$/ },
  ],
};

export default screen;
