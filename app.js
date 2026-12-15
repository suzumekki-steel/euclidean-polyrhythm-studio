import {
  BUILT_IN_PRESETS,
  DEFAULT_TRACK_PALETTE,
  INSTRUMENT_VOICES,
  STUDIO_LIMITS,
  clampInt,
  computeSafeLcm,
  computeStepTiming,
  createNormalizedTrack,
  evaluateTick,
  exportPresetToJson,
  getTrackPattern,
  importPresetFromJson,
  normalizeRotation,
  resolveAudibleTracks,
} from "./rhythm-core.mjs";

const SVG_NS = "http://www.w3.org/2000/svg";
const LOOKAHEAD_MS = 25;
const SCHEDULE_AHEAD_SEC = 0.12;

/**
 * Create an SVG element with safe attribute assignment.
 */
function createSvgEl(tag, attrs = {}) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) {
    el.setAttribute(key, String(value));
  }
  return el;
}

/**
 * Create an HTML element with optional className and textContent.
 */
function createHtmlEl(tag, className = "", text = "") {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== "") el.textContent = text;
  return el;
}

/**
 * Zero-dependency Web Audio API percussion synthesizer.
 */
class PercussionAudioEngine {
  constructor() {
    this.ctx = null;
    this.masterGain = null;
    this.noiseBuffer = null;
  }

  ensureContext() {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return null;
      this.ctx = new AudioCtx();
      const compressor = this.ctx.createDynamicsCompressor();
      compressor.threshold.setValueAtTime(-14, this.ctx.currentTime);
      compressor.knee.setValueAtTime(18, this.ctx.currentTime);
      compressor.ratio.setValueAtTime(6, this.ctx.currentTime);
      compressor.attack.setValueAtTime(0.003, this.ctx.currentTime);
      compressor.release.setValueAtTime(0.15, this.ctx.currentTime);

      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.setValueAtTime(0.85, this.ctx.currentTime);
      compressor.connect(this.masterGain);
      this.masterGain.connect(this.ctx.destination);
      this.bus = compressor;
      this.noiseBuffer = this.buildNoiseBuffer(this.ctx);
    }

    if (this.ctx.state === "suspended") {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  buildNoiseBuffer(ctx) {
    const length = Math.floor(ctx.sampleRate * 0.5);
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i += 1) {
      data[i] = Math.random() * 2 - 1;
    }
    return buffer;
  }

  triggerVoice(voice, time) {
    const ctx = this.ensureContext();
    if (!ctx || !this.bus) return;

    switch (voice) {
      case "kick":
        this.playKick(ctx, time);
        break;
      case "snare":
        this.playSnare(ctx, time);
        break;
      case "hihat":
        this.playHiHat(ctx, time);
        break;
      case "clap":
        this.playClap(ctx, time);
        break;
      case "rim":
        this.playRim(ctx, time);
        break;
      case "tom":
        this.playTom(ctx, time);
        break;
      case "bell":
        this.playBell(ctx, time);
        break;
      default:
        this.playPerc(ctx, time);
        break;
    }
  }

  playKick(ctx, t) {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(145, t);
    osc.frequency.exponentialRampToValueAtTime(42, t + 0.11);

    gain.gain.setValueAtTime(0.95, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.34);

    osc.connect(gain);
    gain.connect(this.bus);
    osc.start(t);
    osc.stop(t + 0.36);
  }

  playSnare(ctx, t) {
    const noise = ctx.createBufferSource();
    noise.buffer = this.noiseBuffer;
    const filter = ctx.createBiquadFilter();
    filter.type = "bandpass";
    filter.frequency.setValueAtTime(1900, t);
    filter.Q.setValueAtTime(1.1, t);
    const nGain = ctx.createGain();
    nGain.gain.setValueAtTime(0.55, t);
    nGain.gain.exponentialRampToValueAtTime(0.001, t + 0.16);
    noise.connect(filter);
    filter.connect(nGain);
    nGain.connect(this.bus);
    noise.start(t);
    noise.stop(t + 0.17);

    const body = ctx.createOscillator();
    const bGain = ctx.createGain();
    body.type = "triangle";
    body.frequency.setValueAtTime(195, t);
    body.frequency.exponentialRampToValueAtTime(105, t + 0.08);
    bGain.gain.setValueAtTime(0.45, t);
    bGain.gain.exponentialRampToValueAtTime(0.001, t + 0.12);
    body.connect(bGain);
    bGain.connect(this.bus);
    body.start(t);
    body.stop(t + 0.13);
  }

