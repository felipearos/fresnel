/** What the phone suite opens and measures of a project's agents and their accounts. Its tests: `settings-agents.e2e.test.ts`. */
import { ofProject, press, type Screen } from "./screen";

const screen: Screen = {
  pages: [ofProject("/settings/agents")],
  budget: {
    "/settings/agents": 1.4,
  },
  sheets: [
    // They only choose, and a pick saves at once: no field and no button to keep above a keyboard.
    { sheet: "agent's account", path: ofProject("/settings/agents"), open: [press(/^dex/)], save: null },
    { sheet: "account of all agents", path: ofProject("/settings/agents"), open: [press(/^All agents/)], save: null },
  ],
};

export default screen;
