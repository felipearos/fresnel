// @vitest-environment node
/**
 * The phone tests of a project's Connectors settings, in the built demo.
 * `suite.ts` says how the phone suite works; what is measured is in `settings-connectors.screen.ts`.
 */
import SCREEN from "./settings-connectors.screen";
import { phoneSuite } from "./suite";

phoneSuite(SCREEN);
