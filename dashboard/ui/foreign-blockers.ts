/**
 * A ticket's blockers in another repository (#577), drawn beside its local
 * blocker jumps rather than among them: a foreign issue has no row in this
 * backlog to jump to, so each one is a link out to its own repository's page,
 * with the state the frontier read for it. The caller draws the arrow, so a
 * row with both kinds reads as one list of what holds it. Written without
 * JSX, so a node test can render it under the root tsconfig, which compiles
 * none.
 */
import { createElement, Fragment, type ReactElement } from "react";

import type { FrontierForeignBlocker } from "../contracts";
import { foreignBlockerHref, foreignBlockerState } from "./backlog-model";

export function ForeignBlockers({ blockers }: { blockers: readonly FrontierForeignBlocker[] }): ReactElement {
  return createElement(
    Fragment,
    null,
    blockers.map((blocker, at) => {
      const href = foreignBlockerHref(blocker.reference);
      const name =
        href === null
          ? blocker.reference
          : createElement(
              "a",
              { href, target: "_blank", rel: "noopener noreferrer", className: "underline-offset-4 hover:underline" },
              blocker.reference,
            );
      return createElement(
        Fragment,
        { key: `${blocker.reference}:${at}` },
        at > 0 ? " " : null,
        createElement("span", { "data-foreign-blocker": blocker.state }, name, ` (${foreignBlockerState(blocker)})`),
      );
    }),
  );
}
