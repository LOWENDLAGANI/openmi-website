/**
 * Openmi Adsterra Configuration (Free & Non-Paying Users Only)
 * ============================================================
 * Paste your Adsterra zone keys / script URLs below.
 * Any slot left empty ("") automatically stays hidden in production
 * (add ?ad_preview=1 to any URL to preview slot positions & exact sizes).
 *
 * Paying users (is_paid, is_ultra, or has_paid) NEVER load or see any ads.
 *
 * NOTE: After pasting your Adsterra script domains below, make sure those
 * script hostnames are allowed in vercel.json Content-Security-Policy
 * (script-src and frame-src).
 */
window.OPENMI_ADS_CONFIG = {
  // Master kill switch for all ads across openmi.space
  enabled: true,

  // 1. Desktop Leaderboard Banner — 728x90
  // Used on: /refill (top), /models (above ledger) on viewports >= 768px
  // In Adsterra: Create "Banner 728x90" -> copy `key` and `src` from the snippet.
  banner_728x90: {
    key: "8fb24c62ba068f85c4fc3ad80acd1f06",        // e.g. "0123456789abcdef0123456789abcdef"
    scriptSrc: "https://bauval.org/22/8fb24c62ba068f85c4fc3ad80acd1f06",  // e.g. "https://www.highperformanceformat.com/0123456789abcdef0123456789abcdef/invoke.js"
    width: 728,
    height: 90,
  },

  // 2. Mobile Banner — 320x50
  // Used on: /refill (top), /models (above ledger) on viewports < 768px
  // In Adsterra: Create "Banner 320x50" -> copy `key` and `src` from the snippet.
  banner_320x50: {
    key: "0657afefd34c7fc42e1493b73e14ea57",        // e.g. "fedcba9876543210fedcba9876543210"
    scriptSrc: "https://bauval.org/22/0657afefd34c7fc42e1493b73e14ea57",  // e.g. "https://www.highperformanceformat.com/fedcba9876543210fedcba9876543210/invoke.js"
    width: 320,
    height: 50,
  },

  // 3. Medium Rectangle — 300x250
  // Used on: /docs & /features sidebar, /dashboard sidebar/bottom (Starter users only)
  // In Adsterra: Create "Banner 300x250" -> copy `key` and `src` from the snippet.
  banner_300x250: {
    key: "fb0b39eca55ad25987825febc3df6dc0",        // e.g. "abcdef0123456789abcdef0123456789"
    scriptSrc: "https://bauval.org/22/fb0b39eca55ad25987825febc3df6dc0",  // e.g. "https://www.highperformanceformat.com/abcdef0123456789abcdef0123456789/invoke.js"
    width: 300,
    height: 250,
  },

  // 4. Native Banner (Responsive 4:1 / 2:1 grid)
  // Used on: /refill (main card), /docs & /features (article bottom),
  //          /download (below download cards), /verify (post-login success only)
  // In Adsterra: Create "Native Banner" -> copy `scriptSrc` and `containerId`
  //              (the <div id="container-..."></div> ID from the Adsterra snippet).
  native_banner: {
    scriptSrc: "https://bauval.org/21/0fe1b5058c255381fa8d0f2a0fbbb65f",    // e.g. "https://pl12345678.effectivegatecpm.com/aa/bb/cc/aabbcc.js"
    containerId: "container-0fe1b5058c255381fa8d0f2a0fbbb65f",  // e.g. "container-aabbcc1122334455"
  },

  // 5. Smartlink / Direct Link (Optional — highest eCPM on /refill)
  // Used on: /refill as an optional "Visit Sponsor" button before claiming
  // In Adsterra: Create "Direct Link" -> paste the full https:// URL here.
  smartlink: {
    url: "https://araplhn.org/4/49b9a53e1f45304aabd11708783c74d0", // e.g. "https://www.effectivegatecpm.com/xxxxxxxx?key=yyyyyyyy"
  },

  // 6. Social Bar (Optional — high eCPM, frequency-capped)
  // Only loads on /refill, /docs, /features, and /models for non-paying users.
  // Tip: Ask your Adsterra manager to disable fake system/antivirus templates.
  social_bar: {
    scriptSrc: "https://bauval.org/14/cbecfe0684b0ec804b25b43cf63aba4c",       // e.g. "https://pl12345678.effectivegatecpm.com/dd/ee/ff/ddeeff.js"
    cooldownMinutes: 30, // Minimum minutes between Social Bar loads per browser
  },
};
