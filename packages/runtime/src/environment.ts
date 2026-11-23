import * as THREE from 'three';
import { Sky } from 'three/addons/objects/Sky.js';
import { TwinError, parseWith, z } from '@twin/contracts';
import {
  SCENE_WEATHERS, EnvironmentSettingsSchema, PostSettingsSchema, DEFAULT_POST,
  type SceneWeather, type EnvColor, type EnvironmentSettings, type PostSettings,
} from './environment-types.js';
export * from './environment-types.js';

/*
 * Environment aligned with wdpapi EnvironmentController: SetSkylightTime / SetSceneWeather / SetSceneCustomSettings /
 * SetScenePostSettings plus getters. Everything is runtime-only; reset() restores the scene document's look.
 */



interface WeatherPreset { cloud: number; rain: number; snow: number; fog: number; fogColor: string }
const WEATHER_PRESETS: Record<Exclude<SceneWeather, 'auto'>, WeatherPreset> = {
  Sunny: { cloud: 0, rain: 0, snow: 0, fog: 0, fogColor: '#b9d3ea' },
  PartlyCloudy: { cloud: 0.3, rain: 0, snow: 0, fog: 0, fogColor: '#b9c7d6' },
  Cloudy: { cloud: 0.55, rain: 0, snow: 0, fog: 0.002, fogColor: '#9fadbb' },
  Overcast: { cloud: 0.85, rain: 0, snow: 0, fog: 0.004, fogColor: '#8a95a0' },
  LightRain: { cloud: 0.7, rain: 0.3, snow: 0, fog: 0.004, fogColor: '#7d8894' },
  ModerateRain: { cloud: 0.8, rain: 0.6, snow: 0, fog: 0.007, fogColor: '#6f7a86' },
  HeavyRain: { cloud: 0.95, rain: 1, snow: 0, fog: 0.012, fogColor: '#5f6a75' },
  LightSnow: { cloud: 0.6, rain: 0, snow: 0.3, fog: 0.004, fogColor: '#c8d0d8' },
  ModerateSnow: { cloud: 0.7, rain: 0, snow: 0.6, fog: 0.007, fogColor: '#c4ccd4' },
  HeavySnow: { cloud: 0.9, rain: 0, snow: 1, fog: 0.012, fogColor: '#bfc7cf' },
  Foggy: { cloud: 0.6, rain: 0, snow: 0, fog: 0.035, fogColor: '#b4bcc4' },
  Sand: { cloud: 0.4, rain: 0, snow: 0, fog: 0.025, fogColor: '#c9a46b' },
  Haze: { cloud: 0.35, rain: 0, snow: 0, fog: 0.015, fogColor: '#a8a29a' },
};
interface Look { minutes: number; cloud: number; rain: number; snow: number; fog: number; fogColor: THREE.Color }

export interface EnvironmentHost {
  world: THREE.Scene;
  renderer: THREE.WebGLRenderer;
  camera: THREE.PerspectiveCamera;
  hemisphere: THREE.HemisphereLight;
  sun: THREE.DirectionalLight;
  /** Applies saturation/contrast/bloom/filter in the post-processing chain. */
  setPost(settings: Required<PostSettings>): void;
}

