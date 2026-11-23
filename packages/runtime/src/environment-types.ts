import { z } from '@twin/contracts';

/** Public environment types (three-free). */
export const SCENE_WEATHERS = ['Sunny', 'Cloudy', 'PartlyCloudy', 'Overcast', 'LightRain', 'ModerateRain', 'HeavyRain',
  'LightSnow', 'ModerateSnow', 'HeavySnow', 'Foggy', 'Sand', 'Haze', 'auto'] as const;
export type SceneWeather = typeof SCENE_WEATHERS[number];
const ColorSchema = z.object({ r: z.number().min(0).max(1), g: z.number().min(0).max(1), b: z.number().min(0).max(1), a: z.number().min(0).max(1).default(1) }).strict();
export type EnvColor = z.input<typeof ColorSchema>;
export const EnvironmentSettingsSchema = z.object({
  skyLight: z.object({
    skyLightIntensity: z.number().min(0).max(10).optional(),
    nightIntensity: z.number().min(0).max(10).optional(),
    skyLightColor: ColorSchema.optional(),
    lowerHemisphereColor: ColorSchema.optional(),
  }).strict().optional(),
  sunLight: z.object({
    sunLightIntensity: z.number().min(0).max(20).optional(),
    sunLightColor: ColorSchema.optional(),
    sunElevation: z.number().min(-90).max(90).optional(),
    sunAzimuth: z.number().min(-360).max(360).optional(),
    enableSunLightShadow: z.boolean().optional(),
  }).strict().optional(),
  fog: z.object({
    fogInscatteringColor: ColorSchema.optional(),
    fogDensity: z.number().min(0).max(1).optional(),
    fogStartDistance: z.number().min(0).max(5000).optional(),
  }).strict().optional(),
  weather: z.object({
    cloudIntensity: z.number().min(0).max(1).optional(),
    rainAmount: z.number().min(0).max(1).optional(),
    snowAmount: z.number().min(0).max(1).optional(),
  }).strict().optional(),
}).strict();
export type EnvironmentSettings = z.input<typeof EnvironmentSettingsSchema>;
export const PostSettingsSchema = z.object({
  exposure: z.number().min(0.05).max(8).optional(),
  saturation: z.number().min(0).max(3).optional(),
  contrast: z.number().min(0).max(3).optional(),
  bloomIntensity: z.number().min(0).max(5).optional(),
  bloomThreshold: z.number().min(0).max(1).optional(),
  filter: z.enum(['none', 'grayscale', 'sepia', 'cold', 'warm']).optional(),
  filterIntensity: z.number().min(0).max(1).optional(),
}).strict();
export type PostSettings = z.input<typeof PostSettingsSchema>;
export const DEFAULT_POST: Required<PostSettings> = { exposure: 1.15, saturation: 1, contrast: 1, bloomIntensity: 0, bloomThreshold: 0.85, filter: 'none', filterIntensity: 1 };
