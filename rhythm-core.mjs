/**
 * Pure deterministic rhythm mathematics, polyrhythm scheduling,
 * Mute/Solo resolution, built-in presets, and strict JSON preset validation.
 * Zero browser globals and zero external dependencies.
 */

export const PRESET_SCHEMA_ID = "euclidean-polyrhythm-studio/v1";

export const STUDIO_LIMITS = Object.freeze({
  MIN_BPM: 30,
  MAX_BPM: 300,
  MIN_SWING: 0,
  MAX_SWING: 75,
  MIN_STEPS: 1,
  MAX_STEPS: 64,
  MIN_TRACKS: 1,
  MAX_TRACKS: 8,
  MAX_NAME_LENGTH: 60,
  MAX_JSON_BYTES: 131072,
});

export const DEFAULT_TRACK_PALETTE = Object.freeze([
  "#22d3ee", // Electric Cyan
  "#f59e0b", // Amber Gold
  "#fb7185", // Neon Coral
  "#a3e635", // Acid Lime
  "#a78bfa", // Violet Pulse
  "#34d399", // Sky Mint
  "#38bdf8", // Cerulean Glow
  "#f472b6", // Magenta Beam
]);

export const INSTRUMENT_VOICES = Object.freeze([
  { id: "kick", label: "Kick" },
  { id: "snare", label: "Snare" },
  { id: "hihat", label: "Hi-Hat" },
  { id: "clap", label: "Clap" },
  { id: "rim", label: "Rim / Clave" },
  { id: "tom", label: "Tom" },
  { id: "bell", label: "FM Bell" },
  { id: "perc", label: "Wood Perc" },
]);

const VALID_VOICE_IDS = new Set(INSTRUMENT_VOICES.map((v) => v.id));
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const UNSAFE_TEXT_RE = /[<>]|javascript:|data:text\/html|on[a-z]+\s*=/i;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;

/**
 * Clamp an integer input into [min, max], returning fallback when non-finite.
 */
export function clampInt(value, min, max, fallback = min) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  const truncated = Math.trunc(num);
  if (truncated < min) return min;
  if (truncated > max) return max;
  return truncated;
}

/**
 * Wrap any integer rotation into [0, steps - 1].
 */
export function normalizeRotation(rotation, steps) {
  const safeSteps = clampInt(steps, 1, Number.MAX_SAFE_INTEGER, 1);
  const raw = Number(rotation);
  const intRot = Number.isFinite(raw) ? Math.trunc(raw) : 0;
  return ((intRot % safeSteps) + safeSteps) % safeSteps;
}

/**
 * Generate a deterministic, maximally even Euclidean pattern E(k, n, rotation).
 * Returns an array of 0/1 values of length n.
 * Out-of-bounds or invalid inputs are safely normalized without NaN or infinite loops.
 */
export function generateEuclideanPattern(pulses, steps, rotation = 0) {
  const rawSteps = Number(steps);
  const n = Number.isFinite(rawSteps) && rawSteps >= 1 ? Math.trunc(rawSteps) : 1;

  const rawPulses = Number(pulses);
  const k = Number.isFinite(rawPulses)
    ? Math.max(0, Math.min(n, Math.trunc(rawPulses)))
    : 0;

  const rot = normalizeRotation(rotation, n);
  const pattern = new Array(n);

  if (k === 0) {
    pattern.fill(0);
    return pattern;
  }
  if (k === n) {
    pattern.fill(1);
    return pattern;
  }

  // Christoffel / Bresenham modular distribution guarantees exact pulse count k
  // and maximal evenness across every circular window of any length.
  for (let i = 0; i < n; i += 1) {
    const baseIndex = ((i - rot) % n + n) % n;
    const modVal = (baseIndex * k) % n;
    pattern[i] = modVal < k ? 1 : 0;
  }

  return pattern;
}

/**
 * Compute greatest common divisor for BigInt positive integers.
 */
function bigIntGcd(a, b) {
  let x = a < 0n ? -a : a;
  let y = b < 0n ? -b : b;
  while (y !== 0n) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x === 0n ? 1n : x;
}

/**
 * Compute cycle LCM across track step counts with BigInt precision and overflow capping.
 */
