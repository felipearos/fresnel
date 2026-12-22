/**
 * What a named secret's check command exits with when its service could not be
 * asked: a network error, a timeout, a 429 or a 5xx (#653).
 *
 * It proves nothing about the token, so `ralph.sh` (`resolve_role_secrets`)
 * lists the secret as unread and checks it again later, where any other
 * non-zero exit withholds it for the run. 75 is EX_TEMPFAIL, and not 2: some
 * checks already exit 2 for a 401, which is a refusal and must stay one.
 * `ralph.sh` spells the number itself; `check-exit.test.ts` holds the two together.
 */
export const CHECK_UNREACHABLE_EXIT = 75;

/** Whether an HTTP status says "ask later" rather than anything about the token. */
export const isOutageStatus = (status: number): boolean => status === 408 || status === 429 || status >= 500;
