/** DOM / three.js free VTK data layer (readers, surface extraction, volume voxelization) for Node services. */
export * from './vtk/types.js';
export { parseVtkLegacy, isVtkLegacy } from './vtk/legacy.js';
export * from './vtk/ensight.js';
export { extractSurface, surfaceValues, listFields, valueRange } from './vtk/surface.js';
export { joinUrl, filePath, type VtkManifest } from './vtk/loader.js';
export * from './vtk/volume.js';