export function computeSafeLcm(stepCounts, maxBound = Number.MAX_SAFE_INTEGER) {
  const safeBound =
    Number.isFinite(Number(maxBound)) && Number(maxBound) >= 1
      ? Math.trunc(Number(maxBound))
      : Number.MAX_SAFE_INTEGER;
  const boundBig = BigInt(safeBound);

  if (!Array.isArray(stepCounts) || stepCounts.length === 0) {
    return { value: 1, overflow: false, exactBigInt: "1" };
  }

  let acc = 1n;
  for (let i = 0; i < stepCounts.length; i += 1) {
    const raw = Number(stepCounts[i]);
    if (!Number.isFinite(raw) || raw < 1) continue;
    const val = BigInt(Math.trunc(raw));
    const g = bigIntGcd(acc, val);
    acc = (acc / g) * val;
  }

  const overflow = acc > boundBig;
  return {
    value: overflow ? safeBound : Number(acc),
    overflow,
    exactBigInt: acc.toString(),
  };
}

/**
 * Resolve Mute and Solo precedence across tracks.
 * Rule: Mute always silences a track; if any track is Soloed, non-soloed tracks are silenced.
 */
export function resolveAudibleTracks(tracks) {
  if (!Array.isArray(tracks)) return [];
  const hasSolo = tracks.some((t) => Boolean(t && t.solo));
  return tracks.map((t) => {
    if (!t) return false;
    if (t.mute) return false;
    if (hasSolo && !t.solo) return false;
    return true;
  });
}

/**
 * Compute the effective step pattern (0/1 array) for a track,
 * applying any valid manual step overrides on top of E(k, n, rotation).
 */
export function getTrackPattern(track) {
  const steps = clampInt(track?.steps, STUDIO_LIMITS.MIN_STEPS, STUDIO_LIMITS.MAX_STEPS, 16);
  const pulses = clampInt(track?.pulses, 0, steps, 0);
  const rotation = normalizeRotation(track?.rotation ?? 0, steps);
  const pattern = generateEuclideanPattern(pulses, steps, rotation);

  if (track?.overrides && typeof track.overrides === "object") {
    const keys = Object.keys(track.overrides);
    for (let i = 0; i < keys.length; i += 1) {
      const idx = Number(keys[i]);
      if (Number.isInteger(idx) && idx >= 0 && idx < steps) {
        const val = track.overrides[keys[i]];
        if (val === 0 || val === 1) {
          pattern[idx] = val;
        }
      }
    }
  }

  return pattern;
}

/**
 * Evaluate a single master tick across all tracks, returning per-track trigger and audibility state.
 */
export function evaluateTick(tracks, tickIndex) {
  const safeTick = Number.isFinite(Number(tickIndex)) ? Math.max(0, Math.trunc(Number(tickIndex))) : 0;
  if (!Array.isArray(tracks)) {
    return { tickIndex: safeTick, events: [] };
  }

  const audibleFlags = resolveAudibleTracks(tracks);
  const events = tracks.map((track, trackIndex) => {
    const steps = clampInt(track?.steps, STUDIO_LIMITS.MIN_STEPS, STUDIO_LIMITS.MAX_STEPS, 16);
    const stepIndex = ((safeTick % steps) + steps) % steps;
    const pattern = getTrackPattern(track);
    const triggered = pattern[stepIndex] === 1;
    const audible = triggered && audibleFlags[trackIndex];
    return {
      trackId: String(track?.id ?? `track-${trackIndex + 1}`),
      trackIndex,
      stepIndex,
      triggered,
      audible,
      voice: VALID_VOICE_IDS.has(track?.voice) ? track.voice : "perc",
      color: HEX_COLOR_RE.test(track?.color ?? "")
        ? track.color
        : DEFAULT_TRACK_PALETTE[trackIndex % DEFAULT_TRACK_PALETTE.length],
    };
  });

  return { tickIndex: safeTick, events };
}

/**
 * Compute per-step duration and swing delay in seconds for Web Audio scheduling.
 */
