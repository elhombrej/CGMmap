// The two badges of a notice about a camera bus on its way to an incident: the bus, and under it the incident (accident
// stopped vehicle or controller) with the icon and colour of its map pin. Shared by the row in "Recientes"
// (src/components/AlertsDrawer.tsx) and the pop-up (src/App.tsx), so both look alike.

import type { ReactElement } from "react";
import type { BusNotice } from "../busCameras/useBusNotices";
import { Icon } from "../icons";

// The violet of the camera buses on the map (.bus-marker.has-camera in src/styles/theme.css).
export const BUS_NOTICE_COLOR: string = "#7c3aed";

export function BusNoticeBadges({ notice }: { notice: Pick<BusNotice, "incident"> }): ReactElement {
  return (
    <span className="bus-notice-badges">
      <span className="event-badge" style={{ ["--pin-color" as string]: BUS_NOTICE_COLOR }}>
        <Icon name="bus" size={16} strokeWidth={2} />
      </span>
      <span className="event-badge" style={{ ["--pin-color" as string]: notice.incident.color }}>
        <Icon name={notice.incident.iconName} size={16} strokeWidth={2} />
      </span>
    </span>
  );
}
