import type { Button, KioskButton } from "@nextreception/contract";

// Kiosk buttons for the dashboard's tests. Every button and wording is
// invented.

let nextId = 0;
export function aButton(fields: Partial<Button> = {}): Button {
  nextId += 1;
  return {
    id: nextId,
    siteId: 1,
    type: "CHECK_IN",
    internalName: "Meetings",
    label: "Here for a meeting",
    description: "Find the person you're seeing",
    iconPreset: "PEOPLE",
    position: 0,
    isActive: true,
    hostScope: "PEOPLE",
    defaultVisitMinutes: null,
    thanksHeader: "Thanks, you're signed in",
    thanksBody: "Your host is on their way.",
    returningVisitors: false,
    deliveryDirections: null,
    directionsImageId: null,
    fields: [],
    couriers: [],
    recipients: [],
    ...fields,
  };
}

// A button as the kiosk's configuration has it, for the preview.
export function onKiosk(button: Button): KioskButton {
  const base = {
    id: button.id,
    label: button.label,
    thanksHeader: button.thanksHeader,
    thanksBody: button.thanksBody,
    ...(button.iconPreset === null ? {} : { iconPreset: button.iconPreset }),
  };
  return button.type === "SIGN_OUT"
    ? { type: "SIGN_OUT", ...base, description: button.description }
    : {
        type: "NOTIFY",
        ...base,
        description: button.description ?? "",
        returningVisitors: false,
        fields: [],
      };
}