export function computeStepTiming(bpm, swingPercent, tickIndex) {
  const safeBpm = clampInt(bpm, STUDIO_LIMITS.MIN_BPM, STUDIO_LIMITS.MAX_BPM, 120);
  const safeSwing = clampInt(swingPercent, STUDIO_LIMITS.MIN_SWING, STUDIO_LIMITS.MAX_SWING, 0);
  const stepDurationSec = 60 / safeBpm / 4; // 16th-note pulse base
  const isOffbeat = Math.trunc(Number(tickIndex) || 0) % 2 === 1;
  const swingOffsetSec = isOffbeat ? (safeSwing / 100) * 0.5 * stepDurationSec : 0;
  return { stepDurationSec, swingOffsetSec };
}

/**
 * Create a clean, normalized track object.
 */
export function createNormalizedTrack(input, index = 0) {
  const steps = clampInt(input?.steps, STUDIO_LIMITS.MIN_STEPS, STUDIO_LIMITS.MAX_STEPS, 16);
  const pulses = clampInt(input?.pulses, 0, steps, Math.min(4, steps));
  const rotation = normalizeRotation(input?.rotation ?? 0, steps);
  const voice = VALID_VOICE_IDS.has(input?.voice)
    ? input.voice
    : INSTRUMENT_VOICES[index % INSTRUMENT_VOICES.length].id;
  const color = HEX_COLOR_RE.test(input?.color ?? "")
    ? input.color
    : DEFAULT_TRACK_PALETTE[index % DEFAULT_TRACK_PALETTE.length];
  const rawName = typeof input?.name === "string" ? input.name.trim() : "";
  const name = rawName ? rawName.slice(0, STUDIO_LIMITS.MAX_NAME_LENGTH) : `Track ${index + 1}`;
  const id =
    typeof input?.id === "string" && input.id.trim()
      ? input.id.trim().slice(0, 40)
      : `track-${index + 1}`;

  const overrides = {};
  if (input?.overrides && typeof input.overrides === "object" && !Array.isArray(input.overrides)) {
    for (const key of Object.keys(input.overrides)) {
      const idx = Number(key);
      const val = input.overrides[key];
      if (Number.isInteger(idx) && idx >= 0 && idx < steps && (val === 0 || val === 1)) {
        overrides[String(idx)] = val;
      }
    }
  }

  return {
    id,
    name,
    voice,
    color,
    steps,
    pulses,
    rotation,
    mute: Boolean(input?.mute),
    solo: Boolean(input?.solo),
    overrides,
  };
}

