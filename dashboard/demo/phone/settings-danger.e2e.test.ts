// @vitest-environment node
/**
 * The phone tests of a project's Danger zone, in the built demo.
 * `suite.ts` says how the phone suite works; what is measured is in `settings-danger.screen.ts`.
 */
import SCREEN from "./settings-danger.screen";
import { phoneSuite } from "./suite";

phoneSuite(SCREEN);
