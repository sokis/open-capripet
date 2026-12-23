export { PluginInstallError } from './errors.ts';
export {
  inspectDirectory,
  type InspectedPackage,
  type InspectOptions,
  type PluginSource,
} from './inspect.ts';
export {
  PLUGIN_CHECK_DOC,
  summarizePlugin,
  hintForErrorCode,
  buildPassResult,
  buildFailResult,
  formatPassReport,
  formatFailure,
  type CheckSummaryInput,
  type PluginPanelSummary,
  type PluginContributionsSummary,
  type PluginCheckSummary,
} from './diagnose.ts';
export {
  installPlugin,
  uninstallPlugin,
  listInstalled,
  readPluginMain,
  type InstalledPlugin,
} from './install.ts';
export {
  loadStore,
  saveStore,
  upsertEntry,
  setEnabledEntry,
  type PluginStore,
  type StoreEntry,
} from './store.ts';
export {
  scaffoldPlugin,
  slugify,
  type ScaffoldOptions,
  type ScaffoldTemplate,
} from './scaffold.ts';
export { packPlugin } from './pack.ts';
export { CAPABILITY_CATALOG, PERMISSION_INFO } from '@xpet/pet-plugin-sdk';
export {
  defaultsOf,
  normalizeSettingValue,
  normalizeSettings,
  validateSettingsSchema,
} from '@xpet/pet-plugin-sdk';
export type {
  PluginSettingField,
  PluginSettingsSchema,
  SettingOption,
  SettingType,
  SettingValue,
  SettingValues,
  SettingsIssue,
} from '@xpet/pet-plugin-sdk';