export const BUILT_IN_PRESETS = Object.freeze([
  {
    id: "afro-cuban",
    name: "Afro-Cuban 12/8 & Tresillo",
    bpm: 118,
    swing: 12,
    tracks: [
      { id: "t1", name: "Sub Kick", voice: "kick", color: "#22d3ee", steps: 8, pulses: 3, rotation: 0, mute: false, solo: false, overrides: {} },
      { id: "t2", name: "Clave 12", voice: "rim", color: "#f59e0b", steps: 12, pulses: 5, rotation: 0, mute: false, solo: false, overrides: {} },
      { id: "t3", name: "Shaker Hat", voice: "hihat", color: "#a3e635", steps: 12, pulses: 7, rotation: 1, mute: false, solo: false, overrides: {} },
      { id: "t4", name: "Backbeat Snare", voice: "snare", color: "#fb7185", steps: 8, pulses: 2, rotation: 2, mute: false, solo: false, overrides: {} },
    ],
  },
  {
    id: "bossa-nova",
    name: "Bossa Nova Polyrhythm",
    bpm: 124,
    swing: 6,
    tracks: [
      { id: "t1", name: "Surdo Kick", voice: "kick", color: "#22d3ee", steps: 8, pulses: 2, rotation: 0, mute: false, solo: false, overrides: {} },
      { id: "t2", name: "Bossa Clave", voice: "rim", color: "#f59e0b", steps: 16, pulses: 5, rotation: 0, mute: false, solo: false, overrides: {} },
      { id: "t3", name: "Cabasa Hat", voice: "hihat", color: "#a3e635", steps: 16, pulses: 11, rotation: 0, mute: false, solo: false, overrides: {} },
      { id: "t4", name: "Agogo Tom", voice: "tom", color: "#a78bfa", steps: 12, pulses: 3, rotation: 2, mute: false, solo: false, overrides: {} },
    ],
  },
  {
    id: "polymetric-odd",
    name: "7-vs-5 Odd-Meter Cycle",
    bpm: 132,
    swing: 0,
    tracks: [
      { id: "t1", name: "Kick (7)", voice: "kick", color: "#22d3ee", steps: 7, pulses: 3, rotation: 0, mute: false, solo: false, overrides: {} },
      { id: "t2", name: "Snare (5)", voice: "snare", color: "#fb7185", steps: 5, pulses: 2, rotation: 1, mute: false, solo: false, overrides: {} },
      { id: "t3", name: "Hat (9)", voice: "hihat", color: "#a3e635", steps: 9, pulses: 5, rotation: 0, mute: false, solo: false, overrides: {} },
      { id: "t4", name: "FM Bell (11)", voice: "bell", color: "#f59e0b", steps: 11, pulses: 4, rotation: 3, mute: false, solo: false, overrides: {} },
      { id: "t5", name: "Clap (8)", voice: "clap", color: "#a78bfa", steps: 8, pulses: 1, rotation: 4, mute: false, solo: false, overrides: {} },
    ],
  },
  {
    id: "techno-hypnotic",
    name: "Hypnotic Modular Techno",
    bpm: 130,
    swing: 18,
    tracks: [
      { id: "t1", name: "4/4 Kick", voice: "kick", color: "#22d3ee", steps: 16, pulses: 4, rotation: 0, mute: false, solo: false, overrides: {} },
      { id: "t2", name: "Off Clap", voice: "clap", color: "#fb7185", steps: 16, pulses: 2, rotation: 4, mute: false, solo: false, overrides: {} },
      { id: "t3", name: "Modular Hat", voice: "hihat", color: "#a3e635", steps: 16, pulses: 9, rotation: 1, mute: false, solo: false, overrides: {} },
      { id: "t4", name: "Euclid Perc 13", voice: "perc", color: "#f59e0b", steps: 13, pulses: 5, rotation: 2, mute: false, solo: false, overrides: {} },
    ],
  },
  {
    id: "minimal-pulse",
    name: "Minimalist Phase Pulse",
    bpm: 108,
    swing: 0,
    tracks: [
      { id: "t1", name: "Pulse Kick", voice: "kick", color: "#22d3ee", steps: 10, pulses: 3, rotation: 0, mute: false, solo: false, overrides: {} },
      { id: "t2", name: "Glass Bell", voice: "bell", color: "#a78bfa", steps: 12, pulses: 5, rotation: 1, mute: false, solo: false, overrides: {} },
      { id: "t3", name: "Wood Phase", voice: "perc", color: "#34d399", steps: 16, pulses: 7, rotation: 2, mute: false, solo: false, overrides: {} },
      { id: "t4", name: "Low Tom", voice: "tom", color: "#f59e0b", steps: 9, pulses: 4, rotation: 0, mute: false, solo: false, overrides: {} },
    ],
  },
]);

/**
 * Recursively scan parsed JSON values for prototype-pollution keys (__proto__, constructor, prototype).
 */
function findForbiddenPrototypeKey(node, depth = 0) {
  if (depth > 20) return "Nesting depth limit exceeded.";
  if (node === null || typeof node !== "object") return null;

  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i += 1) {
      const err = findForbiddenPrototypeKey(node[i], depth + 1);
      if (err) return err;
    }
    return null;
  }

  const ownKeys = Object.getOwnPropertyNames(node);
  for (let i = 0; i < ownKeys.length; i += 1) {
    const key = ownKeys[i];
    if (FORBIDDEN_KEYS.has(key)) {
      return `Forbidden property key "${key}" detected.`;
    }
    const err = findForbiddenPrototypeKey(node[key], depth + 1);
    if (err) return err;
  }
  return null;
}

/**
 * Validate a display text label strictly against control chars and HTML/script injection patterns.
 */
function validateSafeLabel(value, fieldLabel, maxLen = STUDIO_LIMITS.MAX_NAME_LENGTH) {
  if (typeof value !== "string") {
    return { ok: false, error: `${fieldLabel} must be a string.` };
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return { ok: false, error: `${fieldLabel} cannot be empty.` };
  }
  if (trimmed.length > maxLen) {
    return { ok: false, error: `${fieldLabel} exceeds ${maxLen} characters.` };
  }
  if (CONTROL_CHAR_RE.test(trimmed)) {
    return { ok: false, error: `${fieldLabel} contains invalid control characters.` };
  }
  if (UNSAFE_TEXT_RE.test(trimmed)) {
    return { ok: false, error: `${fieldLabel} contains disallowed markup or script characters.` };
  }
  return { ok: true, value: trimmed };
}

