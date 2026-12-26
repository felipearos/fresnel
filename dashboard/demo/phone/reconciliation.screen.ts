/** What the phone suite opens and measures of Reconciliation. Its tests: `reconciliation.e2e.test.ts`. */
import { ofProject, press, type Screen } from "./screen";

const screen: Screen = {
  pages: [ofProject("/reconciliation")],
  budget: {
    "/reconciliation": 1,
  },
  sheets: [
    // A leftover in each state (#1067).
    { sheet: "orphaned checkout", path: ofProject("/reconciliation"), open: [press(/^nox-loop/)], save: /^Copy path$/, asksNothing: true },
    { sheet: "prunable checkout", path: ofProject("/reconciliation"), open: [press(/^tmp-bisect/)], save: /^Copy path$/, asksNothing: true },
    { sheet: "unattributed record", path: ofProject("/reconciliation"), open: [press(/^spike-loop/)], save: /^Copy path$/, asksNothing: true },
  ],
};

export default screen;
