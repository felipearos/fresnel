// @vitest-environment node
/** Two repositories of one project, each building its own ticket, with the tickets in a tracker of the project (#914). */
import { subprocessSuite } from "../test-support/test-timeouts";
import { twoReposBuildTheirTickets } from "../test-support/two-repos-run";

subprocessSuite("runs two ralph.sh supervisors, each with a fake claude and a fake gh");

twoReposBuildTheirTickets("keyed");
