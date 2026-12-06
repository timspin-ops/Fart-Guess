(function (root) {
  'use strict';

  var TootLabs = (root.TootLabs = root.TootLabs || {});

  var META_STORAGE_KEY = 'toot_match_labs_meta_v2';
  var ATTEMPTS_DB_NAME = 'FartGuessLabsAttemptsDB';
  var ATTEMPTS_DB_VER = 1;
  var ATTEMPTS_STORE = 'attempts';
  var MAX_DEFAULT_MEGAMIX = 20;
  var preloadInFlight = typeof Map !== 'undefined' ? new Map() : null;
  var preloadCatalogCache = null;

  var SPECIMEN_NICKNAMES = [
    'Seattle Thunder',
    'The Diplomat',
    'Conference Call Incident',
    'Silent But Verified',
    'Midnight Regret',
    'Thunder Goose',
    'The Brown Note',
    'The Tuesday Incident',
    'Corporate Disaster',
    'Submarine Ping',
    'Brass Anomaly',
    'Elevator Protocol',
    'Project Mayhem',
    'Acoustic Mirage',
    'Boardroom Earthquake',
    'Tectonic Whisper',
    'Velvet Foghorn',
    'Protocol Zero',
    'Barometric Spike',
    'Turbo Bassoon',
    'Thermal Release',
    'Stealth Hornet',
    'Canyon Echo',
    'Pressure Valve #9',
    'Classified Brass',
    'Sonic Boomstick',
    'The Quarterly Report',
    'Diplomatic Immunity',
    'Aftershock Echo',
    'Chamber Resonance'
  ];

  var ACOUSTIC_ARCHETYPE_ORDER = [
    'swamp_mud',
    'storm_thunder',
    'stealth_breeze',
    'high_squeaker',
    'rapid_flutter',
    'rising_question',
    'quick_pop',
    'aggressive_rumble',
    'zen_relaxing'
  ];

  var ACOUSTIC_NAME_BANKS = {
    swamp_mud: {
      adjectives: ['Squelchy', 'Swamp-Boot', 'Mud-Pit', 'Bog-Suction', 'Gumbo', 'Marsh-Wading', 'Soggy-Galosh', 'Bayou'],
      nouns: ['Boot Pull', 'Mud Plunge', 'Swamp Bubbles', 'Wellie Escapee', 'Puddle Churn', 'Clay Suction', 'Bayou Gurgle', 'Quagmire Pop']
    },
    storm_thunder: {
      adjectives: ['Barometric', 'Monsoon', 'Category-5', 'Supercell', 'Cumulonimbus', 'Gale-Force', 'Doppler', 'Thunderhead'],
      nouns: ['Thunderclap', 'Pressure Front', 'Cloudburst', 'Squall Line', 'Rolling Storm', 'Trough Drop', 'Microburst', 'Hailstorm']
    },
    stealth_breeze: {
      adjectives: ['Whispering', 'Stealth', 'Phantom', 'Silent-Front', 'Ghostly', 'Drafty', 'Breezy', 'Ninja'],
      nouns: ['Crosswind', 'Window Draft', 'Tire Hiss', 'Steam Vent', 'Sneak Gust', 'Kettle Sigh', 'Trade Wind', 'Hiss Valve']
    },
    high_squeaker: {
      adjectives: ['Helium', 'Squeaky', 'Pinched', 'Kettle-Whistle', 'Balloon-Knot', 'Treble', 'Panic-Pitch', 'High-Altitude'],
      nouns: ['Squealer', 'Rubber Duck', 'Balloon Escape', 'Teapot Chirp', 'Mouse Alarm', 'Squeak Toy', 'Goose Honk', 'Whistle-Pop']
    },
    rapid_flutter: {
      adjectives: ['Machine-Gun', 'Chattering', 'Lawnmower', 'Putt-Putt', 'Jackhammer', 'Rippling', 'Sputtering', 'Chainsaw'],
      nouns: ['Flutter Blast', 'Staccato Rip', 'Tractor Cough', 'Engine Backfire', 'Motorboat', 'Rattle Trap', 'Bubble Burst', 'Wobble Volley']
    },
    rising_question: {
      adjectives: ['Confused', 'Suspicious', 'Inquisitive', 'Skeptical', 'Plot-Twist', 'Dramatic', 'Curious', 'Eyebrow-Raise'],
      nouns: ['Question Mark', 'Plot Twist', 'Elevator Inquiry', 'Upspeak Toot', 'Rhetorical Squeak', 'Cliffhanger', 'Interrogation', 'Rising Doubt']
    },
    quick_pop: {
      adjectives: ['Micro', 'Blistering', 'Instant', 'Blink-and-Miss', 'Drive-By', 'Flash', 'Snappy', 'Tactical'],
      nouns: ['Cork Pop', 'Snap-Crackle', 'Bubble Snap', 'Firecracker', 'Micro-Puff', 'Cap Gun', 'Quick Blip', 'Static Zap']
    },
    aggressive_rumble: {
      adjectives: ['Hostile', 'Furious', 'Aggressive', 'Combative', 'Angry', 'Belligerent', 'Confrontational', 'Ferocious'],
      nouns: ['Brawl Rumble', 'Bear Growl', 'Diesel Roar', 'Warpath Blast', 'Bulldozer', 'Grizzly Huff', 'Rage Vent', 'Rampage']
    },
    zen_relaxing: {
      adjectives: ['Zen', 'Spa-Day', 'Relaxing', 'Therapeutic', 'Meditative', 'Peaceful', 'Hammock', 'Sunday-Nap'],
      nouns: ['Exhale', 'Sigh of Relief', 'Yoga Release', 'Breeze Therapy', 'Calm Drift', 'Porch Creak', 'Hammock Poot', 'Serenity Puff']
    }
  };

  var ACOUSTIC_NAME_COUNT = 9 * 8 * 8;

  var LEGENDARY_TITLES = [
    'ARCHIVE-GRADE ACOUSTIC SPECIALIST',
    'SENIOR FELLOW OF RESONANCE',
    'DISTINGUISHED AIRFLOW ARCHITECT',
    'EXEMPLARY REPRODUCTION FIDELITY',
    'CERTIFIED SPECTRAL PRECISIONIST',
    'INSTITUTE BENCHMARK LAUREATE',
    'HONORARY TELEMETRY DIRECTOR'
  ];

  var memoryMeta = {
    totalChallenges: 0,
    scoreSum: 0,
    nextNickIndex: 0,
    samples: {},
    descriptiveNames: {},
    recognition: null
  };
  var metaLoaded = false;

  var memoryAttempts = new Map();

  function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
  }

  function safeNum(v, fallback) {
    return typeof v === 'number' && Number.isFinite(v) ? v : (fallback || 0);
  }

  function loadMeta(forceReload) {
    if (metaLoaded && !forceReload) {
      return memoryMeta;
    }
    try {
      var raw = root.localStorage ? root.localStorage.getItem(META_STORAGE_KEY) : null;
      if (raw) {
        var parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          memoryMeta.totalChallenges = safeNum(parsed.totalChallenges, 0);
          memoryMeta.scoreSum = safeNum(parsed.scoreSum, 0);
          memoryMeta.nextNickIndex = safeNum(parsed.nextNickIndex, 0);
          memoryMeta.samples = parsed.samples && typeof parsed.samples === 'object' ? parsed.samples : {};
          memoryMeta.descriptiveNames =
            parsed.descriptiveNames && typeof parsed.descriptiveNames === 'object' ? parsed.descriptiveNames : {};
          memoryMeta.recognition =
            parsed.recognition && typeof parsed.recognition === 'object' ? parsed.recognition : null;
        }
      }
    } catch (e) {
      // Ignore storage read errors
    }
    metaLoaded = true;
    return memoryMeta;
  }

  function persistMeta() {
    metaLoaded = true;
    try {
      if (root.localStorage) {
        root.localStorage.setItem(META_STORAGE_KEY, JSON.stringify(memoryMeta));
      }
    } catch (e) {
      // Ignore storage write errors
    }
  }

  function hashString(str) {
    var h = 2166136261;
    var s = String(str || '');
    for (var i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  function isGenericSampleName(name) {
    var n = String(name || '').trim();
    if (!n) return true;
    return (
      /^Fart\s*#?\d*$/i.test(n) ||
      /^Custom Toot$/i.test(n) ||
      /^(a|the|one|my|some)?\s*(adult|human|real|loud|big|small|short|long|wet|dry)?\s*fart(ing|s|ed|sound|sfx)?\s*\d*$/i.test(n) ||
      /^Vault Fart\s*#?\d*$/i.test(n)
    );
  }

  function buildPreloadDescriptiveTitle(entry, idx) {
    var dur = typeof entry.previewDurationSec === 'number' && entry.previewDurationSec > 0 ? entry.previewDurationSec : 0.65;
    var peaks = Array.isArray(entry.previewPeaks) ? entry.previewPeaks : [];
    var distinctPeaks = 0;
    var peakAvg = 0;
    if (peaks.length >= 6) {
      var pMax = 1;
      for (var k = 0; k < peaks.length; k++) {
        if (peaks[k] > pMax) pMax = peaks[k];
        peakAvg += peaks[k];
      }
      peakAvg = peakAvg / peaks.length;
      var armedP = true;
      for (var k2 = 0; k2 < peaks.length; k2++) {
        var normP = peaks[k2] / pMax;
        if (armedP && normP > 0.42) {
          distinctPeaks++;
          armedP = false;
        } else if (!armedP && normP < 0.18) {
          armedP = true;
        }
      }
    }
    var archKey = 'swamp_mud';
    if (distinctPeaks >= 3) {
      archKey = 'rapid_flutter';
    } else if (dur >= 1.35 && peakAvg >= 28) {
      archKey = 'storm_thunder';
    } else if (dur >= 1.15) {
      archKey = 'zen_relaxing';
    } else if (dur < 0.34) {
      archKey = 'stealth_breeze';
    } else if (dur < 0.55 && peakAvg >= 30) {
      archKey = 'quick_pop';
    } else if (peakAvg >= 36) {
      archKey = 'aggressive_rumble';
    } else if (distinctPeaks === 2) {
      archKey = 'rising_question';
    } else {
      archKey = 'high_squeaker';
    }
    var combos = buildCombosForArchetype(archKey);
    if (!combos.length) combos = buildCombosForArchetype('storm_thunder');
    var seed = hashString(String(entry.id || ('preload_' + idx)));
    return combos[seed % combos.length];
  }

  function getSpecimenClassTier(sound) {
    if (!sound) return 'B';
    var DSP = root.TootApp && root.TootApp.DSP;
    if (sound.features && DSP && typeof DSP.classifySpecimen === 'function') {
      var cls = DSP.classifySpecimen(sound.features, sound.samples, sound.sampleRate || 44100);
      if (cls && cls.tier) return cls.tier;
    }
    var dur =
      typeof sound.previewDurationSec === 'number' && sound.previewDurationSec > 0
        ? sound.previewDurationSec
        : sound.samples && sound.samples.length > 0
        ? sound.samples.length / (sound.sampleRate || 44100)
        : 0.6;
    var peaks = Array.isArray(sound.previewPeaks) ? sound.previewPeaks : [];
    var avgPeak = 0;
    if (peaks.length) {
      for (var i = 0; i < peaks.length; i++) avgPeak += peaks[i];
      avgPeak /= peaks.length;
    }
    var score = clamp((dur - 0.12) / 1.9, 0, 1) * 45 + clamp(avgPeak / 50, 0, 1) * 55;
    if (score >= 56 || (dur >= 1.05 && avgPeak >= 24)) return 'A';
    if (score >= 32 || dur >= 0.48) return 'B';
    return 'C';
  }

  function pickUniqueNickname(seedKey) {
    var meta = loadMeta();
    var used = {};
    var keys = Object.keys(meta.samples);
    for (var i = 0; i < keys.length; i++) {
      var nick = meta.samples[keys[i]] && meta.samples[keys[i]].nickname;
      if (nick) used[nick] = true;
    }

    var startIdx = seedKey ? hashString(seedKey) % SPECIMEN_NICKNAMES.length : meta.nextNickIndex % SPECIMEN_NICKNAMES.length;
    for (var offset = 0; offset < SPECIMEN_NICKNAMES.length; offset++) {
      var candidate = SPECIMEN_NICKNAMES[(startIdx + offset) % SPECIMEN_NICKNAMES.length];
      if (!used[candidate]) {
        meta.nextNickIndex++;
        return candidate;
      }
    }
    meta.nextNickIndex++;
    return 'Specimen #' + String(meta.nextNickIndex).padStart(2, '0');
  }

  function getSpecimenNumber(rawId) {
    var s = String(rawId || '00000');
    var h = 0;
    for (var i = 0; i < s.length; i++) {
      h = (h * 31 + s.charCodeAt(i)) % 90000;
    }
    var n = (h % 8999) + 1001;
    return 'TM-0' + String(n);
  }

  function computeDescriptiveName(sound, featArg) {
    if (!sound) return 'Standard Acoustic';
    var meta = loadMeta();
    var rec = sound.id ? meta.samples[sound.id] : null;
    if (!meta.descriptiveNames || typeof meta.descriptiveNames !== 'object') {
      meta.descriptiveNames = {};
    }
    var feat = featArg || sound.features;
    var DSP = root.TootApp && root.TootApp.DSP;

    if (feat && DSP && typeof DSP.classifySpecimen === 'function') {
      var cls = DSP.classifySpecimen(feat, sound.samples, sound.sampleRate || 44100);
      if (cls && cls.descriptiveName) {
        var metaChanged = false;
        if (rec && rec.descriptiveName !== cls.descriptiveName) {
          rec.descriptiveName = cls.descriptiveName;
          metaChanged = true;
        }
        if (sound.id && meta.descriptiveNames[sound.id] !== cls.descriptiveName) {
          meta.descriptiveNames[sound.id] = cls.descriptiveName;
          metaChanged = true;
        }
        if (metaChanged) persistMeta();
        return cls.descriptiveName;
      }
    }

    if (rec && rec.descriptiveName) return rec.descriptiveName;
    if (sound.id && meta.descriptiveNames[sound.id]) return meta.descriptiveNames[sound.id];

    var pm = sound.previewMeta;
    if (pm && pm.pitchLabel && pm.textureLabel) {
      var pShort = String(pm.pitchLabel).split('(')[0].trim();
      var tShort = String(pm.textureLabel).split('·')[0].trim();
      if (pShort && tShort) return pShort + ' · ' + tShort;
    }

    var dur =
      typeof sound.previewDurationSec === 'number' && sound.previewDurationSec > 0
        ? sound.previewDurationSec
        : sound.samples && sound.samples.length > 0
        ? sound.samples.length / (sound.sampleRate || 44100)
        : 0;
    var peaks = Array.isArray(sound.previewPeaks) ? sound.previewPeaks : null;
    var distinctPeaks = 0;
    if (peaks && peaks.length >= 6) {
      var pMax = 1;
      for (var k = 0; k < peaks.length; k++) if (peaks[k] > pMax) pMax = peaks[k];
      var armedP = true;
      for (var k2 = 0; k2 < peaks.length; k2++) {
        var normP = peaks[k2] / pMax;
        if (armedP && normP > 0.42) {
          distinctPeaks++;
          armedP = false;
        } else if (!armedP && normP < 0.18) {
          armedP = true;
        }
      }
    }
    if (dur > 0 && dur < 0.40) return 'Compact Transient';
    if (distinctPeaks >= 3) return 'Multi-Burst Archive';
    if (dur >= 1.1) return 'Sustained Archive';
    return 'Standard Acoustic';
  }

  function ensureSpecimenFields(sound, featArg) {
    if (!sound) return sound;
    sound.number = getSpecimenNumber(sound.id);
    var meta = loadMeta();
    var rec = sound.id ? meta.samples[sound.id] : null;
    if (sound.isBuiltIn) {
      if (rec && rec.customRenamed && rec.nickname) {
        sound.displayName = rec.nickname;
      } else if (!sound.displayName || isGenericSampleName(sound.displayName)) {
        sound.displayName =
          featArg || sound.features
            ? generateNewSpecimenName(featArg || sound.features, sound.id)
            : buildPreloadDescriptiveTitle(sound, 0);
      }
    } else if (!sound.displayName) {
      sound.displayName = ensureNickname(sound);
    }
    sound.descriptiveName = computeDescriptiveName(sound, featArg);
    return sound;
  }

  function ensureSampleMeta(sound) {
    var meta = loadMeta();
    if (!sound || !sound.id) return null;
    var rec = meta.samples[sound.id];
    var changed = false;
    if (!rec) {
      rec = {
        nickname: isGenericSampleName(sound.name) ? pickUniqueNickname(sound.id) : sound.name,
        bestScore: 0,
        previousScore: null,
        latestScore: null,
        attemptCount: 0,
        lastAttemptAt: null
      };
      meta.samples[sound.id] = rec;
      changed = true;
    } else if (!rec.nickname) {
      rec.nickname = isGenericSampleName(sound.name) ? pickUniqueNickname(sound.id) : sound.name;
      changed = true;
    } else if (!isGenericSampleName(sound.name) && rec.nickname !== sound.name && rec.customRenamed !== true) {
      // Respect user-chosen name from classic/external edit
      rec.nickname = sound.name;
      changed = true;
    }

    if (changed) persistMeta();
    sound.number = getSpecimenNumber(sound.id);
    sound.displayName = rec.nickname;
    sound.descriptiveName = computeDescriptiveName(sound, sound.features);
    return rec;
  }

  function ensureNickname(sound) {
    var rec = ensureSampleMeta(sound);
    return rec ? rec.nickname : (sound && sound.name) || 'Specimen';
  }

  function extractNumericStats(feat, bonus) {
    var f = feat || {};
    var dur = safeNum(f.duration, safeNum(f.durationSec, 0.7));
    var voiced = safeNum(f.voicedRatio, 0.5);
    var pitchHz = voiced >= 0.25 && safeNum(f.medianPitchHz, 0) > 0
      ? safeNum(f.medianPitchHz, 200)
      : safeNum(f.pitchHz, safeNum(f.spectralCentroidHz, 200));
    var flat = safeNum(f.spectralFlatness, 0.28);
    var flux = safeNum(f.spectralFlux, 0.08);
    var modRate = safeNum(f.modRateHz, 8);
    var modDepth = safeNum(f.modDepth, 0.3);
    var bursts = safeNum(f.burstCount, 1);
    var trend = safeNum(f.pitchTrend, 0);
    var crest = safeNum(f.crestFactorDb, safeNum(f.crestDb, 10));
    var bp = Array.isArray(f.bandProfile) ? f.bandProfile : [0.25, 0.25, 0.25, 0.25];
    var squelchBand = clamp((bp[1] || 0) * 0.7 + (bp[2] || 0) * 0.9, 0, 1);
    var burstBonus = bursts >= 3 ? 14 : bursts === 2 ? 7 : 0;
    var wetPct = bonus && bonus.wetness && typeof bonus.wetness.pct === 'number'
      ? bonus.wetness.pct
      : Math.round(clamp(22 * Math.min(1, modDepth / 0.65) + 46 * Math.min(1, flux / 0.22) + 22 * squelchBand + burstBonus, 2, 99));
    return {
      dur: dur,
      voiced: voiced,
      pitchHz: pitchHz,
      flat: flat,
      flux: flux,
      modRate: modRate,
      modDepth: modDepth,
      bursts: bursts,
      trend: trend,
      crest: crest,
      bp: bp,
      wetPct: wetPct
    };
  }

  function classifyAcousticArchetype(feat, bonus) {
    var st = extractNumericStats(feat, bonus);
    if (st.wetPct >= 62 || st.flux >= 0.17) return 'swamp_mud';
    if (st.voiced < 0.25 || st.flat >= 0.48) return 'stealth_breeze';
    if (st.pitchHz >= 290) return 'high_squeaker';
    if (st.pitchHz < 145 && (st.crest >= 11 || st.dur >= 0.65 || (st.bp[0] || 0) >= 0.34)) return 'storm_thunder';
    if (st.bursts >= 3 || st.modRate >= 14) return 'rapid_flutter';
    if (st.trend > 0.14) return 'rising_question';
    if (st.dur < 0.35) return 'quick_pop';
    if (st.crest >= 12 || (st.bp[0] || 0) >= 0.36 || st.pitchHz < 175) return 'aggressive_rumble';
    return 'zen_relaxing';
  }

  function describeAcousticMood(feat, bonus) {
    var st = extractNumericStats(feat, bonus);
    var archetype = classifyAcousticArchetype(feat, bonus);
    if (archetype === 'swamp_mud') {
      return {
        archetype: archetype,
        moodLabel: st.wetPct >= 75 ? 'High-Flux Hydro-Acoustic' : 'Turbulent Multi-Phase',
        wildAnalogy: 'Exhibits dense fluid-boundary modulation and rapid mid-band spectral flux variance.'
      };
    }
    if (archetype === 'storm_thunder') {
      return {
        archetype: archetype,
        moodLabel: 'Barometric Low-Pressure Front',
        wildAnalogy: 'Displays sustained sub-120 Hz energy release comparable to atmospheric barometric propagation.'
      };
    }
    if (archetype === 'stealth_breeze') {
      return {
        archetype: archetype,
        moodLabel: 'Laminar Boundary Dispersion',
        wildAnalogy: 'Maintains unvoiced broadband airflow with minimal tonal locking across the chamber spectrum.'
      };
    }
    if (archetype === 'high_squeaker') {
      return {
        archetype: archetype,
        moodLabel: 'High-Frequency Resonant Mode',
        wildAnalogy: 'Concentrates harmonic energy under constricted aperture tension above typical reference registers.'
      };
    }
    if (archetype === 'rapid_flutter') {
      return {
        archetype: archetype,
        moodLabel: 'Staccato Oscillatory Regime',
        wildAnalogy: 'Generates discrete multi-impulse bursts governed by rapid periodic valve modulation.'
      };
    }
    if (archetype === 'rising_question') {
      return {
        archetype: archetype,
        moodLabel: 'Ascending Inflection Profile',
        wildAnalogy: 'Demonstrates progressive upward frequency drift across its temporal discharge window.'
      };
    }
    if (archetype === 'quick_pop') {
      return {
        archetype: archetype,
        moodLabel: 'Brief Impulse Transient',
        wildAnalogy: 'Concentrates acoustic energy output inside an unusually compact emission lifetime.'
      };
    }
    if (archetype === 'aggressive_rumble') {
      return {
        archetype: archetype,
        moodLabel: 'High-Energy Sub-Bass Release',
        wildAnalogy: 'Sustains elevated pressure release potential across low-frequency chamber harmonics.'
      };
    }
    return {
      archetype: 'zen_relaxing',
      moodLabel: 'Equilibrium Laminar Profile',
      wildAnalogy: 'Maintains balanced harmonic stability and disciplined pressure attenuation through termination.'
    };
  }

  function buildCombosForArchetype(archKey) {
    var bank = ACOUSTIC_NAME_BANKS[archKey];
    if (!bank) return [];
    var out = [];
    for (var a = 0; a < bank.adjectives.length; a++) {
      for (var n = 0; n < bank.nouns.length; n++) {
        out.push(bank.adjectives[a] + ' ' + bank.nouns[n]);
      }
    }
    return out;
  }

  function generateNewSpecimenName(features, seedKey) {
    var meta = loadMeta();
    var used = {};
    var keys = Object.keys(meta.samples);
    for (var i = 0; i < keys.length; i++) {
      var nick = meta.samples[keys[i]] && meta.samples[keys[i]].nickname;
      if (nick) used[nick] = true;
    }

    var seedStr = seedKey || ('new_' + Date.now() + '_' + meta.nextNickIndex + '_' + Math.random());
    var hash = hashString(seedStr);

    var order;
    if (features && typeof features === 'object') {
      var primary = classifyAcousticArchetype(features, null);
      var pIdx = ACOUSTIC_ARCHETYPE_ORDER.indexOf(primary);
      order = [];
      for (var step = 0; step < ACOUSTIC_ARCHETYPE_ORDER.length; step++) {
        order.push(ACOUSTIC_ARCHETYPE_ORDER[(Math.max(0, pIdx) + step) % ACOUSTIC_ARCHETYPE_ORDER.length]);
      }
    } else {
      var rot = hash % ACOUSTIC_ARCHETYPE_ORDER.length;
      order = [];
      for (var s = 0; s < ACOUSTIC_ARCHETYPE_ORDER.length; s++) {
        order.push(ACOUSTIC_ARCHETYPE_ORDER[(rot + s) % ACOUSTIC_ARCHETYPE_ORDER.length]);
      }
    }

    for (var o = 0; o < order.length; o++) {
      var combos = buildCombosForArchetype(order[o]);
      var startIdx = (hash + o * 13) % combos.length;
      for (var c = 0; c < combos.length; c++) {
        var candidate = combos[(startIdx + c) % combos.length];
        if (!used[candidate]) {
          meta.nextNickIndex++;
          return candidate;
        }
      }
    }
    meta.nextNickIndex++;
    return 'Specimen #' + String(meta.nextNickIndex).padStart(2, '0');
  }

  function computeExactScore(result) {
    if (!result) return 0;
    if (result.purity && result.purity.isSilent) return 0;
    var raw =
      result.breakdown &&
      result.breakdown.overall &&
      typeof result.breakdown.overall.rawOverall === 'number' &&
      Number.isFinite(result.breakdown.overall.rawOverall)
        ? result.breakdown.overall.rawOverall
        : safeNum(result.overall, 0);
    if (result.purity && result.purity.isNonFart) {
      raw = Math.min(raw, 6);
    }
    return Math.round(clamp(raw, 0, 100) * 10) / 10;
  }

  function getRankForScore(score) {
    var s = clamp(safeNum(score, 0), 0, 100);
    if (s < 20) {
      return {
        title: 'Unclassified',
        tier: 0,
        color: '#9CA3AF',
        desc: 'Observed spectral profile exhibits substantial divergence from reference archive parameters. Recalibration advised.'
      };
    }
    if (s < 40) {
      return {
        title: 'Novice',
        tier: 1,
        color: '#FB7185',
        desc: 'Observable acoustic energy output detected, though primary resonance profile lies outside reference tolerance.'
      };
    }
    if (s < 60) {
      return {
        title: 'Capable',
        tier: 2,
        color: '#F97316',
        desc: 'Recognizable pressure release silhouette with measurable variance across mid-band modulation harmonics.'
      };
    }
    if (s < 80) {
      return {
        title: 'Skilled',
        tier: 3,
        color: '#60A5FA',
        desc: 'Research-grade reproduction alignment across fundamental resonance and spectral distribution map.'
      };
    }
    if (s < 90) {
      return {
        title: 'Expert',
        tier: 4,
        color: '#22C55E',
        desc: 'Exceptional oscillation control and pressure release fidelity verified across multi-band telemetry.'
      };
    }
    if (s < 95) {
      return {
        title: 'Elite',
        tier: 5,
        color: '#8B5CF6',
        desc: 'Scientifically remarkable spectral alignment with minimal observed variance across all telemetry dimensions.'
      };
    }
    return {
      title: 'Legendary',
      tier: 6,
      color: '#FACC15',
      desc: 'Archive-worthy reference reproduction. Exceptional harmonic discipline from onset attack through terminal attenuation.'
    };
  }

  function getRewardTier(score) {
    var s = clamp(safeNum(score, 0), 0, 100);
    if (s < 40) return { bells: 1, stars: 1, label: 'Significant Variance' };
    if (s < 60) return { bells: 2, stars: 2, label: 'Partial Convergence' };
    if (s < 80) return { bells: 3, stars: 3, label: 'Research Grade' };
    if (s < 95) return { bells: 4, stars: 4, label: 'High Fidelity' };
    return { bells: 5, stars: 5, label: 'Archive Grade' };
  }

  function pickLegendaryTitle() {
    var idx = Math.floor(Math.random() * LEGENDARY_TITLES.length);
    return LEGENDARY_TITLES[idx];
  }

  function buildScientificVerdict(soundA, soundB, result, exactScore) {
    var fA = (soundA && soundA.features) || {};
    var fB = (soundB && soundB.features) || {};
    var Forensics = root.TootApp && root.TootApp.Forensics;
    var bonus =
      Forensics && typeof Forensics.computeBonusMetrics === 'function' && fA.bandProfile && fB.bandProfile
        ? Forensics.computeBonusMetrics(fA, fB)
        : null;
    var score = typeof exactScore === 'number' ? exactScore : computeExactScore(result);
    var pitchA = fA.voicedRatio >= 0.25 && fA.medianPitchHz > 0 ? Math.round(fA.medianPitchHz) + ' Hz' : Math.round(safeNum(fA.spectralCentroidHz, 220)) + ' Hz centroid';
    var pitchB = fB.voicedRatio >= 0.25 && fB.medianPitchHz > 0 ? Math.round(fB.medianPitchHz) + ' Hz' : Math.round(safeNum(fB.spectralCentroidHz, 220)) + ' Hz centroid';
    var durA = safeNum(fA.duration, 0).toFixed(2) + 's';
    var durB = safeNum(fB.duration, 0).toFixed(2) + 's';
    var envScore = safeNum(result && result.envelopeScore, 0);
    var timScore = safeNum(result && result.timbreScore, 0);
    var modScore = safeNum(result && result.modulationScore, 0);
    var resTitle = (result && result.title) || 'Acoustic Event';
    var grade = (result && result.grade) || 'B';
    var mrA = Math.round(safeNum(fA.modRateHz, 0));
    var cpmB = Math.round(safeNum(fB.modRateHz, 0) * 60);
    var firstTip = result && result.tips && result.tips.length > 0 ? result.tips[0] : '';
    var twinLine = bonus
      ? ' Reference analogues classified as ' + bonus.acoustics.twinA.short + ' vs ' + bonus.acoustics.twinB.short + '.'
      : '';
    var radLine = bonus
      ? ' Estimated propagation radius measured ' + bonus.social.b.radiusM.toFixed(1) + 'm (' + bonus.wetness.labelB + ').'
      : '';

    if (score >= 95) {
      return (
        'Laboratory Verdict [' + resTitle + ', Grade ' + grade + ' — ' + score.toFixed(1) + '%]: Exceptional acoustic reproduction. ' +
        'Comparative emission lifetime (' + durB + ') matched the ' + pitchA + ' primary resonance profile (registering ' + pitchB + ' at ' + cpmB + ' oscillation cycles/min) with archive-worthy terminal attenuation.' +
        twinLine + radLine
      );
    }
    if (score >= 85) {
      var weakness =
        envScore <= timScore && envScore <= modScore
          ? 'terminal pressure decay attenuation'
          : modScore <= timScore
          ? 'oscillation cadence (' + cpmB + ' cycles/min vs ' + (mrA * 60) + ' reference)'
          : 'upper-band harmonic distribution';
      return (
        'Laboratory Verdict [' + resTitle + ', Grade ' + grade + ' — ' + score.toFixed(1) + '%]: Research-grade acoustic reproduction. ' +
        'Primary resonance profile aligned closely (' + pitchB + ' vs ' + pitchA + ' across ' + durB + '), with minor observed variance isolated to ' + weakness + '.' +
        twinLine + radLine
      );
    }
    if (score >= 70) {
      return (
        'Laboratory Verdict [' + resTitle + ', Grade ' + grade + ' — ' + score.toFixed(1) + '%]: Favourable spectral alignment (' +
        pitchB + ' over ' + durB + ' vs ' + pitchA + ' / ' + durA + ').' +
        (firstTip ? ' Research Note: ' + firstTip : '') +
        ' Refining spectral distribution (' + timScore + '%) would further elevate Laboratory Match Confidence.' +
        twinLine
      );
    }
    if (score >= 50) {
      return (
        'Laboratory Verdict [' + resTitle + ', Grade ' + grade + ' — ' + score.toFixed(1) + '%]: Partial acoustic convergence observed: ' +
        pitchB + ' comparative recording oscillated at ' + cpmB + ' cycles/min relative to the ' + pitchA + ' reference, while pressure release (' +
        envScore + '%) and cadence (' + modScore + '%) diverged.' +
        (firstTip ? ' Observed Variance: ' + firstTip : '') +
        radLine
      );
    }
    return (
      'Laboratory Verdict [' + resTitle + ', Grade ' + grade + ' — ' + score.toFixed(1) + '%]: Elevated observed variance detected. The ' +
      durB + ' comparative sample (' + pitchB + ', ' + cpmB + ' cycles/min) occupies a distinct spectral band relative to the ' +
      durA + ' (' + pitchA + ') reference specimen.' +
      (firstTip ? ' Field Observation: ' + firstTip : '') +
      twinLine
    );
  }

  /* ==================== ATTEMPTS INDEXEDDB ==================== */
  function openAttemptsDB() {
    return new Promise(function (resolve, reject) {
      if (typeof indexedDB === 'undefined') {
        reject(new Error('IndexedDB unavailable'));
        return;
      }
      try {
        var req = indexedDB.open(ATTEMPTS_DB_NAME, ATTEMPTS_DB_VER);
        req.onupgradeneeded = function (ev) {
          var db = ev.target.result;
          if (!db.objectStoreNames.contains(ATTEMPTS_STORE)) {
            var store = db.createObjectStore(ATTEMPTS_STORE, { keyPath: 'id' });
            store.createIndex('sampleId', 'sampleId', { unique: false });
          }
        };
        req.onsuccess = function (ev) {
          resolve(ev.target.result);
        };
        req.onerror = function (ev) {
          reject(ev.target.error || new Error('Failed opening attempts DB'));
        };
      } catch (err) {
        reject(err);
      }
    });
  }

  function hydrateAttempt(rec) {
    if (!rec) return null;
    var samples = rec.samples instanceof Float32Array ? rec.samples : new Float32Array(rec.samples || []);
    var sr = rec.sampleRate || 44100;
    var preOnsetBreath = rec.preOnsetBreath || (rec.clipInfo && rec.clipInfo.preOnsetBreath) || null;
    var features =
      rec.features && rec.features.pitchHzArr
        ? rec.features
        : root.TootApp && root.TootApp.DSP && samples.length > 0
        ? root.TootApp.DSP.extractFeatures(samples, sr)
        : null;
    if (features && preOnsetBreath && !features.preOnsetBreath) {
      features.preOnsetBreath = preOnsetBreath;
    }
    return Object.assign({}, rec, {
      samples: samples,
      sampleRate: sr,
      preOnsetBreath: preOnsetBreath,
      features: features
    });
  }

  function serializeAttempt(att) {
    return {
      id: att.id,
      sampleId: att.sampleId,
      name: att.name,
      emoji: att.emoji || '🎤',
      attemptNum: att.attemptNum,
      createdAt: att.createdAt || Date.now(),
      sampleRate: att.sampleRate || 44100,
      samples: new Float32Array(att.samples || []),
      clipInfo: att.clipInfo || null,
      preOnsetBreath:
        att.preOnsetBreath ||
        (att.clipInfo && att.clipInfo.preOnsetBreath) ||
        (att.features && att.features.preOnsetBreath) ||
        null,
      exactScore: att.exactScore,
      stars: att.stars,
      bellLabel: att.bellLabel,
      rankTitle: att.rankTitle,
      legendaryTitle: att.legendaryTitle || null,
      verdict: att.verdict || '',
      isPersonalBest: Boolean(att.isPersonalBest),
      prevBestScore: att.prevBestScore || 0,
      purity: att.purity || (att.result && att.result.purity) || (att.features && att.features.purity) || null,
      result: att.result || null
    };
  }

  function saveAttemptRecord(att) {
    var payload = serializeAttempt(att);
    var hydrated = hydrateAttempt(payload);
    memoryAttempts.set(hydrated.id, hydrated);

    return openAttemptsDB()
      .then(function (db) {
        return new Promise(function (resolve, reject) {
          var tx = db.transaction(ATTEMPTS_STORE, 'readwrite');
          var store = tx.objectStore(ATTEMPTS_STORE);
          var req = store.put(payload);
          req.onsuccess = function () {
            resolve(hydrated);
          };
          req.onerror = function () {
            reject(req.error);
          };
        });
      })
      .catch(function () {
        return hydrated;
      });
  }

  function loadAttemptsForSample(sampleId) {
    if (!sampleId) return Promise.resolve([]);
    return openAttemptsDB()
      .then(function (db) {
        return new Promise(function (resolve, reject) {
          var tx = db.transaction(ATTEMPTS_STORE, 'readonly');
          var store = tx.objectStore(ATTEMPTS_STORE);
          var idx = store.index('sampleId');
          var req = idx.getAll(sampleId);
          req.onsuccess = function () {
            var list = (req.result || []).map(hydrateAttempt).filter(Boolean);
            list.sort(function (a, b) {
              return (b.createdAt || 0) - (a.createdAt || 0);
            });
            list.forEach(function (item) {
              memoryAttempts.set(item.id, item);
            });
            resolve(list);
          };
          req.onerror = function () {
            reject(req.error);
          };
        });
      })
      .catch(function () {
        var rows = [];
        memoryAttempts.forEach(function (val) {
          if (val.sampleId === sampleId) rows.push(val);
        });
        rows.sort(function (a, b) {
          return (b.createdAt || 0) - (a.createdAt || 0);
        });
        return rows;
      });
  }

  function deleteAttemptsForSample(sampleId) {
    if (!sampleId) return Promise.resolve(true);
    memoryAttempts.forEach(function (val, key) {
      if (val.sampleId === sampleId) memoryAttempts.delete(key);
    });
    return loadAttemptsForSample(sampleId)
      .then(function (rows) {
        if (rows.length === 0) return true;
        return openAttemptsDB().then(function (db) {
          return new Promise(function (resolve) {
            var tx = db.transaction(ATTEMPTS_STORE, 'readwrite');
            var store = tx.objectStore(ATTEMPTS_STORE);
            rows.forEach(function (r) {
              store.delete(r.id);
            });
            tx.oncomplete = function () { resolve(true); };
            tx.onerror = function () { resolve(true); };
          });
        });
      })
      .catch(function () {
        return true;
      });
  }

  function reconcileMetaFromAttempts(attemptsList) {
    var meta = loadMeta();
    var remaining = Array.isArray(attemptsList) ? attemptsList : [];
    var sum = 0;
    var bySample = {};
    for (var i = 0; i < remaining.length; i++) {
      var att = remaining[i];
      if (!att) continue;
      var sc = typeof att.exactScore === 'number' && Number.isFinite(att.exactScore) ? att.exactScore : 0;
      sum += sc;
      if (att.sampleId) {
        if (!bySample[att.sampleId]) bySample[att.sampleId] = [];
        bySample[att.sampleId].push(att);
      }
    }
    meta.totalChallenges = remaining.length;
    meta.scoreSum = Math.round(sum * 10) / 10;

    var sKeys = Object.keys(meta.samples || {});
    for (var k = 0; k < sKeys.length; k++) {
      var sid = sKeys[k];
      var rec = meta.samples[sid];
      if (!rec) continue;
      var list = bySample[sid] || [];
      list.sort(function (a, b) {
        return (b.createdAt || 0) - (a.createdAt || 0);
      });
      rec.attemptCount = list.length;
      if (list.length === 0) {
        rec.bestScore = 0;
        rec.latestScore = null;
        rec.previousScore = null;
        rec.lastAttemptAt = null;
      } else {
        var best = 0;
        for (var j = 0; j < list.length; j++) {
          var val = typeof list[j].exactScore === 'number' ? list[j].exactScore : 0;
          if (val > best) best = val;
        }
        rec.bestScore = best;
        rec.latestScore = typeof list[0].exactScore === 'number' ? list[0].exactScore : null;
        rec.previousScore = list.length >= 2 && typeof list[1].exactScore === 'number' ? list[1].exactScore : null;
        rec.lastAttemptAt = list[0].createdAt || null;
      }
    }
    persistMeta();
    return meta;
  }

  function deleteAttemptsBatch(attemptIds) {
    var ids = (Array.isArray(attemptIds) ? attemptIds : [attemptIds]).filter(Boolean);
    if (ids.length === 0) return Promise.resolve(true);
    ids.forEach(function (id) {
      memoryAttempts.delete(id);
    });
    var dbDeleteP = openAttemptsDB()
      .then(function (db) {
        return new Promise(function (resolve) {
          var tx = db.transaction(ATTEMPTS_STORE, 'readwrite');
          var store = tx.objectStore(ATTEMPTS_STORE);
          ids.forEach(function (id) {
            store.delete(id);
          });
          tx.oncomplete = function () { resolve(true); };
          tx.onerror = function () { resolve(true); };
        });
      })
      .catch(function () {
        return true;
      });
    return dbDeleteP
      .then(function () { return loadAllAttempts(); })
      .then(function (remaining) {
        reconcileMetaFromAttempts(remaining);
        return true;
      })
      .catch(function () {
        return true;
      });
  }

  function deleteAttempt(attemptId) {
    return deleteAttemptsBatch(attemptId ? [attemptId] : []);
  }

  function loadAllAttempts() {
    return openAttemptsDB()
      .then(function (db) {
        return new Promise(function (resolve, reject) {
          var tx = db.transaction(ATTEMPTS_STORE, 'readonly');
          var store = tx.objectStore(ATTEMPTS_STORE);
          var req = store.getAll();
          req.onsuccess = function () {
            var list = (req.result || []).map(hydrateAttempt).filter(Boolean);
            list.sort(function (a, b) {
              return (b.createdAt || 0) - (a.createdAt || 0);
            });
            list.forEach(function (item) {
              memoryAttempts.set(item.id, item);
            });
            resolve(list);
          };
          req.onerror = function () {
            reject(req.error);
          };
        });
      })
      .catch(function () {
        var rows = [];
        memoryAttempts.forEach(function (val) {
          rows.push(val);
        });
        rows.sort(function (a, b) {
          return (b.createdAt || 0) - (a.createdAt || 0);
        });
        return rows;
      });
  }

  /* ==================== HIGH-LEVEL VAULT OPERATIONS ==================== */
  var cachedOggSupport = null;
  var cachedAlacSupport = null;

  function normalizePreloadUrl(url, filename) {
    var u = String(url || '').trim();
    if (u.indexOf('/VaultPreLoads/') === 0) {
      return '..' + u;
    }
    if (!u && filename) {
      return '../VaultPreLoads/' + String(filename).split('/').map(encodeURIComponent).join('/');
    }
    return u;
  }

  function isCodecSupportedForUrl(url, codec) {
    if (typeof root.Audio !== 'function' || typeof root.document === 'undefined') {
      return true;
    }
    var c = String(codec || '').toLowerCase();
    if (c === 'ogg' || /\.ogg(?:$|\?)/i.test(String(url || ''))) {
      if (cachedOggSupport === null) {
        try {
          var probeAudio = new root.Audio();
          cachedOggSupport = Boolean(probeAudio && typeof probeAudio.canPlayType === 'function' && probeAudio.canPlayType('audio/ogg'));
        } catch (e) {
          cachedOggSupport = false;
        }
      }
      return cachedOggSupport;
    }
    if (c === 'alac') {
      if (cachedAlacSupport === null) {
        try {
          var probeAlac = new root.Audio();
          cachedAlacSupport = Boolean(probeAlac && typeof probeAlac.canPlayType === 'function' && probeAlac.canPlayType('audio/mp4; codecs="alac"'));
        } catch (e) {
          cachedAlacSupport = false;
        }
      }
      return cachedAlacSupport;
    }
    return true;
  }

  function fetchJsonOrNull(url) {
    if (typeof root.fetch !== 'function') return Promise.resolve(null);
    return root
      .fetch(url, { cache: 'no-store' })
      .then(function (resp) {
        if (!resp || !resp.ok) return null;
        return resp.json();
      })
      .catch(function () {
        return null;
      });
  }

  function loadPreloadCatalog() {
    if (typeof root.fetch !== 'function') return Promise.resolve([]);
    if (root.location && root.location.protocol === 'file:') return Promise.resolve([]);

    var proto = (root.location && root.location.protocol) || '';
    var host = (root.location && root.location.hostname) || '';
    var isNativeCap = proto === 'capacitor:' || proto === 'ionic:';
    var isLocal = !isNativeCap && (host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '0.0.0.0');
    var primaryUrl = isLocal ? '/api/preloads' : '../VaultPreLoads/manifest.json';
    var fallbackUrl = isLocal ? '../VaultPreLoads/manifest.json' : '/api/preloads';

    return fetchJsonOrNull(primaryUrl)
      .then(function (data) {
        if (data && Array.isArray(data.files)) return data;
        return fetchJsonOrNull(fallbackUrl);
      })
      .then(function (data) {
        var files = data && Array.isArray(data.files) ? data.files : [];
        preloadCatalogCache = files
          .map(function (item, idx) {
            var normUrl = normalizePreloadUrl(item.url, item.filename);
            var itemCodec = item.codec || '';
            if (!normUrl || !isCodecSupportedForUrl(normUrl, itemCodec)) return null;
            var label = item.name || ('Vault Fart #' + (idx + 1));
            var objId = item.id || ('preload_' + idx);
            var entry = {
              id: objId,
              number: getSpecimenNumber(objId),
              name: label,
              displayName: label,
              descriptiveName: '',
              emoji: '💨',
              description: 'Pre-loaded Default Vault specimen',
              isBuiltIn: true,
              preloadUrl: normUrl,
              codec: itemCodec,
              filename: item.filename || label,
              previewPeaks: Array.isArray(item.peaks) ? item.peaks.slice() : null,
              previewDurationSec: typeof item.durationSec === 'number' && item.durationSec > 0 ? item.durationSec : null,
              previewMeta: item.meta && typeof item.meta === 'object' ? item.meta : null,
              createdAt: idx + 1,
              sampleRate: 44100,
              samples: null,
              rawSamples: null,
              features: null,
              loaded: false
            };
            entry.descriptiveName = computeDescriptiveName(entry, null);
            var storedRec = loadMeta().samples[objId];
            if (storedRec && storedRec.customRenamed && storedRec.nickname) {
              entry.displayName = storedRec.nickname;
            } else {
              entry.displayName = buildPreloadDescriptiveTitle(entry, idx);
            }
            return entry;
          })
          .filter(Boolean);
        return preloadCatalogCache.slice();
      })
      .catch(function () {
        return preloadCatalogCache ? preloadCatalogCache.slice() : [];
      });
  }

  function ensureSampleLoaded(sound) {
    if (!sound) return Promise.resolve(null);
    if (sound.samples && sound.samples.length > 0) {
      sound.loaded = true;
      if (!sound.features && root.TootApp && root.TootApp.DSP) {
        sound.features = root.TootApp.DSP.extractFeatures(sound.samples, sound.sampleRate || 44100);
      }
      ensureSpecimenFields(sound, sound.features);
      return Promise.resolve(sound);
    }
    if (!sound.preloadUrl || typeof root.fetch !== 'function') {
      return Promise.resolve(sound);
    }
    if (preloadInFlight && preloadInFlight.has(sound.id)) {
      return preloadInFlight.get(sound.id);
    }
    function fetchAudioArrayBuffer(url) {
      return root
        .fetch(url)
        .then(function (resp) {
          if (!resp || (!resp.ok && resp.status !== 0)) {
            throw new Error('HTTP ' + (resp ? resp.status : 'ERR') + ' for ' + url);
          }
          return resp.arrayBuffer();
        })
        .catch(function (fetchErr) {
          if (typeof root.XMLHttpRequest !== 'function') throw fetchErr;
          return new Promise(function (resolve, reject) {
            var xhr = new root.XMLHttpRequest();
            xhr.open('GET', url, true);
            xhr.responseType = 'arraybuffer';
            xhr.onload = function () {
              if ((xhr.status === 0 || (xhr.status >= 200 && xhr.status < 300)) && xhr.response && xhr.response.byteLength > 0) {
                resolve(xhr.response);
              } else {
                reject(fetchErr);
              }
            };
            xhr.onerror = function () { reject(fetchErr); };
            xhr.send();
          });
        });
    }

    var p = fetchAudioArrayBuffer(sound.preloadUrl)
      .then(function (arrBuf) {
        var Audio = root.TootApp && root.TootApp.Audio;
        if (!Audio || (typeof Audio.decodeAudioBytes !== 'function' && typeof Audio.ensureContext !== 'function')) {
          throw new Error('Web Audio API unavailable to decode preloaded sound.');
        }
        var decodePromise =
          typeof Audio.decodeAudioBytes === 'function'
            ? Audio.decodeAudioBytes(arrBuf).catch(function () {
                return Audio.ensureContext().then(function (ctx) {
                  return ctx.decodeAudioData(arrBuf.slice(0));
                });
              })
            : Audio.ensureContext().then(function (ctx) {
                return ctx.decodeAudioData(arrBuf.slice(0));
              });
        return decodePromise.then(function (audioBuf) {
          var mono = Audio.audioBufferToMono(audioBuf);
          var DSP = root.TootApp && root.TootApp.DSP;
          var clipInfo = DSP && typeof DSP.autoClipAudio === 'function' ? DSP.autoClipAudio(mono.samples, mono.sampleRate) : null;
          var finalSamples =
            clipInfo && clipInfo.ok && clipInfo.clipped && clipInfo.clipped.length > 0
              ? clipInfo.clipped
              : mono.samples;
          sound.rawSamples = mono.samples;
          sound.samples = finalSamples;
          sound.sampleRate = mono.sampleRate || 44100;
          sound.clipInfo = clipInfo;
          sound.loaded = true;
          sound.features = DSP ? DSP.extractFeatures(finalSamples, sound.sampleRate) : null;
          ensureSpecimenFields(sound, sound.features);
          if (preloadInFlight) preloadInFlight.delete(sound.id);
          return sound;
        });
      })
      .catch(function (err) {
        if (preloadInFlight) preloadInFlight.delete(sound.id);
        throw err;
      });
    if (preloadInFlight) preloadInFlight.set(sound.id, p);
    return p;
  }

  function loadVaultSamples() {
    var storage = root.TootApp && root.TootApp.Storage;
    if (!storage) return loadPreloadCatalog();
    return Promise.all([storage.loadCustomSounds(), loadPreloadCatalog()]).then(function (res) {
      var customRows = (res[0] || []).slice().map(function (s) {
        s.isBuiltIn = false;
        s.loaded = Boolean(s.samples && s.samples.length > 0);
        ensureSampleMeta(s);
        var smRec = loadMeta().samples[s.id];
        if (!s.purity && smRec && smRec.purity) s.purity = smRec.purity;
        if (!s.purity && s.features && s.features.purity) s.purity = s.features.purity;
        ensureSpecimenFields(s, s.features);
        return s;
      });
      var seen = new Set(customRows.map(function (r) { return r.id; }));
      var builtIns = (res[1] || []).filter(function (b) { return !seen.has(b.id); });
      var meta = loadMeta();
      var usedBuiltInTitles = {};
      builtIns.forEach(function (b, bIdx) {
        var m = meta.samples[b.id];
        if (m && m.customRenamed && m.nickname) {
          b.name = m.nickname;
          b.displayName = m.nickname;
        } else {
          var descTitle = buildPreloadDescriptiveTitle(b, bIdx);
          if (usedBuiltInTitles[descTitle]) {
            var altBank = buildCombosForArchetype(Object.keys(ACOUSTIC_NAME_BANKS)[(hashString(b.id) + bIdx) % Object.keys(ACOUSTIC_NAME_BANKS).length]);
            for (var ai = 0; ai < altBank.length; ai++) {
              if (!usedBuiltInTitles[altBank[ai]]) {
                descTitle = altBank[ai];
                break;
              }
            }
          }
          usedBuiltInTitles[descTitle] = true;
          b.displayName = descTitle;
        }
        ensureSpecimenFields(b, b.features);
      });
      return customRows.concat(builtIns);
    });
  }

  function saveNewSpecimen(recResult) {
    var storage = root.TootApp && root.TootApp.Storage;
    if (!storage) return Promise.reject(new Error('Storage unavailable'));
    var sr = recResult.sampleRate || 44100;
    var samples = recResult.clippedSamples;
    var DSP = root.TootApp && root.TootApp.DSP;
    var feat = recResult.features || (DSP && samples && samples.length ? DSP.extractFeatures(samples, sr) : null);
    var purity = DSP && typeof DSP.assessSignalPurity === 'function'
      ? DSP.assessSignalPurity(samples, sr, feat, recResult.rawSamples)
      : null;
    if (feat && purity) feat.purity = purity;
    var nickname = generateNewSpecimenName(feat);
    var toSave = {
      id: 'custom_' + Date.now() + '_' + Math.floor(Math.random() * 1000),
      name: nickname,
      emoji: '💨',
      description: 'Specimen logged (' + (samples.length / sr).toFixed(2) + 's).',
      createdAt: Date.now(),
      sampleRate: sr,
      rawSamples: recResult.rawSamples || samples,
      trimStartSec: recResult.clipInfo ? recResult.clipInfo.startSec : 0,
      trimEndSec: recResult.clipInfo ? recResult.clipInfo.endSec : samples.length / sr,
      preOnsetBreath: (recResult.clipInfo && recResult.clipInfo.preOnsetBreath) || null,
      features: feat,
      samples: samples
    };
    return storage.saveCustomSound(toSave).then(function (saved) {
      var meta = loadMeta();
      var descName = computeDescriptiveName(
        { id: saved.id, samples: samples, sampleRate: sr, features: feat },
        feat
      );
      meta.samples[saved.id] = {
        nickname: nickname,
        customRenamed: true,
        descriptiveName: descName,
        bestScore: 0,
        previousScore: null,
        latestScore: null,
        attemptCount: 0,
        lastAttemptAt: null
      };
      persistMeta();
      saved.number = getSpecimenNumber(saved.id);
      saved.displayName = nickname;
      saved.purity = purity;
      if (purity && saved.id) {
        var pMeta = loadMeta();
        if (!pMeta.samples[saved.id]) pMeta.samples[saved.id] = {};
        pMeta.samples[saved.id].purity = purity;
        persistMeta();
      }
      saved.descriptiveName = descName;
      saved.clipInfo = recResult.clipInfo;
      if (!saved.features && feat) saved.features = feat;
      if (!saved.preOnsetBreath && toSave.preOnsetBreath) saved.preOnsetBreath = toSave.preOnsetBreath;
      if (saved.features && saved.preOnsetBreath && !saved.features.preOnsetBreath) {
        saved.features.preOnsetBreath = saved.preOnsetBreath;
      }
      return saved;
    });
  }

  function renameSample(sound, nextName) {
    var storage = root.TootApp && root.TootApp.Storage;
    var clean = String(nextName || '').trim();
    if (!sound || !clean) return Promise.resolve(sound);

    var meta = loadMeta();
    var rec = ensureSampleMeta(sound) || {};
    rec.nickname = clean;
    rec.customRenamed = true;
    meta.samples[sound.id] = rec;
    persistMeta();

    sound.name = clean;
    sound.displayName = clean;
    if (!sound.number) sound.number = getSpecimenNumber(sound.id);
    if (!sound.descriptiveName) sound.descriptiveName = computeDescriptiveName(sound, sound.features);

    if (!storage || sound.isBuiltIn) return Promise.resolve(sound);
    return storage.saveCustomSound(sound).then(function (saved) {
      saved.displayName = clean;
      saved.number = sound.number;
      saved.descriptiveName = sound.descriptiveName;
      return saved;
    });
  }

  function isProtectedBuiltInId(sampleId, samplesList) {
    if (!sampleId) return true;
    var str = String(sampleId);
    if (str.indexOf('preload_') === 0) return true;
    if (Array.isArray(samplesList)) {
      for (var i = 0; i < samplesList.length; i++) {
        if (samplesList[i] && samplesList[i].id === str && samplesList[i].isBuiltIn) {
          return true;
        }
      }
    }
    if (Array.isArray(preloadCatalogCache)) {
      for (var j = 0; j < preloadCatalogCache.length; j++) {
        if (preloadCatalogCache[j] && preloadCatalogCache[j].id === str) {
          return true;
        }
      }
    }
    return false;
  }

  function deleteSamplesBatch(sampleIds, samplesList) {
    var ids = (Array.isArray(sampleIds) ? sampleIds : [sampleIds])
      .filter(Boolean)
      .filter(function (id) { return !isProtectedBuiltInId(id, samplesList); });
    if (ids.length === 0) return Promise.resolve(false);

    var storage = root.TootApp && root.TootApp.Storage;
    var meta = loadMeta();
    var ops = [];
    ids.forEach(function (sampleId) {
      if (meta.samples[sampleId]) {
        delete meta.samples[sampleId];
      }
      if (storage && typeof storage.deleteCustomSound === 'function') {
        ops.push(storage.deleteCustomSound(sampleId));
      }
      ops.push(deleteAttemptsForSample(sampleId));
    });
    persistMeta();

    return Promise.all(ops)
      .then(function () { return loadAllAttempts(); })
      .then(function (remaining) {
        reconcileMetaFromAttempts(remaining);
        return true;
      })
      .catch(function () {
        return true;
      });
  }

  function deleteSample(sampleId, samplesList) {
    if (isProtectedBuiltInId(sampleId, samplesList)) {
      return Promise.resolve(false);
    }
    return deleteSamplesBatch([sampleId], samplesList);
  }

  function recordChallengeResult(soundA, attemptSound, result, opts) {
    opts = opts || {};
    var storage = root.TootApp && root.TootApp.Storage;
    var meta = loadMeta();
    var sampleMeta = ensureSampleMeta(soundA);
    var prevBest = safeNum(sampleMeta.bestScore, 0);
    var prevLatest = typeof sampleMeta.latestScore === 'number' ? sampleMeta.latestScore : null;
    var exactScore = computeExactScore(result);
    var rank = getRankForScore(exactScore);
    var reward = getRewardTier(exactScore);
    var legendaryTitle = reward.stars === 5 ? pickLegendaryTitle() : null;
    var verdict = buildScientificVerdict(soundA, attemptSound, result, exactScore);
    var isPersonalBest = exactScore > prevBest;
    var nextAttemptNum = (sampleMeta.attemptCount || 0) + 1;
    var customGuesser = String(opts.guesserName || '').trim();
    var guesserLabel = customGuesser || 'Guesser ' + nextAttemptNum;

    sampleMeta.previousScore = prevLatest;
    sampleMeta.latestScore = exactScore;
    sampleMeta.attemptCount = nextAttemptNum;
    sampleMeta.lastAttemptAt = Date.now();
    if (exactScore > sampleMeta.bestScore) {
      sampleMeta.bestScore = exactScore;
    }

    meta.totalChallenges = (meta.totalChallenges || 0) + 1;
    meta.scoreSum = (meta.scoreSum || 0) + exactScore;
    persistMeta();

    if (storage && typeof storage.recordScore === 'function') {
      storage.recordScore(soundA.id, Math.round(exactScore));
    }

    var attemptObj = {
      id: attemptSound.id || ('att_' + Date.now() + '_' + Math.floor(Math.random() * 1000)),
      sampleId: soundA.id,
      name: guesserLabel,
      emoji: '🎤',
      attemptNum: nextAttemptNum,
      createdAt: Date.now(),
      sampleRate: attemptSound.sampleRate || 44100,
      samples: attemptSound.samples,
      clipInfo: attemptSound.clipInfo || null,
      preOnsetBreath:
        attemptSound.preOnsetBreath ||
        (attemptSound.clipInfo && attemptSound.clipInfo.preOnsetBreath) ||
        (attemptSound.features && attemptSound.features.preOnsetBreath) ||
        null,
      exactScore: exactScore,
      stars: reward.stars,
      bellLabel: reward.label,
      rankTitle: rank.title,
      legendaryTitle: legendaryTitle,
      verdict: verdict,
      isPersonalBest: isPersonalBest,
      prevBestScore: prevBest,
      previousScore: prevLatest,
      result: result
    };

    return saveAttemptRecord(attemptObj).then(function (savedAtt) {
      savedAtt.features = attemptSound.features || savedAtt.features;
      if (savedAtt.preOnsetBreath && savedAtt.features && !savedAtt.features.preOnsetBreath) {
        savedAtt.features.preOnsetBreath = savedAtt.preOnsetBreath;
      }
      return {
        attempt: savedAtt,
        exactScore: exactScore,
        rank: rank,
        reward: reward,
        legendaryTitle: legendaryTitle,
        verdict: verdict,
        isPersonalBest: isPersonalBest,
        prevBestScore: prevBest,
        previousScore: prevLatest,
        sampleStats: getSampleStats(soundA.id)
      };
    });
  }

  function renameAttempt(attemptObj, nextName) {
    var clean = String(nextName || '').trim();
    if (!attemptObj || !clean) return Promise.resolve(attemptObj);
    attemptObj.name = clean;
    return saveAttemptRecord(attemptObj);
  }

  /* ==================== MULTI-FART COHERENT MEGAMIX & REPORTS ==================== */
  var SEGMENT_COLORS = ['#22C55E', '#60A5FA', '#F97316', '#8B5CF6', '#FACC15', '#FB7185', '#34D399', '#38BDF8'];

  var GROUP_SORT_OPTIONS = [
    { key: 'pitch', label: 'Primary Resonance Profile (Hz)', unit: 'Hz' },
    { key: 'wetness', label: 'Hydro-Acoustic Turbulence (%)', unit: '%' },
    { key: 'duration', label: 'Emission Lifetime (s)', unit: 's' },
    { key: 'crest', label: 'Acoustic Energy Output (dB)', unit: 'dB' },
    { key: 'radius', label: 'Propagation Radius (m)', unit: 'm' },
    { key: 'flutter', label: 'Oscillation Cadence (Hz)', unit: 'Hz' },
    { key: 'date', label: 'Archive Timestamp', unit: '' }
  ];

  function getGroupSortMeta(sortKey) {
    for (var i = 0; i < GROUP_SORT_OPTIONS.length; i++) {
      if (GROUP_SORT_OPTIONS[i].key === sortKey) return GROUP_SORT_OPTIONS[i];
    }
    return GROUP_SORT_OPTIONS[0];
  }

  function getPreparedSortValue(item, key) {
    if (key === 'wetness') return item.wetnessPct;
    if (key === 'duration') return item.durationSec;
    if (key === 'crest') return item.crestDb;
    if (key === 'radius') return item.radiusM;
    if (key === 'flutter') return item.modRateHz;
    if (key === 'date') return item.createdAt;
    return item.pitchHz;
  }

  function composeMultiFartTrack(samplesList, opts) {
    opts = opts || {};
    var sortMeta = getGroupSortMeta(opts.sortBy);
    var sortBy = sortMeta.key;
    var sortDir = opts.sortDir === 'desc' ? 'desc' : 'asc';
    var sortLabel = sortMeta.label + ' · ' + (sortDir === 'desc' ? 'Descending' : 'Ascending');

    var DSP = root.TootApp && root.TootApp.DSP;
    var Forensics = root.TootApp && root.TootApp.Forensics;
    var valid = (samplesList || []).filter(function (s) {
      return s && s.samples && s.samples.length > 0;
    });
    if (valid.length === 0) return null;

    var targetSr = 44100;
    var gapSamples = Math.round(targetSr * 0.18);
    var fadeSamples = Math.round(targetSr * 0.008);
    var prepared = [];
    var totalLen = 0;

    for (var i = 0; i < valid.length; i++) {
      var s = valid[i];
      var srcSr = s.sampleRate || targetSr;
      var buf;
      if (srcSr !== targetSr && DSP && typeof DSP.resampleAudio === 'function') {
        buf = DSP.resampleAudio(s.samples, srcSr / targetSr, targetSr);
      } else {
        buf = new Float32Array(s.samples);
      }

      // Micro-fade edges (8ms) to avoid clicks between combined farts
      var fLen = Math.min(fadeSamples, Math.floor(buf.length * 0.25));
      for (var fi = 0; fi < fLen; fi++) {
        var w = fi / Math.max(1, fLen);
        buf[fi] *= w;
        buf[buf.length - 1 - fi] *= w;
      }

      var feat = s.features || (DSP ? DSP.extractFeatures(s.samples, srcSr) : null);
      if (!s.features && feat) s.features = feat;
      var bonus = Forensics && feat ? Forensics.computeBonusMetrics(feat, feat) : null;
      var effHz =
        feat && feat.voicedRatio >= 0.25 && feat.medianPitchHz > 0
          ? feat.medianPitchHz
          : safeNum(feat && feat.spectralCentroidHz, 220);

      prepared.push({
        sound: s,
        name: s.isBuiltIn || s.sampleId ? (s.displayName || s.name || 'Specimen') : ensureNickname(s),
        buf: buf,
        feat: feat || {},
        pitchHz: effHz,
        durationSec: buf.length / targetSr,
        wetnessPct: bonus ? bonus.wetness.wetA : 20,
        crestDb: safeNum(feat && feat.crestFactorDb, 0),
        radiusM: bonus ? bonus.social.a.radiusM : 4.0,
        modRateHz: safeNum(feat && feat.modRateHz, 0),
        createdAt: safeNum(s.createdAt, i),
        origIndex: i,
        twin: bonus ? bonus.acoustics.twinA : { short: 'Anomaly', emoji: '🔊' }
      });

      totalLen += buf.length;
      if (i < valid.length - 1) totalLen += gapSamples;
    }

    var dirMult = sortDir === 'desc' ? -1 : 1;
    prepared.sort(function (a, b) {
      var va = getPreparedSortValue(a, sortBy);
      var vb = getPreparedSortValue(b, sortBy);
      if (va !== vb) return (va - vb) * dirMult;
      return a.origIndex - b.origIndex;
    });

    var combined = new Float32Array(Math.max(1, totalLen));
    var segments = [];
    var cursor = 0;
    var peak = 0;

    for (var j = 0; j < prepared.length; j++) {
      var item = prepared[j];
      var startSec = cursor / targetSr;
      for (var k = 0; k < item.buf.length; k++) {
        var val = item.buf[k];
        combined[cursor + k] = val;
        var a = Math.abs(val);
        if (a > peak) peak = a;
      }
      cursor += item.buf.length;
      var endSec = cursor / targetSr;

      segments.push({
        id: item.sound.id,
        name: item.name,
        startSec: startSec,
        endSec: endSec,
        durationSec: endSec - startSec,
        color: SEGMENT_COLORS[j % SEGMENT_COLORS.length],
        pitchHz: item.pitchHz,
        flatness: safeNum(item.feat.spectralFlatness, 0.3),
        modRateHz: item.modRateHz,
        wetnessPct: item.wetnessPct,
        crestDb: item.crestDb,
        radiusM: item.radiusM,
        createdAt: item.createdAt,
        twin: item.twin
      });

      if (j < prepared.length - 1) cursor += gapSamples;
    }

    if (peak > 1e-5) {
      var scale = 0.9 / peak;
      for (var n = 0; n < combined.length; n++) {
        combined[n] *= scale;
      }
    }

    var compFeatures = DSP ? DSP.extractFeatures(combined, targetSr) : null;
    var minHz = Infinity;
    var maxHz = 0;
    var sumHz = 0;
    var sumWet = 0;
    var maxRad = 0;
    var sumRadSq = 0;

    for (var m = 0; m < segments.length; m++) {
      var seg = segments[m];
      if (seg.pitchHz > 0 && seg.pitchHz < minHz) minHz = seg.pitchHz;
      if (seg.pitchHz > maxHz) maxHz = seg.pitchHz;
      sumHz += seg.pitchHz;
      sumWet += seg.wetnessPct;
      if (seg.radiusM > maxRad) maxRad = seg.radiusM;
      sumRadSq += seg.radiusM * seg.radiusM;
    }

    var count = segments.length;
    var meanPitchHz = sumHz / Math.max(1, count);
    var pitchSpanOctaves = minHz > 0 && maxHz > minHz ? Math.log2(maxHz / minHz) : 0;
    var aggregateMoisturePct = Math.round(sumWet / Math.max(1, count));
    var combinedBlastRadiusM = Number(Math.min(28, Math.sqrt(sumRadSq) * 0.85 + maxRad * 0.25).toFixed(1));
    var coherenceScore = Math.round(
      clamp(92 - pitchSpanOctaves * 18 - Math.abs(aggregateMoisturePct - 45) * 0.22, 18, 99)
    );
    var totalDurationSec = combined.length / targetSr;
    var trackTitle = 'Archive Anthology — Multi-Specimen Sequence (' + count + ' Specimen' + (count === 1 ? '' : 's') + ')';

    var moistureNote =
      aggregateMoisturePct >= 62
        ? 'Field Observation: Elevated hydro-acoustic turbulence (' + aggregateMoisturePct + '%) indicates vigorous fluid-boundary dynamics across the ensemble.'
        : aggregateMoisturePct >= 38
        ? 'Archive Observation: Moderate ' + aggregateMoisturePct + '% hydro-acoustic flux maintains balanced mid-band dispersion throughout the sequence.'
        : 'Research Note: Low-flux laminar profile (' + aggregateMoisturePct + '% index) indicates dry aerodynamic boundary propagation.';

    var groupVerdict =
      'Synthesized ' +
      count +
      ' archived specimens into a ' +
      totalDurationSec.toFixed(2) +
      's continuous reference anthology ordered by ' +
      sortMeta.label +
      ' (' +
      (sortDir === 'desc' ? 'descending' : 'ascending') +
      '). ' +
      'Ensemble frequency distribution spans ' +
      pitchSpanOctaves.toFixed(2) +
      ' octaves around a ' +
      Math.round(meanPitchHz) +
      ' Hz mean primary resonance (' +
      coherenceScore +
      '% inter-specimen coherence), yielding a cumulative ' +
      combinedBlastRadiusM.toFixed(1) +
      'm acoustic propagation radius. ' +
      moistureNote;

    return {
      id: 'megamix_' + Date.now(),
      name: trackTitle,
      displayName: trackTitle,
      createdAt: Date.now(),
      sampleRate: targetSr,
      samples: combined,
      features: compFeatures,
      segments: segments,
      metrics: {
        count: count,
        totalDurationSec: totalDurationSec,
        meanPitchHz: meanPitchHz,
        pitchSpanOctaves: pitchSpanOctaves,
        aggregateMoisturePct: aggregateMoisturePct,
        combinedBlastRadiusM: combinedBlastRadiusM,
        coherenceScore: coherenceScore,
        sortBy: sortBy,
        sortDir: sortDir,
        sortLabel: sortLabel,
        groupVerdict: groupVerdict
      }
    };
  }

  function buildSingleAnalysisReportText(sound, roleLabel) {
    if (!sound) return '';
    var DSP = root.TootApp && root.TootApp.DSP;
    var Forensics = root.TootApp && root.TootApp.Forensics;
    var feat = sound.features || (DSP ? DSP.extractFeatures(sound.samples, sound.sampleRate) : {});
    if (!sound.features) sound.features = feat;
    var prof = DSP ? DSP.describeSoundProfile(feat) : { durationLabel: '—', pitchLabel: '—', textureLabel: '—' };
    var bonus = Forensics ? Forensics.computeBonusMetrics(feat, feat) : null;
    var noteStr =
      Forensics && feat.voicedRatio >= 0.25 && feat.medianPitchHz > 0
        ? ' [' + Forensics.hzToNoteName(feat.medianPitchHz) + ']'
        : '';

    var cpmMod = Math.round(safeNum(feat.modRateHz, 0) * 60);
    var mood = describeAcousticMood(feat, bonus);
    var labNote =
      bonus && bonus.wetness.wetA >= 65
        ? 'Research Note (' + mood.moodLabel + '): Elevated hydro-acoustic turbulence and multi-band spectral flux warrant archival preservation.'
        : bonus && feat.voicedRatio >= 0.25 && feat.medianPitchHz > 0
        ? 'Archive Observation (' + mood.moodLabel + '): ' + mood.wildAnalogy
        : 'Field Observation (' + mood.moodLabel + '): ' + mood.wildAnalogy;

    var lines = [
      'TOOT MATCH LABS — ' + (roleLabel || 'INSTITUTE REPORT'),
      'Institute of Acoustic Flatulence Research · Advancing the scientific understanding of gastrointestinal acoustics.',
      'Specimen Designation: ' + (sound.displayName || sound.name || 'Recording'),
      'Emission Lifetime: ' + prof.durationLabel + ' | Archive Classification: ' + (prof.profileTag || 'Acoustic Specimen'),
      'Primary Resonance Profile: ' + prof.pitchLabel + noteStr,
      'Spectral Distribution & Cadence: ' + prof.textureLabel + ' (' + cpmMod + ' cycles/min | Centroid ' + Math.round(safeNum(feat.spectralCentroidHz, 0)) + ' Hz)',
      'Acoustic Energy Output: ' + safeNum(feat.crestFactorDb, 0).toFixed(1) + ' dB crest | Onset ' + Math.round(safeNum(feat.attackSec, 0) * 1000) + 'ms'
    ];
    if (bonus) {
      lines.push('Hydro-Acoustic Turbulence: ' + bonus.wetness.wetA + '% (' + bonus.wetness.labelA + ')');
      lines.push('Reference Analogue: ' + bonus.acoustics.twinA.name);
      lines.push('Propagation Radius: ' + bonus.social.a.radiusM.toFixed(1) + 'm | Masking Assessment: ' + bonus.social.a.verdict);
    }
    lines.push(labNote);
    var fnApi = root.TootLabs && root.TootLabs.Fartnalysis;
    if (fnApi && typeof fnApi.pickShareableVerdict === 'function') {
      lines.push('Laboratory Verdict: ' + fnApi.pickShareableVerdict((sound.displayName || sound.name || 'Recording') + '|' + prof.durationLabel));
    }
    lines.push('');
    lines.push('Analysis performed using A.S.S. (Acoustic Similarity System v4.2)');
    lines.push('Reviewed and Approved By: Professor Reginald P. Bottomsworth, Chief Acoustic Flatulence Officer, Institute of Acoustic Flatulence Research, Toot Match Labs');
    return lines.join('\n');
  }

  function buildComparisonReportText(soundA, soundB, result, exactScore) {
    if (!soundA || !soundB || !result) return '';
    var exact = typeof exactScore === 'number' ? exactScore : computeExactScore(result);
    var rank = getRankForScore(exact);
    var reward = getRewardTier(exact);
    var verdict = buildScientificVerdict(soundA, soundB, result, exact);
    var fnApi = root.TootLabs && root.TootLabs.Fartnalysis;
    var officialVerdict =
      fnApi && typeof fnApi.pickShareableVerdict === 'function'
        ? fnApi.pickShareableVerdict((soundA.displayName || soundA.name || '') + '|' + (soundB.name || '') + '|' + exact.toFixed(1))
        : null;
    var lines = [
      'TOOT MATCH LABS — COMPARATIVE ACOUSTIC ASSESSMENT',
      'Institute of Acoustic Flatulence Research · Advancing the scientific understanding of gastrointestinal acoustics.',
      'Reference Specimen: ' + (soundA.displayName || soundA.name || 'Specimen A'),
      'Comparative Recording: ' + (soundB.name || 'Specimen B'),
      'Reproduction Fidelity: ' + exact.toFixed(1) + '% | Laboratory Assessment: ' + rank.title + ' (' + reward.label + ')',
      'Telemetry Breakdown: Emission Lifetime ' + result.durationScore + '% | Primary Resonance ' + result.pitchScore + '% | Oscillation Cadence ' + result.modulationScore + '% | Spectral Distribution ' + result.timbreScore + '% | Pressure Release ' + result.envelopeScore + '%',
      'Executive Research Summary: ' + verdict
    ];
    if (officialVerdict) lines.push('Laboratory Verdict: ' + officialVerdict);
    lines.push('');
    lines.push('Analysis performed using A.S.S. (Acoustic Similarity System v4.2)');
    lines.push('Reviewed and Approved By: Professor Reginald P. Bottomsworth, Chief Acoustic Flatulence Officer, Institute of Acoustic Flatulence Research, Toot Match Labs');
    return lines.join('\n');
  }

  function buildGroupAnalysisReportText(groupObj) {
    if (!groupObj || !groupObj.metrics) return '';
    var m = groupObj.metrics;
    var tracks = (groupObj.segments || [])
      .map(function (seg, idx) {
        return '  ' + (idx + 1) + '. ' + seg.name + ' (' + seg.startSec.toFixed(2) + 's–' + seg.endSec.toFixed(2) + 's, ~' + Math.round(seg.pitchHz) + ' Hz, Turbulence ' + seg.wetnessPct + '%)';
      })
      .join('\n');
    var fnApi = root.TootLabs && root.TootLabs.Fartnalysis;
    var officialVerdict =
      fnApi && typeof fnApi.pickShareableVerdict === 'function'
        ? fnApi.pickShareableVerdict(groupObj.name + '|' + (m.sortLabel || 'Default') + '|megamix')
        : null;
    var lines = [
      'TOOT MATCH LABS — MULTI-SPECIMEN INSTITUTE REPORT',
      'Institute of Acoustic Flatulence Research · Advancing the scientific understanding of gastrointestinal acoustics.',
      'Anthology Designation: ' + groupObj.name,
      'Sequence Ordering: ' + (m.sortLabel || 'Default'),
      'Specimens: ' + m.count + ' | Combined Emission Lifetime: ' + m.totalDurationSec.toFixed(2) + 's | Ensemble Coherence: ' + m.coherenceScore + '%',
      'Mean Hydro-Acoustic Flux: ' + m.aggregateMoisturePct + '% | Cumulative Propagation Radius: ' + m.combinedBlastRadiusM.toFixed(1) + 'm',
      'Indexed Specimens:\n' + tracks,
      'Official Findings: ' + m.groupVerdict
    ];
    if (officialVerdict) lines.push('Laboratory Verdict: ' + officialVerdict);
    lines.push('');
    lines.push('Analysis performed using A.S.S. (Acoustic Similarity System v4.2)');
    lines.push('Reviewed and Approved By: Professor Reginald P. Bottomsworth, Chief Acoustic Flatulence Officer, Institute of Acoustic Flatulence Research, Toot Match Labs');
    return lines.join('\n');
  }

  function getSampleStats(sampleId) {
    var meta = loadMeta();
    var rec = meta.samples[sampleId] || null;
    if (!rec) {
      return {
        sampleId: sampleId,
        nickname: 'Unknown Specimen',
        bestScore: 0,
        previousScore: null,
        latestScore: null,
        attemptCount: 0,
        lastAttemptAt: null
      };
    }
    return Object.assign({ sampleId: sampleId }, rec);
  }

  function getSummaryStats(samplesList) {
    var meta = loadMeta();
    var list = samplesList || [];
    var bestMatch = 0;
    for (var i = 0; i < list.length; i++) {
      var st = meta.samples[list[i].id];
      if (st && st.bestScore > bestMatch) {
        bestMatch = st.bestScore;
      }
    }
    var keys = Object.keys(meta.samples);
    for (var k = 0; k < keys.length; k++) {
      var m = meta.samples[keys[k]];
      if (m && m.bestScore > bestMatch) {
        bestMatch = m.bestScore;
      }
    }
    var storageBest = 0;
    if (root.TootApp && root.TootApp.Storage && typeof root.TootApp.Storage.getStats === 'function') {
      storageBest = safeNum(root.TootApp.Storage.getStats().bestOverall, 0);
    }
    if (storageBest > bestMatch) bestMatch = storageBest;

    var avg = meta.totalChallenges > 0 ? Math.round((meta.scoreSum / meta.totalChallenges) * 10) / 10 : 0;
    return {
      samplesRecorded: list.length,
      bestMatchScore: Math.round(bestMatch * 10) / 10,
      challengesCompleted: meta.totalChallenges || 0,
      averageMatchQuality: avg
    };
  }

  /* ==================== INSTITUTE RECOGNITION ENGINE ==================== */
  var RESEARCH_RANKS = [
    { index: 0, title: 'Research Assistant', minPts: 0, citation: 'Entry-level acoustic telemetry observer.' },
    { index: 1, title: 'Junior Analyst', minPts: 15, citation: 'Certified for independent specimen logging & trials.' },
    { index: 2, title: 'Senior Analyst', minPts: 45, citation: 'Demonstrated spectral alignment across dedicated trials.' },
    { index: 3, title: 'Lead Acoustic Researcher', minPts: 100, citation: 'Recognized authority in comparative flatulence forensics.' },
    { index: 4, title: 'Distinguished Fellow', minPts: 200, citation: 'Highest academic honor of Toot Match Labs.' }
  ];

  var COMMENDATION_CATALOG = [
    { id: 'acc_70', group: 'Accuracy Milestone', stamp: 'MILESTONE CERTIFIED', icon: '🎯', title: '70% Match Achieved', desc: 'Recorded a research-grade comparative match of 70% or higher.' },
    { id: 'acc_80', group: 'Accuracy Milestone', stamp: 'MILESTONE CERTIFIED', icon: '🏅', title: '80% Match Achieved', desc: 'Achieved high-fidelity spectral alignment at 80% or higher.' },
    { id: 'acc_90', group: 'Accuracy Milestone', stamp: 'ARCHIVE PRECISION', icon: '🏛️', title: '90% Match Achieved', desc: 'Verified archive-grade acoustic reproduction at 90% or higher.' },
    { id: 'disc_new_cat', group: 'Classification Discovery', stamp: 'NEW DISCOVERY', icon: '🔬', title: 'New Specimen Category Found', desc: 'Catalogued a specimen belonging to a new acoustic archetype.' },
    { id: 'disc_rare_trait', group: 'Classification Discovery', stamp: 'RARE SPECIMEN', icon: '✨', title: 'Rare Trait Detected', desc: 'Identified an uncommon Class S/A or high-modulation acoustic trait.' },
    { id: 'disc_archive_1', group: 'Classification Discovery', stamp: 'ARCHIVE COMMENDATION', icon: '📁', title: 'Archive Contribution Added', desc: 'Logged an original field recording into the permanent Vault.' },
    { id: 'streak_5', group: 'Streak Recognition', stamp: 'FIELD STREAK', icon: '🔥', title: '5 Correct Guesses', desc: 'Maintained a 5-trial streak of accurate calls or >=70% matches.' },
    { id: 'streak_10', group: 'Streak Recognition', stamp: 'EXEMPLARY STREAK', icon: '⚡', title: '10 Correct Guesses', desc: 'Sustained a remarkable 10-trial precision streak.' },
    { id: 'weekend_researcher', group: 'Dedication', stamp: 'FIELD CITATION', icon: '🗓️', title: 'Weekend Field Researcher', desc: 'Conducted acoustic laboratory trials on a Saturday or Sunday.' },
    { id: 'lab_veteran', group: 'Dedication', stamp: 'SERVICE MEDAL', icon: '🎖️', title: 'Lab Veteran', desc: 'Logged laboratory research across 5 distinct calendar days.' }
  ];

  function ensureRecognitionState() {
    var meta = loadMeta();
    if (!meta.recognition || typeof meta.recognition !== 'object') {
      meta.recognition = {
        unlocked: {},
        categories: [],
        activeDays: [],
        streak: 0,
        bestStreak: 0,
        archivedCount: 0,
        rankIndex: 0
      };
    }
    var r = meta.recognition;
    if (!r.unlocked || typeof r.unlocked !== 'object') r.unlocked = {};
    if (!Array.isArray(r.categories)) r.categories = [];
    if (!Array.isArray(r.activeDays)) r.activeDays = [];
    r.streak = safeNum(r.streak, 0);
    r.bestStreak = safeNum(r.bestStreak, 0);
    r.archivedCount = safeNum(r.archivedCount, 0);
    r.rankIndex = safeNum(r.rankIndex, 0);
    return r;
  }

  function computeResearchPoints(meta, r) {
    var unlockedCount = Object.keys(r.unlocked || {}).length;
    return (
      safeNum(meta.totalChallenges, 0) * 1 +
      safeNum(r.archivedCount, 0) * 1.5 +
      (r.categories ? r.categories.length : 0) * 1 +
      unlockedCount * 2
    );
  }

  function resolveResearchRank(points) {
    var current = RESEARCH_RANKS[0];
    var next = RESEARCH_RANKS[1] || null;
    for (var i = 0; i < RESEARCH_RANKS.length; i++) {
      if (points >= RESEARCH_RANKS[i].minPts) {
        current = RESEARCH_RANKS[i];
        next = RESEARCH_RANKS[i + 1] || null;
      }
    }
    var progressPct = 100;
    if (next) {
      var span = Math.max(1, next.minPts - current.minPts);
      progressPct = Math.round(clamp(((points - current.minPts) / span) * 100, 6, 99));
    }
    return { current: current, next: next, progressPct: progressPct, points: Math.round(points) };
  }

  function unlockCommendation(r, id, newlyUnlocked, customSub) {
    if (r.unlocked[id]) return false;
    var def = null;
    for (var i = 0; i < COMMENDATION_CATALOG.length; i++) {
      if (COMMENDATION_CATALOG[i].id === id) { def = COMMENDATION_CATALOG[i]; break; }
    }
    if (!def) return false;
    r.unlocked[id] = { at: Date.now() };
    newlyUnlocked.push({
      id: def.id,
      stamp: def.stamp,
      icon: def.icon,
      title: def.title,
      sub: customSub || def.desc
    });
    return true;
  }

  function recordActiveDay(r, newlyUnlocked) {
    var now = new Date();
    var dayKey = now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0') + '-' + String(now.getDate()).padStart(2, '0');
    if (r.activeDays.indexOf(dayKey) === -1) {
      r.activeDays.push(dayKey);
    }
    var dow = now.getDay();
    if (dow === 0 || dow === 6) {
      unlockCommendation(r, 'weekend_researcher', newlyUnlocked);
    }
    if (r.activeDays.length >= 5) {
      unlockCommendation(r, 'lab_veteran', newlyUnlocked);
    }
  }

  function evaluateRecognitionEvent(eventType, payload) {
    var meta = loadMeta();
    var r = ensureRecognitionState();
    var p = payload || {};
    var newlyUnlocked = [];
    recordActiveDay(r, newlyUnlocked);

    if (eventType === 'challenge') {
      var sc = safeNum(p.score, 0);
      var prevBest = safeNum(p.prevBest, 0);
      if (sc >= 70) unlockCommendation(r, 'acc_70', newlyUnlocked, 'Scored ' + sc.toFixed(1) + '% — Certified Field Calibration.');
      if (sc >= 80) unlockCommendation(r, 'acc_80', newlyUnlocked, 'Scored ' + sc.toFixed(1) + '% — High-Fidelity Spectral Alignment.');
      if (sc >= 90) unlockCommendation(r, 'acc_90', newlyUnlocked, 'Scored ' + sc.toFixed(1) + '% — Archive-Grade Precision.');
      if (sc >= 70) {
        r.streak += 1;
        if (r.streak > r.bestStreak) r.bestStreak = r.streak;
      } else {
        r.streak = 0;
      }
      if (r.streak >= 5) unlockCommendation(r, 'streak_5', newlyUnlocked);
      if (r.streak >= 10) unlockCommendation(r, 'streak_10', newlyUnlocked);
      if (newlyUnlocked.length === 0 && sc >= 55) {
        if (prevBest > 0 && sc > prevBest) {
          newlyUnlocked.push({
            id: 'congrats_pb_' + Date.now(),
            stamp: 'CONGRATULATIONS · NEW RECORD',
            icon: '🏆',
            title: 'Congratulations — New Personal Best!',
            sub: 'Reached ' + sc.toFixed(1) + '% match accuracy (previous best ' + prevBest.toFixed(1) + '%).'
          });
        } else if (sc >= 75) {
          newlyUnlocked.push({
            id: 'congrats_hi_' + Date.now(),
            stamp: 'CONGRATULATIONS · HIGH FIDELITY',
            icon: '🎉',
            title: 'Congratulations — Exceptional Match!',
            sub: 'Achieved ' + sc.toFixed(1) + '% acoustic alignment on this trial.'
          });
        } else {
          newlyUnlocked.push({
            id: 'congrats_ok_' + Date.now(),
            stamp: 'CONGRATULATIONS',
            icon: '👏',
            title: 'Well Done — Solid Reproduction!',
            sub: 'Logged a ' + sc.toFixed(1) + '% fidelity match to your researcher record.'
          });
        }
      }
    } else if (eventType === 'realfake') {
      if (p.correct) {
        r.streak += 1;
        if (r.streak > r.bestStreak) r.bestStreak = r.streak;
        if (r.streak >= 5) unlockCommendation(r, 'streak_5', newlyUnlocked);
        if (r.streak >= 10) unlockCommendation(r, 'streak_10', newlyUnlocked);
        if (newlyUnlocked.length === 0 && r.streak >= 3 && r.streak % 3 === 0) {
          newlyUnlocked.push({
            id: 'congrats_rf_' + Date.now(),
            stamp: 'CONGRATULATIONS · STREAK',
            icon: '🎯',
            title: 'Congratulations — ' + r.streak + ' Correct In A Row!',
            sub: 'Sharp auditory forensics in Real or Fake? Showdown.'
          });
        }
      } else {
        r.streak = 0;
      }
    } else if (eventType === 'specimen') {
      r.archivedCount += 1;
      unlockCommendation(r, 'disc_archive_1', newlyUnlocked);
      var snd = p.sound || {};
      var feat = snd.features || {};
      var arch = classifyAcousticArchetype(feat, null);
      if (arch && r.categories.indexOf(arch) === -1) {
        r.categories.push(arch);
        var label = arch.replace(/_/g, ' ');
        if (!r.unlocked.disc_new_cat) {
          unlockCommendation(r, 'disc_new_cat', newlyUnlocked, 'Discovered archetype: ' + label + '.');
        } else {
          newlyUnlocked.push({
            id: 'disc_cat_' + arch,
            stamp: 'CONGRATULATIONS · NEW CATEGORY',
            icon: '🔬',
            title: 'New Specimen Category Found!',
            sub: 'Catalogued "' + label + '" (' + r.categories.length + '/9 archetypes).'
          });
        }
      }
      if (safeNum(feat.duration, 0) >= 0.95 || safeNum(feat.modDepth, 0) >= 0.45 || safeNum(feat.rmsDb, -40) >= -14) {
        unlockCommendation(r, 'disc_rare_trait', newlyUnlocked);
      }
      if (newlyUnlocked.length === 0 && !(snd.purity && snd.purity.isContaminated)) {
        newlyUnlocked.push({
          id: 'congrats_spec_' + Date.now(),
          stamp: 'CONGRATULATIONS · ARCHIVED',
          icon: '🎉',
          title: 'Specimen Logged To Vault!',
          sub: 'Clean recording indexed as "' + (snd.displayName || snd.name || 'New Specimen') + '".'
        });
      }
    }

    var pts = computeResearchPoints(meta, r);
    var rankInfo = resolveResearchRank(pts);
    if (rankInfo.current.index > r.rankIndex) {
      r.rankIndex = rankInfo.current.index;
      newlyUnlocked.unshift({
        id: 'rank_' + rankInfo.current.index,
        stamp: 'PROMOTION NOTICE',
        icon: '🏛️',
        title: 'Promoted to ' + rankInfo.current.title,
        sub: rankInfo.current.citation
      });
    }
    persistMeta();
    return {
      newlyUnlocked: newlyUnlocked,
      rank: rankInfo.current,
      nextRank: rankInfo.next,
      progressPct: rankInfo.progressPct,
      unlockedCount: Object.keys(r.unlocked).length,
      totalCount: COMMENDATION_CATALOG.length,
      streak: r.streak,
      bestStreak: r.bestStreak
    };
  }

  function getRecognitionSummary() {
    var meta = loadMeta();
    var r = ensureRecognitionState();
    var pts = computeResearchPoints(meta, r);
    var rankInfo = resolveResearchRank(pts);
    var items = COMMENDATION_CATALOG.map(function (def) {
      return {
        id: def.id,
        group: def.group,
        stamp: def.stamp,
        icon: def.icon,
        title: def.title,
        desc: def.desc,
        unlocked: !!r.unlocked[def.id],
        unlockedAt: r.unlocked[def.id] ? r.unlocked[def.id].at : null
      };
    });
    return {
      rank: rankInfo.current,
      nextRank: rankInfo.next,
      progressPct: rankInfo.progressPct,
      points: rankInfo.points,
      unlockedCount: Object.keys(r.unlocked).length,
      totalCount: COMMENDATION_CATALOG.length,
      categoriesCount: r.categories.length,
      streak: r.streak,
      bestStreak: r.bestStreak,
      items: items
    };
  }

  TootLabs.Store = {
    SPECIMEN_NICKNAMES: SPECIMEN_NICKNAMES,
    ACOUSTIC_NAME_BANKS: ACOUSTIC_NAME_BANKS,
    ACOUSTIC_NAME_COUNT: ACOUSTIC_NAME_COUNT,
    LEGENDARY_TITLES: LEGENDARY_TITLES,
    RESEARCH_RANKS: RESEARCH_RANKS,
    COMMENDATION_CATALOG: COMMENDATION_CATALOG,
    GROUP_SORT_OPTIONS: GROUP_SORT_OPTIONS,
    MAX_DEFAULT_MEGAMIX: MAX_DEFAULT_MEGAMIX,
    getSpecimenNumber: getSpecimenNumber,
    computeDescriptiveName: computeDescriptiveName,
    ensureSpecimenFields: ensureSpecimenFields,
    ensureNickname: ensureNickname,
    generateNewSpecimenName: generateNewSpecimenName,
    describeAcousticMood: describeAcousticMood,
    computeExactScore: computeExactScore,
    getRankForScore: getRankForScore,
    getRewardTier: getRewardTier,
    pickLegendaryTitle: pickLegendaryTitle,
    buildScientificVerdict: buildScientificVerdict,
    loadPreloadCatalog: loadPreloadCatalog,
    ensureSampleLoaded: ensureSampleLoaded,
    loadVaultSamples: loadVaultSamples,
    saveNewSpecimen: saveNewSpecimen,
    renameSample: renameSample,
    deleteSample: deleteSample,
    deleteSamplesBatch: deleteSamplesBatch,
    deleteAttempt: deleteAttempt,
    deleteAttemptsBatch: deleteAttemptsBatch,
    recordChallengeResult: recordChallengeResult,
    renameAttempt: renameAttempt,
    composeMultiFartTrack: composeMultiFartTrack,
    buildSingleAnalysisReportText: buildSingleAnalysisReportText,
    buildComparisonReportText: buildComparisonReportText,
    buildGroupAnalysisReportText: buildGroupAnalysisReportText,
    loadAttemptsForSample: loadAttemptsForSample,
    loadAllAttempts: loadAllAttempts,
    getSampleStats: getSampleStats,
    getSummaryStats: getSummaryStats,
    getSpecimenClassTier: getSpecimenClassTier,
    evaluateRecognitionEvent: evaluateRecognitionEvent,
    getRecognitionSummary: getRecognitionSummary,
    resetResearchScores: function (opts) {
      opts = opts || {};
      var meta = loadMeta();
      if (opts.resetTrials) {
        meta.totalChallenges = 0;
        meta.scoreSum = 0;
        if (meta.samples && typeof meta.samples === 'object') {
          var sKeys = Object.keys(meta.samples);
          for (var i = 0; i < sKeys.length; i++) {
            var st = meta.samples[sKeys[i]];
            if (st && typeof st === 'object') {
              st.attemptsCount = 0;
              st.bestScore = 0;
              st.lastScore = 0;
            }
          }
        }
      }
      if (opts.resetCareer) {
        meta.recognition = {
          unlocked: {},
          categories: [],
          activeDays: [],
          streak: 0,
          bestStreak: 0,
          archivedCount: 0,
          rankIndex: 0
        };
      }
      persistMeta();
      if (opts.clearAttempts) {
        return loadAllAttempts().then(function (atts) {
          var ids = (atts || []).map(function (a) { return a && a.id; }).filter(Boolean);
          return ids.length ? deleteAttemptsBatch(ids) : true;
        });
      }
      return Promise.resolve(true);
    }
  };
})(typeof window !== 'undefined' ? window : globalThis);