/**
 * Validate an individual imported track object strictly without mutating inputs.
 */
function validateImportedTrack(rawTrack, index) {
  if (!rawTrack || typeof rawTrack !== "object" || Array.isArray(rawTrack)) {
    return { ok: false, error: `Track ${index + 1} must be a plain object.` };
  }

  const nameCheck = validateSafeLabel(rawTrack.name, `Track ${index + 1} name`);
  if (!nameCheck.ok) return nameCheck;

  if (typeof rawTrack.voice !== "string" || !VALID_VOICE_IDS.has(rawTrack.voice)) {
    return { ok: false, error: `Track ${index + 1} has unsupported voice "${String(rawTrack.voice)}".` };
  }

  if (typeof rawTrack.color !== "string" || !HEX_COLOR_RE.test(rawTrack.color)) {
    return { ok: false, error: `Track ${index + 1} color must be a #RRGGBB hex string.` };
  }

  if (!Number.isInteger(rawTrack.steps) || rawTrack.steps < STUDIO_LIMITS.MIN_STEPS || rawTrack.steps > STUDIO_LIMITS.MAX_STEPS) {
    return {
      ok: false,
      error: `Track ${index + 1} steps must be an integer between ${STUDIO_LIMITS.MIN_STEPS} and ${STUDIO_LIMITS.MAX_STEPS}.`,
    };
  }

  if (!Number.isInteger(rawTrack.pulses) || rawTrack.pulses < 0 || rawTrack.pulses > rawTrack.steps) {
    return {
      ok: false,
      error: `Track ${index + 1} pulses must be an integer between 0 and ${rawTrack.steps}.`,
    };
  }

  if (!Number.isInteger(rawTrack.rotation) || rawTrack.rotation < -STUDIO_LIMITS.MAX_STEPS || rawTrack.rotation > STUDIO_LIMITS.MAX_STEPS) {
    return {
      ok: false,
      error: `Track ${index + 1} rotation must be an integer within [-${STUDIO_LIMITS.MAX_STEPS}, ${STUDIO_LIMITS.MAX_STEPS}].`,
    };
  }

  if (typeof rawTrack.mute !== "boolean" || typeof rawTrack.solo !== "boolean") {
    return { ok: false, error: `Track ${index + 1} mute and solo must be booleans.` };
  }

  const cleanOverrides = {};
  if (rawTrack.overrides !== undefined) {
    if (!rawTrack.overrides || typeof rawTrack.overrides !== "object" || Array.isArray(rawTrack.overrides)) {
      return { ok: false, error: `Track ${index + 1} overrides must be a plain object.` };
    }
    const overrideKeys = Object.keys(rawTrack.overrides);
    if (overrideKeys.length > rawTrack.steps) {
      return { ok: false, error: `Track ${index + 1} overrides exceed track step count.` };
    }
    for (let i = 0; i < overrideKeys.length; i += 1) {
      const k = overrideKeys[i];
      if (!/^\d+$/.test(k)) {
        return { ok: false, error: `Track ${index + 1} override key "${k}" must be a non-negative integer index.` };
      }
      const idx = Number(k);
      const val = rawTrack.overrides[k];
      if (idx < 0 || idx >= rawTrack.steps || (val !== 0 && val !== 1)) {
        return { ok: false, error: `Track ${index + 1} override at step ${k} is out of range or non-binary.` };
      }
      cleanOverrides[String(idx)] = val;
    }
  }

  let trackId = `track-${index + 1}`;
  if (rawTrack.id !== undefined) {
    const idCheck = validateSafeLabel(rawTrack.id, `Track ${index + 1} id`, 40);
    if (!idCheck.ok) return idCheck;
    trackId = idCheck.value;
  }

  return {
    ok: true,
    track: {
      id: trackId,
      name: nameCheck.value,
      voice: rawTrack.voice,
      color: rawTrack.color,
      steps: rawTrack.steps,
      pulses: rawTrack.pulses,
      rotation: normalizeRotation(rawTrack.rotation, rawTrack.steps),
      mute: rawTrack.mute,
      solo: rawTrack.solo,
      overrides: cleanOverrides,
    },
  };
}

