// Runs an action each time a view comes into sight, so a tool shows its information as soon as the operator opens
// it instead of waiting for a button. Used by CommunicationReport.tsx, PublishList.tsx and TravelTimesDrawer.tsx.

import { useEffect, useRef, type MutableRefObject } from "react";

// Calls `action` when `isShown` turns from false to true. The action is read through a ref, so it always sees the
// current state, and a render while the view stays in sight does not run it again.
export function useWhenShown(isShown: boolean, action: () => void): void {
  const actionReference: MutableRefObject<() => void> = useRef<() => void>(action);
  actionReference.current = action;
  // Also keeps React's development double run of effects from asking twice.
  const wasShownReference: MutableRefObject<boolean> = useRef<boolean>(false);

  useEffect(() => {
    if (isShown && !wasShownReference.current) actionReference.current();
    wasShownReference.current = isShown;
  }, [isShown]);
}