  playHiHat(ctx, t) {
    const noise = ctx.createBufferSource();
    noise.buffer = this.noiseBuffer;
    const hp = ctx.createBiquadFilter();
    hp.type = "highpass";
    hp.frequency.setValueAtTime(6800, t);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.32, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.06);
    noise.connect(hp);
    hp.connect(gain);
    gain.connect(this.bus);
    noise.start(t);
    noise.stop(t + 0.07);
  }

  playClap(ctx, t) {
    const offsets = [0, 0.011, 0.023];
    for (let i = 0; i < offsets.length; i += 1) {
      const burstTime = t + offsets[i];
      const noise = ctx.createBufferSource();
      noise.buffer = this.noiseBuffer;
      const bp = ctx.createBiquadFilter();
      bp.type = "bandpass";
      bp.frequency.setValueAtTime(1350, burstTime);
      bp.Q.setValueAtTime(2.0, burstTime);
      const gain = ctx.createGain();
      const duration = i === offsets.length - 1 ? 0.16 : 0.025;
      gain.gain.setValueAtTime(0.48, burstTime);
      gain.gain.exponentialRampToValueAtTime(0.001, burstTime + duration);
      noise.connect(bp);
      bp.connect(gain);
      gain.connect(this.bus);
      noise.start(burstTime);
      noise.stop(burstTime + duration + 0.01);
    }
  }

  playRim(ctx, t) {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(840, t);
    osc.frequency.exponentialRampToValueAtTime(480, t + 0.035);
    gain.gain.setValueAtTime(0.48, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.05);
    osc.connect(gain);
    gain.connect(this.bus);
    osc.start(t);
    osc.stop(t + 0.055);
  }

  playTom(ctx, t) {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(215, t);
    osc.frequency.exponentialRampToValueAtTime(92, t + 0.17);
    gain.gain.setValueAtTime(0.62, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.22);
    osc.connect(gain);
    gain.connect(this.bus);
    osc.start(t);
    osc.stop(t + 0.24);
  }

  playBell(ctx, t) {
    const ratios = [540, 810];
    for (let i = 0; i < ratios.length; i += 1) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(ratios[i], t);
      gain.gain.setValueAtTime(i === 0 ? 0.26 : 0.16, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.28);
      osc.connect(gain);
      gain.connect(this.bus);
      osc.start(t);
      osc.stop(t + 0.3);
    }
  }

  playPerc(ctx, t) {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(360, t);
    osc.frequency.exponentialRampToValueAtTime(240, t + 0.07);
    gain.gain.setValueAtTime(0.45, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.11);
    osc.connect(gain);
    gain.connect(this.bus);
    osc.start(t);
    osc.stop(t + 0.12);
  }
}

class EuclideanStudioApp {
  constructor() {
    this.audio = new PercussionAudioEngine();
    this.state = {
      presetId: BUILT_IN_PRESETS[0].id,
      name: BUILT_IN_PRESETS[0].name,
      bpm: BUILT_IN_PRESETS[0].bpm,
      swing: BUILT_IN_PRESETS[0].swing,
      tracks: BUILT_IN_PRESETS[0].tracks.map((t, i) => createNormalizedTrack(t, i)),
      isPlaying: false,
      currentTick: 0,
      hasActiveTick: false,
    };

    this.schedulerTimerId = null;
    this.rafId = null;
    this.nextNoteTime = 0;
    this.scheduledTick = 0;
    this.visualQueue = [];
    this.toastTimerId = null;

    this.dom = {
      playBtn: document.getElementById("play-toggle-btn"),
      playLabel: document.getElementById("play-toggle-label"),
      bpmSlider: document.getElementById("bpm-slider"),
      bpmNumber: document.getElementById("bpm-number"),
      swingSlider: document.getElementById("swing-slider"),
      swingReadout: document.getElementById("swing-readout"),
      lcmReadout: document.getElementById("lcm-readout"),
      tickReadout: document.getElementById("tick-readout"),
      presetSelect: document.getElementById("preset-select"),
      activePresetBadge: document.getElementById("active-preset-badge"),
      trackCountBadge: document.getElementById("track-count-badge"),
      geometrySvg: document.getElementById("geometry-svg"),
      trackLegend: document.getElementById("track-legend"),
      trackRack: document.getElementById("track-rack"),
      addTrackBtn: document.getElementById("add-track-btn"),
      clearOverridesBtn: document.getElementById("clear-overrides-btn"),
      exportJsonBtn: document.getElementById("export-json-btn"),
      importJsonBtn: document.getElementById("import-json-btn"),
      drawerBackdrop: document.getElementById("json-drawer-backdrop"),
      closeDrawerBtn: document.getElementById("close-drawer-btn"),
      jsonTextarea: document.getElementById("json-textarea"),
      jsonStatus: document.getElementById("json-status"),
      refreshExportBtn: document.getElementById("refresh-export-btn"),
      copyJsonBtn: document.getElementById("copy-json-btn"),
      applyImportBtn: document.getElementById("apply-import-btn"),
      statusToast: document.getElementById("status-toast"),
    };

    this.init();
  }