/**
 * Export current studio state to a formatted, schema-tagged JSON string.
 */
export function exportPresetToJson(state) {
  const tracks = Array.isArray(state?.tracks)
    ? state.tracks.slice(0, STUDIO_LIMITS.MAX_TRACKS).map((t, i) => createNormalizedTrack(t, i))
    : BUILT_IN_PRESETS[0].tracks.map((t, i) => createNormalizedTrack(t, i));

  const rawName = typeof state?.name === "string" && state.name.trim() ? state.name.trim() : "Custom Polyrhythm";
  const safeName = rawName.replace(/[<>]/g, "").slice(0, STUDIO_LIMITS.MAX_NAME_LENGTH) || "Custom Polyrhythm";

  const payload = {
    schema: PRESET_SCHEMA_ID,
    name: safeName,
    bpm: clampInt(state?.bpm, STUDIO_LIMITS.MIN_BPM, STUDIO_LIMITS.MAX_BPM, 120),
    swing: clampInt(state?.swing, STUDIO_LIMITS.MIN_SWING, STUDIO_LIMITS.MAX_SWING, 0),
    tracks,
  };

  return JSON.stringify(payload, null, 2);
}

/**
 * Strictly parse and validate untrusted JSON preset text.
 * Returns { ok: true, preset } or { ok: false, error }.
 */
export function importPresetFromJson(rawJsonText) {
  if (typeof rawJsonText !== "string") {
    return { ok: false, error: "Preset JSON input must be a text string." };
  }
  const trimmed = rawJsonText.trim();
  if (!trimmed) {
    return { ok: false, error: "Preset JSON input is empty." };
  }
  if (trimmed.length > STUDIO_LIMITS.MAX_JSON_BYTES) {
    return { ok: false, error: `Preset JSON exceeds ${STUDIO_LIMITS.MAX_JSON_BYTES} byte limit.` };
  }

  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { ok: false, error: "Malformed JSON syntax." };
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, error: "Root JSON value must be a plain object." };
  }

  const protoError = findForbiddenPrototypeKey(parsed);
  if (protoError) {
    return { ok: false, error: protoError };
  }

  if (parsed.schema !== undefined && parsed.schema !== PRESET_SCHEMA_ID) {
    return { ok: false, error: `Unsupported preset schema "${String(parsed.schema)}".` };
  }

  const nameCheck = validateSafeLabel(parsed.name ?? "Imported Polyrhythm", "Preset name");
  if (!nameCheck.ok) return nameCheck;

  if (!Number.isInteger(parsed.bpm) || parsed.bpm < STUDIO_LIMITS.MIN_BPM || parsed.bpm > STUDIO_LIMITS.MAX_BPM) {
    return {
      ok: false,
      error: `BPM must be an integer between ${STUDIO_LIMITS.MIN_BPM} and ${STUDIO_LIMITS.MAX_BPM}.`,
    };
  }

  if (!Number.isInteger(parsed.swing) || parsed.swing < STUDIO_LIMITS.MIN_SWING || parsed.swing > STUDIO_LIMITS.MAX_SWING) {
    return {
      ok: false,
      error: `Swing must be an integer between ${STUDIO_LIMITS.MIN_SWING} and ${STUDIO_LIMITS.MAX_SWING}.`,
    };
  }

  if (!Array.isArray(parsed.tracks) || parsed.tracks.length < STUDIO_LIMITS.MIN_TRACKS || parsed.tracks.length > STUDIO_LIMITS.MAX_TRACKS) {
    return {
      ok: false,
      error: `Tracks must be an array of ${STUDIO_LIMITS.MIN_TRACKS} to ${STUDIO_LIMITS.MAX_TRACKS} items.`,
    };
  }

  const cleanTracks = [];
  for (let i = 0; i < parsed.tracks.length; i += 1) {
    const trackResult = validateImportedTrack(parsed.tracks[i], i);
    if (!trackResult.ok) return trackResult;
    cleanTracks.push(trackResult.track);
  }

  return {
    ok: true,
    preset: {
      schema: PRESET_SCHEMA_ID,
      name: nameCheck.value,
      bpm: parsed.bpm,
      swing: parsed.swing,
      tracks: cleanTracks,
    },
  };
}
