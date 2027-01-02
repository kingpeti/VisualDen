import type { UiServerMessage } from "@codeden/contracts";
import type { QueryClient } from "@tanstack/react-query";
import { useConnectionStore } from "@/stores/connection";
import type { CodeDenClient } from "./api/client";

/**
 * Fork (#6): `client.subscribe`, which also asks the fork's routes again. Their keys start with
 * `fork` and the feature's name. A feature's change is not in the event log, so everything is asked
 * again whenever messages start to arrive: at each `hello`, and here when a session's transcript
 * opened the socket before this subscription, because that `hello` reached nobody.
 */
export function subscribeWithFork(
  client: Pick<CodeDenClient, "subscribe">,
  queryClient: QueryClient,
  fromSeq: number,
  onMessage: (message: UiServerMessage) => void,
): () => void {
  const askAgain = async (...feature: string[]) => {
    const filters = { queryKey: ["fork", ...feature] };
    // A first answer that is still on its way can be from before the change, and would count as new.
    await queryClient.cancelQueries(filters);
    await queryClient.invalidateQueries(filters);
  };
  if (useConnectionStore.getState().socket === "open") void askAgain();
  return client.subscribe(fromSeq, (message) => {
    if (message.type === "hello") void askAgain();
    if (message.type === "fork") void askAgain(message.feature);
    onMessage(message);
  });
}
