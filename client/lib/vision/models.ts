import models from './models.json';

/** The model files, where this server keeps them, and their pinned SHA-256 fingerprints. */
export const MODELS = models;
export const MODEL_BYTES = models.detector.bytes + models.embedder.bytes;
export const PLATE_MODEL_BYTES = models.plateFinder.bytes + models.plateReader.bytes;