  init() {
    this.populatePresetSelector();
    this.bindGlobalControls();
    this.renderAll();
  }

  populatePresetSelector() {
    this.dom.presetSelect.replaceChildren();
    for (const preset of BUILT_IN_PRESETS) {
      const opt = createHtmlEl("option", "", preset.name);
      opt.value = preset.id;
      this.dom.presetSelect.appendChild(opt);
    }
    const customOpt = createHtmlEl("option", "", "Custom Session");
    customOpt.value = "custom";
    this.dom.presetSelect.appendChild(customOpt);
    this.dom.presetSelect.value = this.state.presetId;
  }

  bindGlobalControls() {
    this.dom.playBtn.addEventListener("click", () => this.togglePlayback());

    const updateBpm = (val) => {
      const next = clampInt(val, STUDIO_LIMITS.MIN_BPM, STUDIO_LIMITS.MAX_BPM, this.state.bpm);
      this.state.bpm = next;
      this.dom.bpmSlider.value = String(next);
      this.dom.bpmNumber.value = String(next);
    };
    this.dom.bpmSlider.addEventListener("input", (e) => updateBpm(e.target.value));
    this.dom.bpmNumber.addEventListener("change", (e) => updateBpm(e.target.value));

    this.dom.swingSlider.addEventListener("input", (e) => {
      const next = clampInt(e.target.value, STUDIO_LIMITS.MIN_SWING, STUDIO_LIMITS.MAX_SWING, this.state.swing);
      this.state.swing = next;
      this.dom.swingReadout.textContent = `${next}%`;
    });

    this.dom.presetSelect.addEventListener("change", (e) => {
      const selected = BUILT_IN_PRESETS.find((p) => p.id === e.target.value);
      if (selected) {
        this.loadPresetObject(selected, selected.id);
        this.showToast(`Loaded "${selected.name}"`, "success");
      }
    });

    this.dom.addTrackBtn.addEventListener("click", () => this.addTrack());
    this.dom.clearOverridesBtn.addEventListener("click", () => {
      for (const track of this.state.tracks) {
        track.overrides = {};
      }
      this.renderGeometry();
      this.renderTrackRack();
      this.showToast("Cleared manual step edits", "success");
    });

    this.dom.exportJsonBtn.addEventListener("click", () => this.openJsonDrawer("export"));
    this.dom.importJsonBtn.addEventListener("click", () => this.openJsonDrawer("import"));
    this.dom.closeDrawerBtn.addEventListener("click", () => this.closeJsonDrawer());
    this.dom.drawerBackdrop.addEventListener("click", (e) => {
      if (e.target === this.dom.drawerBackdrop) this.closeJsonDrawer();
    });
    this.dom.refreshExportBtn.addEventListener("click", () => {
      this.dom.jsonTextarea.value = exportPresetToJson(this.state);
      this.setJsonStatus("Loaded current studio configuration.", "success");
    });
    this.dom.copyJsonBtn.addEventListener("click", () => this.copyJsonToClipboard());
    this.dom.applyImportBtn.addEventListener("click", () => this.handleImportSubmit());

    window.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && !this.dom.drawerBackdrop.hidden) {
        this.closeJsonDrawer();
        return;
      }
      if (e.code === "Space" && this.dom.drawerBackdrop.hidden) {
        const tag = document.activeElement?.tagName;
        if (tag !== "INPUT" && tag !== "TEXTAREA" && tag !== "SELECT" && tag !== "BUTTON") {
          e.preventDefault();
          this.togglePlayback();
        }
      }
    });
  }

  loadPresetObject(preset, presetId = "custom") {
    this.state.presetId = presetId;
    this.state.name = preset.name;
    this.state.bpm = preset.bpm;
    this.state.swing = preset.swing;
    this.state.tracks = preset.tracks.map((t, i) => createNormalizedTrack(t, i));
    this.state.currentTick = 0;
    this.scheduledTick = 0;
    this.dom.presetSelect.value = presetId;
    this.renderAll();
  }

  addTrack() {
    if (this.state.tracks.length >= STUDIO_LIMITS.MAX_TRACKS) return;
    const idx = this.state.tracks.length;
    const nextTrack = createNormalizedTrack(
      {
        id: `track-${Date.now()}-${idx}`,
        name: `Track ${idx + 1}`,
        voice: INSTRUMENT_VOICES[idx % INSTRUMENT_VOICES.length].id,
        color: DEFAULT_TRACK_PALETTE[idx % DEFAULT_TRACK_PALETTE.length],
        steps: 12,
        pulses: 4,
        rotation: 0,
        mute: false,
        solo: false,
        overrides: {},
      },
      idx
    );
    this.state.tracks.push(nextTrack);
    this.markCustomPreset();
    this.renderAll();
  }

  removeTrack(trackIndex) {
    if (this.state.tracks.length <= STUDIO_LIMITS.MIN_TRACKS) return;
    this.state.tracks.splice(trackIndex, 1);
    this.markCustomPreset();
    this.renderAll();
  }

  markCustomPreset() {
    this.state.presetId = "custom";
    this.dom.presetSelect.value = "custom";
  }

  toggleTrackStepOverride(trackIndex, stepIndex) {
    const track = this.state.tracks[trackIndex];
    if (!track || stepIndex < 0 || stepIndex >= track.steps) return;
    const currentPattern = getTrackPattern(track);
    const nextVal = currentPattern[stepIndex] === 1 ? 0 : 1;
    track.overrides[String(stepIndex)] = nextVal;
    this.markCustomPreset();
    this.renderGeometry();
    this.renderTrackRack();
  }

  togglePlayback() {
    if (this.state.isPlaying) {
      this.stopPlayback();
    } else {
      this.startPlayback();
    }
  }

  startPlayback() {
    const ctx = this.audio.ensureContext();
    if (!ctx) {
      this.showToast("Web Audio API is unavailable in this browser.", "error");
      return;
    }

    this.state.isPlaying = true;
    this.state.hasActiveTick = true;
    this.scheduledTick = 0;
    this.state.currentTick = 0;
    this.visualQueue = [];
    this.nextNoteTime = ctx.currentTime + 0.04;

    this.updateTransportUi();
    this.schedulerTimerId = window.setInterval(() => this.runScheduler(), LOOKAHEAD_MS);
    this.rafId = window.requestAnimationFrame(() => this.runVisualLoop());
  }

  stopPlayback() {
    this.state.isPlaying = false;
    this.state.hasActiveTick = false;
    if (this.schedulerTimerId !== null) {
      window.clearInterval(this.schedulerTimerId);
      this.schedulerTimerId = null;
    }
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.visualQueue = [];
    this.state.currentTick = 0;
    this.updateTransportUi();
    this.updatePlayheadHighlights();
  }

  runScheduler() {
    if (!this.state.isPlaying || !this.audio.ctx) return;
    const ctx = this.audio.ctx;

    while (this.nextNoteTime < ctx.currentTime + SCHEDULE_AHEAD_SEC) {
      const tickIdx = this.scheduledTick;
      const { stepDurationSec, swingOffsetSec } = computeStepTiming(
        this.state.bpm,
        this.state.swing,
        tickIdx
      );
      const triggerTime = this.nextNoteTime + swingOffsetSec;
      const tickData = evaluateTick(this.state.tracks, tickIdx);

      for (const ev of tickData.events) {
        if (ev.audible) {
          this.audio.triggerVoice(ev.voice, triggerTime);
        }
      }

      this.visualQueue.push({ tickIndex: tickIdx, time: triggerTime });
      this.nextNoteTime += stepDurationSec;
      this.scheduledTick += 1;
    }
  }

  runVisualLoop() {
    if (!this.state.isPlaying || !this.audio.ctx) return;
    const now = this.audio.ctx.currentTime;
    let latestTick = null;

    while (this.visualQueue.length > 0 && this.visualQueue[0].time <= now) {
      latestTick = this.visualQueue.shift().tickIndex;
    }

    if (latestTick !== null && latestTick !== this.state.currentTick) {
      this.state.currentTick = latestTick;
      this.updatePlayheadHighlights();
    } else if (latestTick === 0 && this.state.hasActiveTick) {
      this.updatePlayheadHighlights();
    }

    this.rafId = window.requestAnimationFrame(() => this.runVisualLoop());
  }

  updateTransportUi() {
    this.dom.playBtn.setAttribute("aria-pressed", String(this.state.isPlaying));
    this.dom.playLabel.textContent = this.state.isPlaying ? "Stop" : "Play";
    this.dom.bpmSlider.value = String(this.state.bpm);
    this.dom.bpmNumber.value = String(this.state.bpm);
    this.dom.swingSlider.value = String(this.state.swing);
    this.dom.swingReadout.textContent = `${this.state.swing}%`;
    this.dom.activePresetBadge.textContent = this.state.name;

    const lcmInfo = computeSafeLcm(this.state.tracks.map((t) => t.steps));
    this.dom.lcmReadout.textContent = lcmInfo.overflow
      ? `>${lcmInfo.value.toLocaleString()}`
      : `${lcmInfo.value} steps`;

    const displayStep = this.state.hasActiveTick
      ? String((this.state.currentTick % lcmInfo.value) + 1).padStart(2, "0")
      : "01";
    this.dom.tickReadout.textContent = displayStep;
  }

  updatePlayheadHighlights() {
    const lcmInfo = computeSafeLcm(this.state.tracks.map((t) => t.steps));
    const displayStep = this.state.hasActiveTick
      ? String((this.state.currentTick % lcmInfo.value) + 1).padStart(2, "0")
      : "01";
    this.dom.tickReadout.textContent = displayStep;

    // Update matrix cells without rebuilding the whole DOM
    const strips = this.dom.trackRack.querySelectorAll(".track-strip");
    strips.forEach((strip, trackIndex) => {
      const track = this.state.tracks[trackIndex];
      if (!track) return;
      const activeStep = this.state.hasActiveTick ? this.state.currentTick % track.steps : -1;
      const cells = strip.querySelectorAll(".step-cell");
      cells.forEach((cell, stepIdx) => {
        cell.classList.toggle("is-playhead", stepIdx === activeStep);
      });
    });

    // Update SVG playhead halos and needle
    const svg = this.dom.geometrySvg;
    const playheadNodes = svg.querySelectorAll("[data-step-node]");
    playheadNodes.forEach((node) => {
      const tIdx = Number(node.getAttribute("data-track-index"));
      const sIdx = Number(node.getAttribute("data-step-index"));
      const track = this.state.tracks[tIdx];
      if (!track) return;
      const isCurrent = this.state.hasActiveTick && sIdx === this.state.currentTick % track.steps;
      node.setAttribute("stroke-width", isCurrent ? "3" : "1.5");
      node.setAttribute("r", isCurrent ? "7.5" : node.getAttribute("data-base-r") || "5");
    });

    const centerTickText = svg.querySelector("#svg-center-tick");
    if (centerTickText) {
      centerTickText.textContent = this.state.hasActiveTick ? `STEP ${displayStep}` : "READY";
    }
  }

  renderAll() {
    this.updateTransportUi();
    this.renderGeometry();
    this.renderTrackRack();
  }

  renderGeometry() {
    const svg = this.dom.geometrySvg;
    svg.replaceChildren();

    const cx = 260;
    const cy = 260;
    const tracks = this.state.tracks;
    const audibleFlags = resolveAudibleTracks(tracks);

    // Subtle background reference crosshairs
    svg.appendChild(
      createSvgEl("circle", {
        cx,
        cy,
        r: 224,
        fill: "none",
        stroke: "#1c2538",
        "stroke-width": 1,
        "stroke-dasharray": "4 6",
      })
    );
    svg.appendChild(
      createSvgEl("line", {
        x1: cx,
        y1: 28,
        x2: cx,
        y2: 492,
        stroke: "#172030",
        "stroke-width": 1,
      })
    );
    svg.appendChild(
      createSvgEl("line", {
        x1: 28,
        y1: cy,
        x2: 492,
        y2: cy,
        stroke: "#172030",
        "stroke-width": 1,
      })
    );

    const maxR = 208;
    const minR = tracks.length > 1 ? 66 : 150;
    const ringGap = tracks.length > 1 ? (maxR - minR) / (tracks.length - 1) : 0;

    tracks.forEach((track, trackIndex) => {
      const r = maxR - trackIndex * ringGap;
      const isAudible = audibleFlags[trackIndex];
      const opacity = isAudible ? 1 : 0.28;
      const pattern = getTrackPattern(track);
      const activeStep = this.state.hasActiveTick ? this.state.currentTick % track.steps : -1;

      const group = createSvgEl("g", { opacity });

      // Base ring
      group.appendChild(
        createSvgEl("circle", {
          cx,
          cy,
          r,
          fill: "none",
          stroke: "#26334d",
          "stroke-width": track.solo ? 2 : 1.25,
        })
      );

      // Compute step coordinates clockwise from 12 o'clock
      const points = [];
      const pulsePoints = [];
      for (let s = 0; s < track.steps; s += 1) {
        const angle = -Math.PI / 2 + (2 * Math.PI * s) / track.steps;
        const x = cx + r * Math.cos(angle);
        const y = cy + r * Math.sin(angle);
        points.push({ x, y, s, active: pattern[s] === 1 });
        if (pattern[s] === 1) {
          pulsePoints.push(`${x.toFixed(2)},${y.toFixed(2)}`);
        }
      }

      // Euclidean pulse polygon or connector line
      if (pulsePoints.length >= 3) {
        group.appendChild(
          createSvgEl("polygon", {
            points: pulsePoints.join(" "),
            fill: track.color,
            "fill-opacity": 0.14,
            stroke: track.color,
            "stroke-width": 2,
            "stroke-linejoin": "round",
          })
        );
      } else if (pulsePoints.length === 2) {
        const [p1, p2] = pulsePoints.map((pt) => pt.split(","));
        group.appendChild(
          createSvgEl("line", {
            x1: p1[0],
            y1: p1[1],
            x2: p2[0],
            y2: p2[1],
            stroke: track.color,
            "stroke-width": 2,
          })
        );
      }

      // Step nodes
      for (const pt of points) {
        const isCurrent = pt.s === activeStep;
        const baseR = pt.active ? 5.5 : 3.2;
        const node = createSvgEl("circle", {
          cx: pt.x.toFixed(2),
          cy: pt.y.toFixed(2),
          r: isCurrent ? 7.5 : baseR,
          fill: pt.active ? track.color : "#182234",
          stroke: isCurrent ? "#ffffff" : pt.active ? "#ffffff" : "#3a4b6b",
          "stroke-width": isCurrent ? 3 : 1.5,
          "data-step-node": "1",
          "data-track-index": trackIndex,
          "data-step-index": pt.s,
          "data-base-r": baseR,
          style: "cursor: pointer;",
        });

        const title = createSvgEl("title");
        title.textContent = `${track.name} — Step ${pt.s + 1}/${track.steps} (${pt.active ? "Pulse" : "Rest"})`;
        node.appendChild(title);
        node.addEventListener("click", () => this.toggleTrackStepOverride(trackIndex, pt.s));
        group.appendChild(node);
      }

      svg.appendChild(group);
    });

    // Center hub badge
    svg.appendChild(
      createSvgEl("circle", {
        cx,
        cy,
        r: 36,
        fill: "#0b1019",
        stroke: "#2d3c59",
        "stroke-width": 1.5,
      })
    );

    const centerTick = createSvgEl("text", {
      id: "svg-center-tick",
      x: cx,
      y: cy - 2,
      "text-anchor": "middle",
      fill: "#eef2f8",
      "font-size": 11,
      "font-weight": 700,
      "font-family": "var(--font-mono)",
    });
    const lcmInfo = computeSafeLcm(tracks.map((t) => t.steps));
    const displayStep = this.state.hasActiveTick
      ? String((this.state.currentTick % lcmInfo.value) + 1).padStart(2, "0")
      : "01";
    centerTick.textContent = this.state.hasActiveTick ? `STEP ${displayStep}` : "READY";
    svg.appendChild(centerTick);

    const centerLcm = createSvgEl("text", {
      x: cx,
      y: cy + 14,
      "text-anchor": "middle",
      fill: "#22d3ee",
      "font-size": 10,
      "font-family": "var(--font-mono)",
    });
    centerLcm.textContent = lcmInfo.overflow ? "LCM >SAFE" : `LCM ${lcmInfo.value}`;
    svg.appendChild(centerLcm);

    this.renderLegend(audibleFlags);
  }

  renderLegend(audibleFlags) {
    this.dom.trackLegend.replaceChildren();
    this.state.tracks.forEach((track, idx) => {
      const chip = createHtmlEl("div", "legend-chip");
      chip.style.setProperty("--track-accent", track.color);
      if (!audibleFlags[idx]) chip.classList.add("is-dimmed");
      if (track.solo) chip.classList.add("is-soloed");

      chip.appendChild(createHtmlEl("span", "legend-swatch"));
      chip.appendChild(createHtmlEl("span", "", track.name));
      chip.appendChild(createHtmlEl("span", "mono", `E(${track.pulses},${track.steps})`));
      if (track.mute) chip.appendChild(createHtmlEl("span", "mono", "M"));
      if (track.solo) chip.appendChild(createHtmlEl("span", "mono", "S"));

      this.dom.trackLegend.appendChild(chip);
    });
  }

  renderTrackRack() {
    this.dom.trackRack.replaceChildren();
    const tracks = this.state.tracks;
    const audibleFlags = resolveAudibleTracks(tracks);

    this.dom.trackCountBadge.textContent = `${tracks.length} / ${STUDIO_LIMITS.MAX_TRACKS} Tracks`;
    this.dom.addTrackBtn.disabled = tracks.length >= STUDIO_LIMITS.MAX_TRACKS;

    tracks.forEach((track, trackIndex) => {
      const strip = createHtmlEl("article", "track-strip");
      strip.style.setProperty("--track-accent", track.color);
      if (!audibleFlags[trackIndex]) strip.classList.add("is-dimmed");
      if (track.solo) strip.classList.add("is-soloed");

      const topRow = createHtmlEl("div", "track-top-row");

      // Identity group
      const identity = createHtmlEl("div", "track-identity");
      identity.appendChild(createHtmlEl("span", "track-dot"));

      const nameInput = createHtmlEl("input", "track-name-input");
      nameInput.type = "text";
      nameInput.maxLength = STUDIO_LIMITS.MAX_NAME_LENGTH;
      nameInput.value = track.name;
      nameInput.setAttribute("aria-label", `Track ${trackIndex + 1} name`);
      nameInput.addEventListener("change", (e) => {
        const clean = e.target.value.replace(/[<>]/g, "").trim();
        track.name = clean || `Track ${trackIndex + 1}`;
        e.target.value = track.name;
        this.markCustomPreset();
        this.renderGeometry();
      });
      identity.appendChild(nameInput);

      const voiceSelect = createHtmlEl("select", "track-voice-select");
      voiceSelect.setAttribute("aria-label", `${track.name} sound voice`);
      for (const v of INSTRUMENT_VOICES) {
        const opt = createHtmlEl("option", "", v.label);
        opt.value = v.id;
        voiceSelect.appendChild(opt);
      }
      voiceSelect.value = track.voice;
      voiceSelect.addEventListener("change", (e) => {
        track.voice = e.target.value;
        this.markCustomPreset();
      });
      identity.appendChild(voiceSelect);

      const formula = createHtmlEl(
        "span",
        "euclid-formula-badge mono",
        `E(${track.pulses},${track.steps}) r${track.rotation}`
      );
      identity.appendChild(formula);
      topRow.appendChild(identity);

      // Controls group
      const controls = createHtmlEl("div", "track-controls-group");

      controls.appendChild(
        this.buildStepper("Steps", track.steps, STUDIO_LIMITS.MIN_STEPS, STUDIO_LIMITS.MAX_STEPS, (nextSteps) => {
          track.steps = nextSteps;
          if (track.pulses > nextSteps) track.pulses = nextSteps;
          track.rotation = normalizeRotation(track.rotation, nextSteps);
          track.overrides = {};
          this.markCustomPreset();
          this.renderAll();
        })
      );

      controls.appendChild(
        this.buildStepper("Pulses", track.pulses, 0, track.steps, (nextPulses) => {
          track.pulses = nextPulses;
          track.overrides = {};
          this.markCustomPreset();
          this.renderAll();
        })
      );

      controls.appendChild(
        this.buildStepper(
          "Rot",
          track.rotation,
          -track.steps,
          track.steps * 2,
          (nextRot) => {
            track.rotation = normalizeRotation(nextRot, track.steps);
            track.overrides = {};
            this.markCustomPreset();
            this.renderAll();
          },
          true
        )
      );

      const muteBtn = createHtmlEl("button", "ms-btn mute-btn", "M");
      muteBtn.type = "button";
      muteBtn.setAttribute("aria-pressed", String(track.mute));
      muteBtn.setAttribute("aria-label", `Mute ${track.name}`);
      muteBtn.addEventListener("click", () => {
        track.mute = !track.mute;
        this.markCustomPreset();
        this.renderGeometry();
        this.renderTrackRack();
      });
      controls.appendChild(muteBtn);

      const soloBtn = createHtmlEl("button", "ms-btn solo-btn", "S");
      soloBtn.type = "button";
      soloBtn.setAttribute("aria-pressed", String(track.solo));
      soloBtn.setAttribute("aria-label", `Solo ${track.name}`);
      soloBtn.addEventListener("click", () => {
        track.solo = !track.solo;
        this.markCustomPreset();
        this.renderGeometry();
        this.renderTrackRack();
      });
      controls.appendChild(soloBtn);

      if (tracks.length > STUDIO_LIMITS.MIN_TRACKS) {
        const removeBtn = createHtmlEl("button", "btn btn-ghost remove-track-btn", "Remove");
        removeBtn.type = "button";
        removeBtn.setAttribute("aria-label", `Remove ${track.name}`);
        removeBtn.addEventListener("click", () => this.removeTrack(trackIndex));
        controls.appendChild(removeBtn);
      }

      topRow.appendChild(controls);
      strip.appendChild(topRow);

      // Variable-length clickable step matrix
      const stepGrid = createHtmlEl("div", "step-grid");
      const pattern = getTrackPattern(track);
      const activeStep = this.state.hasActiveTick ? this.state.currentTick % track.steps : -1;

      for (let s = 0; s < track.steps; s += 1) {
        const isPulse = pattern[s] === 1;
        const hasOverride = Object.prototype.hasOwnProperty.call(track.overrides, String(s));
        const cell = createHtmlEl("button", "step-cell", String(s + 1));
        cell.type = "button";
        if (isPulse) cell.classList.add("is-pulse");
        if (s === activeStep) cell.classList.add("is-playhead");
        if (hasOverride) cell.classList.add("is-override");
        cell.setAttribute("aria-pressed", String(isPulse));
        cell.setAttribute("aria-label", `${track.name} step ${s + 1}`);
        cell.addEventListener("click", () => this.toggleTrackStepOverride(trackIndex, s));
        stepGrid.appendChild(cell);
      }

      strip.appendChild(stepGrid);
      this.dom.trackRack.appendChild(strip);
    });
  }

  buildStepper(label, value, min, max, onChange, allowWrap = false) {
    const wrap = createHtmlEl("div", "param-stepper");
    wrap.appendChild(createHtmlEl("span", "param-label", label));

    const decBtn = createHtmlEl("button", "step-btn", "−");
    decBtn.type = "button";
    decBtn.setAttribute("aria-label", `Decrease ${label}`);
    decBtn.disabled = !allowWrap && value <= min;
    decBtn.addEventListener("click", () => onChange(value - 1));

    const valSpan = createHtmlEl("span", "param-val mono", String(value));

    const incBtn = createHtmlEl("button", "step-btn", "+");
    incBtn.type = "button";
    incBtn.setAttribute("aria-label", `Increase ${label}`);
    incBtn.disabled = !allowWrap && value >= max;
    incBtn.addEventListener("click", () => onChange(value + 1));

    wrap.appendChild(decBtn);
    wrap.appendChild(valSpan);
    wrap.appendChild(incBtn);
    return wrap;
  }

  openJsonDrawer(mode) {
    this.dom.drawerBackdrop.hidden = false;
    if (mode === "export") {
      this.dom.jsonTextarea.value = exportPresetToJson(this.state);
      this.setJsonStatus("Current studio preset exported below.", "success");
    } else {
      this.dom.jsonTextarea.value = "";
      this.setJsonStatus("Paste JSON preset payload and click Validate & Import.", "");
    }
    this.dom.jsonTextarea.focus();
  }

  closeJsonDrawer() {
    this.dom.drawerBackdrop.hidden = true;
  }

  setJsonStatus(message, kind = "") {
    this.dom.jsonStatus.textContent = message;
    this.dom.jsonStatus.className = "json-status";
    if (kind === "error") this.dom.jsonStatus.classList.add("is-error");
    if (kind === "success") this.dom.jsonStatus.classList.add("is-success");
  }

  async copyJsonToClipboard() {
    const text = this.dom.jsonTextarea.value;
    if (!text.trim()) {
      this.setJsonStatus("Nothing to copy.", "error");
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      this.setJsonStatus("Copied JSON to clipboard.", "success");
    } catch {
      this.dom.jsonTextarea.select();
      this.setJsonStatus("Clipboard unavailable; JSON text selected for manual copy.", "");
    }
  }

  handleImportSubmit() {
    const result = importPresetFromJson(this.dom.jsonTextarea.value);
    if (!result.ok) {
      this.setJsonStatus(`Validation failed: ${result.error}`, "error");
      return;
    }
    this.loadPresetObject(result.preset, "custom");
    this.setJsonStatus(`Imported "${result.preset.name}" successfully.`, "success");
    this.showToast(`Imported "${result.preset.name}"`, "success");
    this.closeJsonDrawer();
  }

  showToast(message, kind = "") {
    if (this.toastTimerId !== null) {
      window.clearTimeout(this.toastTimerId);
    }
    this.dom.statusToast.textContent = message;
    this.dom.statusToast.className = "status-toast";
    if (kind === "error") this.dom.statusToast.classList.add("is-error");
    if (kind === "success") this.dom.statusToast.classList.add("is-success");
    this.dom.statusToast.hidden = false;

    this.toastTimerId = window.setTimeout(() => {
      this.dom.statusToast.hidden = true;
      this.toastTimerId = null;
    }, 2600);
  }
}

window.addEventListener("DOMContentLoaded", () => {
  new EuclideanStudioApp();
});
