import { APP_SETTING_DEFAULTS, AppSetting, type AppSettingKey } from "../models/AppSetting.js";

const SETTING_LABELS: Record<AppSettingKey, string> = {
  free_daily_limit: "Free removals per member, per day",
  guest_daily_limit: "Free tries per visitor, per day",
  signup_bonus_credits: "Legacy signup credits (new grants disabled)",
  result_retention_hours: "Hours a finished image stays downloadable",
};

/**
 * Reads an adjustable limit, falling back to the shipped default when the row
 * has not been created yet (mirrors the SQL `setting_value` helper).
 */
export async function getSetting(key: AppSettingKey): Promise<number> {
  const setting = await AppSetting.findOne({ key }).lean();
  return setting?.value ?? APP_SETTING_DEFAULTS[key];
}

export async function getSettings(
  keys: readonly AppSettingKey[],
): Promise<Record<AppSettingKey, number>> {
  const rows = await AppSetting.find({ key: { $in: [...keys] } }).lean();
  const stored = new Map(rows.map((row) => [row.key, row.value]));

  return Object.fromEntries(
    keys.map((key) => [key, stored.get(key) ?? APP_SETTING_DEFAULTS[key]]),
  ) as Record<AppSettingKey, number>;
}

export async function setSetting(key: AppSettingKey, value: number): Promise<void> {
  await AppSetting.updateOne(
    { key },
    { $set: { value, label: SETTING_LABELS[key] } },
    { upsert: true },
  );
}

/** Seeds the shipped defaults once so the admin UI has real rows to edit. */
export async function ensureDefaultSettings(): Promise<void> {
  await AppSetting.bulkWrite(
    (Object.keys(APP_SETTING_DEFAULTS) as AppSettingKey[]).map((key) => ({
      updateOne: {
        filter: { key },
        update: {
          $setOnInsert: { key, value: APP_SETTING_DEFAULTS[key], label: SETTING_LABELS[key] },
        },
        upsert: true,
      },
    })),
  );
}
