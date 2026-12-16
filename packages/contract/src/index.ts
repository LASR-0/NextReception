// The zod schemas for every request and response. The API validates against
// them, the dashboard imports their types, and openapi.json is generated
// from them for the Swift kiosk client.
export {
  AWAY_DAYS_AHEAD,
  AwayPeriod,
  AwayStatus,
  SetAwayRequest,
} from "./schemas/away.js";
export { BackupStatus, SetBackupRequest } from "./schemas/backup.js";
export {
  PersonEmail,
  SetEmailOverrideRequest,
} from "./schemas/person-email.js";
export {
  Button,
  BUTTON_LIST_LIMITS,
  BUTTON_TEXT_LIMITS,
  ButtonField,
  ButtonFieldInput,
  ButtonInput,
  type ButtonProblem,
  buttonProblems,
  ButtonList,
  ButtonRecipient,
  CopyButtonRequest,
  Courier,
  CourierInput,
  DepartmentButtonRecipient,
  DepartmentRecipientInput,
  JobTitleButtonRecipient,
  JobTitleRecipientInput,
  PersonButtonRecipient,
  PersonRecipientInput,
  RecipientDepartment,
  RecipientInput,
  recipientKey,
  REPEATABLE_FIELDS,
  ReorderButtonsRequest,
  SaveButtonRequest,
} from "./schemas/button.js";
export {
  AddDeviceRequest,
  APP_VERSION_MAX,
  Device,
  DEVICE_NAME_MAX,
  DeviceList,
  DevicePairing,
  DevicePairingCode,
  DeviceSite,
  KioskCheckIn,
  KioskCheckInRequest,
  KioskPairing,
  KioskPairRequest,
  RenameDeviceRequest,
} from "./schemas/device.js";
export { ErrorCode, ErrorDetail, ErrorResponse } from "./schemas/error.js";
export { HrtSyncStatus } from "./schemas/hrt-sync.js";
export {
  IDLE_TIMEOUT_SECONDS,
  introducedIn,
  KIOSK_CONFIG_VERSION,
  KIOSK_CONFIG_VERSION_HEADER,
  KioskButton,
  KioskCheckInButton,
  KioskChoiceField,
  KioskConfig,
  KioskConfigQuery,
  KioskConfigVersion,
  KioskCourier,
  KioskDeliveryButton,
  KioskDepartment,
  KioskField,
  KioskNotifyButton,
  KioskSignOutButton,
  KioskSimpleField,
  KioskSite,
  HexColour,
  KioskTheme,
  KioskThemeColours,
  NO_KIOSK_THEME,
  THEME_COLOURS,
  type ThemeColour,
} from "./schemas/kiosk-config.js";
export {
  ButtonType,
  CourierRouting,
  FieldType,
  HomeLayout,
  HostScope,
  IconPreset,
  type IconPicture,
  iconPictures,
  RecipientKind,
  RecipientRole,
  ThemeMode,
} from "./schemas/kiosk-enums.js";
export { Me, SiteChoice } from "./schemas/me.js";
export {
  HEARTBEAT_SECONDS,
  VisitChange,
  VisitEvent,
} from "./schemas/events.js";
export { Organisation } from "./schemas/organisation.js";
export { SiteDepartment, SiteDepartmentList } from "./schemas/department.js";
export {
  BackupChoicesQuery,
  PEOPLE_SEARCH,
  PeopleQuery,
  PeopleSearchResult,
  PersonSummary,
} from "./schemas/person.js";
export {
  ChainStep,
  EmailChain,
  SitePeople,
  SitePerson,
} from "./schemas/site-people.js";
export {
  BackupLoop,
  ButtonRoutingWarning,
  DepartmentRoutingWarning,
  RoutingDeadEnd,
  RoutingWarnings,
  WarnedPerson,
} from "./schemas/routing-warnings.js";
export {
  CreateSiteRequest,
  Site,
  SITE_TEXT_LIMITS,
  SiteList,
  SiteLocation,
  SiteSummary,
  SiteSettingsInput,
  UpdateSiteRequest,
} from "./schemas/site.js";
export {
  integerChoice,
  plainText,
  TimeOfDay,
  TimeZone,
} from "./schemas/shared.js";
export {
  ANSWER_NUMBER_MAX,
  ANSWER_TEXT_LIMITS,
  KioskAnswer,
  KioskChoiceAnswer,
  KioskCourierAnswer,
  KioskDateAnswer,
  KioskEmailAnswer,
  KioskHostAnswer,
  KioskHostDepartment,
  KioskHostPerson,
  KioskHostPick,
  KioskNameAnswer,
  KioskNumberAnswer,
  KioskPhoneAnswer,
  KioskPhotoAnswer,
  KioskPhotoKept,
  KioskPhotoPick,
  KioskPhotoTaken,
  KioskSignIn,
  KioskSignInRequest,
  KioskTextAnswer,
  KioskYesNoAnswer,
  SIGN_IN_ANSWERS_MAX,
  SIGN_IN_BODY_LIMIT_BYTES,
  isCalendarDate,
} from "./schemas/sign-in.js";
export {
  IMAGE_LIMITS,
  IMAGE_TYPES,
  IMAGE_UPLOAD_BODY_LIMIT_BYTES,
  ImageKind,
  UploadImageRequest,
  UploadedImage,
  imagePath,
  kioskImagePath,
} from "./schemas/image.js";
export {
  SETTING_LIMITS,
  Settings,
  UpdateSettingsRequest,
} from "./schemas/settings.js";
export {
  KioskSignOut,
  KioskSignOutRequest,
  KioskSignedInList,
  KioskSignedInVisitor,
} from "./schemas/sign-out.js";
export {
  KioskReturningVisitor,
  KioskVisitorLookup,
  KioskVisitorRequest,
} from "./schemas/returning-visitor.js";
export {
  HOST_SEARCH,
  KioskHostDepartmentResult,
  KioskHostPersonResult,
  KioskHostResult,
  KioskHostSearch,
  KioskHostSearchRequest,
} from "./schemas/host-search.js";
export {
  SITE_BUTTONS_MAX,
  SITE_SETUP_FORMAT,
  SetupButton,
  SetupDepartment,
  SetupRecipient,
  SiteSetup,
} from "./schemas/site-setup.js";
export {
  SignOutMethod,
  ToldEmail,
  VisitAnswerSummary,
  VisitDetail,
  VisitList,
  VisitClaim,
  VisitWindowRequest,
  VisitSignOut,
  VisitStatus,
  VisitSummary,
  VisitTold,
  VisitsQuery,
} from "./schemas/visit.js";
