import type { IconPreset } from "@nextreception/contract";
import {
  BriefcaseIcon,
  CalendarIcon,
  type Icon,
  IdBadgeIcon,
  InfoIcon,
  PackageIcon,
  PeopleIcon,
  PersonIcon,
  QuestionIcon,
  SignOutIcon,
  ToolsIcon,
} from "@primer/octicons-react";

// Each icon preset's Octicon (D58), for the kiosk previews: the one the
// contract names for it (iconPictures, checked by icon-presets.test.ts),
// imported one by one so the dashboard carries only these.
export const ICONS: Record<IconPreset, Icon> = {
  BRIEFCASE: BriefcaseIcon,
  PEOPLE: PeopleIcon,
  PACKAGE: PackageIcon,
  INFO: InfoIcon,
  SIGN_OUT: SignOutIcon,
  PERSON: PersonIcon,
  TOOLS: ToolsIcon,
  CALENDAR: CalendarIcon,
  QUESTION: QuestionIcon,
  ID_BADGE: IdBadgeIcon,
};