function toColor(color: EnvColor): THREE.Color { return new THREE.Color(color.r, color.g, color.b); }
function parseTime(value: string): number {
  const match = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(value);
  if (!match) throw new TwinError('E_INVALID_ARGUMENT', 'skylightTime must be HH:mm (00:00–23:59)');
  return Number(match[1]) * 60 + Number(match[2]);
}
function formatTime(minutes: number): string {
  const m = ((Math.round(minutes) % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

export class EnvironmentFeature {
  private active = false;
  private sky: Sky | null = null;
  private rain: THREE.LineSegments | null = null;
  private snow: THREE.Points | null = null;
  private time = 12 * 60;
  private weather: SceneWeather = 'Sunny';
  private custom: z.infer<typeof EnvironmentSettingsSchema> = {};
  private post: Required<PostSettings> = { ...DEFAULT_POST };
  private current: Look | null = null;
  private transition: { from: Look; to: Look; start: number; duration: number } | null = null;
  private readonly defaults: { hemi: number; sun: number; sunColor: THREE.Color; sunPos: THREE.Vector3; background: THREE.Color | THREE.Texture | null; fog: THREE.Fog | THREE.FogExp2 | null; exposure: number; shadow: boolean };

  constructor(private readonly host: EnvironmentHost) {
    this.defaults = {
      hemi: host.hemisphere.intensity, sun: host.sun.intensity, sunColor: host.sun.color.clone(), sunPos: host.sun.position.clone(),
      background: null, fog: null, exposure: host.renderer.toneMappingExposure, shadow: host.sun.castShadow,
    };
  }
  get isActive(): boolean { return this.active; }

  private target(): Look {
    const preset = WEATHER_PRESETS[this.weather === 'auto' ? 'Sunny' : this.weather];
    const custom = this.custom;
    return {
      minutes: this.time,
      cloud: custom.weather?.cloudIntensity ?? preset.cloud,
      rain: custom.weather?.rainAmount ?? preset.rain,
      snow: custom.weather?.snowAmount ?? preset.snow,
      fog: custom.fog?.fogDensity ?? preset.fog,
      fogColor: custom.fog?.fogInscatteringColor ? toColor(custom.fog.fogInscatteringColor) : new THREE.Color(preset.fogColor),
    };
  }
  private begin(durationSeconds: number): void {
    parseWith(z.number().min(0).max(600), durationSeconds);
    if (!this.active) {
      this.active = true;
      this.defaults.background = this.host.world.background as THREE.Color | THREE.Texture | null;
      this.defaults.fog = this.host.world.fog;
      const sky = new Sky();
      sky.scale.setScalar(2500);
      sky.name = 'twin-sky';
      this.host.world.add(sky);
      this.sky = sky;
    }
    const to = this.target();
    const from = this.current || { ...to, minutes: to.minutes };
    if (durationSeconds > 0) this.transition = { from: { ...from, fogColor: from.fogColor.clone() }, to, start: performance.now(), duration: durationSeconds * 1000 };
    else { this.transition = null; this.current = to; this.apply(to); }
  }
  /** wdpapi SetSkylightTime('HH:mm', durationSeconds). */
  setSkylightTime(time: string, durationSeconds = 0): void { this.time = parseTime(time); this.begin(durationSeconds); }
  getSkylightTime(): string { return formatTime(this.current?.minutes ?? this.time); }
  /** wdpapi SetSceneWeather(weather, durationSeconds). */
  setSceneWeather(weather: SceneWeather, durationSeconds = 0): void { this.weather = parseWith(z.enum(SCENE_WEATHERS), weather); this.begin(durationSeconds); }
  getSceneWeather(): SceneWeather { return this.weather; }
  setSceneCustomSettings(settings: EnvironmentSettings): void {
    const parsed = parseWith(EnvironmentSettingsSchema, settings);
    this.custom = {
      skyLight: { ...this.custom.skyLight, ...parsed.skyLight }, sunLight: { ...this.custom.sunLight, ...parsed.sunLight },
      fog: { ...this.custom.fog, ...parsed.fog }, weather: { ...this.custom.weather, ...parsed.weather },
    };
    this.begin(0);
  }
  getSceneCustomSettings(): EnvironmentSettings { return structuredClone(this.custom); }
  setScenePostSettings(settings: PostSettings): void {
    this.post = { ...this.post, ...parseWith(PostSettingsSchema, settings) };
    this.host.renderer.toneMappingExposure = this.post.exposure;
    this.host.setPost(this.post);
  }
  getScenePostSettings(): Required<PostSettings> { return { ...this.post }; }
  getEnvironment() {
    return { active: this.active, skylightTime: this.getSkylightTime(), sceneWeather: this.weather, custom: this.getSceneCustomSettings(), post: this.getScenePostSettings() };
  }
  /** Restores the published scene look: removes sky, weather particles and fog, resets lights and post settings. */
  reset(): void {
    this.transition = null;
    this.current = null;
    this.custom = {};
    this.time = 12 * 60;
    this.weather = 'Sunny';
    if (this.active) {
      this.sky?.geometry.dispose(); (this.sky?.material as THREE.Material | undefined)?.dispose(); this.sky?.removeFromParent(); this.sky = null;
      this.setRain(0); this.setSnow(0);
      this.host.world.background = this.defaults.background;
      this.host.world.fog = this.defaults.fog;
      this.host.hemisphere.intensity = this.defaults.hemi;
      this.host.sun.intensity = this.defaults.sun;
      this.host.sun.color.copy(this.defaults.sunColor);
      this.host.sun.position.copy(this.defaults.sunPos);
      this.host.sun.castShadow = this.defaults.shadow;
      this.active = false;
    }
    this.post = { ...DEFAULT_POST };
    this.host.renderer.toneMappingExposure = this.defaults.exposure;
    this.host.setPost(this.post);
  }
  private apply(look: Look): void {
    const custom = this.custom;
    const hours = look.minutes / 60;
    const daylight = Math.sin((hours - 6) / 12 * Math.PI);
    const elevation = custom.sunLight?.sunElevation ?? Math.max(-12, daylight * 68);
    const azimuth = custom.sunLight?.sunAzimuth ?? 90 + (hours - 12) * 15;
    const phi = THREE.MathUtils.degToRad(90 - elevation);
    const theta = THREE.MathUtils.degToRad(azimuth);
    const sunDirection = new THREE.Vector3().setFromSphericalCoords(1, phi, theta);
    const day = THREE.MathUtils.clamp(elevation / 25, 0, 1);
    const clear = 1 - look.cloud * 0.75;
    if (this.sky) {
      const uniforms = this.sky.material.uniforms;
      uniforms.sunPosition.value.copy(sunDirection);
      uniforms.turbidity.value = 2 + look.cloud * 12;
      uniforms.rayleigh.value = 1 + look.cloud * 2;
      uniforms.mieCoefficient.value = 0.005 + look.cloud * 0.02;
      uniforms.mieDirectionalG.value = 0.8;
    }
    const sunColor = custom.sunLight?.sunLightColor ? toColor(custom.sunLight.sunLightColor)
      : new THREE.Color('#ffb36b').lerp(new THREE.Color('#fff1d4'), day);
    this.host.sun.color.copy(sunColor);
    this.host.sun.intensity = (custom.sunLight?.sunLightIntensity ?? 4) * day * clear;
    this.host.sun.position.copy(sunDirection).multiplyScalar(20);
    this.host.sun.castShadow = custom.sunLight?.enableSunLightShadow ?? this.defaults.shadow;
    const night = custom.skyLight?.nightIntensity ?? 0.35;
    this.host.hemisphere.intensity = night + ((custom.skyLight?.skyLightIntensity ?? 2.8) - night) * day * (0.55 + 0.45 * clear);
    if (custom.skyLight?.skyLightColor) this.host.hemisphere.color.copy(toColor(custom.skyLight.skyLightColor));
    if (custom.skyLight?.lowerHemisphereColor) this.host.hemisphere.groundColor.copy(toColor(custom.skyLight.lowerHemisphereColor));
    this.host.world.background = new THREE.Color('#0a1220').lerp(look.fogColor.clone().multiplyScalar(0.9), day * 0.6);
    if (look.fog > 0) {
      const fogColor = look.fogColor.clone().multiplyScalar(0.25 + 0.75 * day);
      const fog = this.host.world.fog instanceof THREE.FogExp2 ? this.host.world.fog : new THREE.FogExp2(fogColor, look.fog);
      fog.color.copy(fogColor);
      fog.density = look.fog;
      this.host.world.fog = fog;
    } else this.host.world.fog = null;
    this.setRain(look.rain);
    this.setSnow(look.snow);
  }
  private setRain(amount: number): void {
    const count = Math.round(amount * 6000);
    if (!count) { if (this.rain) { this.rain.geometry.dispose(); (this.rain.material as THREE.Material).dispose(); this.rain.removeFromParent(); this.rain = null; } return; }
    if (this.rain && this.rain.geometry.getAttribute('position').count === count * 2) return;
    if (this.rain) { this.rain.geometry.dispose(); (this.rain.material as THREE.Material).dispose(); this.rain.removeFromParent(); }
    const positions = new Float32Array(count * 6);
    for (let i = 0; i < count; i++) {
      const x = (Math.random() - 0.5) * 80; const y = Math.random() * 40; const z = (Math.random() - 0.5) * 80;
      positions.set([x, y, z, x + 0.05, y - 0.9, z], i * 6);
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    this.rain = new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({ color: '#a9c4dc', transparent: true, opacity: 0.45, depthWrite: false }));
    this.rain.frustumCulled = false;
    this.rain.name = 'twin-rain';
    this.host.world.add(this.rain);
  }
  private setSnow(amount: number): void {
    const count = Math.round(amount * 5000);
    if (!count) { if (this.snow) { this.snow.geometry.dispose(); (this.snow.material as THREE.Material).dispose(); this.snow.removeFromParent(); this.snow = null; } return; }
    if (this.snow && this.snow.geometry.getAttribute('position').count === count) return;
    if (this.snow) { this.snow.geometry.dispose(); (this.snow.material as THREE.Material).dispose(); this.snow.removeFromParent(); }
    const positions = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) positions.set([(Math.random() - 0.5) * 80, Math.random() * 40, (Math.random() - 0.5) * 80], i * 3);
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    this.snow = new THREE.Points(geometry, new THREE.PointsMaterial({ color: '#ffffff', size: 0.12, transparent: true, opacity: 0.9, depthWrite: false }));
    this.snow.frustumCulled = false;
    this.snow.name = 'twin-snow';
    this.host.world.add(this.snow);
  }
  frame(now: number, deltaSeconds: number): void {
    if (!this.active) return;
    if (this.transition) {
      const { from, to, start, duration } = this.transition;
      const t = Math.min(1, (now - start) / duration);
      let deltaMinutes = to.minutes - from.minutes;
      if (deltaMinutes > 720) deltaMinutes -= 1440; else if (deltaMinutes < -720) deltaMinutes += 1440;
      const look: Look = {
        minutes: from.minutes + deltaMinutes * t, cloud: from.cloud + (to.cloud - from.cloud) * t, rain: t < 1 ? Math.max(from.rain, to.rain) * (to.rain ? 1 : 1 - t) : to.rain,
        snow: t < 1 ? Math.max(from.snow, to.snow) * (to.snow ? 1 : 1 - t) : to.snow, fog: from.fog + (to.fog - from.fog) * t, fogColor: from.fogColor.clone().lerp(to.fogColor, t),
      };
      this.current = look;
      this.apply(look);
      if (t >= 1) this.transition = null;
    }
    const center = this.host.camera.position;
    for (const [object, speed] of [[this.rain, 28], [this.snow, 1.6]] as const) {
      if (!object) continue;
      object.position.set(Math.round(center.x / 20) * 20, 0, Math.round(center.z / 20) * 20);
      const positions = object.geometry.getAttribute('position') as THREE.BufferAttribute;
      const array = positions.array as Float32Array;
      const fall = speed * deltaSeconds;
      for (let i = 1; i < array.length; i += 3) {
        array[i] -= fall;
        if (object === this.snow) array[i - 1] += Math.sin(now / 900 + i) * 0.004;
      }
      if (object === this.rain) {
        for (let i = 0; i < array.length; i += 6) if (array[i + 4] < -1) { array[i + 1] += 40; array[i + 4] += 40; }
      } else for (let i = 1; i < array.length; i += 3) if (array[i] < 0) array[i] += 40;
      positions.needsUpdate = true;
    }
  }
  dispose(): void { this.reset(); }
}
