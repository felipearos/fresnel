// @vitest-environment node
/** The same with the tickets in the home repository's GitHub issues, where a number alone does not say whose it is (#924). */
import { subprocessSuite } from "../test-support/test-timeouts";
import { twoReposBuildTheirTickets } from "../test-support/two-repos-run";

subprocessSuite("runs two ralph.sh supervisors, each with a fake claude and a fake gh");

twoReposBuildTheirTickets("github");
