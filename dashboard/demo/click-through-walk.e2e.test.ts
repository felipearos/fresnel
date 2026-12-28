// @vitest-environment node
/**
 * The other half of the projects `click-through.e2e.test.ts` walks, which says
 * why. In a file of its own for the time it takes: one file is one worker's,
 * and CI ends with its longest.
 */
import { builtDemoInBrowser, walkProjects } from "./click-session";

builtDemoInBrowser(() => walkProjects(0));
